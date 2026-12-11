import type { Db } from "$lib/db/db";
import type {
  SourceAdapter,
  SourceId,
  SourceWorkPage,
} from "$lib/sources/types";
import { normName } from "$lib/text/normalize";
import { resolveCharacter, resolveSpeaker, scopeOf } from "./resolve";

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
}

/**
 * Holt die Besetzung einer Quell-Zuordnung neu und ersetzt deren gescrapte Credits.
 * Reihenfolge: neue Generation einfügen, dann alte löschen, dann aufräumen – ein Abbruch verliert nichts.
 * Bei einem Fehler wird nur last_error gesetzt, nichts gelöscht.
 */
export async function importMapping(
  db: Db,
  adapters: Adapters,
  mappingId: number,
): Promise<ImportResult> {
  const rows = await db.select<MappingRow>(
    `SELECT m.id, m.work_id, m.source, m.url, w.collection_id
     FROM source_mapping m JOIN work w ON w.id = m.work_id WHERE m.id = ?`,
    [mappingId],
  );
  if (rows.length === 0)
    return {
      mappingId,
      credits: 0,
      error: `Zuordnung ${mappingId} nicht gefunden`,
    };
  const mapping = rows[0];

  let page: SourceWorkPage;
  try {
    const adapter = adapters[mapping.source];
    if (!adapter) throw new Error(`Keine Quelle „${mapping.source}“ verfügbar`);
    page = await adapter.fetchWork(mapping.url);
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await db.execute("UPDATE source_mapping SET last_error = ? WHERE id = ?", [
      error,
      mappingId,
    ]);
    return { mappingId, credits: 0, error };
  }

  await db.execute("UPDATE source_mapping SET version_label = ? WHERE id = ?", [
    page.versionLabel,
    mappingId,
  ]);
  const genRows = await db.select<{ gen: number }>(
    "SELECT COALESCE(MAX(import_gen), 0) + 1 AS gen FROM credit WHERE mapping_id = ?",
    [mappingId],
  );
  const gen = Number(genRows[0].gen);
  const scope = scopeOf({
    id: mapping.work_id,
    collection_id: mapping.collection_id,
  });

  for (const c of page.credits) {
    const characterId = await resolveCharacter(db, scope, c.roleName);
    if (c.imageUrl != null) {
      await db.execute(
        "UPDATE character SET image_url = ? WHERE id = ? AND image_url IS NULL",
        [c.imageUrl, characterId],
      );
    }
    const speakerId = await resolveSpeaker(
      db,
      c.speakerName,
      c.speakerUrl,
      mapping.source,
    );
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
        c.position,
      ],
    );
    await applyOverride(db, r.lastInsertId);
  }

  await db.execute(
    "DELETE FROM credit WHERE mapping_id = ? AND import_gen <> ?",
    [mappingId, gen],
  );
  await db.execute(
    "UPDATE source_mapping SET last_fetched_at = ?, last_error = NULL WHERE id = ?",
    [new Date().toISOString(), mappingId],
  );
  await cleanupOrphans(db);
  return { mappingId, credits: page.credits.length, error: null };
}

/** Aktualisiert alle Quell-Zuordnungen eines Werks nacheinander; ein Fehler stoppt die übrigen nicht. */
export async function refreshWork(
  db: Db,
  adapters: Adapters,
  workId: number,
): Promise<ImportResult[]> {
  const mappings = await db.select<{ id: number }>(
    "SELECT id FROM source_mapping WHERE work_id = ? ORDER BY id",
    [workId],
  );
  const results: ImportResult[] = [];
  for (const m of mappings) {
    results.push(await importMapping(db, adapters, m.id));
  }
  return results;
}

/**
 * Wendet das Override zum Rohtupel (Werk, Quelle, Rolle, Sprecher) auf einen gescrapten Credit an.
 * Ohne Override (bzw. für nicht gesetzte Felder) gelten die Quellwerte. Manuelle Credits bleiben unberührt.
 */
export async function applyOverride(db: Db, creditId: number): Promise<void> {
  const rows = await db.select<{
    work_id: number;
    source: string;
    raw_role: string;
    raw_speaker: string;
  }>(
    `SELECT c.work_id, m.source, c.raw_role, c.raw_speaker
     FROM credit c JOIN source_mapping m ON m.id = c.mapping_id WHERE c.id = ?`,
    [creditId],
  );
  if (rows.length === 0) return;
  const c = rows[0];
  const overrides = await db.select<{
    hidden: number | null;
    speaker_id: number | null;
    is_main: number | null;
  }>(
    `SELECT hidden, speaker_id, is_main FROM credit_override
     WHERE work_id = ? AND source = ? AND role_norm = ? AND speaker_norm = ?`,
    [c.work_id, c.source, normName(c.raw_role), normName(c.raw_speaker)],
  );
  const o = overrides[0];
  await db.execute(
    `UPDATE credit SET hidden = COALESCE(?, 0), is_main = COALESCE(?, is_main_source, 0),
       speaker_id = COALESCE(?, speaker_id) WHERE id = ?`,
    [o?.hidden ?? null, o?.is_main ?? null, o?.speaker_id ?? null, creditId],
  );
}

/** Entfernt Rollen und Sprecher ohne Credits und ohne Nutzerdaten (samt speaker_ref). */
export async function cleanupOrphans(db: Db): Promise<void> {
  await db.execute(
    `DELETE FROM character WHERE id NOT IN (SELECT character_id FROM credit)
       AND id NOT IN (SELECT character_id FROM known_role)`,
  );
  const orphanSpeakers = `SELECT id FROM speaker WHERE id NOT IN (SELECT speaker_id FROM credit)
       AND id NOT IN (SELECT speaker_id FROM known_role)
       AND id NOT IN (SELECT speaker_id FROM credit_override WHERE speaker_id IS NOT NULL)`;
  // Erst die Verweise, dann den Sprecher: ein Abbruch hinterlässt höchstens einen Sprecher ohne Verweise.
  await db.execute(
    `DELETE FROM speaker_ref WHERE speaker_id IN (${orphanSpeakers})`,
  );
  await db.execute(`DELETE FROM speaker WHERE id IN (${orphanSpeakers})`);
}
