import type { Db } from '$lib/db/db';
import type { TvdbClient } from '$lib/meta/tvdb';
import type { SourceAdapter, SourceId, SourceWorkPage } from '$lib/sources/types';
import { errorMessage } from '$lib/errors';
import { normName } from '$lib/text/normalize';
import { resolveCharacter, resolveSpeaker, scopeOf } from './resolve';

export interface ImportResult {
  mappingId: number;
  credits: number;
  error: string | null;
}

type Adapters = Partial<Record<SourceId, SourceAdapter>>;

interface MappingRow {
  id: number;
  work_id: number;
  source: SourceId;
  url: string;
  collection_id: number | null;
  work_type: string;
}

export const EMPTY_IMPORT_ERROR = 'Keine Besetzung gefunden – Seitenstruktur geändert?';

/** Schlüssel, über den ein Override am Rohtupel eines gescrapten Credits hängt. */
export function overrideKey(rawRole: string, rawSpeaker: string): { roleNorm: string; speakerNorm: string } {
  return { roleNorm: normName(rawRole), speakerNorm: normName(rawSpeaker) };
}

async function fail(db: Db, mappingId: number, error: string): Promise<ImportResult> {
  await db.execute('UPDATE source_mapping SET last_error = ? WHERE id = ?', [error, mappingId]);
  return { mappingId, credits: 0, error };
}

/**
 * Holt die Besetzung einer Quell-Zuordnung neu und ersetzt deren gescrapte Credits.
 * Reihenfolge: neue Generation einfügen, dann alte löschen, dann aufräumen – ein Abbruch verliert nichts.
 * Bei einem Fehler (auch: leere Seite, obwohl schon Credits da sind) wird last_error gesetzt und nichts
 * Bisheriges gelöscht.
 */
