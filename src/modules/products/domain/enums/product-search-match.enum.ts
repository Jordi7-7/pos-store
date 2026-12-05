/** Cómo coincide el texto del buscador del listado de productos con el campo (siempre sin distinguir mayúsculas). */
export enum ProductSearchMatch {
  /** El campo contiene el texto en cualquier parte (por defecto). */
  CONTAINS = 'CONTAINS',
  /** El campo empieza por el texto. */
  STARTS_WITH = 'STARTS_WITH',
  /** El campo es exactamente el texto. */
  EXACT = 'EXACT',
}
