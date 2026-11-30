import { HttpStatus } from '@nestjs/common';
import { EntityManager, In, IsNull } from 'typeorm';
import { Sale } from '../../domain/entities/sale.entity';
import { priceExchangeLines, ExchangeLine } from '../../domain/services/exchange-pricing';
import { planRefund, RefundRequest } from '../../domain/services/refund-plan';
import { priceSale } from '../../domain/services/sale-pricing';
import { ProductVariant } from '../../../products/domain/entities/product-variant.entity';
import { Money } from '../../../../common/domain/money';
import { AppException } from '../../../../common/errors/app.exception';
import { ErrorCode } from '../../../../common/errors/error-codes';
import type { SaleItemInput } from './sale-registration';

export interface ExchangeContent {
  tenantId: string;
  originalSaleId: string;
  returned: RefundRequest[];
  newItems: SaleItemInput[];
}

export interface PlannedLine extends ExchangeLine {
  total: number;
}

export interface ExchangePlan {
  originalSale: Sale;
  lines: PlannedLine[];
  returnedTotal: number;
  newTotal: number;
  /** Positiva: el cliente paga. Negativa: se le devuelve. */
  difference: number;
}

/** Cuánto vale lo que se devuelve y lo que se lleva, sin guardar nada. */
export async function planExchange(manager: EntityManager, content: ExchangeContent): Promise<ExchangePlan> {
  const originalSale = await loadOriginalSale(manager, content);
  const refund = planRefund(originalSale.items, content.returned);
  const productOf = await productsByVariant(manager, content.tenantId, content.newItems);

  const lines = priceExchangeLines(
    refund.allocations.map(({ line, quantity, amount }) => ({ productId: line.variant.productId, quantity, amount })),
    content.newItems.map((item) => ({ ...item, productId: productOf(item.variantId) })),
  );
  const pricing = priceSale(lines);

  return {
    originalSale,
    lines: lines.map((line, index) => ({ ...line, total: pricing.lines[index].total })),
    returnedTotal: refund.totalRefunded,
    newTotal: pricing.total,
    difference: Money.of(pricing.total).minus(Money.of(refund.totalRefunded)).toNumber(),
  };
}

/** La venta de la que se devuelve, con el producto de cada línea aunque luego se haya borrado. */
async function loadOriginalSale(manager: EntityManager, { tenantId, originalSaleId }: ExchangeContent): Promise<Sale> {
  const sale = await manager.getRepository(Sale).findOne({
    where: { id: originalSaleId, tenantId, deletedAt: IsNull() },
    relations: { items: { variant: true }, customer: true },
    withDeleted: true,
  });
  if (!sale) {
    throw new AppException(ErrorCode.SaleNotFound, 'Venta no encontrada.', HttpStatus.NOT_FOUND, { saleId: originalSaleId });
  }
  return sale;
}

async function productsByVariant(manager: EntityManager, tenantId: string, items: readonly SaleItemInput[]): Promise<(variantId: string) => string> {
  const ids = [...new Set(items.map((item) => item.variantId))];
  const variants = await manager.getRepository(ProductVariant).find({ where: { id: In(ids), tenantId }, select: { id: true, productId: true } });
  const products = new Map(variants.map((variant) => [variant.id, variant.productId]));

  return (variantId) => {
    const productId = products.get(variantId);
    if (!productId) {
      throw new AppException(ErrorCode.VariantNotFound, 'Variante no encontrada.', HttpStatus.NOT_FOUND, { variantId });
    }
    return productId;
  };
}
