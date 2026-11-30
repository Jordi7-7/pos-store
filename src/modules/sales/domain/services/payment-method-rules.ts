import { DomainError } from '../../../../common/domain/domain.error';
import { ErrorCode } from '../../../../common/errors/error-codes';
import { PaymentMethod } from '../entities/sale-payment.entity';
import { PaymentMethodType } from '../enums/payment-method-type.enum';

/** Los métodos con los que empieza toda tienda. */
export const DEFAULT_PAYMENT_METHODS: ReadonlyArray<{ code: string; name: string; type: PaymentMethodType; sortOrder: number }> = [
  { code: PaymentMethod.EFECTIVO, name: 'Efectivo', type: PaymentMethodType.CASH, sortOrder: 1 },
  { code: PaymentMethod.TARJETA, name: 'Tarjeta', type: PaymentMethodType.CARD, sortOrder: 2 },
];

/** Los tipos que una tienda puede crear: efectivo solo hay uno, el de partida. */
export const CREATABLE_PAYMENT_METHOD_TYPES = [PaymentMethodType.CARD, PaymentMethodType.TRANSFER, PaymentMethodType.OTHER] as const;

export const MAX_PAYMENT_METHOD_NAME = 40;

const TYPE_ORDER: readonly PaymentMethodType[] = [PaymentMethodType.CASH, PaymentMethodType.CARD, PaymentMethodType.TRANSFER, PaymentMethodType.OTHER];

/** Orden de los totales por método: efectivo, tarjeta, transferencia y otros; dentro de cada tipo, por nombre. */
export const comparePaymentTotals = (a: { type: PaymentMethodType; name: string }, b: { type: PaymentMethodType; name: string }): number =>
  TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || a.name.localeCompare(b.name, 'es');

/** Lo que se copia de un método a cada pago y devolución. */
export interface PaymentMethodSnapshot {
  paymentMethod: string;
  paymentMethodName: string;
  paymentMethodType: PaymentMethodType;
}

export interface PaymentMethodRules {
  code: string;
  name: string;
  type: PaymentMethodType;
  requiresReference: boolean;
  isActive: boolean;
}

/**
 * Los únicos que conoce la aplicación instalada: se aceptan aunque la tienda los desactive, para que una versión
 * anterior no se quede sin poder cobrar.
 */
export const isDefaultPaymentCode = (code: string): boolean => DEFAULT_PAYMENT_METHODS.some((method) => method.code === code);

/** Completa un pago o devolución guardado sin nombre ni tipo (versión anterior). Sin método, fue efectivo. */
export function readPaymentSnapshot(stored: { paymentMethod: string | null; paymentMethodName: string | null; paymentMethodType: PaymentMethodType | null }): PaymentMethodSnapshot {
  const code = stored.paymentMethod ?? PaymentMethod.EFECTIVO;
  const known = DEFAULT_PAYMENT_METHODS.find((method) => method.code === code);
  return {
    paymentMethod: code,
    paymentMethodName: stored.paymentMethodName ?? known?.name ?? code,
    paymentMethodType: stored.paymentMethodType ?? known?.type ?? PaymentMethodType.OTHER,
  };
}

export const snapshotOf = (method: PaymentMethodRules): PaymentMethodSnapshot => ({
  paymentMethod: method.code,
  paymentMethodName: method.name,
  paymentMethodType: method.type,
});

/** Código estable a partir del nombre («De Una» → `DE_UNA`), sin repetir los ya usados en la tienda. */
export function paymentMethodCode(name: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 30) || 'METODO';
  let code = base;
  for (let suffix = 2; taken.has(code); suffix++) code = `${base}_${suffix}`;
  return code;
}

function findMethod<T extends PaymentMethodRules>(methods: ReadonlyMap<string, T>, code: string): T {
  const method = methods.get(code);
  if (!method) throw new DomainError(ErrorCode.PaymentMethodNotFound, `El método de pago "${code}" no existe en esta tienda.`, { paymentMethod: code });
  return method;
}

const inactive = (method: PaymentMethodRules): DomainError =>
  new DomainError(ErrorCode.PaymentMethodInactive, `El método de pago "${method.name}" está desactivado.`, { paymentMethod: method.code });

/**
 * Valida un cobro contra los métodos de la tienda. Una venta hecha sin conexión ya ocurrió: solo se exige que el
 * método exista.
 */
export function resolveSalePayment<T extends { paymentMethod: string; referenceNumber?: string }>(
  payment: T,
  methods: ReadonlyMap<string, PaymentMethodRules>,
  options: { offline: boolean; referenceOptional?: boolean },
): PaymentMethodSnapshot & { referenceNumber: string | null } {
  const method = findMethod(methods, payment.paymentMethod);
  const referenceNumber = payment.referenceNumber?.trim() || null;
  if (!options.offline) {
    if (!method.isActive && !isDefaultPaymentCode(method.code)) throw inactive(method);
    if (method.requiresReference && !referenceNumber && !options.referenceOptional) {
      throw new DomainError(ErrorCode.PaymentReferenceRequired, `Escribe el número de referencia del pago con "${method.name}".`, { paymentMethod: method.code });
    }
  }
  return { ...snapshotOf(method), referenceNumber };
}

/**
 * Con qué método se devuelve el dinero. Sin indicarlo es efectivo (lo que hacían las aplicaciones anteriores). Un método
 * desactivado solo sirve para devolver ventas que se cobraron con él.
 */
export function resolveRefundMethod(
  code: string | undefined,
  methods: ReadonlyMap<string, PaymentMethodRules>,
  codesUsedInSale: ReadonlySet<string>,
): PaymentMethodSnapshot {
  const method = findMethod(methods, code ?? PaymentMethod.EFECTIVO);
  if (!method.isActive && !isDefaultPaymentCode(method.code) && !codesUsedInSale.has(method.code)) throw inactive(method);
  return snapshotOf(method);
}

/** El efectivo es el que mueve la caja: no se desactiva ni pide referencia. */
export function assertPaymentMethodChange(method: PaymentMethodRules, change: { isActive?: boolean; requiresReference?: boolean }): void {
  if (method.type === PaymentMethodType.CASH && (change.isActive === false || change.requiresReference === true)) {
    throw new DomainError(ErrorCode.PaymentMethodLocked, 'El efectivo no se puede desactivar ni exigir referencia.', { paymentMethod: method.code });
  }
}
