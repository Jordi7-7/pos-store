import { containsPattern, exactPattern, prefixPattern } from '../../../../../common/utils/like';
import { ProductSearchField } from '../../../domain/enums/product-search-field.enum';
import { ProductSearchMatch } from '../../../domain/enums/product-search-match.enum';

const COLUMNS: Record<ProductSearchField, string[]> = {
  [ProductSearchField.ALL]: ['product.name', 'product.baseSku', 'variants.sku', 'variants.barcode'],
  [ProductSearchField.NAME]: ['product.name'],
  [ProductSearchField.SKU]: ['product.baseSku', 'variants.sku'],
  [ProductSearchField.BARCODE]: ['variants.barcode'],
};

const PATTERNS: Record<ProductSearchMatch, (term: string) => string> = {
  [ProductSearchMatch.CONTAINS]: containsPattern,
  [ProductSearchMatch.STARTS_WITH]: prefixPattern,
  [ProductSearchMatch.EXACT]: exactPattern,
};

/**
 * Condición SQL del buscador del listado de productos: el texto en los campos elegidos, contenido, al principio o exacto
 * (siempre sin distinguir mayúsculas). Usa los alias `product` y `variants` del listado.
 */
export function searchCondition(
  search: string,
  field: ProductSearchField = ProductSearchField.ALL,
  match: ProductSearchMatch = ProductSearchMatch.CONTAINS,
): { sql: string; params: { searchTerm: string } } {
  const sql = COLUMNS[field].map((column) => `${column} ILIKE :searchTerm`).join(' OR ');
  return { sql: `(${sql})`, params: { searchTerm: PATTERNS[match](search) } };
}
