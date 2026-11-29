import { cashDifference, expectedCashBalance, summarizeCashSession } from './cash-closing';
import { PaymentMethod } from '../entities/sale-payment.entity';
import { PaymentMethodType } from '../enums/payment-method-type.enum';

/** Un cobro o devolución como lo guardó una versión anterior: solo código e importe. */
const legacy = (paymentMethod: string | null, amount: number | string) => ({ paymentMethod, paymentMethodName: null, paymentMethodType: null, amount });

describe('expectedCashBalance', () => {
  it('suma apertura y ventas, y resta gastos y devoluciones', () => {
    expect(expectedCashBalance({ openingBalance: 50, cashSales: 100, expenses: 10, refunds: 5 })).toBe(135);
  });

  it('es exacto con céntimos', () => {
    expect(expectedCashBalance({ openingBalance: 0.1, cashSales: 0.2, expenses: 0, refunds: 0 })).toBe(0.3);
  });

  it('puede ser negativo si salió más efectivo del que entró', () => {
    expect(expectedCashBalance({ openingBalance: 0, cashSales: 0, expenses: 10, refunds: 0 })).toBe(-10);
  });
});

describe('cashDifference', () => {
  it.each([
    [130, 135, -5],
    [140, 135, 5],
    [135, 135, 0],
    [100.1, 100.3, -0.2],
  ])('cierre %p con esperado %p = %p', (closing, expected, difference) => {
    expect(cashDifference(closing, expected)).toBe(difference);
  });
});

describe('summarizeCashSession', () => {
  const summarize = (input: Parameters<typeof summarizeCashSession>[0]) => summarizeCashSession(input);

  it('separa efectivo y tarjeta, resta devoluciones y suma gastos', () => {
    const totals = summarize({
      sales: [
        { total: '30.10', payments: [legacy(PaymentMethod.EFECTIVO, '10.10'), legacy(PaymentMethod.TARJETA, '20')] },
        { total: 5, payments: [legacy(PaymentMethod.EFECTIVO, 5)] },
      ],
      expenseAmounts: ['2.50', 1],
      refunds: [legacy(null, '4')],
    });

    expect(totals).toEqual({
      grossSales: 35.1,
      netSales: 31.1,
      cashSales: 15.1,
      cardSales: 20,
      totalExpenses: 3.5,
      totalRefunds: 4,
      cashRefunds: 4,
      methods: [
        { code: 'EFECTIVO', name: 'Efectivo', type: 'CASH', sales: 15.1, refunds: 4 },
        { code: 'TARJETA', name: 'Tarjeta', type: 'CARD', sales: 20, refunds: 0 },
      ],
    });
  });

  it('solo el efectivo entra y sale de la caja; cada método lleva su total', () => {
    const transfer = (amount: number) => ({ paymentMethod: 'BANCO', paymentMethodName: 'Banco', paymentMethodType: PaymentMethodType.TRANSFER, amount });
    const totals = summarize({
      sales: [{ total: 50, payments: [legacy(PaymentMethod.EFECTIVO, 20), transfer(30)] }],
      expenseAmounts: [],
      refunds: [transfer(10), legacy(PaymentMethod.EFECTIVO, 5)],
    });

    expect(totals).toMatchObject({ cashSales: 20, cardSales: 0, totalRefunds: 15, cashRefunds: 5, netSales: 35 });
    expect(totals.methods).toEqual([
      { code: 'EFECTIVO', name: 'Efectivo', type: 'CASH', sales: 20, refunds: 5 },
      { code: 'BANCO', name: 'Banco', type: 'TRANSFER', sales: 30, refunds: 10 },
    ]);
  });

  it('suma importes decimales sin error de coma flotante', () => {
    const totals = summarize({
      sales: [{ total: 0.3, payments: [legacy(PaymentMethod.EFECTIVO, 0.1), legacy(PaymentMethod.EFECTIVO, 0.2)] }],
      expenseAmounts: [],
      refunds: [],
    });

    expect(totals.cashSales).toBe(0.3);
  });

  it('una venta sin pagos registrados cuenta como efectivo', () => {
    expect(summarize({ sales: [{ total: 12, payments: [] }], expenseAmounts: [], refunds: [] }).cashSales).toBe(12);
  });

  it('las ventas netas son negativas si en la sesión se devuelve más de lo vendido: las cifras suman', () => {
    const totals = summarize({ sales: [{ total: 10, payments: [] }], expenseAmounts: [], refunds: [legacy(null, 25)] });

    expect(totals.netSales).toBe(-15);
    expect(totals.totalRefunds).toBe(25);
  });
});
