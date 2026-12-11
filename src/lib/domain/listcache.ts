import type { Db } from '$lib/db/db';
import { CancelledError, type CancelSignal, type MetaHit, type TvdbClient } from '$lib/meta/tvdb';

interface MemberRow {
  list_id: string;
  kind: 'movie' | 'series';
  external_id: string;
  title: string;
  original_title: string | null;
  year: number | null;
  image_url: string | null;
  release_date: string | null;
}

function toHit(r: MemberRow): MetaHit {
  return {
    provider: 'tvdb',
    externalId: r.external_id,
    kind: r.kind,
    title: r.title,
    originalTitle: r.original_title,
    year: r.year == null ? null : Number(r.year),
    imageUrl: r.image_url,
    releaseDate: r.release_date
  };
}

/** Zwischengespeicherter Treffer aus irgendeiner geholten TVDB-Liste, sonst null. */
export async function getCachedHit(db: Db, kind: MetaHit['kind'], externalId: string): Promise<MetaHit | null> {
  const rows = await db.select<MemberRow>(
    `SELECT list_id, kind, external_id, title, original_title, year, image_url, release_date
     FROM tvdb_list_member WHERE kind = ? AND external_id = ? LIMIT 1`,
    [kind, externalId]
  );
  return rows.length > 0 ? toHit(rows[0]) : null;
}

// Film- und Serien-ids sind getrennte id-Räume.
function keyOf(m: { kind: string; externalId: string }): string {
  return `${m.kind}:${m.externalId}`;
}

async function tvdbListIds(db: Db, collectionId: number): Promise<string[]> {
  const refs = await db.select<{ external_id: string }>(
    "SELECT external_id FROM collection_ref WHERE collection_id = ? AND provider = 'tvdb' ORDER BY id",
    [collectionId]
  );
  return refs.map((r) => r.external_id);
}

async function localKeys(db: Db): Promise<Set<string>> {
  const rows = await db.select<{ tvdb_id: string; tvdb_kind: string }>(
    'SELECT tvdb_id, tvdb_kind FROM work WHERE tvdb_id IS NOT NULL AND tvdb_kind IS NOT NULL'
  );
  return new Set(rows.map((r) => keyOf({ kind: r.tvdb_kind, externalId: r.tvdb_id })));
}

/** Hängt die noch nicht gesehenen, nicht lokalen Treffer an `out` an. */
function collectMissing(hits: MetaHit[], local: Set<string>, seen: Set<string>, out: MetaHit[]): void {
  for (const h of hits) {
    const key = keyOf(h);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!local.has(key)) out.push(h);
  }
}

/**
 * Zwischengespeicherte Mitglieder aller TVDB-Listen der Kollektion ohne lokales Werk (nur lesend).
 * `complete` heißt: jede Liste wurde schon einmal geholt; nur dann ist `fetchedAt` (der älteste Stand) gesetzt.
 */
export async function getCachedMissing(
  db: Db,
  collectionId: number
): Promise<{ items: MetaHit[]; fetchedAt: string | null; complete: boolean }> {
  const listIds = await tvdbListIds(db, collectionId);
  const local = await localKeys(db);
  const seen = new Set<string>();
  const items: MetaHit[] = [];
  let fetchedAt: string | null = null;
  let complete = true;
  for (const listId of listIds) {
    const lists = await db.select<{ fetched_at: string }>('SELECT fetched_at FROM tvdb_list WHERE list_id = ?', [
      listId
    ]);
    if (lists.length === 0) complete = false;
    else if (fetchedAt == null || lists[0].fetched_at < fetchedAt) fetchedAt = lists[0].fetched_at;

    const rows = await db.select<MemberRow>(
      `SELECT list_id, kind, external_id, title, original_title, year, image_url, release_date
       FROM tvdb_list_member WHERE list_id = ? ORDER BY position`,
      [listId]
    );
    collectMissing(
      rows.map(toHit),
      local,
      seen,
      items
    );
  }
  if (!complete) fetchedAt = null;
  return { items, fetchedAt, complete };
}

/**
 * Holt die Mitglieder aller TVDB-Listen der Kollektion – Listen nacheinander, Mitglieder parallel –,
 * ohne in die Datenbank zu schreiben. Ein `signal` bricht ab (`CancelledError`), auch zwischen den Listen. `onProgress` meldet den Fortschritt; `total` wächst, sobald die
 * Größe der nächsten Liste bekannt ist, `missing` enthält die bisher bekannten Treffer ohne lokales Werk.
 */
export async function fetchCollectionLists(
  db: Db,
  tvdb: TvdbClient,
  collectionId: number,
  onProgress?: (p: { done: number; total: number; missing: MetaHit[] }) => void,
  signal?: CancelSignal
): Promise<{ listId: string; members: MetaHit[] }[]> {
  const listIds = await tvdbListIds(db, collectionId);
  const local = await localKeys(db);

  const results: { listId: string; members: MetaHit[] }[] = [];
  // Stand der fertigen Listen (in Listenreihenfolge).
  const doneSeen = new Set<string>();
  const doneMissing: MetaHit[] = [];
  let doneCount = 0;
  let failed = false;

  for (const listId of listIds) {
    if (signal?.cancelled()) throw new CancelledError();
    // Treffer der laufenden Liste in Ankunftsreihenfolge.
    const arrived: MetaHit[] = [];
    // Größe der laufenden Liste in Einträgen (inkl. übersprungener), wie von listMembers gemeldet.
    let listTotal = 0;
    let members: MetaHit[];
    try {
      members = await tvdb.listMembers(listId, (done, total, hit) => {
        // Nach einem Fehler laufen parallele Abfragen noch zu Ende – ihre Meldungen sind hinfällig.
        if (failed || !onProgress) return;
        listTotal = total;
        if (hit) arrived.push(hit);
        const missing = [...doneMissing];
        collectMissing(arrived, local, new Set(doneSeen), missing);
        onProgress({ done: doneCount + done, total: doneCount + total, missing });
      }, signal);
    } catch (e) {
      failed = true;
      throw e;
    }
    collectMissing(members, local, doneSeen, doneMissing);
    doneCount += listTotal;
    results.push({ listId, members });
  }
  return results;
}

/**
 * Ersetzt den gespeicherten Stand einer TVDB-Liste und trägt fehlende Erscheinungsdaten lokaler Werke nach.
 * Ein vorhandenes release_date bleibt unangetastet.
 */
export async function storeListMembers(db: Db, listId: string, members: MetaHit[]): Promise<void> {
  await db.execute('DELETE FROM tvdb_list_member WHERE list_id = ?', [listId]);
  for (const [i, m] of members.entries()) {
    await db.execute(
      `INSERT OR IGNORE INTO tvdb_list_member
         (list_id, kind, external_id, title, original_title, year, image_url, release_date, position)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [listId, m.kind, m.externalId, m.title, m.originalTitle, m.year, m.imageUrl, m.releaseDate, i]
    );
  }
  await db.execute(
    'INSERT INTO tvdb_list (list_id, fetched_at) VALUES (?, ?) ON CONFLICT (list_id) DO UPDATE SET fetched_at = excluded.fetched_at',
    [listId, new Date().toISOString()]
  );
  for (const m of members) {
    if (m.releaseDate == null) continue;
    await db.execute('UPDATE work SET release_date = ? WHERE tvdb_kind = ? AND tvdb_id = ? AND release_date IS NULL', [
      m.releaseDate,
      m.kind,
      m.externalId
    ]);
  }
}
