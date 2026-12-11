/** Wandelt einen beliebigen Fehlerwert in eine lesbare Meldung um. */
export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
