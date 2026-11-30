import { HttpStatus, Logger } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { Sale } from '../../domain/entities/sale.entity';
import { SaleItem } from '../../domain/entities/sale-item.entity';
import { SalePayment } from '../../domain/entities/sale-payment.entity';
import { CashSession } from '../../domain/entities/cash-session.entity';
import { CashSessionStatus } from '../../domain/enums/cash-session-status.enum';
import { allocatePayments, assertPaymentsCoverTotal, priceSale, SalePricing } from '../../domain/services/sale-pricing';
import { resolveSalePayment } from '../../domain/services/payment-method-rules';
import { resolveSaleTime } from '../../domain/services/sale-timing';
import { ProductVariant } from '../../../products/domain/entities/product-variant.entity';
import { InventoryMovement } from '../../../products/domain/entities/inventory-movement.entity';
import { consumeStock } from '../../../products/application/services/inventory-stock';
import { newKardexLine } from '../../../products/application/services/kardex';
import { Customer } from '../../../customers/domain/entities/customer.entity';
import { findOrCreateConsumerFinal } from '../../../customers/domain/consumer-final';
import { InventoryMovementReason } from '../../../../common/enums/inventory-movement-reason.enum';
import { InventoryMovementType } from '../../../../common/enums/inventory-movement-type.enum';
import { InventoryMovementCategory } from '../../../../common/enums/inventory-movement-category.enum';
import { SaleStatus } from '../../../../common/enums/sale-status.enum';
import { RedisService } from '../../../../common/redis/redis.service';
import { assertUserCanOperateInBranch } from '../../../../common/security/branch-access.helper';
import { AppException } from '../../../../common/errors/app.exception';
import { ErrorCode } from '../../../../common/errors/error-codes';
import { lockCashSession } from './cash-session-lock';
import { assertUserAssignedToCashRegister } from './cash-register-access';
import { reserveInvoiceNumber } from './invoice-number';
import { paymentMethodsByCode } from './payment-methods';

export interface SaleItemInput {
  variantId: string;
  quantity: number;
  price: number;
  discountType?: string;
  discountRate?: number;
  discountAmount?: number;
}

export interface SalePaymentInput {
  /** Código de un método de pago de la tienda. */
  paymentMethod: string;
  amount: number;
  referenceNumber?: string;
}

/** Todo lo que define una venta por registrar. */
export interface SaleRegistration {
  tenantId: string;
  userId: string | null;
  branchId: string;
  cashSessionId: string;
  customerId?: string;
  items: SaleItemInput[];
  payments: SalePaymentInput[];
  discountType?: string;
  discountRate?: number;
  discountAmount?: number;
  /** Identificador de este intento de cobro: un reintento con el mismo valor no duplica la venta. */
  clientRequestId?: string;
  /** Venta hecha sin conexión: hora real en que se cobró. */
  occurredAt?: Date;
  /** Venta hecha sin conexión: número provisional impreso en el comprobante. */
  offlineReference?: string;
  /** El cobro no trae dinero del cliente (un cambio sin diferencia a pagar): no se exige referencia. */
  referenceOptional?: boolean;
}

export interface PricedSale {
  pricing: SalePricing;
  payments: SalePaymentInput[];
}

type ResolvedPayment = ReturnType<typeof resolveSalePayment> & { amount: number };

const logger = new Logger('SaleRegistration');

/** Importes e invariantes monetarias, sin tocar la base de datos: falla rápido ante datos manipulados. */
export function priceAndAllocate(registration: Pick<SaleRegistration, 'items' | 'payments' | 'discountAmount'>): PricedSale {
  const pricing = priceSale(registration.items, registration.discountAmount);
  assertPaymentsCoverTotal(pricing.total, registration.payments.map((payment) => payment.amount));
  return { pricing, payments: allocatePayments(pricing.total, registration.payments) };
}

/**
 * Registra una venta ya calculada dentro de la transacción en curso: valida el turno, la caja y los métodos de pago,
 * toma el número de factura, descuenta stock y guarda. La usan el cobro normal y el cambio de prenda.
 */
