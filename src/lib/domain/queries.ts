import type { Db } from '$lib/db/db';
import type { SourceId, WorkKind } from '$lib/sources/types';
import { normName } from '$lib/text/normalize';
import type {
  CastRow,
  CharacterTarget,
  CollectionView,
  DbSummary,
  RoleEntry,
  SearchHit,
  SpeakerView,
  TypeGroups,
  WorkRef,
  WorkListItem,
  WorkRow,
  WorkView
} from './types';

export type {
  CastRow,
  CharacterTarget,
  CollectionView,
  DbSummary,
  RoleEntry,
  SearchHit,
  SpeakerView,
  TypeGroups,
  WorkListItem,
  WorkRef,
  WorkRow,
  WorkView
} from './types';

// Rollen-Scope 'c:<id>' bzw. 'w:<id>' an Kollektion bzw. Werk anbinden (über den Primärschlüssel).
const JOIN_SCOPE_COLLECTION = `LEFT JOIN collection col
  ON substr(ch.scope, 1, 2) = 'c:' AND col.id = CAST(substr(ch.scope, 3) AS INTEGER)`;
const JOIN_SCOPE_WORK = `LEFT JOIN work sw
  ON substr(ch.scope, 1, 2) = 'w:' AND sw.id = CAST(substr(ch.scope, 3) AS INTEGER)`;

function collectionOf(scope: string): number | null {
  return scope.startsWith('c:') ? Number(scope.slice(2)) : null;
}

/** Jahr absteigend, ohne Jahr zuletzt, dann Titel. */
function byYearDesc(a: WorkRef, b: WorkRef): number {
  if (a.year !== b.year) {
    if (a.year == null) return 1;
    if (b.year == null) return -1;
    return b.year - a.year;
  }
  return a.title.localeCompare(b.title);
}

/** Erscheinungsreihenfolge: Datum, sonst Jahr (als YYYY-01-01), ohne beides zuletzt; dann Titel, dann id. */
export function compareRelease(a: WorkRef, b: WorkRef): number {
  const key = (w: WorkRef) => w.releaseDate ?? (w.year != null ? `${String(w.year).padStart(4, '0')}-01-01` : null);
  const ka = key(a);
  const kb = key(b);
  if (ka !== kb) {
    if (ka == null) return 1;
    if (kb == null) return -1;
    return ka < kb ? -1 : 1;
  }
  return a.title.localeCompare(b.title, 'de', { sensitivity: 'base' }) || a.id - b.id;
}

// ---------- Sprecher-Seite ----------

interface SpeakerCredit {
  character_id: number;
  character_name: string;
  scope: string;
  collection_name: string | null;
  work_id: number;
  title: string;
  year: number | null;
  release_date: string | null;
  type: WorkKind;
  seen: number;
  my_version_mapping_id: number | null;
  mapping_id: number | null;
  source: SourceId | null;
  my_source: SourceId | null;
  version_label: string | null;
  is_main: number;
}

/**
 * Gesehen, wenn das Werk gesehen ist – außer der Credit stammt aus einer anderen Fassung derselben Quelle
 * als der gewählten („meine Fassung“). Manuelle Credits und andere Quellen zählen immer.
 */
function creditSeen(c: SpeakerCredit): boolean {
  if (c.seen !== 1) return false;
  return !(
    c.my_version_mapping_id != null &&
    c.mapping_id != null &&
    c.source === c.my_source &&
    c.mapping_id !== c.my_version_mapping_id
  );
}

/** Ein Eintrag je Rolle; Werke dedupliziert, jüngstes zuerst. Fassungen nur aus Credits, die labelFrom erfüllen. */
function buildEntries(credits: SpeakerCredit[], labelFrom: (c: SpeakerCredit) => boolean = () => true): RoleEntry[] {
  const entries = new Map<number, RoleEntry>();
  for (const c of credits) {
    let e = entries.get(c.character_id);
    if (!e) {
      e = {
        characterId: c.character_id,
        characterName: c.character_name,
        collectionId: collectionOf(c.scope),
        collectionName: c.collection_name,
        isMain: false,
        works: [],
        versionLabels: []
      };
      entries.set(c.character_id, e);
    }
    if (c.is_main === 1) e.isMain = true;
    if (!e.works.some((w) => w.id === c.work_id)) {
      e.works.push({ id: c.work_id, title: c.title, year: c.year, releaseDate: c.release_date, type: c.type });
    }
    if (c.version_label != null && labelFrom(c) && !e.versionLabels.includes(c.version_label)) {
      e.versionLabels.push(c.version_label);
    }
  }
  for (const e of entries.values()) e.works.sort(byYearDesc);
  return [...entries.values()];
}

