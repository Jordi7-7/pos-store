import { priceExchangeLines, RequestedLine, ReturnedUnits } from './exchange-pricing';
import { priceSale } from './sale-pricing';

const returned = (productId: string, quantity: number, amount: number): ReturnedUnits => ({ productId, quantity, amount });
const wanted = (productId: string, variantId: string, quantity: number, price: number, discountAmount?: number): RequestedLine => ({
  productId,
  variantId,
  quantity,
  price,
  ...(discountAmount === undefined ? {} : { discountAmount }),
});
const total = (lines: ReturnType<typeof priceExchangeLines>) => priceSale(lines).total;

describe('precio de las prendas de un cambio', () => {
  it('el mismo producto en otra talla cuesta lo que se pagó por lo devuelto, aunque hoy valga más', () => {
    const lines = priceExchangeLines([returned('camisa', 1, 9)], [wanted('camisa', 'talla-L', 1, 10)]);

    expect(lines).toEqual([{ variantId: 'talla-L', quantity: 1, price: 9, discountAmount: 0, keepsPaidPrice: true }]);
  });

  it('también si hoy vale menos: no se cobra ni se devuelve diferencia', () => {
    expect(total(priceExchangeLines([returned('camisa', 1, 9)], [wanted('camisa', 'talla-L', 1, 6)]))).toBe(9);
  });

  it('un producto distinto se cobra al precio enviado, con su descuento', () => {
    const lines = priceExchangeLines([returned('camisa', 1, 9)], [wanted('chompa', 'chompa-M', 1, 25, 5)]);

    expect(lines).toEqual([{ variantId: 'chompa-M', quantity: 1, price: 25, discountAmount: 5, keepsPaidPrice: false }]);
  });

  it('si lleva más unidades que las devueltas, solo las cubiertas respetan lo pagado', () => {
    const lines = priceExchangeLines([returned('camisa', 1, 9)], [wanted('camisa', 'talla-L', 3, 10, 3)]);

    expect(lines).toEqual([
      { variantId: 'talla-L', quantity: 1, price: 9, discountAmount: 0, keepsPaidPrice: true },
      // El descuento escrito por el cajero (1 por unidad) queda en las dos que se cobran a precio actual
      { variantId: 'talla-L', quantity: 2, price: 10, discountAmount: 2, keepsPaidPrice: false },
    ]);
  });

  it('lo devuelto se reparte entre varias prendas del mismo producto sin perder un céntimo', () => {
    // 3 unidades por 10.00: al llevarlas de una en una cuestan 3.33, 3.34 y 3.33
    const lines = priceExchangeLines([returned('camisa', 3, 10)], [wanted('camisa', 'S', 1, 5), wanted('camisa', 'M', 1, 5), wanted('camisa', 'L', 1, 5)]);

    expect(lines.map((line) => line.price)).toEqual([3.33, 3.34, 3.33]);
    expect(total(lines)).toBe(10);
  });

  it('un importe que no divide exacto entre las unidades se ajusta con el descuento de la línea', () => {
    const lines = priceExchangeLines([returned('camisa', 3, 10)], [wanted('camisa', 'M', 3, 5)]);

    expect(lines).toEqual([{ variantId: 'M', quantity: 3, price: 3.34, discountAmount: 0.02, keepsPaidPrice: true }]);
    expect(total(lines)).toBe(10);
  });

  it('con unidades pagadas a distinto precio, cada una conserva el suyo en orden', () => {
    const lines = priceExchangeLines([returned('camisa', 1, 7), returned('camisa', 1, 10)], [wanted('camisa', 'L', 2, 12)]);

    expect(lines.map((line) => [line.quantity, line.price])).toEqual([
      [1, 7],
      [1, 10],
    ]);
  });

  it('no usa dos veces lo devuelto', () => {
    const lines = priceExchangeLines([returned('camisa', 1, 9)], [wanted('camisa', 'M', 1, 10), wanted('camisa', 'L', 1, 10)]);

    expect(lines.map((line) => [line.variantId, line.price, line.keepsPaidPrice])).toEqual([
      ['M', 9, true],
      ['L', 10, false],
    ]);
  });
});
