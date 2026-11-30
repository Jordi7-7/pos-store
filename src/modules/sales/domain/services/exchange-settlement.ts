import { Money } from '../../../../common/domain/money';

export interface ExchangeSettlement {
  /** Lo que lo devuelto paga de lo nuevo: no entra ni sale dinero, así que no es venta ni devolución. */
  covered: Money;
  /** Lo que el cliente pagó encima. */
  charged: Money;
  /** Lo que se le devolvió. */
  returned: Money;
}

/**
 * Cómo se cuenta un cambio de prenda: solo por su diferencia. Un cambio se guarda como una devolución y una venta;
 * contarlas enteras inflaría las ventas y las devoluciones de la tienda.
 */
export function settleExchange(refunded: Money, sold: Money): ExchangeSettlement {
  const covered = refunded.lessThan(sold) ? refunded : sold;
  return { covered, charged: sold.minus(covered), returned: refunded.minus(covered) };
}