export async function importMapping(db: Db, adapters: Adapters, mappingId: number): Promise<ImportResult> {
  const rows = await db.select<MappingRow>(
    `SELECT m.id, m.work_id, m.source, m.url, w.collection_id, w.type AS work_type
     FROM source_mapping m JOIN work w ON w.id = m.work_id WHERE m.id = ?`,
    [mappingId]
  );
  if (rows.length === 0) return { mappingId, credits: 0, error: `Zuordnung ${mappingId} nicht gefunden` };
  const mapping = rows[0];

  let page: SourceWorkPage;
  try {
    const adapter = adapters[mapping.source];
    if (!adapter) throw new Error(`Keine Quelle „${mapping.source}“ verfügbar`);
    page = await adapter.fetchWork(mapping.url);
  } catch (e) {
    return await fail(db, mappingId, errorMessage(e));
  }

  let gen = 0;
  let oldDeleted = false;
  try {
    const existing = await db.select<{ n: number; gen: number }>(
      'SELECT COUNT(*) AS n, COALESCE(MAX(import_gen), 0) AS gen FROM credit WHERE mapping_id = ?',
      [mappingId]
    );
    // Eine leere Seite bei bisher vorhandener Besetzung ist eher ein Parserproblem als eine echte Änderung.
    if (page.credits.length === 0 && Number(existing[0].n) > 0) return await fail(db, mappingId, EMPTY_IMPORT_ERROR);
    gen = Number(existing[0].gen) + 1;

    const scope = scopeOf({ id: mapping.work_id, collection_id: mapping.collection_id });

    for (const c of page.credits) {
      const characterId = await resolveCharacter(db, scope, c.roleName);
      if (c.imageUrl != null) {
        await db.execute('UPDATE character SET image_url = ? WHERE id = ? AND image_url IS NULL', [
          c.imageUrl,
          characterId
        ]);
      }
      const speakerId = await resolveSpeaker(db, c.speakerName, c.speakerUrl, mapping.source);
      const isMainSource = c.isMain == null ? null : c.isMain ? 1 : 0;
      const r = await db.execute(
        `INSERT INTO credit (work_id, mapping_id, import_gen, character_id, speaker_id, raw_role, raw_speaker,
           raw_speaker_url, is_main_source, is_main, hidden, position)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [
          mapping.work_id,
          mappingId,
          gen,
          characterId,
          speakerId,
          c.roleName,
          c.speakerName,
          c.speakerUrl,
          isMainSource,
          isMainSource ?? 0,
          c.position
        ]
      );
      await applyOverride(db, r.lastInsertId);
      if (await inheritRowOverride(db, r.lastInsertId, mapping.source)) await applyOverride(db, r.lastInsertId);
    }

    await db.execute('DELETE FROM credit WHERE mapping_id = ? AND import_gen <> ?', [mappingId, gen]);
    oldDeleted = true;
    await db.execute(
      'UPDATE source_mapping SET version_label = ?, title = ?, last_fetched_at = ?, last_error = NULL WHERE id = ?',
      [page.versionLabel, page.title, new Date().toISOString(), mappingId]
    );
    if (mapping.work_type === 'spiel') {
      try {
        await fillGameFields(db, mapping.work_id, page);
      } catch {
        // Der Import selbst ist gelungen; fehlende Werkfelder werden beim nächsten Aktualisieren erneut versucht.
      }
    }
    await cleanupOrphans(db);
    return { mappingId, credits: page.credits.length, error: null };
  } catch (e) {
    const error = errorMessage(e);
    try {
      // Halb eingefügte neue Generation verwerfen, solange die alte noch vollständig da ist.
      if (gen > 0 && !oldDeleted) {
        await db.execute('DELETE FROM credit WHERE mapping_id = ? AND import_gen = ?', [mappingId, gen]);
        await cleanupOrphans(db);
      }
      return await fail(db, mappingId, error);
    } catch {
      return { mappingId, credits: 0, error };
    }
  }
}

/** Spielestimmen-Metadaten füllen nur leere Werkfelder; vom Nutzer Gesetztes bleibt unberührt. */
async function fillGameFields(db: Db, workId: number, page: SourceWorkPage): Promise<void> {
  if (page.year != null)
    await db.execute('UPDATE work SET year = ? WHERE id = ? AND year IS NULL', [page.year, workId]);
  if (page.releaseDate) {
    await db.execute('UPDATE work SET release_date = ? WHERE id = ? AND release_date IS NULL', [
      page.releaseDate,
      workId
    ]);
  }
  if (page.originalTitle) {
    await db.execute('UPDATE work SET original_title = ? WHERE id = ? AND original_title IS NULL', [
      page.originalTitle,
      workId
    ]);
  }
}

/**
 * Aktualisiert alle Quell-Zuordnungen eines Werks nacheinander; ein Fehler stoppt die übrigen nicht.
 * Mit `tvdb` wird danach ein fehlendes Erscheinungsdatum nachgetragen (Fehler dabei werden ignoriert).
 */
export async function refreshWork(
  db: Db,
  adapters: Adapters,
  workId: number,
  tvdb?: TvdbClient
): Promise<ImportResult[]> {
  const mappings = await db.select<{ id: number }>('SELECT id FROM source_mapping WHERE work_id = ? ORDER BY id', [
    workId
  ]);
  const results: ImportResult[] = [];
  for (const m of mappings) {
    results.push(await importMapping(db, adapters, m.id));
  }
  if (tvdb) await backfillReleaseDate(db, tvdb, workId);
  return results;
}

async function backfillReleaseDate(db: Db, tvdb: TvdbClient, workId: number): Promise<void> {
  try {
    const rows = await db.select<{ tvdb_id: string; tvdb_kind: 'movie' | 'series' }>(
      `SELECT tvdb_id, tvdb_kind FROM work
       WHERE id = ? AND tvdb_id IS NOT NULL AND tvdb_kind IS NOT NULL AND release_date IS NULL`,
      [workId]
    );
    if (rows.length === 0) return;
    const hit = await tvdb.details(rows[0].tvdb_kind, rows[0].tvdb_id);
    if (hit?.releaseDate == null) return;
    await db.execute('UPDATE work SET release_date = ? WHERE id = ? AND release_date IS NULL', [
      hit.releaseDate,
      workId
    ]);
  } catch {
    // Ohne API-Key oder Netz bleibt das Datum einfach leer; die Importergebnisse sind davon unabhängig.
  }
}

/**
 * Wendet das Override zum Rohtupel (Werk, Quelle, Rolle, Sprecher) auf einen gescrapten Credit an.
 * Ohne Override (bzw. für nicht gesetzte Felder) gelten die Quellwerte. Manuelle Credits bleiben unberührt.
 */
export async function applyOverride(db: Db, creditId: number): Promise<void> {
  const rows = await db.select<{ work_id: number; source: string; raw_role: string; raw_speaker: string }>(
    `SELECT c.work_id, m.source, c.raw_role, c.raw_speaker
     FROM credit c JOIN source_mapping m ON m.id = c.mapping_id WHERE c.id = ?`,
    [creditId]
  );
  if (rows.length === 0) return;
  const c = rows[0];
  const key = overrideKey(c.raw_role, c.raw_speaker);
  const overrides = await db.select<{ hidden: number | null; speaker_id: number | null; is_main: number | null }>(
    `SELECT hidden, speaker_id, is_main FROM credit_override
     WHERE work_id = ? AND source = ? AND role_norm = ? AND speaker_norm = ?`,
    [c.work_id, c.source, key.roleNorm, key.speakerNorm]
  );
  const o = overrides[0];
  await db.execute(
    `UPDATE credit SET hidden = COALESCE(?, 0), is_main = COALESCE(?, is_main_source, 0),
       speaker_id = COALESCE(?, speaker_id) WHERE id = ?`,
    [o?.hidden ?? null, o?.is_main ?? null, o?.speaker_id ?? null, creditId]
  );
}

/**
 * Neue Quelle in einer zusammengeführten Zeile: Hat das Rohtupel dieses Credits noch kein Override, aber ein
 * anderer gescrapter Credit des Werks mit derselben Rolle und demselben Sprecher eines mit „ausgeblendet“ oder
 * „Hauptrolle“, werden diese Werte (nicht der Sprecher) für das neue Tupel übernommen. Manuelle Credits zählen
 * nicht. Gibt true zurück, wenn ein Override angelegt wurde.
 */
async function inheritRowOverride(db: Db, creditId: number, source: SourceId): Promise<boolean> {
  const rows = await db.select<{
    work_id: number;
    character_id: number;
    speaker_id: number;
    raw_role: string;
    raw_speaker: string;
  }>('SELECT work_id, character_id, speaker_id, raw_role, raw_speaker FROM credit WHERE id = ?', [creditId]);
  if (rows.length === 0) return false;
  const c = rows[0];
  const key = overrideKey(c.raw_role, c.raw_speaker);
  const own = await db.select(
    'SELECT 1 FROM credit_override WHERE work_id = ? AND source = ? AND role_norm = ? AND speaker_norm = ?',
    [c.work_id, source, key.roleNorm, key.speakerNorm]
  );
  if (own.length > 0) return false;

  const others = await db.select<{ source: string; raw_role: string; raw_speaker: string }>(
    `SELECT m.source, o.raw_role, o.raw_speaker
     FROM credit o JOIN source_mapping m ON m.id = o.mapping_id
     WHERE o.work_id = ? AND o.character_id = ? AND o.speaker_id = ? AND o.id <> ?
     ORDER BY o.id`,
    [c.work_id, c.character_id, c.speaker_id, creditId]
  );
  for (const other of others) {
    const k = overrideKey(other.raw_role, other.raw_speaker);
    const found = await db.select<{ hidden: number | null; is_main: number | null }>(
      `SELECT hidden, is_main FROM credit_override
       WHERE work_id = ? AND source = ? AND role_norm = ? AND speaker_norm = ?
         AND (hidden IS NOT NULL OR is_main IS NOT NULL)`,
      [c.work_id, other.source, k.roleNorm, k.speakerNorm]
    );
    if (found.length === 0) continue;
    await db.execute(
      `INSERT INTO credit_override (work_id, source, role_norm, speaker_norm, hidden, speaker_id, is_main)
       VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      [c.work_id, source, key.roleNorm, key.speakerNorm, found[0].hidden, found[0].is_main]
    );
    return true;
  }
  return false;
}

/** Entfernt Rollen und Sprecher ohne Credits und ohne Nutzerdaten (samt speaker_ref). */
export async function cleanupOrphans(db: Db): Promise<void> {
  await db.execute(
    `DELETE FROM character WHERE id NOT IN (SELECT character_id FROM credit)
       AND id NOT IN (SELECT character_id FROM known_role)
       AND id NOT IN (SELECT character_id FROM role_note)`
  );
  const orphanSpeakers = `SELECT id FROM speaker WHERE id NOT IN (SELECT speaker_id FROM credit)
       AND id NOT IN (SELECT speaker_id FROM known_role)
       AND id NOT IN (SELECT speaker_id FROM role_note)
       AND id NOT IN (SELECT speaker_id FROM credit_override WHERE speaker_id IS NOT NULL)`;
  // Erst die Verweise, dann den Sprecher: ein Abbruch hinterlässt höchstens einen Sprecher ohne Verweise.
  await db.execute(`DELETE FROM speaker_ref WHERE speaker_id IN (${orphanSpeakers})`);
  await db.execute(`DELETE FROM speaker WHERE id IN (${orphanSpeakers})`);
}
