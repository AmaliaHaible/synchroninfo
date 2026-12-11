import type { Db } from '$lib/db/db';
import type { MetaHit, MetaList, TvdbClient } from '$lib/meta/tvdb';
import type { Wikidata } from '$lib/meta/wikidata';
import type { AnisearchAdapter } from '$lib/sources/anisearch';
import type { SourceAdapter, SourceCandidate, SourceId, WorkKind } from '$lib/sources/types';
import { errorMessage } from '$lib/errors';
import { normTitle } from '$lib/text/normalize';
import { findAnisearchCandidates } from './anisearch-match';
import { importMapping, type ImportResult } from './importer';
import { addMapping, createCollection, createWork, findCollectionByRef, setWorkCollection } from './works';

export interface MatchResult {
  source: SourceId;
  candidates: SourceCandidate[];
  autoPicked: SourceCandidate[];
  error: string | null;
}

export interface AddPlan {
  hit: MetaHit;
  matches: MatchResult[];
  collectionOptions: MetaList[];
  /** Fehlermeldung, falls die TVDB-Listen nicht geladen werden konnten (dann ist collectionOptions leer). */
  listsError: string | null;
  existingCollectionId: number | null;
}

export interface AddChoice {
  /** `kind`: Art des Quell-Eintrags, falls bekannt; passt sie nicht zum Werk, wird die Zuordnung übersprungen. */
  mappings: { source: SourceId; url: string; versionLabel: string | null; kind?: WorkKind | null }[];
  collection: { existingId: number } | { tvdbList: MetaList } | { newName: string } | null;
  seen: boolean;
}

/** Ein Werk mit dieser TVDB-id gibt es schon lokal. */
export class WorkExistsError extends Error {
  constructor(public workId: number) {
    super(`Werk existiert bereits (id ${workId})`);
    this.name = 'WorkExistsError';
  }
}

function kindOf(hit: MetaHit): 'film' | 'serie' {
  return hit.kind === 'movie' ? 'film' : 'serie';
}

/** Sucht mit deutschem und (falls abweichend) Originaltitel und wählt eindeutige Treffer vor. */
export async function findSourceCandidates(
  adapter: SourceAdapter,
  work: {
    title: string;
    originalTitle: string | null;
    year: number | null;
    kind: WorkKind;
  }
): Promise<MatchResult> {
  const queries = [work.title];
  if (work.originalTitle) {
    const orig = normTitle(work.originalTitle);
    if (orig !== '' && orig !== normTitle(work.title)) queries.push(work.originalTitle);
  }

  const byUrl = new Map<string, SourceCandidate>();
  try {
    for (const q of queries) {
      for (const c of await adapter.search(q)) {
        if (c.kind === work.kind && !byUrl.has(c.url)) byUrl.set(c.url, c);
      }
    }
  } catch (e) {
    // Eine ausfallende Quelle soll den Ablauf nicht abbrechen.
    return {
      source: adapter.id,
      candidates: [],
      autoPicked: [],
      error: errorMessage(e)
    };
  }
  const candidates = [...byUrl.values()];

  const wanted = new Set(queries.map(normTitle));
  const exact =
    work.year == null ? [] : candidates.filter((c) => c.year === work.year && wanted.has(normTitle(c.title)));

  let autoPicked: SourceCandidate[] = [];
  if (exact.length === 1) {
    autoPicked = exact;
  } else if (exact.length > 1) {
    // Mehrere Fassungen desselben Werks: nur wenn jede eine eigene Fassungsbezeichnung trägt.
    const labels = exact.map((c) => c.versionLabel?.trim() || null);
    if (labels.every((l) => l != null) && new Set(labels).size === labels.length) autoPicked = exact;
  }
  return { source: adapter.id, candidates, autoPicked, error: null };
}

export interface AnisearchLookup {
  wikidata: Wikidata;
  anisearch: AnisearchAdapter;
}

