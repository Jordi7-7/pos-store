import { Money } from '../../../../../common/domain/money';
import { CashSession } from '../../../domain/entities/cash-session.entity';
import { Expense } from '../../../domain/entities/expense.entity';
import { Refund } from '../../../domain/entities/refund.entity';
import { PaymentMethod } from '../../../domain/entities/sale-payment.entity';
import { CONSUMER_FINAL_NAME } from '../../../../customers/domain/consumer-final';
import { readPaymentSnapshot } from '../../../domain/services/payment-method-rules';
import { SessionExchangeRecord, SessionSaleRecord } from './cash-session-details.loaders';
import { settleExchange } from '../../../domain/services/exchange-settlement';

const DEFAULT_CUSTOMER_NAME = CONSUMER_FINAL_NAME;
const UNSPECIFIED_USER = 'Sin especificar';

type Numeric = number | string | null | undefined;

function amount(value: Numeric): number {
  return Money.of(value ?? 0).toNumber();
}

function nullableAmount(value: Numeric): number | null {
  return value === null || value === undefined ? null : amount(value);
}

export function toSaleDetail(sale: SessionSaleRecord) {
  return {
    id: sale.id,
    invoiceNumber: sale.invoiceNumber,
    subtotal: amount(sale.subtotal),
    total: amount(sale.total),
    discountAmount: amount(sale.discountAmount),
    itemsDiscountAmount: amount(sale.itemsDiscountAmount),
    globalDiscountAmount: amount(sale.globalDiscountAmount),
    discountType: sale.discountType,
    discountRate: sale.discountRate,
    status: sale.status,
    createdAt: sale.createdAt,
    customerName: sale.customer?.name || DEFAULT_CUSTOMER_NAME,
    userName: sale.user?.name || UNSPECIFIED_USER,
    totalItems: sale.items.reduce((total, item) => total + item.quantity, 0),
    paymentMethod: sale.payments[0]?.paymentMethod || PaymentMethod.EFECTIVO,
    payments: sale.payments.map((payment) => ({ ...payment, ...readPaymentSnapshot(payment) })),
    items: sale.items,
    user: sale.user ?? undefined,
    customer: sale.customer ?? undefined,
  };
}

export function toExpenseDetail(expense: Expense) {
  return {
    id: expense.id,
    description: expense.description,
    amount: amount(expense.amount),
    category: expense.category,
    createdAt: expense.createdAt,
    userName: expense.user?.name || UNSPECIFIED_USER,
  };
}

export function toRefundDetail(refund: Refund) {
  return {
    id: refund.id,
    reason: refund.reason,
    totalRefunded: amount(refund.totalRefunded),
    ...readPaymentSnapshot(refund),
    createdAt: refund.createdAt,
    userName: refund.user?.name || UNSPECIFIED_USER,
    sale: refund.sale ? { id: refund.sale.id, invoiceNumber: refund.sale.invoiceNumber } : undefined,
    items: refund.items,
  };
}

export function toSessionHeader(session: CashSession) {
  return {
    id: session.id,
    status: session.status,
    openedAt: session.openedAt,
    closedAt: session.closedAt,
    branch: {
      id: session.branch.id,
      name: session.branch.name,
      address: session.branch.address || '',
    },
    // Las sesiones antiguas pueden no tener caja ni usuario asociados
    cashRegister: {
      id: session.cashRegister?.id ?? null,
      name: session.cashRegister?.name ?? 'Sin caja asignada',
      code: session.cashRegister?.code ?? null,
    },
    user: { id: session.user?.id ?? null, name: session.user?.name ?? UNSPECIFIED_USER },
  };
}

export function toExchangeDetail(exchange: SessionExchangeRecord) {
  const { charged, returned } = settleExchange(Money.of(exchange.refunded), Money.of(exchange.sold));
  return {
    id: exchange.id,
    createdAt: exchange.createdAt,
    userName: exchange.userName || UNSPECIFIED_USER,
    originalInvoiceNumber: exchange.originalInvoiceNumber,
    newInvoiceNumber: exchange.newInvoiceNumber,
    newSaleId: exchange.newSaleId,
    refundId: exchange.refundId,
    returnedTotal: amount(exchange.refunded),
    newTotal: amount(exchange.sold),
    /** Lo que el cliente pagó encima o se le devolvió: lo único que cuenta en las cifras del turno. */
    charged: charged.toNumber(),
    returned: returned.toNumber(),
  };
}

export { amount as toAmount, nullableAmount as toNullableAmount };
