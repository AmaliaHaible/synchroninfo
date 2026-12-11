const ARTICLES = ['der', 'die', 'das', 'the', 'a', 'an', 'le', 'la', 'les', 'il'];
const TRAILING_ARTICLE = new RegExp(String.raw`^(.*\S)\s*,\s*(${ARTICLES.join('|')})$`, 'u');

/** Normalisiert Namen/Rollen: NFKD, Diakritika weg, lowercase, ß→ss, Whitespace zusammenfassen. */
export function normName(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Wie normName, zusätzlich nachgestellter Artikel nach vorn und Satzzeichen → Leerzeichen. */
export function normTitle(s: string): string {
  let t = normName(s);
  const m = TRAILING_ARTICLE.exec(t);
  if (m) t = `${m[2]} ${m[1]}`;
  return t.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Liest den ersten "(YYYY…)"-Block: "(2009-2012)", "(2025-)", "(1951)". */
export function parseYearRange(s: string): { from: number | null; to: number | null } {
  const m = /\(\s*(\d{4})(?:\s*[-–—]\s*(\d{4})?)?[^)]*\)/u.exec(s);
  if (!m) return { from: null, to: null };
  const from = Number(m[1]);
  const hasDash = /[-–—]/u.test(m[0]);
  const to = m[2] ? Number(m[2]) : hasDash ? null : from;
  return { from, to };
}

/** normName der nicht-leeren Teile, mit ' ' verbunden. */
export function searchText(...parts: (string | null | undefined)[]): string {
  return parts
    .filter((p): p is string => p != null)
    .map(normName)
    .filter((p) => p !== '')
    .join(' ');
}
