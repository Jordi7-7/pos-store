/**
 * En qué campo busca el texto del listado de productos. `ALL` (por defecto) busca en el nombre, el SKU y el código de
 * barras a la vez; los demás acotan la búsqueda a un solo campo para no mezclar coincidencias.
 */
export enum ProductSearchField {
  ALL = 'ALL',
  /** Solo el nombre del producto. */
  NAME = 'NAME',
  /** Solo el SKU: el base del producto y el de cada variante. */
  SKU = 'SKU',
  /** Solo el código de barras de las variantes. */
  BARCODE = 'BARCODE',
}
