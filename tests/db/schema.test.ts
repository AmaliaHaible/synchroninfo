import { describe, expect, it } from 'vitest';
import { migrate } from '$lib/db/schema';
import { createTestDb } from '../helpers/test-db';

const TABLES = [
  'setting',
  'collection',
  'collection_ref',
  'work',
  'source_mapping',
  'speaker',
  'speaker_ref',
  'character',
  'rename_rule',
  'credit',
  'credit_override',
  'known_role',
  'tvdb_list',
  'tvdb_list_member',
  'dismissed_suggestion',
  'role_note'
];

describe('schema', () => {
  it('migrate creates all tables', async () => {
    const db = await createTestDb();
    const rows = await db.select<{ name: string }>("select name from sqlite_master where type='table'");
    const names = rows.map((r) => r.name);
    for (const t of TABLES) expect(names).toContain(t);
    expect(names).toHaveLength(16);
    const idx = await db.select<{ name: string }>(
      "select name from sqlite_master where type='index' and name = 'speaker_norm'"
    );
    expect(idx).toHaveLength(1);
  });

  it('migration 2 adds lookup indexes', async () => {
    const db = await createTestDb();
    const rows = await db.select<{ name: string }>("select name from sqlite_master where type='index'");
    const names = rows.map((r) => r.name);
    for (const i of ['credit_speaker', 'credit_work', 'credit_character', 'character_scope'])
      expect(names).toContain(i);
  });

  it('migration 3 adds work.release_date', async () => {
    const db = await createTestDb();
    const cols = await db.select<{ name: string }>('PRAGMA table_info(work)');
    expect(cols.map((c) => c.name)).toContain('release_date');
  });

  it('migration 4 adds source_mapping.title', async () => {
    const db = await createTestDb();
    const cols = await db.select<{ name: string }>('PRAGMA table_info(source_mapping)');
    expect(cols.map((c) => c.name)).toContain('title');
  });

  it('migration 5 adds dismissed_suggestion', async () => {
    const db = await createTestDb();
    const cols = await db.select<{ name: string; pk: number }>('PRAGMA table_info(dismissed_suggestion)');
    expect(cols.map((c) => [c.name, c.pk])).toEqual([
      ['kind', 1],
      ['key', 2]
    ]);
  });

  it('migration 6 adds role_note', async () => {
    const db = await createTestDb();
    const cols = await db.select<{ name: string; pk: number; notnull: number }>('PRAGMA table_info(role_note)');
    expect(cols.map((c) => [c.name, c.pk, c.notnull])).toEqual([
      ['work_id', 1, 1],
      ['character_id', 2, 1],
      ['speaker_id', 3, 1],
      ['note', 0, 1]
    ]);
    const idx = await db.select<{ name: string }>(
      "select name from sqlite_master where type='index' and tbl_name = 'role_note'"
    );
    const names = idx.map((i) => i.name);
    for (const i of ['role_note_speaker', 'role_note_character']) expect(names).toContain(i);
  });

  it('migrate is idempotent', async () => {
    const db = await createTestDb();
    await expect(migrate(db)).resolves.toBeUndefined();
    await expect(migrate(db)).resolves.toBeUndefined();
    const rows = await db.select<{ user_version: number }>('PRAGMA user_version');
    expect(rows[0].user_version).toBe(6);
  });

  it('execute returns lastInsertId', async () => {
    const db = await createTestDb();
    const res = await db.execute('insert into collection (name) values (?)', ['Test']);
    expect(res.lastInsertId).toBe(1);
    expect(res.rowsAffected).toBe(1);
    const rows = await db.select('select * from collection');
    expect(rows).toEqual([{ id: 1, name: 'Test', search_text: '' }]);
  });
});
