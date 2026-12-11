import type { SourceId, WorkKind } from './types';

const SYNCHRONKARTEI_URL_RE = /^https:\/\/www\.synchronkartei\.de\/(film|serie)\/(\d+)\/?$/;
const ANISEARCH_URL_RE = /^https:\/\/(?:www\.)?anisearch\.de\/anime\/(\d+)(?:[,/?#].*)?$/;
const SPIELESTIMMEN_URL_RE = /^https:\/\/(?:www\.)?spielestimmen\.de\/spiele\/([^/?#\s]+)\/?$/;

export type ParsedSourceUrl =
  | { ok: true; source: SourceId; url: string; kind: WorkKind | null }
  | { ok: false; error: string };

export type ParsedSynchronkarteiUrl =
  | { ok: true; source: 'synchronkartei'; url: string; kind: 'film' | 'serie' }
  | { ok: false; error: string };

const SYNCHRONKARTEI_ERROR =
  'Bitte eine gültige Synchronkartei-URL im Format https://www.synchronkartei.de/film/<Nr> oder https://www.synchronkartei.de/serie/<Nr> eingeben.';

const SOURCE_URL_ERROR =
  'Bitte eine gültige URL eingeben: https://www.synchronkartei.de/film/<Nr> (oder /serie/<Nr>), ' +
  'https://www.anisearch.de/anime/<Nr> oder https://spielestimmen.de/spiele/<Name>.';

/** Prüft und normalisiert eine Synchronkartei-Werk-URL (/film/<n> oder /serie/<n>). */
export function parseSynchronkarteiUrl(input: string): ParsedSynchronkarteiUrl {
  const match = SYNCHRONKARTEI_URL_RE.exec(input.trim());
  if (!match) return { ok: false, error: SYNCHRONKARTEI_ERROR };
  const kind = match[1] as 'film' | 'serie';
  return { ok: true, source: 'synchronkartei', url: `https://www.synchronkartei.de/${kind}/${match[2]}`, kind };
}

/**
 * Erkennt die Quelle einer Werk-URL und normalisiert sie. Die Art des Werks ist bei aniSearch erst nach dem
 * Abruf bekannt (kind null).
 */
export function parseSourceUrl(input: string): ParsedSourceUrl {
  const trimmed = input.trim();
  const sk = parseSynchronkarteiUrl(trimmed);
  if (sk.ok) return sk;
  const ani = ANISEARCH_URL_RE.exec(trimmed);
  if (ani) return { ok: true, source: 'anisearch', url: `https://www.anisearch.de/anime/${ani[1]}`, kind: null };
  const game = SPIELESTIMMEN_URL_RE.exec(trimmed);
  if (game) {
    return { ok: true, source: 'spielestimmen', url: `https://spielestimmen.de/spiele/${game[1]}/`, kind: 'spiel' };
  }
  return { ok: false, error: SOURCE_URL_ERROR };
}

const SOURCE_LABELS: Record<SourceId, string> = {
  synchronkartei: 'Synchronkartei',
  anisearch: 'aniSearch',
  spielestimmen: 'Spielestimmen'
};

export function sourceLabel(source: SourceId): string {
  return SOURCE_LABELS[source];
}

const WORK_KIND_LABELS: Record<WorkKind, string> = {
  film: 'Film',
  serie: 'Serie',
  spiel: 'Spiel'
};

export function workKindLabel(kind: WorkKind): string {
  return WORK_KIND_LABELS[kind];
}