export async function prepareAdd(
  db: Db,
  tvdb: TvdbClient,
  adapters: SourceAdapter[],
  hit: MetaHit,
  extra: AnisearchLookup
): Promise<AddPlan> {
  const kind = kindOf(hit);
  const matches: MatchResult[] = [];
  for (const adapter of adapters) {
    // aniSearch wird nie durchsucht (Bot-Schutz), sondern über Wikidata gefunden.
    if (adapter.id === 'anisearch' || !adapter.kinds.includes(kind)) continue;
    matches.push(
      await findSourceCandidates(adapter, {
        title: hit.title,
        originalTitle: hit.originalTitle,
        year: hit.year,
        kind
      })
    );
  }
  matches.push(
    await findAnisearchCandidates(extra.wikidata, extra.anisearch, {
      kind,
      tvdbKind: hit.kind,
      tvdbId: hit.externalId
    })
  );

  let collectionOptions: MetaList[] = [];
  let listsError: string | null = null;
  try {
    collectionOptions = (await tvdb.lists(hit.externalId, hit.kind)).filter((l) => l.official);
  } catch (e) {
    // Ohne Kollektionsvorschläge lässt sich das Werk trotzdem hinzufügen.
    listsError = errorMessage(e);
  }
  let existingCollectionId: number | null = null;
  for (const list of collectionOptions) {
    existingCollectionId = await findCollectionByRef(db, 'tvdb', list.externalId);
    if (existingCollectionId != null) break;
  }
  return { hit, matches, collectionOptions, listsError, existingCollectionId };
}

/** Vor dem Schreiben aufrufen, damit bei leerem Kollektionsnamen nichts entsteht. */
export function assertCollectionChoice(collection: AddChoice['collection']): void {
  if (collection && 'newName' in collection && collection.newName.trim() === '') {
    throw new Error('Kollektionsname fehlt');
  }
}

/** Ordnet das Werk der gewählten (bestehenden, TVDB-basierten oder neuen) Kollektion zu. */
export async function applyCollectionChoice(
  db: Db,
  workId: number,
  collection: AddChoice['collection']
): Promise<void> {
  if (!collection) return;
  let collectionId: number;
  if ('existingId' in collection) {
    collectionId = collection.existingId;
  } else if ('tvdbList' in collection) {
    const list = collection.tvdbList;
    collectionId =
      (await findCollectionByRef(db, 'tvdb', list.externalId)) ??
      (await createCollection(db, list.name, {
        provider: 'tvdb',
        externalId: list.externalId,
        name: list.name
      }));
  } else {
    collectionId = await createCollection(db, collection.newName.trim());
  }
  await setWorkCollection(db, workId, collectionId);
}

export async function commitAdd(
  db: Db,
  adapters: Partial<Record<SourceId, SourceAdapter>>,
  hit: MetaHit,
  choice: AddChoice
): Promise<{ workId: number; results: ImportResult[] }> {
  const dup = await db.select<{ id: number }>('SELECT id FROM work WHERE tvdb_id = ? AND tvdb_kind = ?', [
    hit.externalId,
    hit.kind
  ]);
  if (dup.length > 0) throw new WorkExistsError(dup[0].id);
  assertCollectionChoice(choice.collection);

  const workId = await createWork(db, {
    type: kindOf(hit),
    title: hit.title,
    originalTitle: hit.originalTitle,
    year: hit.year,
    imageUrl: hit.imageUrl,
    tvdbId: hit.externalId,
    tvdbKind: hit.kind,
    releaseDate: hit.releaseDate,
    seen: choice.seen
  });

  // Kollektion zuerst, damit Rollen beim Import direkt im richtigen Scope landen.
  await applyCollectionChoice(db, workId, choice.collection);

  const mappingIds: number[] = [];
  const kind = kindOf(hit);
  for (const m of choice.mappings) {
    if (m.kind != null && m.kind !== kind) continue;
    mappingIds.push(await addMapping(db, workId, m.source, m.url, m.versionLabel));
  }

  const results: ImportResult[] = [];
  for (const id of mappingIds) results.push(await importMapping(db, adapters, id));
  return { workId, results };
}
