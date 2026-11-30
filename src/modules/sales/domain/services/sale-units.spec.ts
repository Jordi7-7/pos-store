import { exchangedPerLine, saleUnits } from './sale-units';

describe('prendas de una venta', () => {
  it('separa lo cambiado de lo devuelto', () => {
    expect(saleUnits({ sold: 3, refunded: 2, exchanged: 1 })).toEqual({ sold: 3, exchanged: 1, returned: 1 });
    expect(saleUnits({ sold: 3, refunded: 3, exchanged: 3 })).toEqual({ sold: 3, exchanged: 3, returned: 0 });
    expect(saleUnits({ sold: 0.3, refunded: 0.3, exchanged: 0.1 }).returned).toBe(0.2);
  });

  it('reparte lo cambiado entre las líneas de la misma variante, sin pasar de lo que volvió de cada una', () => {
    const lines = [
      { variantId: 'a', refundedQuantity: 1 },
      { variantId: 'b', refundedQuantity: 2 },
      { variantId: 'a', refundedQuantity: 2 },
    ];

    expect(exchangedPerLine(lines, [{ variantId: 'a', quantity: 1 }, { variantId: 'a', quantity: 1 }])).toEqual([1, 0, 1]);
    expect(exchangedPerLine(lines, [])).toEqual([0, 0, 0]);
  });
});
