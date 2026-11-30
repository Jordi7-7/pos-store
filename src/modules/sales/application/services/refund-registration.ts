import { HttpStatus, Logger } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { Refund } from '../../domain/entities/refund.entity';
import { RefundItem } from '../../domain/entities/refund-item.entity';
import { Sale } from '../../domain/entities/sale.entity';
import { SaleItem } from '../../domain/entities/sale-item.entity';
import { SalePayment } from '../../domain/entities/sale-payment.entity';
import { CashSession } from '../../domain/entities/cash-session.entity';
import { CashSessionStatus } from '../../domain/enums/cash-session-status.enum';
import { resolveRefundMethod } from '../../domain/services/payment-method-rules';
import { planRefund, RefundAllocation, RefundPlan, RefundRequest } from '../../domain/services/refund-plan';
import { findBranchOrFail } from '../../../branches/application/services/branch-lookup';
import { InventoryMovement } from '../../../products/domain/entities/inventory-movement.entity';
import { lockStockInOrder, receiveStock } from '../../../products/application/services/inventory-stock';
import { newKardexLine } from '../../../products/application/services/kardex';
import { Batch, BatchOriginType } from '../../../batches/domain/entities/batch.entity';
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
import { paymentMethodsByCode } from './payment-methods';

/** Todo lo que define una devolución por registrar. */
export interface RefundRegistration {
  tenantId: string;
  userId: string | null;
  branchId: string;
  saleId: string;
  cashSessionId: string;
  reason: string;
  items: RefundRequest[];
  /** Código del método con el que se devuelve el dinero; sin él, efectivo. */
  paymentMethod?: string;
  /** Identificador de este intento, generado por la aplicación: un reintento con el mismo valor no devuelve otra vez. */
  clientRequestId?: string;
}

const logger = new Logger('RefundRegistration');

/** Bloquea la venta hasta el final de la transacción: lo que se devuelve de ella se decide de uno en uno. */
export async function lockSale(manager: EntityManager, tenantId: string, saleId: string): Promise<void> {
  await manager.getRepository(Sale).findOne({ where: { id: saleId, tenantId }, lock: { mode: 'pessimistic_write' } });
}

/** La devolución ya registrada con este `clientRequestId`, si existe. Reutilizarlo para otra distinta es un error. */
export async function findRefundReplay(manager: EntityManager, registration: RefundRegistration): Promise<Refund | null> {
  const { tenantId, clientRequestId } = registration;
  if (!clientRequestId) return null;

  const existing = await manager.getRepository(Refund).findOne({ where: { tenantId, clientRequestId }, relations: { items: true } });
  if (!existing) return null;

  const sameRefund = existing.saleId === registration.saleId && existing.cashSessionId === registration.cashSessionId && existing.userId === registration.userId;
  if (!sameRefund) {
    logger.warn(`Refund rejected: clientRequestId already used by a different refund in Tenant ${tenantId}`);
    throw new AppException(ErrorCode.IdempotencyKeyReused, 'Ese identificador ya se usó en otra devolución distinta.', HttpStatus.CONFLICT);
  }
  logger.log(`Refund replay: returning existing refund ${existing.id} for clientRequestId`);
  return existing;
}

/**
 * Registra una devolución dentro de la transacción en curso: valida el turno y la caja, calcula lo que corresponde de
 * cada línea, devuelve las prendas al stock y marca la venta. La usan la devolución y el cambio de prenda.
 */
export async function registerRefund(manager: EntityManager, redis: RedisService, registration: RefundRegistration): Promise<Refund> {
  const { tenantId, userId, branchId, saleId, cashSessionId, reason, items } = registration;

  await assertUserCanOperateInBranch(manager, redis, { tenantId, userId, branchId, actionDescription: 'registrar devoluciones' });
  await findBranchOrFail(manager, tenantId, branchId);
  // Evita que el cierre de caja calcule el arqueo mientras esta devolución está en curso
  await lockCashSession(manager, cashSessionId, 'share');
  const cashSession = await loadOpenSession(manager, registration);
  await assertUserAssignedToCashRegister(manager, { tenantId, userId, cashRegisterId: cashSession.cashRegisterId, actionDescription: 'registrar devoluciones' });

  // Dos devoluciones simultáneas de la misma venta se serializan: la segunda ve lo ya devuelto por la primera
  await lockSale(manager, tenantId, saleId);
  // Un reintento simultáneo con la misma clave esperó ese bloqueo: la devolución ya está
  const replay = await findRefundReplay(manager, registration);
  if (replay) return replay;

  const sale = await loadRefundableSale(manager, tenantId, saleId);
  const plan = planOrReject(sale, items);
  const method = await resolveMethod(manager, registration);

  await lockStockInOrder(manager, branchId, plan.allocations.map((allocation) => allocation.line.variantId));

  const movements: InventoryMovement[] = [];
  const refundItems: RefundItem[] = [];
  for (const allocation of plan.allocations) {
    allocation.line.refundedQuantity = allocation.refundedQuantityAfter;
    await manager.getRepository(SaleItem).save(allocation.line);
    movements.push(await returnToStock(manager, registration, sale, allocation));
    refundItems.push(
      Object.assign(new RefundItem(), {
        variantId: allocation.line.variantId,
        quantity: allocation.quantity,
        priceRefunded: allocation.unitPrice,
        amountRefunded: allocation.amount,
      }),
    );
  }

  const refund = await manager.getRepository(Refund).save(
    Object.assign(new Refund(), method, {
      tenantId,
      branchId,
      saleId,
      cashSessionId,
      reason,
      totalRefunded: plan.totalRefunded,
      clientRequestId: registration.clientRequestId ?? null,
      userId: userId || null,
      items: refundItems,
    }),
  );
  await manager.getRepository(InventoryMovement).save(movements); // kardex
  await markRefundStatus(manager, sale);

  logger.log(`Refund processed successfully: ID ${refund.id}, Total Refunded: $${refund.totalRefunded}. Sale ${saleId} status updated to: ${sale.status}`);
  return refund;
}

