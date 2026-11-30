import { subtractQuantities } from '../../../../common/domain/quantity';

/** Qué pasó con las prendas de una venta. */
export interface SaleUnits {
  sold: number;
  /** Volvieron en un cambio de prenda. */
  exchanged: number;
  /** Se devolvieron sin cambio. */
  returned: number;
}

/** `refunded` es todo lo que volvió de la venta, también lo cambiado (es como se guarda en sus líneas). */
export function saleUnits({ sold, refunded, exchanged }: { sold: number; refunded: number; exchanged: number }): SaleUnits {
  return { sold, exchanged, returned: subtractQuantities(refunded, exchanged) };
}

/**
 * Cuántas unidades de cada línea volvieron en cambios. Los cambios se guardan por variante: si una variante está en
 * varias líneas, se cuentan en orden, sin pasar de lo que volvió de cada una.
 */
export function exchangedPerLine(
  lines: ReadonlyArray<{ variantId: string; refundedQuantity: number }>,
  exchangedByVariant: ReadonlyArray<{ variantId: string; quantity: number }>,
): number[] {
  const pending = new Map<string, number>();
  for (const { variantId, quantity } of exchangedByVariant) pending.set(variantId, (pending.get(variantId) ?? 0) + quantity);

  return lines.map(({ variantId, refundedQuantity }) => {
    const available = pending.get(variantId) ?? 0;
    const quantity = Math.min(refundedQuantity, available);
    pending.set(variantId, subtractQuantities(available, quantity));
    return quantity;
  });
}