/** Hauptrollen zuerst, dann nach jüngstem Werk absteigend (ohne Jahr zuletzt), dann Name. */
function sortEntries(entries: RoleEntry[]): RoleEntry[] {
  const latest = (e: RoleEntry) => e.works.find((w) => w.year != null)?.year ?? null;
  return entries.sort((a, b) => {
    if (a.isMain !== b.isMain) return a.isMain ? -1 : 1;
    const ya = latest(a);
    const yb = latest(b);
    if (ya !== yb) {
      if (ya == null) return 1;
      if (yb == null) return -1;
      return yb - ya;
    }
    return a.characterName.localeCompare(b.characterName);
  });
}

function groupByType(credits: SpeakerCredit[], labelFrom?: (c: SpeakerCredit) => boolean): TypeGroups {
  const groups: TypeGroups = { film: [], serie: [], spiel: [] };
  for (const type of ['film', 'serie', 'spiel'] as const) {
    const ofType = credits.filter((c) => c.type === type);
    groups[type] = sortEntries(buildEntries(ofType, labelFrom));
  }
  return groups;
}

export async function getSpeakerView(db: Db, speakerId: number): Promise<SpeakerView | null> {
  const speakers = await db.select<{ id: number; name: string }>('SELECT id, name FROM speaker WHERE id = ?', [
    speakerId
  ]);
  if (speakers.length === 0) return null;
  const refs = await db.select<{ id: number; source: SourceId; url: string }>(
    'SELECT id, source, url FROM speaker_ref WHERE speaker_id = ? ORDER BY id',
    [speakerId]
  );

  const credits = await db.select<SpeakerCredit>(
    `SELECT c.character_id, ch.name AS character_name, ch.scope, col.name AS collection_name,
       c.work_id, w.title, w.year, w.release_date, w.type, w.seen, w.my_version_mapping_id,
       c.mapping_id, m.source, mm.source AS my_source, m.version_label, c.is_main
     FROM credit c
     JOIN character ch ON ch.id = c.character_id
     JOIN work w ON w.id = c.work_id
     LEFT JOIN source_mapping m ON m.id = c.mapping_id
     LEFT JOIN source_mapping mm ON mm.id = w.my_version_mapping_id
     ${JOIN_SCOPE_COLLECTION}
     WHERE c.speaker_id = ? AND c.hidden = 0
     ORDER BY c.id`,
    [speakerId]
  );

  const knownRows = await db.select<{ id: number; name: string; scope: string; collection_name: string | null }>(
    `SELECT ch.id, ch.name, ch.scope, col.name AS collection_name
     FROM known_role k JOIN character ch ON ch.id = k.character_id ${JOIN_SCOPE_COLLECTION}
     WHERE k.speaker_id = ?`,
    [speakerId]
  );
  const knownIds = new Set(knownRows.map((k) => k.id));
  const known = buildEntries(credits.filter((c) => knownIds.has(c.character_id)));
  // „Kenne ich“ auch ohne (sichtbare) Credits anzeigen.
  for (const k of knownRows) {
    if (known.some((e) => e.characterId === k.id)) continue;
    known.push({
      characterId: k.id,
      characterName: k.name,
      collectionId: collectionOf(k.scope),
      collectionName: k.collection_name,
      isMain: false,
      works: [],
      versionLabels: []
    });
  }

  // Ein Werk gilt für eine Rolle als gesehen, wenn irgendein Credit dort als gesehen zählt.
  const rest = credits.filter((c) => !knownIds.has(c.character_id));
  const seenPairs = new Set(rest.filter(creditSeen).map((c) => `${c.character_id}:${c.work_id}`));
  const isSeen = (c: SpeakerCredit) => seenPairs.has(`${c.character_id}:${c.work_id}`);

  return {
    id: speakers[0].id,
    name: speakers[0].name,
    refs,
    known: sortEntries(known),
    // Unter „Gesehen“ nur die Fassungen nennen, die tatsächlich als gesehen zählen.
    seen: groupByType(rest.filter(isSeen), creditSeen),
    other: groupByType(rest.filter((c) => !isSeen(c)))
  };
}

