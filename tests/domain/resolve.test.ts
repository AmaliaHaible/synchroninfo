import { describe, it, expect } from 'vitest';
import type { Db } from '$lib/db/db';
import { reassignScope, resolveCharacter, resolveSpeaker, scopeOf } from '$lib/domain/resolve';
import { createTestDb } from '../helpers/test-db';

async function insertWork(db: Db, collectionId: number | null): Promise<number> {
  const r = await db.execute("INSERT INTO work (type, title, collection_id) VALUES ('film', 'Werk', ?)", [
    collectionId
  ]);
  return r.lastInsertId;
}

async function insertCredit(db: Db, workId: number, characterId: number, speakerId: number, rawRole: string) {
  await db.execute(
    `INSERT INTO credit (work_id, mapping_id, character_id, speaker_id, raw_role, raw_speaker)
     VALUES (?, 1, ?, ?, ?, 'Sprecher')`,
    [workId, characterId, speakerId, rawRole]
  );
}

describe('scopeOf', () => {
  it('uses the collection if present, else the work', () => {
    expect(scopeOf({ id: 5, collection_id: 12 })).toBe('c:12');
    expect(scopeOf({ id: 5, collection_id: null })).toBe('w:5');
  });
});

describe('resolveSpeaker', () => {
  it('same url resolves same speaker even with different name spelling', async () => {
    const db = await createTestDb();
    const url = 'https://www.synchronkartei.de/sprecher/1';
    const a = await resolveSpeaker(db, 'Tobias Meister', url, 'synchronkartei');
    const b = await resolveSpeaker(db, 'T. Meister', url, 'synchronkartei');
    expect(b).toBe(a);
    expect(await db.select('SELECT id FROM speaker')).toHaveLength(1);
  });

  it('same normalized name merges across sources', async () => {
    const db = await createTestDb();
    const a = await resolveSpeaker(db, 'Tobias Meister', 'https://www.synchronkartei.de/sprecher/1', 'synchronkartei');
    const b = await resolveSpeaker(db, 'tobias  meister', 'https://www.anisearch.de/person/9', 'anisearch');
    expect(b).toBe(a);
    const refs = await db.select<{ speaker_id: number; source: string }>(
      'SELECT speaker_id, source FROM speaker_ref ORDER BY id'
    );
    expect(refs).toEqual([
      { speaker_id: a, source: 'synchronkartei' },
      { speaker_id: a, source: 'anisearch' }
    ]);
  });

  it('split speakers stay split', async () => {
    const db = await createTestDb();
    const s1 = (await db.execute("INSERT INTO speaker (name, norm_name) VALUES ('Max Muster', 'max muster')")).lastInsertId;
    const s2 = (await db.execute("INSERT INTO speaker (name, norm_name) VALUES ('Max Muster', 'max muster')")).lastInsertId;
    await db.execute("INSERT INTO speaker_ref (speaker_id, source, url) VALUES (?, 'synchronkartei', 'u1')", [s1]);
    await db.execute("INSERT INTO speaker_ref (speaker_id, source, url) VALUES (?, 'synchronkartei', 'u2')", [s2]);
    expect(await resolveSpeaker(db, 'Max Muster', 'u2', 'synchronkartei')).toBe(s2);
    expect(await resolveSpeaker(db, 'Max Muster', 'u1', 'synchronkartei')).toBe(s1);
    expect(await db.select('SELECT id FROM speaker')).toHaveLength(2);
    expect(await db.select('SELECT id FROM speaker_ref')).toHaveLength(2);
  });

  it('same-source homonyms stay separate', async () => {
    const db = await createTestDb();
    const a = await resolveSpeaker(db, 'Max Muster', 'https://www.synchronkartei.de/sprecher/1', 'synchronkartei');
    const b = await resolveSpeaker(db, 'Max Muster', 'https://www.synchronkartei.de/sprecher/2', 'synchronkartei');
    expect(b).not.toBe(a);
    const c = await resolveSpeaker(db, 'Max Muster', 'https://www.anisearch.de/person/3', 'anisearch');
    expect(c).toBe(Math.min(a, b));
    expect(await db.select('SELECT id FROM speaker')).toHaveLength(2);
    expect(await db.select('SELECT id FROM speaker_ref')).toHaveLength(3);
  });

  it('without url matches by name (smallest id) or creates', async () => {
    const db = await createTestDb();
    const a = await resolveSpeaker(db, 'Anna Ärger', null, 'spielestimmen');
    expect(await resolveSpeaker(db, 'anna arger', null, 'spielestimmen')).toBe(a);
    expect(await db.select('SELECT id FROM speaker_ref')).toHaveLength(0);
  });
});

describe('resolveCharacter', () => {
  it('rename rule maps raw role', async () => {
    const db = await createTestDb();
    await db.execute("INSERT INTO rename_rule (scope, from_norm, to_name) VALUES ('c:1', 'hershel layton', 'Professor Layton')");
    const id = await resolveCharacter(db, 'c:1', 'Hershel Layton');
    const rows = await db.select<{ name: string; scope: string }>('SELECT name, scope FROM character WHERE id = ?', [id]);
    expect(rows).toEqual([{ name: 'Professor Layton', scope: 'c:1' }]);
    expect(await resolveCharacter(db, 'c:1', 'Professor Layton')).toBe(id);
  });

  it('same name in different scopes are different characters', async () => {
    const db = await createTestDb();
    const a = await resolveCharacter(db, 'c:1', 'Luke');
    const b = await resolveCharacter(db, 'w:7', 'Luke');
    expect(b).not.toBe(a);
    expect(await resolveCharacter(db, 'c:1', '  luke ')).toBe(a);
  });
});