async function loadOpenSession(manager: EntityManager, { tenantId, branchId, cashSessionId }: RefundRegistration): Promise<CashSession> {
  const cashSession = await manager.getRepository(CashSession).findOne({
    where: { id: cashSessionId, status: CashSessionStatus.OPEN, branch: { id: branchId, tenantId } },
    relations: { branch: true },
  });
  if (!cashSession) {
    logger.warn(`Refund failed: active cash session ${cashSessionId} not found or closed in Branch ${branchId}`);
    throw new AppException(ErrorCode.NoOpenCashSession, 'No hay una sesión de caja abierta en esta sucursal.', HttpStatus.CONFLICT, { cashSessionId, branchId });
  }
  return cashSession;
}

/** La venta con sus líneas. Puede ser de otra sucursal: se admiten devoluciones cruzadas. */
async function loadRefundableSale(manager: EntityManager, tenantId: string, saleId: string): Promise<Sale> {
  const sale = await manager.getRepository(Sale).findOne({ where: { id: saleId, tenantId }, relations: { items: true } });
  if (!sale) {
    logger.warn(`Refund failed: Sale ID ${saleId} not found for Tenant ${tenantId}`);
    throw new AppException(ErrorCode.SaleNotFound, 'Venta no encontrada.', HttpStatus.NOT_FOUND, { saleId });
  }
  if (sale.status === SaleStatus.REFUNDED) {
    throw new AppException(ErrorCode.SaleAlreadyRefunded, `La venta ${sale.invoiceNumber || saleId} ya ha sido devuelta en su totalidad.`, HttpStatus.CONFLICT, { saleId, invoiceNumber: sale.invoiceNumber });
  }
  return sale;
}

function planOrReject(sale: Sale, items: RefundRequest[]): RefundPlan<SaleItem> {
  try {
    return planRefund(sale.items, items);
  } catch (error) {
    logger.warn(`Refund rejected for Sale ID ${sale.id}: ${error instanceof Error ? error.message : 'unknown'}`);
    throw error;
  }
}

async function resolveMethod(manager: EntityManager, { tenantId, saleId, paymentMethod }: RefundRegistration) {
  const methods = await paymentMethodsByCode(manager, tenantId);
  const salePayments = await manager.getRepository(SalePayment).find({ where: { saleId } });
  return resolveRefundMethod(paymentMethod, methods, new Set(salePayments.map((payment) => payment.paymentMethod)));
}

/** La mercadería devuelta entra como un lote nuevo, al costo con el que se vendió. Devuelve su línea de kardex. */
async function returnToStock(
  manager: EntityManager,
  { tenantId, branchId, reason }: RefundRegistration,
  sale: Sale,
  { line, quantity }: RefundAllocation<SaleItem>,
): Promise<InventoryMovement> {
  const batch = await manager.getRepository(Batch).save(
    Object.assign(new Batch(), {
      tenantId,
      branchId,
      purchaseOrderId: null,
      code: `DEV-${sale.invoiceNumber || sale.id.slice(0, 6)}`,
      originType: BatchOriginType.REFUND,
      notes: reason || 'Devolución de cliente',
    }),
  );
  const { variantId } = line;
  const unitCost = line.cost || 0;
  const balanceAfter = await receiveStock(manager, { tenantId, branchId, variantId, batchId: batch.id, quantity, unitCost });

  return newKardexLine({ tenantId, variantId, quantity, type: InventoryMovementType.IN, category: InventoryMovementCategory.RETURN, reason: InventoryMovementReason.DEVOLUCION, branchId, unitCost, balanceAfter });
}

async function markRefundStatus(manager: EntityManager, sale: Sale): Promise<void> {
  const isFullRefund = sale.items.every((item) => Number(item.refundedQuantity || 0) >= Number(item.quantity));
  sale.status = isFullRefund ? SaleStatus.REFUNDED : SaleStatus.PARTIALLY_REFUNDED;
  await manager.getRepository(Sale).save(sale);
}
