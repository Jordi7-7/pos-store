import { compareVariants, matchesPhotoFilter, matchesStockFilter, PhotoPresenceFilter, StockPhotoFilter } from './stock-photos';

describe('inventario con fotos: reglas', () => {
  it.each([
    [StockPhotoFilter.ALL, [-1, 0, 1, 3, 4]],
    [StockPhotoFilter.AVAILABLE, [1, 3, 4]],
    [StockPhotoFilter.OUT, [-1, 0]],
    [StockPhotoFilter.LOW, [-1, 0, 1, 3]],
  ])('el filtro %s deja pasar las cantidades que corresponden', (filter, expected) => {
    expect([-1, 0, 1, 3, 4].filter((quantity) => matchesStockFilter(quantity, filter))).toEqual(expected);
  });

  it('«poco stock» usa el tope indicado', () => {
    expect(matchesStockFilter(5, StockPhotoFilter.LOW, 5)).toBe(true);
    expect(matchesStockFilter(5.01, StockPhotoFilter.LOW, 5)).toBe(false);
  });

  it('ordena por el orden de las opciones y no por el alfabeto', () => {
    const size = (value: string, sortOrder: number) => ({ sku: `P-${value}`, attributes: [{ name: 'Talla', value, sortOrder }] });
    expect([size('L', 3), size('S', 1), size('M', 2)].sort(compareVariants).map((variant) => variant.sku)).toEqual(['P-S', 'P-M', 'P-L']);
  });

  it.each([
    [PhotoPresenceFilter.ALL, [true, false]],
    [PhotoPresenceFilter.WITH, [true]],
    [PhotoPresenceFilter.WITHOUT, [false]],
  ])('el filtro de foto %s deja pasar lo que corresponde', (filter, expected) => {
    expect([true, false].filter((hasPhoto) => matchesPhotoFilter(hasPhoto, filter))).toEqual(expected);
  });

  it('sin opciones, ordena por SKU', () => {
    expect([{ sku: 'B', attributes: [] }, { sku: 'A', attributes: [] }].sort(compareVariants).map((variant) => variant.sku)).toEqual(['A', 'B']);
  });
});
