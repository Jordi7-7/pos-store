/** El término recortado y con los comodines de LIKE (`%`, `_`) y el escape (`\`) neutralizados. Postgres usa "\\" como escape. */
function escapeLike(term: string): string {
  return term.trim().replace(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * Patrón `%término%` para LIKE/ILIKE con los comodines del usuario neutralizados: sin esto, buscar
 * "%" o "_" coincide con todo y un término con "\\" rompe el patrón.
 */
export function containsPattern(term: string): string {
  return `%${escapeLike(term)}%`;
}

/** Patrón `término%` para LIKE/ILIKE: lo que empieza por el término, con los comodines neutralizados. */
export function prefixPattern(term: string): string {
  return `${escapeLike(term)}%`;
}

/** Patrón para LIKE/ILIKE que solo coincide con el término entero (con ILIKE, sin distinguir mayúsculas). */
export function exactPattern(term: string): string {
  return escapeLike(term);
}
