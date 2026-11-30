import { Money } from '../../../../common/domain/money';
import { addQuantities, subtractQuantities } from '../../../../common/domain/quantity';

/** Unidades que el cliente devuelve y lo que pagó por ellas. */
export interface ReturnedUnits {
  productId: string;
  quantity: number;
  amount: number;
}

/** Una prenda que el cliente quiere llevarse, con el precio y descuento que puso el cajero. */
export interface RequestedLine {
  productId: string;
  variantId: string;
  quantity: number;
  price: number;
  /** Descuento total de la línea. */
  discountAmount?: number;
  discountType?: string;
  discountRate?: number;
}

/** Una línea de la venta nueva del cambio. */
export interface ExchangeLine {
  variantId: string;
  quantity: number;
  price: number;
  discountAmount: number;
  discountType?: string;
  discountRate?: number;
  /** Es el mismo producto que uno devuelto: cuesta lo que se pagó por él. */
  keepsPaidPrice: boolean;
}

interface Credit {
  source: ReturnedUnits;
  used: number;
}

/**
 * Precio de lo que se lleva el cliente. Cambiar la talla o el color del mismo producto no cuesta nada: cada unidad
 * devuelta paga una unidad nueva de ese producto, por lo que se pagó. El resto va al precio que puso el cajero.
 * Una línea cubierta solo en parte sale como dos líneas.
 */
export function priceExchangeLines(returned: readonly ReturnedUnits[], requested: readonly RequestedLine[]): ExchangeLine[] {
  const credits: Credit[] = returned.map((source) => ({ source, used: 0 }));

  return requested.flatMap((line) => {
    const lines: ExchangeLine[] = [];
    let pending = line.quantity;

    for (const credit of credits) {
      const available = subtractQuantities(credit.source.quantity, credit.used);
      if (credit.source.productId !== line.productId || available <= 0 || pending <= 0) continue;

      const quantity = Math.min(pending, available);
      lines.push(atPaidPrice(line.variantId, quantity, takeFrom(credit, quantity)));
      pending = subtractQuantities(pending, quantity);
    }

    if (pending > 0) lines.push(atRequestedPrice(line, pending));
    return lines;
  });
}

/** Consume unidades del crédito y devuelve su valor. Se calcula sobre lo acumulado, como las devoluciones. */
function takeFrom(credit: Credit, quantity: number): Money {
  const { quantity: total, amount } = credit.source;
  const paid = Money.of(amount);
  const usedAfter = addQuantities(credit.used, quantity);
  const value = paid.fraction(usedAfter, total).minus(paid.fraction(credit.used, total));
  credit.used = usedAfter;
  return value;
}

/** Una línea que suma exactamente `value`: precio unitario hacia arriba y el sobrante como descuento. */
function atPaidPrice(variantId: string, quantity: number, value: Money): ExchangeLine {
  const cent = Money.of(0.01);
  let unitPrice = value.fraction(1, quantity);
  while (Money.ofLine(unitPrice.toNumber(), quantity).lessThan(value)) unitPrice = unitPrice.plus(cent);

  return {
    variantId,
    quantity,
    price: unitPrice.toNumber(),
    discountAmount: Money.ofLine(unitPrice.toNumber(), quantity).minus(value).toNumber(),
    keepsPaidPrice: true,
  };
}

function atRequestedPrice(line: RequestedLine, quantity: number): ExchangeLine {
  const discount = Money.of(line.discountAmount ?? 0).fraction(quantity, line.quantity);
  return {
    variantId: line.variantId,
    quantity,
    price: line.price,
    discountAmount: discount.toNumber(),
    ...(line.discountType === undefined ? {} : { discountType: line.discountType }),
    ...(line.discountRate === undefined ? {} : { discountRate: line.discountRate }),
    keepsPaidPrice: false,
  };
}
