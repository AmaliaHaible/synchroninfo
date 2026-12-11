import type { Db } from './db';

/**
 * Migrationen in Reihenfolge; Index + 1 = Schemaversion (PRAGMA user_version).
 * Jede Migration ist eine Liste einzelner Statements (sqlx führt je Aufruf eines aus).
 * Keine Transaktionen, keine Fremdschlüssel/Cascades: abhängige Zeilen werden explizit gelöscht.
 */
const MIGRATIONS: string[][] = [
  [
    `CREATE TABLE IF NOT EXISTS setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS collection (id INTEGER PRIMARY KEY, name TEXT NOT NULL, search_text TEXT NOT NULL DEFAULT '')`,
    `CREATE TABLE IF NOT EXISTS collection_ref (id INTEGER PRIMARY KEY, collection_id INTEGER NOT NULL,
      provider TEXT NOT NULL CHECK (provider IN ('tvdb','igdb')), external_id TEXT NOT NULL,
      name TEXT NOT NULL, UNIQUE (provider, external_id))`,
    `CREATE TABLE IF NOT EXISTS work (id INTEGER PRIMARY KEY, type TEXT NOT NULL CHECK (type IN ('film','serie','spiel')),
      title TEXT NOT NULL, original_title TEXT, year INTEGER, image_url TEXT,
      tvdb_id TEXT, tvdb_kind TEXT CHECK (tvdb_kind IN ('movie','series')), igdb_id TEXT,
      seen INTEGER NOT NULL DEFAULT 0, collection_id INTEGER, my_version_mapping_id INTEGER,
      manual INTEGER NOT NULL DEFAULT 0, search_text TEXT NOT NULL DEFAULT '')`,
    `CREATE TABLE IF NOT EXISTS source_mapping (id INTEGER PRIMARY KEY, work_id INTEGER NOT NULL, source TEXT NOT NULL,
      url TEXT NOT NULL, version_label TEXT, last_fetched_at TEXT, last_error TEXT, UNIQUE (work_id, url))`,
    `CREATE TABLE IF NOT EXISTS speaker (id INTEGER PRIMARY KEY, name TEXT NOT NULL, norm_name TEXT NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS speaker_norm ON speaker (norm_name)`,
    `CREATE TABLE IF NOT EXISTS speaker_ref (id INTEGER PRIMARY KEY, speaker_id INTEGER NOT NULL, source TEXT NOT NULL, url TEXT NOT NULL UNIQUE)`,
    // scope = 'c:<collection_id>' oder 'w:<work_id>'
    `CREATE TABLE IF NOT EXISTS character (id INTEGER PRIMARY KEY, scope TEXT NOT NULL, name TEXT NOT NULL,
      norm_name TEXT NOT NULL, image_url TEXT, UNIQUE (scope, norm_name))`,
    `CREATE TABLE IF NOT EXISTS rename_rule (id INTEGER PRIMARY KEY, scope TEXT NOT NULL, from_norm TEXT NOT NULL,
      to_name TEXT NOT NULL, UNIQUE (scope, from_norm))`,
    // mapping_id NULL = manuell
    `CREATE TABLE IF NOT EXISTS credit (id INTEGER PRIMARY KEY, work_id INTEGER NOT NULL, mapping_id INTEGER,
      import_gen INTEGER NOT NULL DEFAULT 0, character_id INTEGER NOT NULL, speaker_id INTEGER NOT NULL,
      raw_role TEXT NOT NULL, raw_speaker TEXT NOT NULL, raw_speaker_url TEXT,
      is_main_source INTEGER, is_main INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS credit_override (id INTEGER PRIMARY KEY, work_id INTEGER NOT NULL, source TEXT NOT NULL,
      role_norm TEXT NOT NULL, speaker_norm TEXT NOT NULL, hidden INTEGER, speaker_id INTEGER, is_main INTEGER,
      UNIQUE (work_id, source, role_norm, speaker_norm))`,
    `CREATE TABLE IF NOT EXISTS known_role (character_id INTEGER NOT NULL, speaker_id INTEGER NOT NULL, PRIMARY KEY (character_id, speaker_id))`
  ],
  [
    `CREATE INDEX IF NOT EXISTS credit_speaker ON credit (speaker_id)`,
    `CREATE INDEX IF NOT EXISTS credit_work ON credit (work_id)`,
    `CREATE INDEX IF NOT EXISTS credit_character ON credit (character_id)`,
    `CREATE INDEX IF NOT EXISTS character_scope ON character (scope)`
  ],
  [
    `ALTER TABLE work ADD COLUMN release_date TEXT`,
    `CREATE TABLE IF NOT EXISTS tvdb_list (list_id TEXT PRIMARY KEY, fetched_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS tvdb_list_member (
      list_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('movie','series')),
      external_id TEXT NOT NULL, title TEXT NOT NULL, original_title TEXT, year INTEGER,
      image_url TEXT, release_date TEXT, position INTEGER NOT NULL,
      PRIMARY KEY (list_id, kind, external_id))`
  ],
  [`ALTER TABLE source_mapping ADD COLUMN title TEXT`],
  [`CREATE TABLE IF NOT EXISTS dismissed_suggestion (kind TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (kind, key))`],
  // Zeitraum-Notiz des Nutzers je (Werk, Rolle, Sprecher), z. B. „Staffel 1–4“.
  [
    `CREATE TABLE IF NOT EXISTS role_note (work_id INTEGER NOT NULL, character_id INTEGER NOT NULL,
      speaker_id INTEGER NOT NULL, note TEXT NOT NULL, PRIMARY KEY (work_id, character_id, speaker_id))`,
    `CREATE INDEX IF NOT EXISTS role_note_speaker ON role_note (speaker_id)`,
    `CREATE INDEX IF NOT EXISTS role_note_character ON role_note (character_id)`
  ]
];

/** Bringt die Datenbank auf den aktuellen Schemastand; idempotent. */
export async function migrate(db: Db): Promise<void> {
  const rows = await db.select<{ user_version: number }>('PRAGMA user_version');
  const current = Number(rows[0]?.user_version ?? 0);
  for (let i = current; i < MIGRATIONS.length; i++) {
    for (const statement of MIGRATIONS[i]) {
      await db.execute(statement);
    }
    await db.execute(`PRAGMA user_version = ${i + 1}`);
  }
}