// ---------- Werk-Seite ----------

export async function getWorkView(db: Db, workId: number): Promise<WorkView | null> {
  const works = await db.select<WorkRow>(
    `SELECT id, type, title, original_title, year, image_url, tvdb_id, tvdb_kind, seen, collection_id,
       my_version_mapping_id, manual, release_date
     FROM work WHERE id = ?`,
    [workId]
  );
  if (works.length === 0) return null;
  const work = works[0];

  const collections =
    work.collection_id == null
      ? []
      : await db.select<{ id: number; name: string }>('SELECT id, name FROM collection WHERE id = ?', [
          work.collection_id
        ]);

  const mappings = await db.select<{
    id: number;
    source: SourceId;
    url: string;
    title: string | null;
    version_label: string | null;
    last_fetched_at: string | null;
    last_error: string | null;
    credit_count: number;
  }>(
    `SELECT m.id, m.source, m.url, m.title, m.version_label, m.last_fetched_at, m.last_error,
       (SELECT COUNT(*) FROM credit c WHERE c.mapping_id = m.id) AS credit_count
     FROM source_mapping m WHERE m.work_id = ? ORDER BY m.id`,
    [workId]
  );

  const credits = await db.select<{
    id: number;
    character_id: number;
    character_name: string;
    speaker_id: number;
    speaker_name: string;
    is_main: number;
    hidden: number;
    mapping_id: number | null;
    source: SourceId | null;
    version_label: string | null;
    known: number;
    raw_role: string;
    raw_speaker: string;
  }>(
    `SELECT c.id, c.character_id, ch.name AS character_name, c.speaker_id, s.name AS speaker_name,
       c.is_main, c.hidden, c.mapping_id, m.source, m.version_label, c.raw_role, c.raw_speaker,
       EXISTS (SELECT 1 FROM known_role k WHERE k.character_id = c.character_id AND k.speaker_id = c.speaker_id) AS known
     FROM credit c
     JOIN character ch ON ch.id = c.character_id
     JOIN speaker s ON s.id = c.speaker_id
     LEFT JOIN source_mapping m ON m.id = c.mapping_id
     WHERE c.work_id = ?
     ORDER BY c.is_main DESC, c.position, c.id`,
    [workId]
  );

  // Credits, deren Sprecher per Override korrigiert wurde (Schlüssel wie in credit_override).
  const speakerOverrides = await db.select<{ source: string; role_norm: string; speaker_norm: string }>(
    'SELECT source, role_norm, speaker_norm FROM credit_override WHERE work_id = ? AND speaker_id IS NOT NULL',
    [workId]
  );
  const overridden = new Set(speakerOverrides.map((o) => JSON.stringify([o.source, o.role_norm, o.speaker_norm])));
  const correctedFrom = new Map<number, string>();
  for (const c of credits) {
    if (c.source != null && overridden.has(JSON.stringify([c.source, normName(c.raw_role), normName(c.raw_speaker)])))
      correctedFrom.set(c.id, c.raw_speaker);
  }

  return {
    work,
    collection: collections[0] ?? null,
    mappings: mappings.map((m) => ({
      id: m.id,
      source: m.source,
      url: m.url,
      title: m.title,
      versionLabel: m.version_label,
      lastFetchedAt: m.last_fetched_at,
      lastError: m.last_error,
      creditCount: Number(m.credit_count)
    })),
    credits: credits.map((c) => ({
      id: c.id,
      characterId: c.character_id,
      characterName: c.character_name,
      speakerId: c.speaker_id,
      speakerName: c.speaker_name,
      isMain: c.is_main === 1,
      hidden: c.hidden === 1,
      manual: c.mapping_id == null,
      versionLabel: c.version_label,
      known: Number(c.known) === 1
    })),
    rows: castRows(credits, correctedFrom),
    versionCount: mappings.filter((m) => m.source === 'synchronkartei').length
  };
}

const ROW_SOURCE_ORDER: ('manual' | SourceId)[] = ['synchronkartei', 'anisearch', 'spielestimmen', 'manual'];

