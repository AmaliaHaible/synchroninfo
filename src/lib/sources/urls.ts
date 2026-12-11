import type { SourceId, WorkKind } from './types';

const SYNCHRONKARTEI_URL_RE = /^https:\/\/www\.synchronkartei\.de\/(film|serie)\/(\d+)\/?$/;

export type ParsedSourceUrl =
  | { ok: true; source: 'synchronkartei'; url: string; kind: 'film' | 'serie' }
  | { ok: false; error: string };

/**
 * Prüft und normalisiert eine Synchronkartei-Werk-URL (Teil 1 unterstützt nur /film/<n> und /serie/<n>).
 */
export function parseSynchronkarteiUrl(input: string): ParsedSourceUrl {
  const trimmed = input.trim();
  const match = SYNCHRONKARTEI_URL_RE.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      error:
        'Bitte eine gültige Synchronkartei-URL im Format https://www.synchronkartei.de/film/<Nr> oder https://www.synchronkartei.de/serie/<Nr> eingeben.'
    };
  }
  const kind = match[1] as 'film' | 'serie';
  const id = match[2];
  return {
    ok: true,
    source: 'synchronkartei',
    url: `https://www.synchronkartei.de/${kind}/${id}`,
    kind
  };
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