export async function registerSale(manager: EntityManager, redis: RedisService, registration: SaleRegistration, priced: PricedSale): Promise<Sale> {
  const { tenantId, userId, branchId, cashSessionId, customerId } = registration;

  // El usuario solo puede vender en sucursales que tiene asignadas
  await assertUserCanOperateInBranch(manager, redis, { tenantId, userId, branchId, actionDescription: 'registrar ventas' });

  // Evita que el cierre de caja calcule el arqueo mientras esta venta está en curso
  await lockCashSession(manager, cashSessionId, 'share');

  const cashSession = await loadOpenSession(manager, registration);
  // Cualquier cajero asignado a la caja puede vender en su sesión abierta (no solo quien la abrió)
  await assertUserAssignedToCashRegister(manager, {
    tenantId,
    userId,
    cashRegisterId: cashSession.cashRegisterId,
    actionDescription: 'registrar ventas',
  });

  // Antes de numerar y mover stock: un método inválido rechaza la venta sin tocar nada
  const methods = await paymentMethodsByCode(manager, tenantId);
  const rules = { offline: registration.occurredAt !== undefined, referenceOptional: registration.referenceOptional };
  const payments = priced.payments.map((payment) => ({ ...resolveSalePayment(payment, methods, rules), amount: payment.amount }));

  const invoiceNumber = await reserveInvoiceNumber(manager, { tenantId, branchId, cashSession });
  const buyerId = await resolveBuyerId(manager, tenantId, customerId);

  // Venta hecha sin conexión: lleva la hora real en que se cobró (acotada al turno abierto y a ahora)
  const soldAt = resolveSaleTime(registration.occurredAt, cashSession.openedAt, new Date());
  const { items, movements } = await sellItems(manager, registration, priced.pricing, soldAt);

  const sale = buildSale(registration, { invoiceNumber, buyerId, pricing: priced.pricing, payments, items, soldAt });
  const savedSale = await manager.getRepository(Sale).save(sale);
  await manager.getRepository(InventoryMovement).save(movements); // kardex

  logger.log(`Sale processed successfully: ID ${savedSale.id}, Total: ${savedSale.total}`);
  return savedSale;
}

async function loadOpenSession(manager: EntityManager, registration: SaleRegistration): Promise<CashSession> {
  const { tenantId, branchId, cashSessionId } = registration;
  const cashSession = await manager.getRepository(CashSession).findOne({
    where: { id: cashSessionId, status: CashSessionStatus.OPEN, branch: { id: branchId, tenantId } },
    relations: { branch: true },
  });
  if (!cashSession) {
    logger.warn(`Sale failed: active cash session ${cashSessionId} not found or closed for branch ${branchId} under tenant ${tenantId}`);
    throw new AppException(ErrorCode.NoOpenCashSession, 'No hay una sesión de caja abierta en esta sucursal.', HttpStatus.CONFLICT, { cashSessionId, branchId });
  }
  return cashSession;
}

/** El comprador de la venta: el indicado (debe ser de la tienda) o, si no se indica, el CONSUMIDOR FINAL de la tienda. */
async function resolveBuyerId(manager: EntityManager, tenantId: string, customerId: string | undefined): Promise<string> {
  if (!customerId) {
    return (await findOrCreateConsumerFinal(manager, tenantId)).id;
  }
  const customer = await manager.getRepository(Customer).findOne({ where: { id: customerId, tenantId } });
  if (!customer) {
    logger.warn(`Sale failed: Customer ID ${customerId} not found for Tenant ${tenantId}`);
    throw new AppException(ErrorCode.CustomerNotFound, 'Cliente no encontrado.', HttpStatus.NOT_FOUND, { customerId });
  }
  return customer.id;
}

/**
 * Descuenta stock y lotes FIFO de cada línea y arma sus ítems y movimientos de kardex. Se recorren
 * ordenadas por variante: dos ventas con los mismos productos en distinto orden bloquearían las
 * filas de stock en orden cruzado (deadlock). Los ítems conservan el orden de la venta.
 */
