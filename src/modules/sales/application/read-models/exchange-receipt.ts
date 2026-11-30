import { Exchange } from '../../domain/entities/exchange.entity';
import { RefundItem } from '../../domain/entities/refund-item.entity';
import { SaleItem } from '../../domain/entities/sale-item.entity';
import { CONSUMER_FINAL_NAME } from '../../../customers/domain/consumer-final';
import { Money } from '../../../../common/domain/money';

export interface ExchangeReceiptItem {
  sku: string;
  productName: string;
  quantity: number;
}

/** Lo que muestra el comprobante de un cambio. */
export interface ExchangeReceipt {
  id: string;
  createdAt: Date;
  branchName: string;
  branchAddress: string;
  userName: string;
  customerName: string;
  /** La devolución de este cambio: así quien la lista sabe que no es una devolución suelta. */
  refundId: string;
  originalSale: { id: string; invoiceNumber: string | null };
  newSale: { id: string; invoiceNumber: string | null };
  returned: Array<ExchangeReceiptItem & { variantId: string; amount: number }>;
  returnedTotal: number;
  taken: Array<ExchangeReceiptItem & { price: number; discountAmount: number; total: number }>;
  newTotal: number;
  /** Positiva: el cliente pagó. Negativa: se le devolvió. */
  difference: number;
}

const describeItem = (item: RefundItem | SaleItem): ExchangeReceiptItem => ({
  sku: item.variant?.sku ?? '',
  productName: item.variant?.product?.name ?? 'Producto',
  quantity: Number(item.quantity),
});

export function toExchangeReceipt(exchange: Exchange): ExchangeReceipt {
  const { refund, newSale } = exchange;
  const returnedTotal = Money.of(refund.totalRefunded);
  const newTotal = Money.of(newSale.total);

  return {
    id: exchange.id,
    createdAt: exchange.createdAt,
    branchName: exchange.branch?.name ?? '',
    branchAddress: exchange.branch?.address ?? '',
    userName: exchange.user?.name ?? 'Sin especificar',
    customerName: newSale.customer?.name || CONSUMER_FINAL_NAME,
    refundId: refund.id,
    originalSale: { id: exchange.originalSale.id, invoiceNumber: exchange.originalSale.invoiceNumber },
    newSale: { id: newSale.id, invoiceNumber: newSale.invoiceNumber },
    returned: refund.items.map((item) => ({ ...describeItem(item), variantId: item.variantId, amount: Number(item.amountRefunded ?? 0) })),
    returnedTotal: returnedTotal.toNumber(),
    taken: newSale.items.map((item) => ({ ...describeItem(item), price: Number(item.price), discountAmount: Number(item.discountAmount), total: Number(item.total) })),
    newTotal: newTotal.toNumber(),
    difference: newTotal.minus(returnedTotal).toNumber(),
  };
}
