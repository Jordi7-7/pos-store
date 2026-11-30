import { IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { HttpStatus } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { GetSaleByInvoiceQuery } from './get-sale-by-invoice.query';
import { readPaymentSnapshot } from '../../../domain/services/payment-method-rules';
import { findSaleExchanges } from '../../services/exchange-receipts';
import { loadSaleHistories } from '../../services/sale-history';
import { exchangedPerLine } from '../../../domain/services/sale-units';
import { Sale } from '../../../domain/entities/sale.entity';
import { Refund } from '../../../domain/entities/refund.entity';
import { SaleStatus } from '../../../../../common/enums/sale-status.enum';
import { AppException } from '../../../../../common/errors/app.exception';
import { ErrorCode } from '../../../../../common/errors/error-codes';
import { RedisService } from '../../../../../common/redis/redis.service';
import { assertUserCanAccessBranch } from '../../../../../common/security/branch-access.helper';

@QueryHandler(GetSaleByInvoiceQuery)
export class GetSaleByInvoiceHandler implements IQueryHandler<GetSaleByInvoiceQuery> {
  constructor(
    @InjectRepository(Sale)
    private readonly saleRepo: Repository<Sale>,
    @InjectRepository(Refund)
    private readonly refundRepo: Repository<Refund>,
    private readonly redisService: RedisService,
  ) {}

  async execute(query: GetSaleByInvoiceQuery) {
    const { tenantId, invoiceNumber } = query;

    // El folio definitivo o, para una venta hecha sin conexión, el número provisional impreso en su comprobante
    const folio = invoiceNumber.trim();
    const sale = await this.saleRepo.findOne({
      // Una venta borrada no se busca (así sirve el índice del folio, que solo cubre las no borradas)
      where: [
        { tenantId, invoiceNumber: folio, deletedAt: IsNull() },
        { tenantId, offlineReference: folio.toUpperCase(), deletedAt: IsNull() },
      ],
      // Lo relacionado sí, aunque se haya borrado: un producto o un usuario siguen apareciendo en sus ventas
      withDeleted: true,
      relations: {
        items: {
          variant: {
            product: true,
            attributeValues: {
              attribute: true,
            },
          },
        },
        customer: true,
        branch: true,
        user: true,
        payments: true,
      },
    });

    if (!sale) {
      throw new AppException(ErrorCode.SaleNotFound, `No se encontró la venta con folio "${invoiceNumber}"`, HttpStatus.NOT_FOUND, { invoiceNumber });
    }

    await assertUserCanAccessBranch(this.saleRepo.manager, this.redisService, {
      userId: query.userId,
      isOwner: query.isOwner,
      branchId: sale.branchId,
      actionDescription: 'consultar esta venta',
    });

    // Load all refunds for this sale to know already-refunded quantities per variant
    const existingRefunds = await this.refundRepo.find({
      where: { saleId: sale.id },
      withDeleted: true,
      relations: { items: { variant: { product: true } }, user: true },
      order: { createdAt: 'ASC' },
    });

    const [exchanges, historyOf] = await Promise.all([
      findSaleExchanges(this.saleRepo.manager, tenantId, sale.id),
      loadSaleHistories(this.saleRepo.manager, tenantId, [sale.id]),
    ]);
    const exchangedOfLine = exchangedPerLine(
      sale.items.map((item) => ({ variantId: item.variantId, refundedQuantity: Number(item.refundedQuantity || 0) })),
      exchanges.filter((exchange) => exchange.originalSale.id === sale.id).flatMap((exchange) => exchange.returned),
    );

    // Map to a clean response the frontend can consume
    return {
      id: sale.id,
      invoiceNumber: sale.invoiceNumber,
      offlineReference: sale.offlineReference,
      total: Number(sale.total),
      subtotal: Number(sale.subtotal),
      discountAmount: Number(sale.discountAmount),
      status: sale.status,
      /** Cambios en los que aparece: el que creó esta venta y los que devolvieron prendas de ella. */
      exchanges,
      /** Qué pasó con sus prendas (cambiadas y devueltas) y si esta venta nació de un cambio. */
      ...historyOf(sale.id),
      branchId: sale.branchId,
      cashSessionId: sale.cashSessionId,
      createdAt: sale.createdAt,
      isFullyRefunded: sale.status === SaleStatus.REFUNDED,
      branch: sale.branch
        ? { id: sale.branch.id, name: sale.branch.name, address: sale.branch.address }
        : null,
      user: sale.user ? { id: sale.user.id, name: sale.user.name } : null,
      payments: sale.payments.map((payment) => ({
        id: payment.id,
        ...readPaymentSnapshot(payment),
        referenceNumber: payment.referenceNumber,
        amount: Number(payment.amount),
      })),
      refunds: existingRefunds.map((refund) => ({
        id: refund.id,
        createdAt: refund.createdAt,
        reason: refund.reason,
        totalRefunded: Number(refund.totalRefunded),
        ...readPaymentSnapshot(refund),
        user: refund.user ? { id: refund.user.id, name: refund.user.name } : null,
        items: refund.items.map((item) => ({
          id: item.id,
          variantId: item.variantId,
          sku: item.variant?.sku ?? '',
          productName: item.variant?.product?.name ?? 'Producto',
          quantity: Number(item.quantity),
          priceRefunded: Number(item.priceRefunded),
        })),
      })),
      customer: sale.customer
        ? { id: sale.customer.id, name: sale.customer.name }
        : null,
      items: sale.items.map((item, index) => {
        const attrs = (item.variant?.attributeValues ?? [])
          .map((av) => `${av.attribute?.name ?? ''}: ${av.value}`)
          .join(' / ');

        const originalQty = Number(item.quantity || 0);
        const refundedQty = Number(item.refundedQuantity || 0);
        const refundableQty = Math.max(0, originalQty - refundedQty);
        const unitPrice = Number(item.price || 0);
        const fallbackSubtotal = unitPrice * originalQty;
        const lineDiscount = Number(item.discountAmount || 0);
        const globalDiscount = Number(item.globalDiscountAmount || 0);
        const fallbackTotal = Math.max(0, fallbackSubtotal - lineDiscount - globalDiscount);

        return {
          saleItemId: item.id,
          variantId: item.variantId,
          productName: item.variant?.product?.name ?? 'Producto',
          sku: item.variant?.sku ?? '',
          attributes: attrs,
          quantity: originalQty,
          refundedQty,
          /** De las que volvieron, las que fueron en un cambio. */
          exchangedQty: exchangedOfLine[index],
          refundableQty,
          price: unitPrice,
          cost: Number(item.cost || 0),
          discountAmount: lineDiscount,
          globalDiscountAmount: globalDiscount,
          subtotal: Number(item.subtotal ?? fallbackSubtotal),
          lineTotal: Number(item.total ?? fallbackTotal),
        };
      }),
    };
  }
}