async function sellItems(manager: EntityManager, registration: SaleRegistration, pricing: SalePricing, soldAt?: Date): Promise<{ items: SaleItem[]; movements: InventoryMovement[] }> {
  const { tenantId, branchId, items } = registration;
  const saleItems = new Array<SaleItem>(items.length);
  const movements: InventoryMovement[] = [];

  const processingOrder = items.map((_, index) => index).sort((a, b) => items[a].variantId.localeCompare(items[b].variantId));
  for (const index of processingOrder) {
    const input = items[index];
    const variant = await manager.getRepository(ProductVariant).findOne({
      where: { id: input.variantId, product: { tenantId } },
      relations: { product: true },
    });
    if (!variant) {
      logger.warn(`Sale failed: Product Variant ID ${input.variantId} not found for Tenant ${tenantId}`);
      throw new AppException(ErrorCode.VariantNotFound, 'Variante no encontrada.', HttpStatus.NOT_FOUND, { variantId: input.variantId });
    }

    // Puede dejar el stock en negativo
    const { averageUnitCost, newStock } = await consumeStock(manager, {
      branchId,
      variantId: input.variantId,
      quantity: input.quantity,
      fallbackUnitCost: variant.purchasePrice,
    });

    const line = pricing.lines[index];
    const hasItemDiscount = line.discountAmount > 0;
    const item = new SaleItem();
    item.variantId = input.variantId;
    item.variant = variant;
    item.quantity = input.quantity;
    item.price = input.price;
    item.cost = averageUnitCost;
    item.discountType = hasItemDiscount ? (input.discountType || null) : null;
    item.discountRate = hasItemDiscount && input.discountRate !== undefined ? Number(input.discountRate) : null;
    item.discountAmount = line.discountAmount;
    item.subtotal = line.subtotal;
    item.globalDiscountAmount = line.globalDiscountAmount;
    item.total = line.total;
    saleItems[index] = item;

    movements.push(
      newKardexLine({
        tenantId,
        variantId: input.variantId,
        quantity: input.quantity,
        type: InventoryMovementType.OUT,
        category: InventoryMovementCategory.SALE,
        reason: InventoryMovementReason.VENTA,
        branchId,
        unitCost: averageUnitCost,
        balanceAfter: newStock,
        createdAt: soldAt,
      }),
    );
  }
  return { items: saleItems, movements };
}

interface NewSale {
  invoiceNumber: string;
  buyerId: string;
  pricing: SalePricing;
  payments: ResolvedPayment[];
  items: SaleItem[];
  soldAt?: Date;
}

function buildSale(registration: SaleRegistration, { invoiceNumber, buyerId, pricing, payments, items, soldAt }: NewSale): Sale {
  const hasSaleDiscount = pricing.globalDiscountAmount > 0;

  const sale = new Sale();
  sale.tenantId = registration.tenantId;
  sale.branchId = registration.branchId;
  sale.cashSessionId = registration.cashSessionId;
  sale.invoiceNumber = invoiceNumber;
  sale.customerId = buyerId;
  sale.clientRequestId = registration.clientRequestId ?? null;
  sale.offlineReference = registration.offlineReference?.trim().toUpperCase() || null;
  if (soldAt) sale.createdAt = soldAt;
  sale.subtotal = pricing.subtotal;
  sale.total = pricing.total;
  sale.itemsDiscountAmount = pricing.itemsDiscountAmount;
  sale.globalDiscountAmount = pricing.globalDiscountAmount;
  sale.discountAmount = pricing.discountAmount;
  sale.discountType = hasSaleDiscount ? (registration.discountType || null) : null;
  sale.discountRate = hasSaleDiscount && registration.discountRate !== undefined ? Number(registration.discountRate) : null;
  sale.status = SaleStatus.COMPLETED;
  sale.userId = registration.userId || null;
  sale.items = items;
  sale.payments = payments.map((resolved) => Object.assign(new SalePayment(), resolved));
  return sale;
}