describe('reassignScope', () => {
  it('reassignScope moves known_role to surviving character', async () => {
    const db = await createTestDb();
    const s = await resolveSpeaker(db, 'Mario Hassert', null, 'synchronkartei');
    const w1 = await insertWork(db, 1);
    const w2 = await insertWork(db, 1);
    const a = await resolveCharacter(db, 'c:1', 'Hershel Layton');
    const b = await resolveCharacter(db, 'c:1', 'Professor Layton');
    await db.execute("UPDATE character SET image_url = 'img-a' WHERE id = ?", [a]);
    await insertCredit(db, w1, a, s, 'Hershel Layton');
    await insertCredit(db, w2, b, s, 'Professor Layton');
    await db.execute('INSERT INTO known_role (character_id, speaker_id) VALUES (?, ?)', [a, s]);
    await db.execute("INSERT INTO rename_rule (scope, from_norm, to_name) VALUES ('c:1', 'hershel layton', 'Professor Layton')");

    await reassignScope(db, 'c:1');

    expect(await db.select('SELECT id, image_url FROM character')).toEqual([{ id: b, image_url: 'img-a' }]);
    expect(await db.select('SELECT character_id, speaker_id FROM known_role')).toEqual([
      { character_id: b, speaker_id: s }
    ]);
    expect(await db.select('SELECT DISTINCT character_id FROM credit')).toEqual([{ character_id: b }]);
  });

  it('moving a work into a collection merges its characters into the collection scope', async () => {
    const db = await createTestDb();
    const s = await resolveSpeaker(db, 'Mario Hassert', null, 'synchronkartei');
    const film = await insertWork(db, null);
    const old = await resolveCharacter(db, `w:${film}`, 'Layton');
    await insertCredit(db, film, old, s, 'Layton');
    await db.execute('INSERT INTO known_role (character_id, speaker_id) VALUES (?, ?)', [old, s]);
    const game = await insertWork(db, 3);
    const kept = await resolveCharacter(db, 'c:3', 'Layton');
    await insertCredit(db, game, kept, s, 'Layton');

    await db.execute('UPDATE work SET collection_id = 3 WHERE id = ?', [film]);
    await reassignScope(db, `w:${film}`);
    await reassignScope(db, 'c:3');

    expect(await db.select('SELECT id, scope FROM character')).toEqual([{ id: kept, scope: 'c:3' }]);
    expect(await db.select('SELECT character_id FROM credit')).toEqual([{ character_id: kept }, { character_id: kept }]);
    expect(await db.select('SELECT character_id, speaker_id FROM known_role')).toEqual([
      { character_id: kept, speaker_id: s }
    ]);
  });

  async function splitSetup(rolesToB: number, rolesToC: number) {
    const db = await createTestDb();
    const s = await resolveSpeaker(db, 'Mario Hassert', null, 'synchronkartei');
    const w = await insertWork(db, 1);
    const b = await resolveCharacter(db, 'c:1', 'Professor Layton');
    const c = await resolveCharacter(db, 'c:1', 'Layton jung');
    const a = await resolveCharacter(db, 'c:1', 'Hershel Layton');
    // Credits so angelegt, dass zuerst einer an C geht (prüft, dass nicht die Reihenfolge entscheidet).
    for (let i = 0; i < rolesToC; i++) await insertCredit(db, w, a, s, 'Hershel jung');
    for (let i = 0; i < rolesToB; i++) await insertCredit(db, w, a, s, 'Hershel Layton');
    await db.execute('INSERT INTO known_role (character_id, speaker_id) VALUES (?, ?)', [a, s]);
    await db.execute("INSERT INTO rename_rule (scope, from_norm, to_name) VALUES ('c:1', 'hershel layton', 'Professor Layton')");
    await db.execute("INSERT INTO rename_rule (scope, from_norm, to_name) VALUES ('c:1', 'hershel jung', 'Layton jung')");
    await reassignScope(db, 'c:1');
    return { db, a, b, c, s };
  }

  it('known_role goes to the character with the majority of former credits', async () => {
    const { db, a, c, s } = await splitSetup(1, 2);
    expect(await db.select('SELECT id FROM character WHERE id = ?', [a])).toEqual([]);
    expect(await db.select('SELECT character_id, speaker_id FROM known_role')).toEqual([
      { character_id: c, speaker_id: s }
    ]);
  });

  it('majority tie goes to the smallest character id', async () => {
    const { db, b, c, s } = await splitSetup(1, 1);
    expect(b).toBeLessThan(c);
    expect(await db.select('SELECT character_id, speaker_id FROM known_role')).toEqual([
      { character_id: b, speaker_id: s }
    ]);
  });

  it('leaves unused characters and characters with remaining credits alone', async () => {
    const db = await createTestDb();
    const s = await resolveSpeaker(db, 'X', null, 'synchronkartei');
    const w = await insertWork(db, null);
    const used = await resolveCharacter(db, `w:${w}`, 'Held');
    const unused = await resolveCharacter(db, `w:${w}`, 'Niemand');
    await insertCredit(db, w, used, s, 'Held');

    await reassignScope(db, `w:${w}`);

    expect(await db.select<{ id: number }>('SELECT id FROM character ORDER BY id')).toEqual([{ id: used }, { id: unused }]);
  });
});
