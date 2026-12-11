import type { Db } from '$lib/db/db';
import type { SourceId, WorkKind } from '$lib/sources/types';
import { normName, normTitle } from '$lib/text/normalize';
import type {
  CastRow,
  CharacterTarget,
  CollectionView,
  DbSummary,
  RoleEntry,
  RoleWork,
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
  RoleWork,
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

// ---------- Rollen-Details ----------

/** Werkangaben, von denen die Details abhängen. */
export interface DetailWork {
  title: string;
  type: WorkKind;
  anisearchMappings: number;
  synchronkarteiMappings: number;
}

/** Ein Credit eines Paars (Rolle, Sprecher) in einem Werk; source null = manuell. */
export interface DetailCredit {
  source: SourceId | null;
  mappingId: number | null;
  mappingTitle: string | null;
  versionLabel: string | null;
  rawRole: string;
}

const isWordChar = (ch: string | undefined) => ch != null && /[\p{L}\p{N}]/u.test(ch);

/**
 * Rest von `text` hinter dem (per `norm` verglichenen) Präfix `prefix`, nur an einer Wortgrenze;
 * null, wenn `text` nicht so beginnt. Der kürzeste passende Schnitt gewinnt, damit z. B. „(2011)“ seine Klammer behält.
 */
function afterPrefix(text: string, prefix: string, norm: (s: string) => string): string | null {
  const target = norm(prefix);
  if (target === '') return null;
  for (let i = 1; i <= text.length; i++) {
    if (norm(text.slice(0, i)) !== target) continue;
    if (isWordChar(text[i - 1]) && isWordChar(text[i])) return null;
    return text.slice(i);
  }
  return null;
}

/**
 * Automatische Details zu (Werk, Rolle, Sprecher) aus den Credits des Paars, in dieser Reihenfolge:
 * aniSearch-Staffeln (nur bei ≥ 2 aniSearch-Zuordnungen: Zuordnungstitel ohne Werktitel; gleicher Titel bei
 * einer Serie → „Staffel 1“; nach Zuordnung sortiert), Synchronkartei-Fassungen (nur bei ≥ 2 Fassungen),
 * Zusätze der Synchronkartei-/Spielestimmen-Rohrolle („2. Stimme“, sonst „als <Rohrolle>“; nur wenn die Rolle
 * im Werk `roleSpeakers` ≥ 2 sichtbare Sprecher hat, also wirklich umbesetzt/geteilt ist). Ohne Dubletten.
 * `seasonsOnlyIfRecast` beschränkt auch die Staffeln darauf (Werk- und Kollektionsseite; die Sprecher-Seite nennt sie immer).
 */
export function creditDetails(
  work: DetailWork,
  characterName: string,
  credits: DetailCredit[],
  roleSpeakers: number,
  seasonsOnlyIfRecast = false
): string[] {
  const seasons: string[] = [];
  const versions: string[] = [];
  const roles: string[] = [];
  const add = (list: string[], value: string) => {
    if (value !== '' && !list.includes(value)) list.push(value);
  };

  // Eine einzige aniSearch-Zuordnung unterscheidet nichts (Rest wäre z. B. nur „(2011)“).
  // Spricht der Sprecher die Rolle in allen aniSearch-Staffeln des Werks, sagen die Staffeln nichts aus.
  const aniMappings = new Set(credits.filter((c) => c.source === 'anisearch').map((c) => c.mappingId));
  const allSeasons = aniMappings.size >= work.anisearchMappings;
  const showSeasons = work.anisearchMappings >= 2 && !allSeasons && (roleSpeakers >= 2 || !seasonsOnlyIfRecast);
  const ani = credits
    .filter((c) => showSeasons && c.source === 'anisearch' && c.mappingTitle != null)
    .sort((a, b) => (a.mappingId ?? 0) - (b.mappingId ?? 0));
  for (const c of ani) {
    const title = c.mappingTitle!.trim();
    const rest = afterPrefix(title, work.title, normTitle);
    if (rest == null) {
      // Titel ohne erkennbaren Werktitel: voll nennen, damit die Staffeln unterscheidbar bleiben.
      add(seasons, title);
      continue;
    }
    const remainder = rest.replace(/^[\s:\-–—]+/u, '').trim();
    if (remainder !== '') add(seasons, remainder);
    else if (work.type === 'serie') add(seasons, 'Staffel 1');
  }

  for (const c of credits) {
    if (c.source === 'synchronkartei' && c.versionLabel != null && work.synchronkarteiMappings >= 2)
      add(versions, c.versionLabel);
    if (roleSpeakers < 2 || (c.source !== 'synchronkartei' && c.source !== 'spielestimmen')) continue;
    const raw = c.rawRole.trim();
    if (normName(raw) === normName(characterName)) continue;
    const rest = afterPrefix(raw, characterName, normName);
    if (rest == null) add(roles, `als ${raw}`);
    else add(roles, rest.replace(/^[\s()[\]{}<>,;:/|\-–—]+|[\s()[\]{}<>,;:/|\-–—]+$/gu, ''));
  }

  return [...seasons, ...versions, ...roles];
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
  raw_role: string;
  mapping_title: string | null;
  ani_count: number;
  sk_count: number;
  role_speakers: number;
}

/** Anzahl der sichtbaren Sprecher der Rolle des Credits `c` in dessen Werk (für creditDetails). */
const ROLE_SPEAKERS = `(SELECT COUNT(DISTINCT y.speaker_id) FROM credit y
         WHERE y.work_id = c.work_id AND y.character_id = c.character_id AND y.hidden = 0) AS role_speakers`;

/** Anzahl der aniSearch- bzw. Synchronkartei-Zuordnungen des Werks (für creditDetails). */
const MAPPING_COUNTS = `(SELECT COUNT(*) FROM source_mapping x WHERE x.work_id = w.id AND x.source = 'anisearch') AS ani_count,
       (SELECT COUNT(*) FROM source_mapping x WHERE x.work_id = w.id AND x.source = 'synchronkartei') AS sk_count`;

function detailWork(r: { title: string; type: WorkKind; ani_count: number; sk_count: number }): DetailWork {
  return {
    title: r.title,
    type: r.type,
    anisearchMappings: Number(r.ani_count),
    synchronkarteiMappings: Number(r.sk_count)
  };
}

function detailCredit(r: {
  mapping_id: number | null;
  source: SourceId | null;
  mapping_title: string | null;
  version_label: string | null;
  raw_role: string;
}): DetailCredit {
  return {
    source: r.mapping_id == null ? null : r.source,
    mappingId: r.mapping_id,
    mappingTitle: r.mapping_title,
    versionLabel: r.version_label,
    rawRole: r.raw_role
  };
}

/** Notizen als Map `${work_id}:${character_id}:${speaker_id}` → Text. */
function noteMap(
  rows: { work_id: number; character_id: number; speaker_id: number; note: string }[]
): Map<string, string> {
  return new Map(rows.map((n) => [`${n.work_id}:${n.character_id}:${n.speaker_id}`, n.note]));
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

/**
 * Ein Eintrag je Rolle; Werke dedupliziert, jüngstes zuerst, mit Details und Notiz des Sprechers.
 * Fassungen (auch in den Details) nur aus Credits, die labelFrom erfüllen.
 */
function buildEntries(
  credits: SpeakerCredit[],
  speakerId: number,
  notes: Map<string, string>,
  labelFrom: (c: SpeakerCredit) => boolean = () => true
): RoleEntry[] {
  const entries = new Map<number, RoleEntry>();
  const pairCredits = new Map<string, SpeakerCredit[]>();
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
      e.works.push({
        id: c.work_id,
        title: c.title,
        year: c.year,
        releaseDate: c.release_date,
        type: c.type,
        details: [],
        note: notes.get(`${c.work_id}:${c.character_id}:${speakerId}`) ?? null
      });
    }
    if (c.version_label != null && labelFrom(c) && !e.versionLabels.includes(c.version_label)) {
      e.versionLabels.push(c.version_label);
    }
    const pair = `${c.character_id}:${c.work_id}`;
    pairCredits.set(pair, [...(pairCredits.get(pair) ?? []), c]);
  }
  for (const e of entries.values()) {
    for (const w of e.works) {
      const list = pairCredits.get(`${e.characterId}:${w.id}`)!;
      w.details = creditDetails(
        detailWork(list[0]),
        e.characterName,
        list.map((c) => detailCredit({ ...c, version_label: labelFrom(c) ? c.version_label : null })),
        Number(list[0].role_speakers)
      );
    }
    e.works.sort(byYearDesc);
  }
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

function groupByType(
  credits: SpeakerCredit[],
  speakerId: number,
  notes: Map<string, string>,
  labelFrom?: (c: SpeakerCredit) => boolean
): TypeGroups {
  const groups: TypeGroups = { film: [], serie: [], spiel: [] };
  for (const type of ['film', 'serie', 'spiel'] as const) {
    const ofType = credits.filter((c) => c.type === type);
    groups[type] = sortEntries(buildEntries(ofType, speakerId, notes, labelFrom));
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
       c.mapping_id, m.source, mm.source AS my_source, m.version_label, c.is_main,
       c.raw_role, m.title AS mapping_title, ${MAPPING_COUNTS}, ${ROLE_SPEAKERS}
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
  const notes = noteMap(
    await db.select<{ work_id: number; character_id: number; speaker_id: number; note: string }>(
      'SELECT work_id, character_id, speaker_id, note FROM role_note WHERE speaker_id = ?',
      [speakerId]
    )
  );
  const knownIds = new Set(knownRows.map((k) => k.id));
  const known = buildEntries(
    credits.filter((c) => knownIds.has(c.character_id)),
    speakerId,
    notes
  );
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
    seen: groupByType(rest.filter(isSeen), speakerId, notes, creditSeen),
    other: groupByType(
      rest.filter((c) => !isSeen(c)),
      speakerId,
      notes
    )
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
    mapping_title: string | null;
  }>(
    `SELECT c.id, c.character_id, ch.name AS character_name, c.speaker_id, s.name AS speaker_name,
       c.is_main, c.hidden, c.mapping_id, m.source, m.version_label, c.raw_role, c.raw_speaker,
       m.title AS mapping_title,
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

  const notes = noteMap(
    await db.select<{ work_id: number; character_id: number; speaker_id: number; note: string }>(
      'SELECT work_id, character_id, speaker_id, note FROM role_note WHERE work_id = ?',
      [workId]
    )
  );
  const forDetails: DetailWork = {
    title: work.title,
    type: work.type,
    anisearchMappings: mappings.filter((m) => m.source === 'anisearch').length,
    synchronkarteiMappings: mappings.filter((m) => m.source === 'synchronkartei').length
  };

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
    rows: castRows(credits, correctedFrom, forDetails, (row) => notes.get(`${workId}:${row}`) ?? null),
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
    raw_role: string;
    mapping_title: string | null;
  }[],
  correctedFrom: Map<number, string>,
  work: DetailWork,
  noteOf: (characterAndSpeaker: string) => string | null
): CastRow[] {
  const rows = new Map<string, CastRow>();
  const rowCredits = new Map<string, DetailCredit[]>();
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
        correctedFrom: null,
        details: [],
        // Die Notiz gehört zur sichtbaren Zeile; eine ausgeblendete trägt sie nur, wenn es keine sichtbare gibt.
        note: null
      };
      rows.set(key, row);
      rowCredits.set(key, []);
    }
    rowCredits.get(key)!.push(detailCredit(c));
    const source = c.mapping_id == null ? 'manual' : c.source;
    if (source != null && !row.sources.includes(source)) row.sources.push(source);
    if (c.version_label != null && !row.versionLabels.includes(c.version_label))
      row.versionLabels.push(c.version_label);
    if (c.is_main === 1) row.isMain = true;
    if (c.mapping_id == null && row.manualCreditId == null) row.manualCreditId = c.id;
    row.creditIds.push(c.id);
    if (row.correctedFrom == null) row.correctedFrom = correctedFrom.get(c.id) ?? null;
  }
  // Sichtbare Sprecher je Rolle: Rollen-Zusätze nur bei echter Umbesetzung (≥ 2 Sprecher).
  const roleSpeakers = new Map<number, Set<number>>();
  for (const c of credits) {
    if (c.hidden === 1) continue;
    const set = roleSpeakers.get(c.character_id) ?? new Set<number>();
    set.add(c.speaker_id);
    roleSpeakers.set(c.character_id, set);
  }
  for (const row of rows.values()) {
    row.sources.sort((a, b) => ROW_SOURCE_ORDER.indexOf(a) - ROW_SOURCE_ORDER.indexOf(b));
    row.details = creditDetails(
      work,
      row.characterName,
      rowCredits.get(row.key)!,
      roleSpeakers.get(row.characterId)?.size ?? 0,
      true
    );
    const pair = `${row.characterId}:${row.speakerId}`;
    if (!row.hidden || !rows.has(`${pair}:0`)) row.note = noteOf(pair);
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
  const speakerCredits = await db.select<{
    character_id: number;
    speaker_id: number;
    work_id: number;
    title: string;
    year: number | null;
    release_date: string | null;
    type: WorkKind;
    mapping_id: number | null;
    source: SourceId | null;
    mapping_title: string | null;
    version_label: string | null;
    raw_role: string;
    ani_count: number;
    sk_count: number;
    role_speakers: number;
  }>(
    `SELECT c.character_id, c.speaker_id, c.work_id, w.title, w.year, w.release_date, w.type,
       c.mapping_id, m.source, m.title AS mapping_title, m.version_label, c.raw_role, ${MAPPING_COUNTS},
       ${ROLE_SPEAKERS}
     FROM credit c JOIN work w ON w.id = c.work_id JOIN character ch ON ch.id = c.character_id
     LEFT JOIN source_mapping m ON m.id = c.mapping_id
     WHERE ch.scope = ? AND c.hidden = 0
     ORDER BY c.id`,
    [scope]
  );
  const notes = noteMap(
    await db.select<{ work_id: number; character_id: number; speaker_id: number; note: string }>(
      `SELECT n.work_id, n.character_id, n.speaker_id, n.note
       FROM role_note n JOIN character ch ON ch.id = n.character_id WHERE ch.scope = ?`,
      [scope]
    )
  );
  // Werke je (Rolle, Sprecher), jeweils mit den Credits des Paars für die Details.
  const pairWorks = new Map<string, Map<number, typeof speakerCredits>>();
  for (const c of speakerCredits) {
    const pair = `${c.character_id}:${c.speaker_id}`;
    let byWork = pairWorks.get(pair);
    if (!byWork) pairWorks.set(pair, (byWork = new Map()));
    byWork.set(c.work_id, [...(byWork.get(c.work_id) ?? []), c]);
  }
  const worksOf = (characterId: number, characterName: string, speakerId: number): RoleWork[] =>
    [...(pairWorks.get(`${characterId}:${speakerId}`)?.values() ?? [])]
      .map((list) => {
        const w = list[0];
        return {
          id: w.work_id,
          title: w.title,
          year: w.year,
          releaseDate: w.release_date,
          type: w.type,
          details: creditDetails(detailWork(w), characterName, list.map(detailCredit), Number(w.role_speakers), true),
          note: notes.get(`${w.work_id}:${characterId}:${speakerId}`) ?? null
        };
      })
      .sort(compareRelease);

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
          works: worksOf(ch.id, ch.name, s.id)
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

/**
 * Umbenennungsregeln, die auf den Namen der Rolle zeigen (die Spur früherer Zusammenführungen), ohne die
 * reine Schreibweisen-Regel der Rolle selbst. fromName: Rohname eines Credits mit dieser Norm, sonst from_norm.
 */
export async function listMergedNames(db: Db, characterId: number): Promise<{ ruleId: number; fromName: string }[]> {
  const chars = await db.select<{ scope: string; norm_name: string }>(
    'SELECT scope, norm_name FROM character WHERE id = ?',
    [characterId]
  );
  if (chars.length === 0) return [];
  const { scope, norm_name: own } = chars[0];
  const rules = await db.select<{ id: number; from_norm: string; to_name: string }>(
    'SELECT id, from_norm, to_name FROM rename_rule WHERE scope = ? ORDER BY id',
    [scope]
  );
  const mine = rules.filter((r) => r.from_norm !== own && normName(r.to_name) === own);
  if (mine.length === 0) return [];

  // Rohnamen der Credits im Scope (Rolle der Kollektion bzw. des Werks) zur Anzeige.
  const raws = await db.select<{ raw_role: string }>(
    `SELECT DISTINCT c.raw_role FROM credit c JOIN work w ON w.id = c.work_id
     WHERE ? = CASE WHEN w.collection_id IS NOT NULL THEN 'c:' || w.collection_id ELSE 'w:' || w.id END
     ORDER BY c.raw_role`,
    [scope]
  );
  const display = new Map<string, string>();
  for (const r of raws) {
    const n = normName(r.raw_role);
    if (!display.has(n)) display.set(n, r.raw_role);
  }
  return mine.map((r) => ({ ruleId: r.id, fromName: display.get(r.from_norm) ?? r.from_norm }));
}
