import { Money } from '../../../../common/domain/money';
import { PaymentMethod } from '../entities/sale-payment.entity';
import { PaymentMethodType } from '../enums/payment-method-type.enum';
import { comparePaymentTotals, readPaymentSnapshot } from './payment-method-rules';
import { settleExchange } from './exchange-settlement';

export interface CashDrawerMovements {
  openingBalance: number;
  cashSales: number;
  expenses: number;
  /** Solo lo devuelto en efectivo. */
  refunds: number;
}

/** Efectivo que debería haber en caja: apertura + ventas en efectivo - gastos - devoluciones en efectivo. */
export function expectedCashBalance(movements: CashDrawerMovements): number {
  return Money.of(movements.openingBalance)
    .plus(Money.of(movements.cashSales))
    .minus(Money.of(movements.expenses))
    .minus(Money.of(movements.refunds))
    .toNumber();
}

/** Diferencia del arqueo: positiva si sobra efectivo, negativa si falta. */
export function cashDifference(closingBalance: number, expectedBalance: number): number {
  return Money.of(closingBalance).minus(Money.of(expectedBalance)).toNumber();
}

/** Un cobro o una devolución tal como se guardó; los datos de una versión anterior no traen nombre ni tipo. */
export interface SessionMoneyMovement {
  paymentMethod: string | null;
  paymentMethodName: string | null;
  paymentMethodType: PaymentMethodType | null;
  amount: number | string | null;
}

export interface SessionSale {
  total: number | string | null;
  payments: readonly SessionMoneyMovement[];
}

/** Un cambio de prenda del turno: lo que se devolvió, lo que se vendió y el método con el que se movieron las dos cosas. */
export interface SessionExchange extends Omit<SessionMoneyMovement, 'amount'> {
  refunded: number | string;
  sold: number | string;
}

export interface PaymentMethodTotals {
  code: string;
  name: string;
  type: PaymentMethodType;
  sales: number;
  refunds: number;
}

export interface CashSessionTotals {
  /** Lo vendido, contando de cada cambio solo lo que el cliente pagó encima. */
  grossSales: number;
  netSales: number;
  /** Cobrado en efectivo: lo único que entra a la caja. */
  cashSales: number;
  cardSales: number;
  totalExpenses: number;
  /** Todo el dinero devuelto: por devoluciones y, en los cambios, lo que sobró al cliente. */
  totalRefunds: number;
  /** Lo devuelto en efectivo: lo único que sale de la caja. */
  cashRefunds: number;
  methods: PaymentMethodTotals[];
  /** De los cambios del turno: cuántos fueron, lo cobrado encima y lo devuelto. */
  exchanges: { count: number; charged: number; returned: number };
}

/**
 * Totales de una sesión de caja. Una venta sin pagos registrados (datos antiguos) se considera
 * cobrada en efectivo por su total. Las ventas netas son negativas si se devuelve más de lo vendido
 * en la sesión (p. ej. ventas de turnos anteriores): lo cobrado menos lo devuelto siempre las da.
 */
export function summarizeCashSession(input: {
  sales: readonly SessionSale[];
  expenseAmounts: ReadonlyArray<number | string | null>;
  refunds: readonly SessionMoneyMovement[];
  /** Sus ventas y devoluciones vienen también en `sales` y `refunds`. */
  exchanges?: readonly SessionExchange[];
}): CashSessionTotals {
  const methods = new Map<string, { name: string; type: PaymentMethodType; sales: Money; refunds: Money }>();
  const add = (movement: SessionMoneyMovement, field: 'sales' | 'refunds') => {
    const method = readPaymentSnapshot(movement);
    const totals = methods.get(method.paymentMethod) ?? { name: method.paymentMethodName, type: method.paymentMethodType, sales: Money.ZERO, refunds: Money.ZERO };
    totals[field] = totals[field].plus(Money.of(movement.amount ?? 0));
    methods.set(method.paymentMethod, totals);
  };

  let gross = Money.ZERO;
  for (const sale of input.sales) {
    const total = Money.of(sale.total ?? 0);
    gross = gross.plus(total);
    const payments = sale.payments.length > 0 ? sale.payments : [{ paymentMethod: PaymentMethod.EFECTIVO, paymentMethodName: null, paymentMethodType: null, amount: sale.total }];
    for (const payment of payments) add(payment, 'sales');
  }
  for (const refund of input.refunds) add(refund, 'refunds');

  // Lo que lo devuelto paga de lo nuevo no se movió: se quita de las ventas y de las devoluciones de su método
  const settlements = (input.exchanges ?? []).map((exchange) => ({ exchange, ...settleExchange(Money.of(exchange.refunded), Money.of(exchange.sold)) }));
  for (const { exchange, covered } of settlements) {
    const offset = { ...exchange, amount: Money.ZERO.minus(covered).toNumber() };
    add(offset, 'sales');
    add(offset, 'refunds');
  }
  const covered = Money.sum(settlements.map((settlement) => settlement.covered));

  const sum = (field: 'sales' | 'refunds', type: PaymentMethodType): number =>
    Money.sum([...methods.values()].filter((method) => method.type === type).map((method) => method[field])).toNumber();
  const expenses = Money.sum(input.expenseAmounts.map((amount) => Money.of(amount ?? 0)));
  const refunds = Money.sum(input.refunds.map((refund) => Money.of(refund.amount ?? 0))).minus(covered);
  gross = gross.minus(covered);

  return {
    grossSales: gross.toNumber(),
    netSales: gross.minus(refunds).toNumber(),
    cashSales: sum('sales', PaymentMethodType.CASH),
    cardSales: sum('sales', PaymentMethodType.CARD),
    totalExpenses: expenses.toNumber(),
    totalRefunds: refunds.toNumber(),
    cashRefunds: sum('refunds', PaymentMethodType.CASH),
    methods: [...methods.entries()]
      .map(([code, method]) => ({ code, name: method.name, type: method.type, sales: method.sales.toNumber(), refunds: method.refunds.toNumber() }))
      .sort(comparePaymentTotals),
    exchanges: {
      count: settlements.length,
      charged: Money.sum(settlements.map((settlement) => settlement.charged)).toNumber(),
      returned: Money.sum(settlements.map((settlement) => settlement.returned)).toNumber(),
    },
  };
}
