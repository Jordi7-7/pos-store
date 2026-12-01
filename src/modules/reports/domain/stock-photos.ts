/** Reglas del reporte de inventario con fotos: qué variantes entran y en qué orden. */

export enum StockPhotoFilter {
  /** Todas las variantes, tengan o no existencias. */
  ALL = 'ALL',
  /** Con existencias (mayor que cero). */
  AVAILABLE = 'AVAILABLE',
  /** Agotadas: cero o menos. */
  OUT = 'OUT',
  /** Poco stock: la cantidad indicada o menos (incluye las agotadas). */
  LOW = 'LOW',
}

export enum PhotoPresenceFilter {
  ALL = 'ALL',
  /** Solo las variantes con foto propia o del producto. */
  WITH = 'WITH',
  /** Solo las que no tienen ninguna. */
  WITHOUT = 'WITHOUT',
}

export function matchesPhotoFilter(hasPhoto: boolean, filter: PhotoPresenceFilter): boolean {
  return filter === PhotoPresenceFilter.ALL || hasPhoto === (filter === PhotoPresenceFilter.WITH);
}

export const DEFAULT_LOW_STOCK_MAX = 3;

export function matchesStockFilter(quantity: number, filter: StockPhotoFilter, lowStockMax: number = DEFAULT_LOW_STOCK_MAX): boolean {
  switch (filter) {
    case StockPhotoFilter.AVAILABLE:
      return quantity > 0;
    case StockPhotoFilter.OUT:
      return quantity <= 0;
    case StockPhotoFilter.LOW:
      return quantity <= lowStockMax;
    case StockPhotoFilter.ALL:
      return true;
  }
}

export interface VariantOption {
  name: string;
  value: string;
  sortOrder: number;
}

/** Orden de las variantes de un producto: por el orden de sus opciones (S, M, L…) y, si empatan, por SKU. */
export function compareVariants(a: { sku: string; attributes: VariantOption[] }, b: { sku: string; attributes: VariantOption[] }): number {
  const length = Math.min(a.attributes.length, b.attributes.length);
  for (let index = 0; index < length; index += 1) {
    const left = a.attributes[index];
    const right = b.attributes[index];
    const difference = left.name.localeCompare(right.name) || left.sortOrder - right.sortOrder || left.value.localeCompare(right.value);
    if (difference !== 0) return difference;
  }
  return a.sku.localeCompare(b.sku);
}
