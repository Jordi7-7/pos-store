import { PaymentMethodType } from '../enums/payment-method-type.enum';
import { assertPaymentMethodChange, paymentMethodCode, PaymentMethodRules, readPaymentSnapshot, resolveRefundMethod, resolveSalePayment } from './payment-method-rules';

const method = (code: string, type: PaymentMethodType, extra: Partial<PaymentMethodRules> = {}): [string, PaymentMethodRules] => [
  code,
  { code, name: code, type, requiresReference: false, isActive: true, ...extra },
];
const methods = new Map([
  method('EFECTIVO', PaymentMethodType.CASH),
  method('TARJETA', PaymentMethodType.CARD, { isActive: false }),
  method('BANCO', PaymentMethodType.TRANSFER, { requiresReference: true }),
  method('VALE', PaymentMethodType.OTHER, { isActive: false }),
]);

describe('código de un método de pago', () => {
  it('sale del nombre sin acentos ni símbolos y no repite uno usado', () => {
    expect(paymentMethodCode('Depósito  (banco)', new Set())).toBe('DEPOSITO_BANCO');
    expect(paymentMethodCode('De-Una', new Set(['DE_UNA', 'DE_UNA_2']))).toBe('DE_UNA_3');
    expect(paymentMethodCode('€€€', new Set())).toBe('METODO');
    expect(paymentMethodCode('x'.repeat(60), new Set())).toHaveLength(30);
  });
});

describe('cobrar con un método', () => {
  const pay = (paymentMethod: string, referenceNumber?: string, offline = false) => resolveSalePayment({ paymentMethod, referenceNumber }, methods, { offline });

  it('copia nombre y tipo, y recorta la referencia', () => {
    expect(pay('BANCO', ' 123 ')).toEqual({ paymentMethod: 'BANCO', paymentMethodName: 'BANCO', paymentMethodType: 'TRANSFER', referenceNumber: '123' });
    expect(pay('EFECTIVO', '  ')).toMatchObject({ referenceNumber: null });
  });

  it.each([
    ['NADA', 'PAYMENT_METHOD_NOT_FOUND'],
    ['VALE', 'PAYMENT_METHOD_INACTIVE'],
    ['BANCO', 'PAYMENT_REFERENCE_REQUIRED'],
  ])('rechaza %s con %s', (code, error) => {
    expect(() => pay(code)).toThrow(expect.objectContaining({ code: error }) as Error);
  });

  it('acepta efectivo y tarjeta aunque estén desactivados', () => {
    expect(pay('TARJETA')).toMatchObject({ paymentMethodType: 'CARD' });
  });

  it('sin conexión solo exige que el método exista', () => {
    expect(pay('VALE', undefined, true)).toMatchObject({ paymentMethod: 'VALE' });
    expect(pay('BANCO', undefined, true)).toMatchObject({ referenceNumber: null });
    expect(() => pay('NADA', undefined, true)).toThrow(expect.objectContaining({ code: 'PAYMENT_METHOD_NOT_FOUND' }) as Error);
  });
});

describe('devolver con un método', () => {
  it('sin indicarlo es efectivo', () => {
    expect(resolveRefundMethod(undefined, methods, new Set())).toMatchObject({ paymentMethod: 'EFECTIVO', paymentMethodType: 'CASH' });
  });

  it('un método desactivado solo devuelve ventas cobradas con él', () => {
    expect(() => resolveRefundMethod('VALE', methods, new Set(['EFECTIVO']))).toThrow(expect.objectContaining({ code: 'PAYMENT_METHOD_INACTIVE' }) as Error);
    expect(resolveRefundMethod('VALE', methods, new Set(['VALE']))).toMatchObject({ paymentMethod: 'VALE' });
  });
});

describe('cambiar un método', () => {
  const cash = methods.get('EFECTIVO') as PaymentMethodRules;

  it('el efectivo no se desactiva ni pide referencia', () => {
    for (const change of [{ isActive: false }, { requiresReference: true }]) {
      expect(() => assertPaymentMethodChange(cash, change)).toThrow(expect.objectContaining({ code: 'PAYMENT_METHOD_LOCKED' }) as Error);
    }
    expect(() => assertPaymentMethodChange(cash, { isActive: true, requiresReference: false })).not.toThrow();
  });
});

describe('leer pagos de una versión anterior', () => {
  it('completa nombre y tipo según el código, y sin método es efectivo', () => {
    const empty = { paymentMethodName: null, paymentMethodType: null };

    expect(readPaymentSnapshot({ paymentMethod: 'TARJETA', ...empty })).toEqual({ paymentMethod: 'TARJETA', paymentMethodName: 'Tarjeta', paymentMethodType: 'CARD' });
    expect(readPaymentSnapshot({ paymentMethod: null, ...empty })).toMatchObject({ paymentMethod: 'EFECTIVO', paymentMethodType: 'CASH' });
    expect(readPaymentSnapshot({ paymentMethod: 'VIEJO', ...empty })).toMatchObject({ paymentMethodName: 'VIEJO', paymentMethodType: 'OTHER' });
  });
});