/**
 * Fasst Credits (bereits sortiert: Hauptrolle, Position, id) zu Zeilen je (Rolle, Sprecher, ausgeblendet)
 * zusammen. Die Zeilenreihenfolge folgt dem ersten Credit jeder Zeile: Hauptrolle zuerst, dann kleinste
 * Position, dann id – eine Zeile ist Hauptrolle, sobald einer ihrer Credits es ist.
 */
function castRows(
  credits: {
    id: number;
    character_id: number;
    character_name: string;
    speaker_id: number;
    speaker_name: string;
    is_main: number;
    hidden: number;
    mapping_id: number | null;
    source: SourceId | null;
    version_label: string | null;
    known: number;
  }[],
  correctedFrom: Map<number, string>
): CastRow[] {
  const rows = new Map<string, CastRow>();
  for (const c of credits) {
    const hidden = c.hidden === 1;
    const key = `${c.character_id}:${c.speaker_id}:${hidden ? 1 : 0}`;
    let row = rows.get(key);
    if (!row) {
      row = {
        key,
        characterId: c.character_id,
        characterName: c.character_name,
        speakerId: c.speaker_id,
        speakerName: c.speaker_name,
        sources: [],
        versionLabels: [],
        isMain: false,
        hidden,
        known: Number(c.known) === 1,
        creditIds: [],
        manualCreditId: null,
        correctedFrom: null
      };
      rows.set(key, row);
    }
    const source = c.mapping_id == null ? 'manual' : c.source;
    if (source != null && !row.sources.includes(source)) row.sources.push(source);
    if (c.version_label != null && !row.versionLabels.includes(c.version_label))
      row.versionLabels.push(c.version_label);
    if (c.is_main === 1) row.isMain = true;
    if (c.mapping_id == null && row.manualCreditId == null) row.manualCreditId = c.id;
    row.creditIds.push(c.id);
    if (row.correctedFrom == null) row.correctedFrom = correctedFrom.get(c.id) ?? null;
  }
  for (const row of rows.values()) {
    row.sources.sort((a, b) => ROW_SOURCE_ORDER.indexOf(a) - ROW_SOURCE_ORDER.indexOf(b));
  }
  return [...rows.values()];
}

// ---------- Kollektions-Seite ----------

export async function getCollectionView(db: Db, collectionId: number): Promise<CollectionView | null> {
  const collections = await db.select<{ id: number; name: string }>('SELECT id, name FROM collection WHERE id = ?', [
    collectionId
  ]);
  if (collections.length === 0) return null;
  const scope = `c:${collectionId}`;

  const refs = await db.select<{ provider: string; externalId: string; name: string }>(
    'SELECT provider, external_id AS externalId, name FROM collection_ref WHERE collection_id = ? ORDER BY id',
    [collectionId]
  );

  const works = await db.select<{
    id: number;
    title: string;
    year: number | null;
    release_date: string | null;
    type: WorkKind;
    seen: number;
    mapping_count: number;
    last_error: string | null;
  }>(
    `SELECT w.id, w.title, w.year, w.release_date, w.type, w.seen,
       (SELECT COUNT(*) FROM source_mapping m WHERE m.work_id = w.id) AS mapping_count,
       (SELECT m.last_error FROM source_mapping m WHERE m.work_id = w.id AND m.last_error IS NOT NULL
        ORDER BY m.id LIMIT 1) AS last_error
     FROM work w WHERE w.collection_id = ?
     ORDER BY w.year IS NULL, w.year, w.title COLLATE NOCASE, w.id`,
    [collectionId]
  );

  const characters = await db.select<{ id: number; name: string; is_main: number }>(
    `SELECT ch.id, ch.name,
       EXISTS (SELECT 1 FROM credit c WHERE c.character_id = ch.id AND c.hidden = 0 AND c.is_main = 1) AS is_main
     FROM character ch WHERE ch.scope = ? ORDER BY ch.norm_name, ch.id`,
    [scope]
  );
  const speakers = await db.select<{ character_id: number; id: number; name: string; known: number }>(
    `SELECT DISTINCT c.character_id, s.id, s.name,
       EXISTS (SELECT 1 FROM known_role k WHERE k.character_id = c.character_id AND k.speaker_id = s.id) AS known
     FROM credit c JOIN speaker s ON s.id = c.speaker_id JOIN character ch ON ch.id = c.character_id
     WHERE ch.scope = ? AND c.hidden = 0
     ORDER BY s.norm_name, s.id`,
    [scope]
  );
  const speakerWorks = await db.select<WorkRef & { character_id: number; speaker_id: number }>(
    `SELECT DISTINCT c.character_id, c.speaker_id, w.id, w.title, w.year, w.release_date AS releaseDate, w.type
     FROM credit c JOIN work w ON w.id = c.work_id JOIN character ch ON ch.id = c.character_id
     WHERE ch.scope = ? AND c.hidden = 0`,
    [scope]
  );

  return {
    id: collections[0].id,
    name: collections[0].name,
    refs,
    works: works.map((w) => ({
      id: w.id,
      title: w.title,
      year: w.year,
      releaseDate: w.release_date,
      type: w.type,
      seen: w.seen === 1,
      mappingCount: Number(w.mapping_count),
      lastError: w.last_error
    })),
    characters: characters.map((ch) => ({
      id: ch.id,
      name: ch.name,
      isMain: Number(ch.is_main) === 1,
      speakers: speakers
        .filter((s) => s.character_id === ch.id)
        .map((s) => ({
          id: s.id,
          name: s.name,
          known: Number(s.known) === 1,
          works: speakerWorks
            .filter((w) => w.character_id === ch.id && w.speaker_id === s.id)
            .map((w) => ({ id: w.id, title: w.title, year: w.year, releaseDate: w.releaseDate, type: w.type }))
            .sort(compareRelease)
        }))
        .sort((a, b) => {
          // Sprecher nach ihrem frühesten Werk, dann Name.
          if (a.works.length === 0 || b.works.length === 0) {
            if (a.works.length !== b.works.length) return a.works.length === 0 ? 1 : -1;
          } else {
            const c = compareRelease(a.works[0], b.works[0]);
            if (c !== 0) return c;
          }
          return a.name.localeCompare(b.name, 'de', { sensitivity: 'base' }) || a.id - b.id;
        })
    }))
  };
}

// ---------- Suche ----------

/**
 * Alle Wortteile der Anfrage müssen (normalisiert) im Suchfeld vorkommen; Sprecher, Rollen, Werke, Kollektionen.
 * Mit `kinds` werden nur diese Arten abgefragt (sonst können frühere Arten das Limit aufbrauchen).
 */
export async function searchAll(db: Db, query: string, limit = 50, kinds?: SearchHit['kind'][]): Promise<SearchHit[]> {
  const parts = normName(query)
    .split(' ')
    .filter((p) => p !== '');
  if (parts.length === 0) return [];
  const patterns = parts.map((p) => `%${p.replace(/[\\%_]/g, (ch) => '\\' + ch)}%`);
  const where = (column: string) => patterns.map(() => `${column} LIKE ? ESCAPE '\\'`).join(' AND ');

  const queries: { kind: SearchHit['kind']; sql: string }[] = [
    {
      kind: 'speaker',
      sql: `SELECT s.id, s.name AS label, NULL AS sub FROM speaker s
            WHERE ${where('s.norm_name')} ORDER BY s.norm_name, s.id`
    },
    {
      kind: 'character',
      sql: `SELECT ch.id, ch.name AS label, COALESCE(col.name, sw.title) AS sub
            FROM character ch ${JOIN_SCOPE_COLLECTION} ${JOIN_SCOPE_WORK}
            WHERE ${where('ch.norm_name')} ORDER BY ch.norm_name, ch.id`
    },
    {
      kind: 'work',
      sql: `SELECT w.id, w.title AS label, CAST(w.year AS TEXT) AS sub FROM work w
            WHERE ${where('w.search_text')} ORDER BY w.title COLLATE NOCASE, w.id`
    },
    {
      kind: 'collection',
      sql: `SELECT c.id, c.name AS label, NULL AS sub FROM collection c
            WHERE ${where('c.search_text')} ORDER BY c.name COLLATE NOCASE, c.id`
    }
  ];

  const hits: SearchHit[] = [];
  for (const { kind, sql } of queries) {
    if (kinds && !kinds.includes(kind)) continue;
    const remaining = limit - hits.length;
    if (remaining <= 0) break;
    const rows = await db.select<{ id: number; label: string; sub: string | null }>(`${sql} LIMIT ?`, [
      ...patterns,
      remaining
    ]);
    for (const r of rows) hits.push({ kind, id: r.id, label: r.label, sub: r.sub });
  }
  return hits;
}

/** Anzahl der Werke, Sprecher und Kollektionen in der lokalen DB (u. a. zur Erkennung einer leeren DB). */
export async function getDbSummary(db: Db): Promise<DbSummary> {
  const [w] = await db.select<{ n: number }>('SELECT COUNT(*) AS n FROM work');
  const [s] = await db.select<{ n: number }>('SELECT COUNT(*) AS n FROM speaker');
  const [c] = await db.select<{ n: number }>('SELECT COUNT(*) AS n FROM collection');
  return {
    works: Number(w?.n ?? 0),
    speakers: Number(s?.n ?? 0),
    collections: Number(c?.n ?? 0)
  };
}

/** Alle Werke, neueste zuerst (nach id), mit Gesehen-Status und Kollektion. */
export async function listWorks(db: Db): Promise<WorkListItem[]> {
  const rows = await db.select<{
    id: number;
    title: string;
    year: number | null;
    release_date: string | null;
    type: WorkKind;
    seen: number;
    collection_id: number | null;
    collection_name: string | null;
  }>(
    `SELECT w.id, w.title, w.year, w.release_date, w.type, w.seen, w.collection_id, col.name AS collection_name
     FROM work w LEFT JOIN collection col ON col.id = w.collection_id
     ORDER BY w.id DESC`
  );
  return rows.map((w) => ({
    id: w.id,
    title: w.title,
    year: w.year,
    releaseDate: w.release_date,
    type: w.type,
    seen: w.seen === 1,
    collectionId: w.collection_id,
    collectionName: w.collection_name
  }));
}

/** Alle vorhandenen Kollektionen, alphabetisch nach Name. */
export async function listCollections(db: Db): Promise<{ id: number; name: string }[]> {
  return db.select<{ id: number; name: string }>('SELECT id, name FROM collection ORDER BY name COLLATE NOCASE, id');
}

/** Zielseite (Kollektion oder Werk) und Sprecher zu Rollen-IDs, damit Suchtreffer direkt verlinkt werden können. */
export async function getCharacterTargets(db: Db, characterIds: number[]): Promise<Map<number, CharacterTarget>> {
  const out = new Map<number, CharacterTarget>();
  if (characterIds.length === 0) return out;
  const marks = characterIds.map(() => '?').join(', ');
  const chars = await db.select<{ id: number; scope: string }>(
    `SELECT id, scope FROM character WHERE id IN (${marks})`,
    characterIds
  );
  const speakers = await db.select<{ character_id: number; id: number; name: string }>(
    `SELECT DISTINCT c.character_id, s.id, s.name
     FROM credit c JOIN speaker s ON s.id = c.speaker_id
     WHERE c.character_id IN (${marks}) AND c.hidden = 0
     ORDER BY s.norm_name, s.id`,
    characterIds
  );
  const byChar = new Map<number, { id: number; name: string }[]>();
  for (const sp of speakers) {
    const list = byChar.get(sp.character_id) ?? [];
    list.push({ id: sp.id, name: sp.name });
    byChar.set(sp.character_id, list);
  }
  for (const ch of chars) {
    const isCollection = ch.scope.startsWith('c:');
    const targetId = Number(ch.scope.slice(2));
    if (!Number.isFinite(targetId)) continue;
    out.set(ch.id, {
      characterId: ch.id,
      targetKind: isCollection ? 'collection' : 'work',
      targetId,
      speakers: byChar.get(ch.id) ?? []
    });
  }
  return out;
}

/**
 * Andere Rolle im selben Scope, mit der eine Umbenennung von `characterId` zu `newName` zusammenfallen würde
 * (gleicher normalisierter Name), sonst null.
 */
export async function findRenameTarget(
  db: Db,
  characterId: number,
  newName: string
): Promise<{ id: number; name: string } | null> {
  const norm = normName(newName);
  if (!norm) return null;
  const rows = await db.select<{ id: number; name: string }>(
    `SELECT c.id, c.name FROM character c
     WHERE c.scope = (SELECT scope FROM character WHERE id = ?) AND c.norm_name = ? AND c.id <> ?
     LIMIT 1`,
    [characterId, norm, characterId]
  );
  return rows[0] ?? null;
}
