import { describe, it, expect } from 'vitest';
import type { Db } from '$lib/db/db';
import { importMapping, refreshWork } from '$lib/domain/importer';
import type { SourceAdapter, SourceCredit, SourceWorkPage } from '$lib/sources/types';
import {
  addManualCredit,
  addMapping,
  addMappingChecked,
  checkSourceUrl,
  createCollection,
  createWork,
  deleteManualCredit,
  deleteWork,
  findCollectionByRef,
  mergeSpeakers,
  removeMapping,
  removeRenameRule,
  renameCharacter,
  renameCollection,
  setCreditOverride,
  setKnown,
  setMyVersion,
  setReleaseDate,
  setRoleNote,
  setRowHidden,
  setRowMain,
  setRowSpeaker,
  setSeen,
  setWorkCollection,
  splitSpeakerRef
} from '$lib/domain/works';
import { getWorkView, listMergedNames } from '$lib/domain/queries';
import { createTestDb } from '../helpers/test-db';

function credit(roleName: string, speakerName: string, n: number, isMain: boolean | null = null): SourceCredit {
  return {
    roleName,
    speakerName,
    speakerUrl: `https://www.synchronkartei.de/sprecher/${n}`,
    isMain,
    position: n,
    imageUrl: null
  };
}

function page(credits: SourceCredit[], versionLabel: string | null = null): SourceWorkPage {
  return { title: 'Werk', year: 2000, versionLabel, credits };
}

/** Fake-Adapter: liefert je URL immer dieselbe Seite (beliebig oft wiederholbar). */
function fakeAdapter(pages: Record<string, SourceWorkPage>): {
  synchronkartei: SourceAdapter;
} {
  return {
    synchronkartei: {
      id: 'synchronkartei',
      kinds: ['film', 'serie'],
      search: async () => [],
      fetchWork: async (url) => {
        const p = pages[url];
        if (!p) throw new Error(`unbekannte URL ${url}`);
        return p;
      }
    }
  };
}

const URL1 = 'https://www.synchronkartei.de/film/1';
const URL2 = 'https://www.synchronkartei.de/film/2';

async function workWithImport(db: Db, title: string, url: string, adapters: ReturnType<typeof fakeAdapter>) {
  const workId = await createWork(db, { type: 'film', title });
  const mappingId = await addMapping(db, workId, 'synchronkartei', url);
  const r = await importMapping(db, adapters, mappingId);
  expect(r.error).toBeNull();
  return { workId, mappingId };
}

interface CreditView {
  id: number;
  mapping_id: number | null;
  role: string;
  scope: string;
  speaker: string;
  speaker_id: number;
  character_id: number;
  is_main: number;
  hidden: number;
}

async function credits(db: Db, workId: number): Promise<CreditView[]> {
  return db.select<CreditView>(
    `SELECT c.id, c.mapping_id, ch.name AS role, ch.scope, s.name AS speaker, c.speaker_id, c.character_id,
       c.is_main, c.hidden
     FROM credit c JOIN character ch ON ch.id = c.character_id JOIN speaker s ON s.id = c.speaker_id
     WHERE c.work_id = ? ORDER BY c.mapping_id IS NULL, c.mapping_id, c.position`,
    [workId]
  );
}

async function speakerId(db: Db, name: string): Promise<number> {
  const rows = await db.select<{ id: number }>('SELECT id FROM speaker WHERE name = ? ORDER BY id', [name]);
  return rows[0].id;
}

async function characterId(db: Db, scope: string, name: string): Promise<number | null> {
  const rows = await db.select<{ id: number }>('SELECT id FROM character WHERE scope = ? AND name = ?', [scope, name]);
  return rows[0]?.id ?? null;
}

describe('works and collections', () => {
  it('createWork stores releaseDate and seen', async () => {
    const db = await createTestDb();
    const workId = await createWork(db, { type: 'film', title: 'A', releaseDate: '2009-12-01', seen: true });
    const plain = await createWork(db, { type: 'film', title: 'B' });
    const rows = await db.select<{ id: number; seen: number; release_date: string | null }>(
      'SELECT id, seen, release_date FROM work ORDER BY id'
    );
    expect(rows).toEqual([
      { id: workId, seen: 1, release_date: '2009-12-01' },
      { id: plain, seen: 0, release_date: null }
    ]);
  });

  it('setReleaseDate overwrites', async () => {
    const db = await createTestDb();
    const workId = await createWork(db, { type: 'film', title: 'A', releaseDate: '2009-12-01' });
    await setReleaseDate(db, workId, '2010-01-02');
    const get = async () =>
      (await db.select<{ release_date: string | null }>('SELECT release_date FROM work WHERE id = ?', [workId]))[0]
        .release_date;
    expect(await get()).toBe('2010-01-02');
    await setReleaseDate(db, workId, null);
    expect(await get()).toBeNull();
  });

  it('createWork and createCollection maintain search_text', async () => {
    const db = await createTestDb();
    const workId = await createWork(db, {
      type: 'film',
      title: 'Professor Layton und die ewige Diva',
      originalTitle: 'Eiga Layton Kyōju',
      year: 2009,
      manual: true
    });
    const [w] = await db.select<{
      search_text: string;
      manual: number;
      year: number;
    }>('SELECT search_text, manual, year FROM work WHERE id = ?', [workId]);
    expect(w).toEqual({
      search_text: 'professor layton und die ewige diva eiga layton kyoju',
      manual: 1,
      year: 2009
    });

    const c = await createCollection(db, 'Layton', {
      provider: 'tvdb',
      externalId: '123',
      name: 'Layton Liste'
    });
    expect(await findCollectionByRef(db, 'tvdb', '123')).toBe(c);
    expect(await findCollectionByRef(db, 'tvdb', '999')).toBeNull();
    await renameCollection(db, c, 'Professor Layton');
    const [col] = await db.select<{ name: string; search_text: string }>(
      'SELECT name, search_text FROM collection WHERE id = ?',
      [c]
    );
    expect(col).toEqual({
      name: 'Professor Layton',
      search_text: 'professor layton'
    });

    await setSeen(db, workId, true);
    const [seen] = await db.select<{ seen: number }>('SELECT seen FROM work WHERE id = ?', [workId]);
    expect(seen.seen).toBe(1);
  });

  it('moving work into collection keeps known roles and rules', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({
      [URL1]: page([credit('Hershel Layton', 'Mario Hassert', 1)])
    });
    const { workId } = await workWithImport(db, 'Layton Film', URL1, adapters);
    const old = (await credits(db, workId))[0];
    await renameCharacter(db, old.character_id, 'Professor Layton');
    const ch = await characterId(db, `w:${workId}`, 'Professor Layton');
    const s = await speakerId(db, 'Mario Hassert');
    await setKnown(db, ch!, s, true);

    const c = await createCollection(db, 'Layton');
    await setWorkCollection(db, workId, c);

    const moved = await characterId(db, `c:${c}`, 'Professor Layton');
    expect(moved).not.toBeNull();
    expect(await db.select('SELECT character_id, speaker_id FROM known_role')).toEqual([
      { character_id: moved, speaker_id: s }
    ]);
    expect(await db.select('SELECT scope, from_norm, to_name FROM rename_rule WHERE scope = ?', [`c:${c}`])).toEqual([
      {
        scope: `c:${c}`,
        from_norm: 'hershel layton',
        to_name: 'Professor Layton'
      }
    ]);
    expect(await db.select('SELECT id FROM character WHERE scope = ?', [`w:${workId}`])).toEqual([]);

    // erneuter Import wendet die Regel im neuen Scope an
    await refreshWork(db, adapters, workId);
    expect((await credits(db, workId)).map((r) => [r.role, r.scope])).toEqual([['Professor Layton', `c:${c}`]]);
    expect(await db.select('SELECT character_id FROM known_role')).toEqual([{ character_id: moved }]);
  });

  it('moving work out of collection keeps its known role', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({
      [URL1]: page([credit('Tony Stark / Iron Man', 'Tobias Meister', 1)]),
      [URL2]: page([credit('Tony Stark / Iron Man', 'Tobias Meister', 1)])
    });
    const c = await createCollection(db, 'MCU');
    const a = await createWork(db, { type: 'film', title: 'Iron Man' });
    const b = await createWork(db, { type: 'film', title: 'Iron Man 2' });
    await setWorkCollection(db, a, c);
    await setWorkCollection(db, b, c);
    await importMapping(db, adapters, await addMapping(db, a, 'synchronkartei', URL1));
    await importMapping(db, adapters, await addMapping(db, b, 'synchronkartei', URL2));
    const ch = (await characterId(db, `c:${c}`, 'Tony Stark / Iron Man'))!;
    const s = await speakerId(db, 'Tobias Meister');
    await setKnown(db, ch, s, true);

    await setWorkCollection(db, b, null);

    const own = (await characterId(db, `w:${b}`, 'Tony Stark / Iron Man'))!;
    expect((await credits(db, b)).map((r) => r.character_id)).toEqual([own]);
    expect(await db.select('SELECT character_id FROM known_role ORDER BY character_id')).toEqual([
      { character_id: ch },
      { character_id: own }
    ]);
  });

  it('moving work out of collection keeps the collection renames', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({
      [URL1]: page([credit('Hershel Layton', 'Mario Hassert', 1)]),
      [URL2]: page([credit('Hershel Layton', 'Mario Hassert', 1), credit('Luke Triton', 'Anja Stadlober', 2)])
    });
    const c = await createCollection(db, 'Layton');
    const a = await createWork(db, { type: 'film', title: 'Layton 1' });
    const b = await createWork(db, { type: 'film', title: 'Layton 2' });
    await setWorkCollection(db, a, c);
    await setWorkCollection(db, b, c);
    await importMapping(db, adapters, await addMapping(db, a, 'synchronkartei', URL1));
    await importMapping(db, adapters, await addMapping(db, b, 'synchronkartei', URL2));
    await renameCharacter(db, (await characterId(db, `c:${c}`, 'Hershel Layton'))!, 'Professor Layton');
    await renameCharacter(db, (await characterId(db, `c:${c}`, 'Luke Triton'))!, 'Luke');

    await setWorkCollection(db, a, null);
    await refreshWork(db, adapters, a);
    expect((await credits(db, a)).map((r) => [r.role, r.scope])).toEqual([['Professor Layton', `w:${a}`]]);
    // nur Regeln zu Quellnamen dieses Werks ziehen mit
    expect(await db.select('SELECT from_norm, to_name FROM rename_rule WHERE scope = ?', [`w:${a}`])).toEqual([
      { from_norm: 'hershel layton', to_name: 'Professor Layton' }
    ]);
    // die Kollektion behält ihre Regeln
    await refreshWork(db, adapters, b);
    expect((await credits(db, b)).map((r) => r.role)).toEqual(['Professor Layton', 'Luke']);
  });

  it('moving work between collections keeps renames, target rules win', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({
      [URL1]: page([credit('Hershel Layton', 'Mario Hassert', 1), credit('Luke Triton', 'Anja Stadlober', 2)])
    });
    const c1 = await createCollection(db, 'Layton Filme');
    const c2 = await createCollection(db, 'Layton Spiele');
    const w = await createWork(db, { type: 'film', title: 'Layton' });
    await setWorkCollection(db, w, c1);
    await importMapping(db, adapters, await addMapping(db, w, 'synchronkartei', URL1));
    await renameCharacter(db, (await characterId(db, `c:${c1}`, 'Hershel Layton'))!, 'Professor Layton');
    await renameCharacter(db, (await characterId(db, `c:${c1}`, 'Luke Triton'))!, 'Luke');
    await db.execute(
      "INSERT INTO rename_rule (scope, from_norm, to_name) VALUES (?, 'luke triton', 'Luke Triton (jung)')",
      [`c:${c2}`]
    );

    await setWorkCollection(db, w, c2);
    await refreshWork(db, adapters, w);
    expect((await credits(db, w)).map((r) => [r.role, r.scope])).toEqual([
      ['Professor Layton', `c:${c2}`],
      ['Luke Triton (jung)', `c:${c2}`]
    ]);
  });

  it('same role name across works in collection becomes one character', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({
      [URL1]: page([credit('Tony Stark / Iron Man', 'Tobias Meister', 1)]),
      [URL2]: page([credit('Tony  Stark / Iron Man', 'Tobias Meister', 1)])
    });
    const a = await workWithImport(db, 'Iron Man', URL1, adapters);
    const b = await workWithImport(db, 'Iron Man 2', URL2, adapters);
    expect(await db.select('SELECT id FROM character')).toHaveLength(2);

    const c = await createCollection(db, 'MCU');
    await setWorkCollection(db, a.workId, c);
    await setWorkCollection(db, b.workId, c);

    const chars = await db.select<{ id: number; scope: string }>('SELECT id, scope FROM character');
    expect(chars).toHaveLength(1);
    expect(chars[0].scope).toBe(`c:${c}`);
    const all = await db.select<{ character_id: number }>('SELECT character_id FROM credit');
    expect(all).toEqual([{ character_id: chars[0].id }, { character_id: chars[0].id }]);
  });
});

describe('characters', () => {
  it('renameCharacter merges into existing', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({
      [URL1]: page([credit('Hershel Layton', 'Mario Hassert', 1), credit('Professor Layton', 'Mario Hassert', 2)])
    });
    const { workId } = await workWithImport(db, 'Layton', URL1, adapters);
    const [hershel, professor] = await credits(db, workId);
    const s = await speakerId(db, 'Mario Hassert');
    await setKnown(db, hershel.character_id, s, true);

    await renameCharacter(db, hershel.character_id, 'Professor Layton');

    const after = await credits(db, workId);
    expect(after.map((r) => [r.role, r.character_id])).toEqual([
      ['Professor Layton', professor.character_id],
      ['Professor Layton', professor.character_id]
    ]);
    expect(await db.select('SELECT id FROM character')).toHaveLength(1);
    expect(await db.select('SELECT character_id FROM known_role')).toEqual([{ character_id: professor.character_id }]);

    await refreshWork(db, adapters, workId);
    const again = await credits(db, workId);
    expect(again.map((r) => r.role)).toEqual(['Professor Layton', 'Professor Layton']);
    expect(await db.select('SELECT id FROM character')).toHaveLength(1);
  });

  it('renameCharacter with case-only change keeps the character', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({
      [URL1]: page([credit('professor layton', 'Mario Hassert', 1)])
    });
    const { workId } = await workWithImport(db, 'Layton', URL1, adapters);
    const [c] = await credits(db, workId);
    await renameCharacter(db, c.character_id, 'Professor Layton');
    await refreshWork(db, adapters, workId);
    expect((await credits(db, workId)).map((r) => [r.role, r.character_id])).toEqual([
      ['Professor Layton', c.character_id]
    ]);
  });

  it('renameCharacter without credits renames or merges known role', async () => {
    const db = await createTestDb();
    const workId = await createWork(db, { type: 'film', title: 'Werk' });
    const scope = `w:${workId}`;
    const s = (await db.execute("INSERT INTO speaker (name, norm_name) VALUES ('S', 's')")).lastInsertId;
    const lone = (await db.execute("INSERT INTO character (scope, name, norm_name) VALUES (?, 'A', 'a')", [scope]))
      .lastInsertId;
    const other = (await db.execute("INSERT INTO character (scope, name, norm_name) VALUES (?, 'C', 'c')", [scope]))
      .lastInsertId;
    await setKnown(db, lone, s, true);

    await renameCharacter(db, lone, 'B');
    expect(await db.select('SELECT name, norm_name FROM character WHERE id = ?', [lone])).toEqual([
      { name: 'B', norm_name: 'b' }
    ]);

    await renameCharacter(db, lone, 'c');
    expect(await db.select('SELECT id FROM character')).toEqual([{ id: other }]);
    expect(await db.select('SELECT character_id, speaker_id FROM known_role')).toEqual([
      { character_id: other, speaker_id: s }
    ]);

    await setKnown(db, other, s, false);
    expect(await db.select('SELECT * FROM known_role')).toEqual([]);
  });
});

it('case-only rename survives moving into a collection', async () => {
  const db = await createTestDb();
  const adapters = fakeAdapter({ [URL1]: page([credit('professor layton', 'Mario Hassert', 1)]) });
  const { workId } = await workWithImport(db, 'Layton', URL1, adapters);
  await renameCharacter(db, (await credits(db, workId))[0].character_id, 'Professor Layton');

  const c = await createCollection(db, 'Layton');
  await setWorkCollection(db, workId, c);
  expect((await credits(db, workId)).map((r) => [r.role, r.scope])).toEqual([['Professor Layton', `c:${c}`]]);
  await refreshWork(db, adapters, workId);
  expect((await credits(db, workId)).map((r) => r.role)).toEqual(['Professor Layton']);
});

it('renameCharacter without credits repoints rules', async () => {
  const db = await createTestDb();
  const adapters = fakeAdapter({ [URL1]: page([credit('Hershel', 'Mario Hassert', 1)]) });
  const workId = await createWork(db, { type: 'film', title: 'Layton' });
  const scope = `w:${workId}`;
  await db.execute("INSERT INTO rename_rule (scope, from_norm, to_name) VALUES (?, 'hershel', 'Hershel Layton')", [
    scope
  ]);
  const s = (await db.execute("INSERT INTO speaker (name, norm_name) VALUES ('S', 's')")).lastInsertId;
  const lone = (
    await db.execute("INSERT INTO character (scope, name, norm_name) VALUES (?, 'Hershel Layton', 'hershel layton')", [
      scope
    ])
  ).lastInsertId;
  await setKnown(db, lone, s, true);

  await renameCharacter(db, lone, 'Professor Layton');
  await importMapping(db, adapters, await addMapping(db, workId, 'synchronkartei', URL1));
  expect((await credits(db, workId)).map((r) => [r.role, r.character_id])).toEqual([['Professor Layton', lone]]);
  expect(await db.select('SELECT id FROM character')).toEqual([{ id: lone }]);
});

describe('credits', () => {
  it('addManualCredit survives refresh', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({
      [URL1]: page([credit('Harry Potter', 'Max Felder', 1)])
    });
    const { workId } = await workWithImport(db, 'HP', URL1, adapters);
    const manualId = await addManualCredit(db, workId, 'Hagrid', 'Manueller Sprecher', true);

    await refreshWork(db, adapters, workId);
    const rows = await credits(db, workId);
    expect(rows.map((r) => [r.mapping_id, r.role, r.speaker, r.is_main])).toEqual([
      [expect.any(Number), 'Harry Potter', 'Max Felder', 0],
      [null, 'Hagrid', 'Manueller Sprecher', 1]
    ]);
    expect(rows[1].id).toBe(manualId);

    await setCreditOverride(db, manualId, { hidden: true, isMain: false });
    const [m] = await db.select<{ hidden: number; is_main: number }>(
      'SELECT hidden, is_main FROM credit WHERE id = ?',
      [manualId]
    );
    expect(m).toEqual({ hidden: 1, is_main: 0 });
    expect(await db.select('SELECT * FROM credit_override')).toEqual([]);

    await deleteManualCredit(db, manualId);
    expect((await credits(db, workId)).map((r) => r.role)).toEqual(['Harry Potter']);
    expect(await db.select("SELECT id FROM speaker WHERE name = 'Manueller Sprecher'")).toEqual([]);
    expect(await db.select("SELECT id FROM character WHERE name = 'Hagrid'")).toEqual([]);
  });

  it('hide scraped credit via override survives refresh', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({
      [URL1]: page([credit('Harry Potter', 'Max Felder', 1, true), credit('Ron Weasley', 'Patrick Keller', 2)])
    });
    const { workId } = await workWithImport(db, 'HP', URL1, adapters);
    const [harry, ron] = await credits(db, workId);

    await setCreditOverride(db, ron.id, { hidden: true });
    await setCreditOverride(db, harry.id, { isMain: false });
    await refreshWork(db, adapters, workId);
    expect((await credits(db, workId)).map((r) => [r.role, r.hidden, r.is_main])).toEqual([
      ['Harry Potter', 0, 0],
      ['Ron Weasley', 1, 0]
    ]);

    // wieder einblenden: Override verschwindet, wenn alle Felder leer sind
    const [, ron2] = await credits(db, workId);
    await setCreditOverride(db, ron2.id, { hidden: null });
    expect(await db.select('SELECT role_norm FROM credit_override')).toEqual([{ role_norm: 'harry potter' }]);
    await refreshWork(db, adapters, workId);
    expect((await credits(db, workId)).map((r) => r.hidden)).toEqual([0, 0]);
  });

  it('speaker override can be cleared and restores the source speaker', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({
      [URL1]: page([credit('Harry Potter', 'Max Felder', 1)])
    });
    const { workId } = await workWithImport(db, 'HP', URL1, adapters);
    const [harry] = await credits(db, workId);
    const other = (await db.execute("INSERT INTO speaker (name, norm_name) VALUES ('Richtig', 'richtig')"))
      .lastInsertId;

    await setCreditOverride(db, harry.id, { speakerId: other });
    expect((await credits(db, workId))[0].speaker).toBe('Richtig');
    await refreshWork(db, adapters, workId);
    expect((await credits(db, workId))[0].speaker).toBe('Richtig');

    const [now] = await credits(db, workId);
    await setCreditOverride(db, now.id, { speakerId: null });
    expect((await credits(db, workId))[0].speaker).toBe('Max Felder');
    expect(await db.select('SELECT * FROM credit_override')).toEqual([]);
  });
});

describe('speakers', () => {
  it('mergeSpeakers moves refs credits and known', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({
      [URL1]: page([credit('Harry Potter', 'Max Felder', 1)]),
      [URL2]: page([credit('Harry Potter', 'Maximilian Felder', 2)])
    });
    const a = await workWithImport(db, 'HP1', URL1, adapters);
    const b = await workWithImport(db, 'HP2', URL2, adapters);
    const keep = await speakerId(db, 'Max Felder');
    const merge = await speakerId(db, 'Maximilian Felder');
    const [bCredit] = await credits(db, b.workId);
    await setKnown(db, bCredit.character_id, merge, true);
    await setCreditOverride(db, bCredit.id, { speakerId: merge, isMain: true });

    await mergeSpeakers(db, keep, merge);

    expect(await db.select('SELECT id FROM speaker')).toEqual([{ id: keep }]);
    expect(await db.select('SELECT speaker_id FROM speaker_ref')).toEqual([{ speaker_id: keep }, { speaker_id: keep }]);
    expect(await db.select('SELECT speaker_id FROM credit')).toEqual([{ speaker_id: keep }, { speaker_id: keep }]);
    expect(await db.select('SELECT speaker_id FROM known_role')).toEqual([{ speaker_id: keep }]);
    expect(await db.select('SELECT speaker_id FROM credit_override')).toEqual([{ speaker_id: keep }]);

    await refreshWork(db, adapters, a.workId);
    await refreshWork(db, adapters, b.workId);
    expect(await db.select('SELECT id FROM speaker')).toEqual([{ id: keep }]);
  });

  it('splitSpeakerRef creates separate speaker and re-import keeps them separate', async () => {
    const db = await createTestDb();
    // Gleicher Name, zwei Quellen-URLs (verschiedene Quellen) → automatisch zusammengeführt.
    const adapters = fakeAdapter({
      [URL1]: page([credit('Harry Potter', 'Max Felder', 1)])
    });
    const anisearch: SourceAdapter = {
      id: 'anisearch',
      kinds: ['serie'],
      search: async () => [],
      fetchWork: async () =>
        page([
          {
            roleName: 'Ash',
            speakerName: 'Max Felder',
            speakerUrl: 'https://www.anisearch.de/person/7',
            isMain: true,
            position: 1,
            imageUrl: null
          }
        ])
    };
    const all = { ...adapters, anisearch };
    const a = await workWithImport(db, 'HP', URL1, all);
    const b = await createWork(db, { type: 'serie', title: 'Pokémon' });
    await importMapping(db, all, await addMapping(db, b, 'anisearch', 'https://www.anisearch.de/anime/1'));
    const original = await speakerId(db, 'Max Felder');
    expect(await db.select('SELECT id FROM speaker')).toHaveLength(1);
    const [aCredit] = await credits(db, a.workId);
    await setKnown(db, aCredit.character_id, original, true);

    const [ref] = await db.select<{ id: number }>('SELECT id FROM speaker_ref WHERE url = ?', [
      'https://www.anisearch.de/person/7'
    ]);
    const split = await splitSpeakerRef(db, ref.id);

    expect(split).not.toBe(original);
    expect(await db.select('SELECT name FROM speaker WHERE id = ?', [split])).toEqual([{ name: 'Max Felder' }]);
    expect((await credits(db, b))[0].speaker_id).toBe(split);
    expect((await credits(db, a.workId))[0].speaker_id).toBe(original);
    expect(await db.select('SELECT speaker_id FROM known_role')).toEqual([{ speaker_id: original }]);
    // Das getrennte Paar wird nicht gleich wieder als Dublette vorgeschlagen.
    expect(await db.select('SELECT kind, key FROM dismissed_suggestion')).toEqual([
      { kind: 'speaker', key: `${Math.min(original, split)}-${Math.max(original, split)}` }
    ]);

    await refreshWork(db, all, a.workId);
    await refreshWork(db, all, b);
    expect((await credits(db, b))[0].speaker_id).toBe(split);
    expect((await credits(db, a.workId))[0].speaker_id).toBe(original);
    expect(await db.select('SELECT id FROM speaker ORDER BY id')).toEqual([{ id: original }, { id: split }]);
  });
});

const ANI_URL = 'https://www.anisearch.de/anime/1';

/** Synchronkartei (URL1) und aniSearch (ANI_URL) mit derselben Rolle/demselben Sprecher. */
function twoSourceAdapters(pages: Record<string, SourceWorkPage>) {
  const anisearch: SourceAdapter = {
    id: 'anisearch',
    kinds: ['film', 'serie'],
    search: async () => [],
    fetchWork: async (url) => {
      const p = pages[url];
      if (!p) throw new Error(`unbekannte URL ${url}`);
      return p;
    }
  };
  return { ...fakeAdapter(pages), anisearch };
}

function aniCredit(roleName: string, speakerName: string, n: number, isMain: boolean | null = null): SourceCredit {
  return { ...credit(roleName, speakerName, n, isMain), speakerUrl: `https://www.anisearch.de/person/${n}` };
}

describe('row actions', () => {
  async function mergedWork() {
    const db = await createTestDb();
    const adapters = twoSourceAdapters({
      // Dieselbe Rolle zweimal in einer Quelle (z. B. zwei Abschnitte) → ein Override-Tupel.
      [URL1]: page([
        credit('Ernest', 'Alexander Merbeth', 1),
        { ...credit('Ernest', 'Alexander Merbeth', 1), position: 2 }
      ]),
      [ANI_URL]: page([aniCredit('Ernest', 'Alexander MERBETH', 1)])
    });
    const { workId } = await workWithImport(db, 'Anime', URL1, adapters);
    const ani = await addMapping(db, workId, 'anisearch', ANI_URL);
    expect((await importMapping(db, adapters, ani)).error).toBeNull();
    return { db, adapters, workId };
  }

  it('row override survives refresh', async () => {
    const { db, adapters, workId } = await mergedWork();
    let view = (await getWorkView(db, workId))!;
    expect(view.rows).toHaveLength(1);
    expect(view.rows[0].creditIds).toHaveLength(3);

    await setRowHidden(db, view.rows[0].creditIds, true);
    expect((await credits(db, workId)).map((r) => r.hidden)).toEqual([1, 1, 1]);
    // Ein Override je Rohtupel (Quelle, Rolle, Sprecher), nicht je Credit.
    expect(await db.select('SELECT source, hidden FROM credit_override ORDER BY source')).toEqual([
      { source: 'anisearch', hidden: 1 },
      { source: 'synchronkartei', hidden: 1 }
    ]);

    await refreshWork(db, adapters, workId);
    expect((await credits(db, workId)).map((r) => r.hidden)).toEqual([1, 1, 1]);
    view = (await getWorkView(db, workId))!;
    expect(view.rows.map((r) => [r.hidden, r.sources])).toEqual([[true, ['synchronkartei', 'anisearch']]]);

    await setRowHidden(db, view.rows[0].creditIds, null);
    expect((await credits(db, workId)).map((r) => r.hidden)).toEqual([0, 0, 0]);
    expect(await db.select('SELECT id FROM credit_override')).toEqual([]);
  });

  it('setRowMain marks all credits of a row incl. manual ones', async () => {
    const { db, adapters, workId } = await mergedWork();
    const manualId = await addManualCredit(db, workId, 'Ernest', 'Alexander Merbeth', false);
    let view = (await getWorkView(db, workId))!;
    expect(view.rows).toHaveLength(1);
    expect(view.rows[0].manualCreditId).toBe(manualId);

    await setRowMain(db, view.rows[0].creditIds, true);
    await refreshWork(db, adapters, workId);
    expect((await credits(db, workId)).map((r) => r.is_main)).toEqual([1, 1, 1, 1]);
    view = (await getWorkView(db, workId))!;
    expect(view.rows[0].isMain).toBe(true);

    await setRowMain(db, view.rows[0].creditIds, false);
    expect((await credits(db, workId)).map((r) => r.is_main)).toEqual([0, 0, 0, 0]);
  });

  it('row overrides carry over to a newly added source', async () => {
    const db = await createTestDb();
    const adapters = twoSourceAdapters({
      [URL1]: page([credit('Ernest', 'Alexander Merbeth', 1), credit('Flora', 'Gabrielle Pietermann', 2, true)]),
      [ANI_URL]: page([
        aniCredit('Ernest', 'Alexander Merbeth', 1, true),
        aniCredit('Flora', 'Gabrielle Pietermann', 2, true)
      ])
    });
    const { workId } = await workWithImport(db, 'Anime', URL1, adapters);
    let view = (await getWorkView(db, workId))!;
    const row = (name: string) => view.rows.find((r) => r.characterName === name)!;
    await setRowHidden(db, row('Ernest').creditIds, true);
    await setRowMain(db, row('Flora').creditIds, false);

    const ani = await addMapping(db, workId, 'anisearch', ANI_URL);
    expect((await importMapping(db, adapters, ani)).error).toBeNull();
    view = (await getWorkView(db, workId))!;
    const summary = () =>
      view.rows
        .map((r) => [r.characterName, r.hidden, r.isMain, r.sources])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(summary()).toEqual([
      ['Ernest', true, true, ['synchronkartei', 'anisearch']],
      ['Flora', false, false, ['synchronkartei', 'anisearch']]
    ]);
    expect(view.mappings.map((m) => m.creditCount)).toEqual([2, 2]);

    await refreshWork(db, adapters, workId);
    view = (await getWorkView(db, workId))!;
    expect(summary()).toEqual([
      ['Ernest', true, true, ['synchronkartei', 'anisearch']],
      ['Flora', false, false, ['synchronkartei', 'anisearch']]
    ]);
  });

  it('a speaker-only override is not copied to a new source', async () => {
    const db = await createTestDb();
    const adapters = twoSourceAdapters({
      [URL1]: page([credit('Ernest', 'Alexander Merbeth', 1)]),
      [ANI_URL]: page([aniCredit('Ernest', 'Alexander Merbeth', 1, true)])
    });
    const { workId } = await workWithImport(db, 'Anime', URL1, adapters);
    const [c] = await credits(db, workId);
    await setCreditOverride(db, c.id, { speakerId: c.speaker_id });
    const ani = await addMapping(db, workId, 'anisearch', ANI_URL);
    await importMapping(db, adapters, ani);
    expect(await db.select('SELECT source FROM credit_override')).toEqual([{ source: 'synchronkartei' }]);
    expect((await getWorkView(db, workId))!.rows.map((r) => r.isMain)).toEqual([true]);
  });
});

describe('setRowSpeaker', () => {
  async function mergedWork() {
    const db = await createTestDb();
    const adapters = twoSourceAdapters({
      [URL1]: page([credit('Ernest', 'Alexander Merbeth', 1), credit('Flora', 'Gabrielle Pietermann', 2)]),
      [ANI_URL]: page([aniCredit('Ernest', 'Alexander MERBETH', 1), aniCredit('Flora', 'Gabrielle Pietermann', 2)])
    });
    const { workId } = await workWithImport(db, 'Anime', URL1, adapters);
    const ani = await addMapping(db, workId, 'anisearch', ANI_URL);
    expect((await importMapping(db, adapters, ani)).error).toBeNull();
    return { db, adapters, workId };
  }
  const rowOf = async (db: Db, workId: number, role: string) =>
    (await getWorkView(db, workId))!.rows.find((r) => r.characterName === role)!;

  it('corrects a merged row to an existing speaker and survives refresh', async () => {
    const { db, adapters, workId } = await mergedWork();
    const target = await speakerId(db, 'Gabrielle Pietermann');
    let row = await rowOf(db, workId, 'Ernest');
    expect(row.correctedFrom).toBeNull();
    await setRowSpeaker(db, row.creditIds, { id: target });

    // Ein Override je Rohtupel (Quelle), nicht je Credit.
    expect(await db.select('SELECT source, speaker_id FROM credit_override ORDER BY source')).toEqual([
      { source: 'anisearch', speaker_id: target },
      { source: 'synchronkartei', speaker_id: target }
    ]);
    row = await rowOf(db, workId, 'Ernest');
    expect(row).toMatchObject({ speakerId: target, speakerName: 'Gabrielle Pietermann', correctedFrom: 'Alexander Merbeth' });
    expect(row.sources).toEqual(['synchronkartei', 'anisearch']);

    await refreshWork(db, adapters, workId);
    row = await rowOf(db, workId, 'Ernest');
    expect(row).toMatchObject({ speakerId: target, speakerName: 'Gabrielle Pietermann', correctedFrom: 'Alexander Merbeth' });
    // Die Flora-Zeile bleibt unkorrigiert.
    expect((await rowOf(db, workId, 'Flora')).correctedFrom).toBeNull();
  });

  it('{name} creates or reuses a speaker', async () => {
    const { db, workId } = await mergedWork();
    let row = await rowOf(db, workId, 'Ernest');
    await setRowSpeaker(db, row.creditIds, { name: '  Neuer Name ' });
    row = await rowOf(db, workId, 'Ernest');
    expect(row.speakerName).toBe('Neuer Name');
    expect(row.correctedFrom).toBe('Alexander Merbeth');
    // Der ursprüngliche Sprecher hängt nirgends mehr und wird aufgeräumt; der neue bleibt (Override-Referenz).
    expect(await db.select('SELECT id FROM speaker WHERE name = ?', ['Alexander Merbeth'])).toEqual([]);
    expect(await db.select('SELECT id FROM speaker WHERE name = ?', ['Neuer Name'])).toHaveLength(1);

    // Wiederverwendung eines vorhandenen Sprechers über den Namen.
    const flora = await rowOf(db, workId, 'Flora');
    await setRowSpeaker(db, flora.creditIds, { name: 'neuer name' });
    expect((await rowOf(db, workId, 'Flora')).speakerName).toBe('Neuer Name');
    expect(await db.select('SELECT id FROM speaker WHERE name = ?', ['Neuer Name'])).toHaveLength(1);
  });

  it('null restores the source speaker', async () => {
    const { db, adapters, workId } = await mergedWork();
    let row = await rowOf(db, workId, 'Ernest');
    await setRowSpeaker(db, row.creditIds, { name: 'Neuer Name' });
    row = await rowOf(db, workId, 'Ernest');
    await setRowSpeaker(db, row.creditIds, null);
    row = await rowOf(db, workId, 'Ernest');
    expect(row).toMatchObject({ speakerName: 'Alexander Merbeth', correctedFrom: null });
    expect(await db.select('SELECT id FROM credit_override')).toEqual([]);
    expect(await db.select('SELECT id FROM speaker WHERE name = ?', ['Neuer Name'])).toEqual([]);
    await refreshWork(db, adapters, workId);
    expect((await rowOf(db, workId, 'Ernest')).speakerName).toBe('Alexander Merbeth');
  });

  it('blank name throws without writes', async () => {
    const { db, workId } = await mergedWork();
    const row = await rowOf(db, workId, 'Ernest');
    const before = await db.select('SELECT id FROM speaker ORDER BY id');
    await expect(setRowSpeaker(db, row.creditIds, { name: '   ' })).rejects.toThrow();
    expect(await db.select('SELECT id FROM credit_override')).toEqual([]);
    expect(await db.select('SELECT id FROM speaker ORDER BY id')).toEqual(before);
    expect((await rowOf(db, workId, 'Ernest')).speakerName).toBe('Alexander Merbeth');
  });

  it('updates manual credits directly', async () => {
    const { db, workId } = await mergedWork();
    await addManualCredit(db, workId, 'Ernest', 'Alexander Merbeth', false);
    const row = await rowOf(db, workId, 'Ernest');
    expect(row.manualCreditId).not.toBeNull();
    await setRowSpeaker(db, row.creditIds, { name: 'Neuer Name' });
    const view = (await getWorkView(db, workId))!;
    expect(view.rows.filter((r) => r.characterName === 'Ernest').map((r) => r.speakerName)).toEqual(['Neuer Name']);
    expect(view.credits.filter((c) => c.manual).map((c) => c.speakerName)).toEqual(['Neuer Name']);
  });
});

describe('mappings and deletion', () => {
  it('setMyVersion rejects anisearch mapping', async () => {
    const db = await createTestDb();
    const workId = await createWork(db, { type: 'serie', title: 'Anime' });
    const ani = await addMapping(db, workId, 'anisearch', ANI_URL);
    await expect(setMyVersion(db, workId, ani)).rejects.toThrow('Nur Synchronkartei-Fassungen sind wählbar');
    expect(await db.select('SELECT my_version_mapping_id AS v FROM work')).toEqual([{ v: null }]);
  });

  it('removeMapping clears my_version', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({
      [URL1]: page([credit('Harry Potter', 'Max Felder', 1)], 'Kino'),
      [URL2]: page([credit('Harry Potter', 'Anderer Sprecher', 2)], 'DVD')
    });
    const { workId, mappingId } = await workWithImport(db, 'HP', URL1, adapters);
    const second = await addMapping(db, workId, 'synchronkartei', URL2, 'DVD');
    await importMapping(db, adapters, second);
    await setMyVersion(db, workId, second);
    expect(await db.select('SELECT my_version_mapping_id AS v FROM work')).toEqual([{ v: second }]);

    await removeMapping(db, second);
    expect(await db.select('SELECT my_version_mapping_id AS v FROM work')).toEqual([{ v: null }]);
    expect(await db.select('SELECT id FROM source_mapping')).toEqual([{ id: mappingId }]);
    expect((await credits(db, workId)).map((r) => r.speaker)).toEqual(['Max Felder']);
    expect(await db.select("SELECT id FROM speaker WHERE name = 'Anderer Sprecher'")).toEqual([]);

    await setMyVersion(db, workId, mappingId);
    await setMyVersion(db, workId, null);
    expect(await db.select('SELECT my_version_mapping_id AS v FROM work')).toEqual([{ v: null }]);
  });

  it('deleteWork removes credits and orphans', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({
      [URL1]: page([credit('Harry Potter', 'Max Felder', 1), credit('Ron Weasley', 'Patrick Keller', 2)]),
      [URL2]: page([credit('Harry Potter', 'Max Felder', 1)])
    });
    const a = await workWithImport(db, 'HP1', URL1, adapters);
    const b = await workWithImport(db, 'HP2', URL2, adapters);
    const [, ron] = await credits(db, a.workId);
    await setCreditOverride(db, ron.id, { hidden: true });
    await renameCharacter(db, ron.character_id, 'Ronald Weasley');
    await addManualCredit(db, a.workId, 'Hagrid', 'Manueller Sprecher', false);

    await deleteWork(db, a.workId);

    expect(await db.select('SELECT id FROM work')).toEqual([{ id: b.workId }]);
    expect(await db.select('SELECT work_id FROM source_mapping')).toEqual([{ work_id: b.workId }]);
    expect(await db.select('SELECT work_id FROM credit')).toEqual([{ work_id: b.workId }]);
    expect(await db.select('SELECT * FROM credit_override')).toEqual([]);
    expect(await db.select('SELECT * FROM rename_rule')).toEqual([]);
    expect(await db.select('SELECT scope FROM character')).toEqual([{ scope: `w:${b.workId}` }]);
    expect(await db.select('SELECT name FROM speaker')).toEqual([{ name: 'Max Felder' }]);
  });

  it('deleteWork inside a collection keeps collection rules and known roles', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({
      [URL1]: page([credit('Hershel Layton', 'Mario Hassert', 1)]),
      [URL2]: page([credit('Hershel Layton', 'Mario Hassert', 1)])
    });
    const c = await createCollection(db, 'Layton');
    const a = await createWork(db, { type: 'film', title: 'Layton 1' });
    const b = await createWork(db, { type: 'film', title: 'Layton 2' });
    await setWorkCollection(db, a, c);
    await setWorkCollection(db, b, c);
    await importMapping(db, adapters, await addMapping(db, a, 'synchronkartei', URL1));
    await renameCharacter(db, (await characterId(db, `c:${c}`, 'Hershel Layton'))!, 'Professor Layton');
    const ch = (await characterId(db, `c:${c}`, 'Professor Layton'))!;
    const s = await speakerId(db, 'Mario Hassert');
    await setKnown(db, ch, s, true);

    await deleteWork(db, a);

    expect(await db.select('SELECT scope, from_norm, to_name FROM rename_rule')).toEqual([
      { scope: `c:${c}`, from_norm: 'hershel layton', to_name: 'Professor Layton' }
    ]);
    expect(await db.select('SELECT character_id, speaker_id FROM known_role')).toEqual([
      { character_id: ch, speaker_id: s }
    ]);
    await importMapping(db, adapters, await addMapping(db, b, 'synchronkartei', URL2));
    expect((await credits(db, b)).map((r) => [r.role, r.character_id, r.speaker_id])).toEqual([
      ['Professor Layton', ch, s]
    ]);
  });
});

describe('addMappingChecked', () => {
  function stub(id: SourceAdapter['id'], kinds: SourceAdapter['kinds']): SourceAdapter {
    return {
      id,
      kinds,
      search: async () => [],
      fetchWork: async () => page([])
    };
  }

  function checkedAdapters(anisearchKind: 'film' | 'serie') {
    const infoCalls: string[] = [];
    const anisearch = {
      ...stub('anisearch', ['film', 'serie']),
      related: async () => [],
      fetchWorkInfo: async (url: string) => {
        infoCalls.push(url);
        return { ...page([]), kind: anisearchKind, anisearchId: '5316' };
      }
    };
    return {
      adapters: {
        synchronkartei: stub('synchronkartei', ['film', 'serie']),
        spielestimmen: stub('spielestimmen', ['spiel']),
        anisearch
      },
      infoCalls
    };
  }

  it('checkSourceUrl validates (incl. aniSearch kind) without writing', async () => {
    const db = await createTestDb();
    const workId = await createWork(db, { type: 'film', title: 'Film' });
    const { adapters, infoCalls } = checkedAdapters('film');
    expect(await checkSourceUrl(db, adapters, workId, 'https://www.anisearch.de/anime/5316,professor-layton')).toEqual({
      source: 'anisearch',
      url: 'https://www.anisearch.de/anime/5316'
    });
    expect(infoCalls).toEqual(['https://www.anisearch.de/anime/5316']);
    expect(await checkSourceUrl(db, adapters, workId, 'kein link')).toHaveProperty('error');
    expect(await db.select('SELECT id FROM source_mapping')).toEqual([]);
  });

  it('rejects spielestimmen URL on a film', async () => {
    const db = await createTestDb();
    const workId = await createWork(db, { type: 'film', title: 'Film' });
    const { adapters } = checkedAdapters('film');
    const r = await addMappingChecked(db, adapters, workId, 'https://spielestimmen.de/spiele/professor-layton/');
    expect(r).toHaveProperty('error');
    expect(await db.select('SELECT id FROM source_mapping')).toEqual([]);
  });

  it('rejects anisearch film on a serie', async () => {
    const db = await createTestDb();
    const workId = await createWork(db, { type: 'serie', title: 'Serie' });
    const { adapters, infoCalls } = checkedAdapters('film');
    const r = await addMappingChecked(db, adapters, workId, 'https://www.anisearch.de/anime/5316,professor-layton');
    expect(r).toHaveProperty('error');
    expect(infoCalls).toEqual(['https://www.anisearch.de/anime/5316']);
    expect(await db.select('SELECT id FROM source_mapping')).toEqual([]);
  });

  it('rejects a synchronkartei serie URL on a film and invalid input', async () => {
    const db = await createTestDb();
    const workId = await createWork(db, { type: 'film', title: 'Film' });
    const { adapters } = checkedAdapters('film');
    expect(await addMappingChecked(db, adapters, workId, 'https://www.synchronkartei.de/serie/1')).toHaveProperty(
      'error'
    );
    expect(await addMappingChecked(db, adapters, workId, 'kein link')).toHaveProperty('error');
    expect(await db.select('SELECT id FROM source_mapping')).toEqual([]);
  });

  it('accepts matching kinds and rejects a duplicate URL', async () => {
    const db = await createTestDb();
    const film = await createWork(db, { type: 'film', title: 'Film' });
    const game = await createWork(db, { type: 'spiel', title: 'Spiel' });
    const { adapters, infoCalls } = checkedAdapters('film');

    const a = await addMappingChecked(db, adapters, film, 'https://www.anisearch.de/anime/5316');
    const s = await addMappingChecked(db, adapters, film, URL1);
    const g = await addMappingChecked(db, adapters, game, 'https://spielestimmen.de/spiele/professor-layton/');
    expect(a).toHaveProperty('mappingId');
    expect(s).toHaveProperty('mappingId');
    expect(g).toHaveProperty('mappingId');
    expect(infoCalls).toHaveLength(1);
    expect(await db.select('SELECT work_id, source, url FROM source_mapping ORDER BY id')).toEqual([
      { work_id: film, source: 'anisearch', url: 'https://www.anisearch.de/anime/5316' },
      { work_id: film, source: 'synchronkartei', url: URL1 },
      { work_id: game, source: 'spielestimmen', url: 'https://spielestimmen.de/spiele/professor-layton/' }
    ]);

    const dup = await addMappingChecked(db, adapters, film, `${URL1}/`);
    expect(dup).toHaveProperty('error');
    expect(await db.select('SELECT id FROM source_mapping')).toHaveLength(3);
  });
});

describe('role notes', () => {
  interface NoteRow {
    work_id: number;
    character_id: number;
    speaker_id: number;
    note: string;
  }

  async function notes(db: Db): Promise<NoteRow[]> {
    return db.select<NoteRow>(
      'SELECT work_id, character_id, speaker_id, note FROM role_note ORDER BY work_id, character_id, speaker_id'
    );
  }

  /** Zweiter Credit desselben Sprechers (gleiche Quell-URL wie Credit n). */
  function sameSpeaker(roleName: string, speakerName: string, n: number, position: number): SourceCredit {
    return { ...credit(roleName, speakerName, n), position };
  }

  it('setRoleNote trims, overwrites and deletes on empty or null', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({ [URL1]: page([credit('Moblit', 'Kohn', 1)]) });
    const { workId } = await workWithImport(db, 'Attack on Titan', URL1, adapters);
    const [c] = await credits(db, workId);
    const key = { work_id: workId, character_id: c.character_id, speaker_id: c.speaker_id };

    await setRoleNote(db, workId, c.character_id, c.speaker_id, '  Staffel 1–4  ');
    expect(await notes(db)).toEqual([{ ...key, note: 'Staffel 1–4' }]);
    await setRoleNote(db, workId, c.character_id, c.speaker_id, 'ab Folge 20');
    expect(await notes(db)).toEqual([{ ...key, note: 'ab Folge 20' }]);
    await setRoleNote(db, workId, c.character_id, c.speaker_id, '   ');
    expect(await notes(db)).toEqual([]);
    await setRoleNote(db, workId, c.character_id, c.speaker_id, 'x');
    await setRoleNote(db, workId, c.character_id, c.speaker_id, null);
    expect(await notes(db)).toEqual([]);
  });

  it('note survives refreshWork', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({ [URL1]: page([credit('Moblit', 'Kohn', 1)]) });
    const { workId } = await workWithImport(db, 'Attack on Titan', URL1, adapters);
    const [c] = await credits(db, workId);
    await setRoleNote(db, workId, c.character_id, c.speaker_id, 'Staffel 1');

    await refreshWork(db, adapters, workId);

    const [again] = await credits(db, workId);
    expect(await notes(db)).toEqual([
      { work_id: workId, character_id: again.character_id, speaker_id: again.speaker_id, note: 'Staffel 1' }
    ]);
  });

  it('note follows the work into a collection and back out', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({
      [URL1]: page([credit('Tony Stark', 'Tobias Meister', 1)]),
      [URL2]: page([credit('Tony Stark', 'Tobias Meister', 1)])
    });
    const a = await workWithImport(db, 'Iron Man', URL1, adapters);
    const b = await workWithImport(db, 'Iron Man 2', URL2, adapters);
    const s = await speakerId(db, 'Tobias Meister');
    const [ca] = await credits(db, a.workId);
    const [cb] = await credits(db, b.workId);
    await setRoleNote(db, a.workId, ca.character_id, s, 'Notiz A');
    await setRoleNote(db, b.workId, cb.character_id, s, 'Notiz B');

    const col = await createCollection(db, 'MCU');
    await setWorkCollection(db, a.workId, col);
    await setWorkCollection(db, b.workId, col);
    const shared = (await characterId(db, `c:${col}`, 'Tony Stark'))!;
    expect(await notes(db)).toEqual([
      { work_id: a.workId, character_id: shared, speaker_id: s, note: 'Notiz A' },
      { work_id: b.workId, character_id: shared, speaker_id: s, note: 'Notiz B' }
    ]);

    // Die Kollektionsrolle bleibt für A bestehen; B bekommt wieder eine eigene Rolle samt Notiz.
    await setWorkCollection(db, b.workId, null);
    const own = (await characterId(db, `w:${b.workId}`, 'Tony Stark'))!;
    expect(await notes(db)).toEqual([
      { work_id: a.workId, character_id: shared, speaker_id: s, note: 'Notiz A' },
      { work_id: b.workId, character_id: own, speaker_id: s, note: 'Notiz B' }
    ]);
  });

  it('note follows a rename merge; a conflicting note is appended', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({
      [URL1]: page([
        credit('Moblit (1. Stimme)', 'Kohn', 1),
        credit('Moblit (2. Stimme)', 'Walenta', 2),
        sameSpeaker('Moblit', 'Walenta', 2, 3),
        sameSpeaker('Moblit (2. Stimme)', 'Walenta', 2, 4)
      ])
    });
    const { workId } = await workWithImport(db, 'Attack on Titan', URL1, adapters);
    const kohn = await speakerId(db, 'Kohn');
    const walenta = await speakerId(db, 'Walenta');
    const first = (await characterId(db, `w:${workId}`, 'Moblit (1. Stimme)'))!;
    const second = (await characterId(db, `w:${workId}`, 'Moblit (2. Stimme)'))!;
    const moblit = (await characterId(db, `w:${workId}`, 'Moblit'))!;
    await setRoleNote(db, workId, first, kohn, 'Staffel 1');
    await setRoleNote(db, workId, moblit, walenta, 'ab Staffel 2');
    await setRoleNote(db, workId, second, walenta, 'Staffel 3');

    await renameCharacter(db, first, 'Moblit');
    await renameCharacter(db, second, 'Moblit');

    expect(await notes(db)).toEqual([
      { work_id: workId, character_id: moblit, speaker_id: kohn, note: 'Staffel 1' },
      { work_id: workId, character_id: moblit, speaker_id: walenta, note: 'ab Staffel 2 / Staffel 3' }
    ]);
  });

  it('renameCharacter without credits moves its notes into the target', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({ [URL1]: page([credit('Hershel Layton', 'Mario Hassert', 1)]) });
    const { workId, mappingId } = await workWithImport(db, 'Layton', URL1, adapters);
    const [c] = await credits(db, workId);
    await setRoleNote(db, workId, c.character_id, c.speaker_id, 'Teil 1');
    await removeMapping(db, mappingId);
    await addManualCredit(db, workId, 'Professor Layton', 'Mario Hassert', false);
    const professor = (await characterId(db, `w:${workId}`, 'Professor Layton'))!;

    await renameCharacter(db, c.character_id, 'Professor Layton');

    expect(await db.select('SELECT id FROM character')).toEqual([{ id: professor }]);
    expect(await notes(db)).toEqual([
      { work_id: workId, character_id: professor, speaker_id: c.speaker_id, note: 'Teil 1' }
    ]);
  });

  it('mergeSpeakers repoints notes; on conflict keeps the existing note and appends the other', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({
      [URL1]: page([
        credit('Harry Potter', 'Max Felder', 1),
        credit('Harry Potter', 'Maximilian Felder', 2),
        sameSpeaker('Ron Weasley', 'Maximilian Felder', 2, 3)
      ])
    });
    const { workId } = await workWithImport(db, 'HP1', URL1, adapters);
    const keep = await speakerId(db, 'Max Felder');
    const merge = await speakerId(db, 'Maximilian Felder');
    const harry = (await characterId(db, `w:${workId}`, 'Harry Potter'))!;
    const ron = (await characterId(db, `w:${workId}`, 'Ron Weasley'))!;
    await setRoleNote(db, workId, harry, keep, 'Teil 1');
    await setRoleNote(db, workId, harry, merge, 'Teil 2');
    await setRoleNote(db, workId, ron, merge, 'kurz');

    await mergeSpeakers(db, keep, merge);

    expect(await notes(db)).toEqual(
      [
        { work_id: workId, character_id: harry, speaker_id: keep, note: 'Teil 1 / Teil 2' },
        { work_id: workId, character_id: ron, speaker_id: keep, note: 'kurz' }
      ].sort((x, y) => x.character_id - y.character_id)
    );
  });

  it('cleanupOrphans keeps a character and speaker referenced only by a note', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({ [URL1]: page([credit('Moblit', 'Kohn', 1)]) });
    const { workId, mappingId } = await workWithImport(db, 'Attack on Titan', URL1, adapters);
    const [c] = await credits(db, workId);
    await setRoleNote(db, workId, c.character_id, c.speaker_id, 'Staffel 1');

    await removeMapping(db, mappingId);

    expect(await db.select('SELECT id FROM character')).toEqual([{ id: c.character_id }]);
    expect(await db.select('SELECT id FROM speaker')).toEqual([{ id: c.speaker_id }]);
    expect(await notes(db)).toHaveLength(1);
  });

  it("deleteWork removes only that work's notes", async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({
      [URL1]: page([credit('Tony Stark', 'Tobias Meister', 1)]),
      [URL2]: page([credit('Tony Stark', 'Tobias Meister', 1)])
    });
    const col = await createCollection(db, 'MCU');
    const a = await createWork(db, { type: 'film', title: 'Iron Man' });
    const b = await createWork(db, { type: 'film', title: 'Iron Man 2' });
    await setWorkCollection(db, a, col);
    await setWorkCollection(db, b, col);
    await importMapping(db, adapters, await addMapping(db, a, 'synchronkartei', URL1));
    await importMapping(db, adapters, await addMapping(db, b, 'synchronkartei', URL2));
    const ch = (await characterId(db, `c:${col}`, 'Tony Stark'))!;
    const s = await speakerId(db, 'Tobias Meister');
    await setRoleNote(db, a, ch, s, 'Notiz A');
    await setRoleNote(db, b, ch, s, 'Notiz B');

    await deleteWork(db, a);
    expect(await notes(db)).toEqual([{ work_id: b, character_id: ch, speaker_id: s, note: 'Notiz B' }]);

    await deleteWork(db, b);
    expect(await notes(db)).toEqual([]);
    expect(await db.select('SELECT id FROM speaker')).toEqual([]);
  });
});

describe('undo a merge', () => {
  const notes = (db: Db) =>
    db.select<{ work_id: number; character_id: number; speaker_id: number; note: string }>(
      'SELECT work_id, character_id, speaker_id, note FROM role_note ORDER BY work_id, character_id, speaker_id'
    );

  async function mergedMoblit(db: Db) {
    const adapters = fakeAdapter({
      [URL1]: page([
        credit('Moblit (1. Stimme)', 'Sprecher Eins', 1),
        credit('Moblit (2. Stimme)', 'Sprecher Zwei', 2),
        credit('Hanji', 'Sprecher Drei', 3)
      ])
    });
    const { workId } = await workWithImport(db, 'Attack', URL1, adapters);
    await renameCharacter(db, (await characterId(db, `w:${workId}`, 'Moblit (1. Stimme)'))!, 'Moblit');
    await renameCharacter(db, (await characterId(db, `w:${workId}`, 'Moblit (2. Stimme)'))!, 'Moblit');
    return { workId, moblit: (await characterId(db, `w:${workId}`, 'Moblit'))! };
  }

  it('listMergedNames lists the rules pointing at the role and nothing unrelated', async () => {
    const db = await createTestDb();
    const { workId, moblit } = await mergedMoblit(db);
    // Schreibweisen-Regel (gleiche Norm) und fremde Regel dürfen nicht auftauchen
    await renameCharacter(db, moblit, 'MOBLIT');
    await renameCharacter(db, (await characterId(db, `w:${workId}`, 'Hanji'))!, 'Hanji Zoe');

    const merged = await listMergedNames(db, (await characterId(db, `w:${workId}`, 'MOBLIT'))!);
    expect(merged.map((m) => m.fromName)).toEqual(['Moblit (1. Stimme)', 'Moblit (2. Stimme)']);
    const rules = await db.select<{ id: number; from_norm: string }>('SELECT id, from_norm FROM rename_rule');
    expect(merged.map((m) => m.ruleId).sort()).toEqual(
      rules.filter((r) => r.from_norm.startsWith('moblit (')).map((r) => r.id).sort()
    );
    expect(await listMergedNames(db, (await characterId(db, `w:${workId}`, 'Hanji Zoe'))!)).toEqual([
      { ruleId: expect.any(Number), fromName: 'Hanji' }
    ]);
  });

  it('listMergedNames follows repointed rules and falls back to from_norm without credits', async () => {
    const db = await createTestDb();
    const { workId, moblit } = await mergedMoblit(db);
    await renameCharacter(db, moblit, 'Moblit Berner');
    const id = (await characterId(db, `w:${workId}`, 'Moblit Berner'))!;
    expect((await listMergedNames(db, id)).map((m) => m.fromName)).toEqual([
      'Moblit (1. Stimme)',
      'Moblit (2. Stimme)'
    ]);
    // Regel ohne passenden Credit (z. B. Quelle liefert die Rolle nicht mehr)
    await db.execute("INSERT INTO rename_rule (scope, from_norm, to_name) VALUES (?, 'moblit alt', 'Moblit Berner')", [
      `w:${workId}`
    ]);
    expect((await listMergedNames(db, id)).map((m) => m.fromName)).toContain('moblit alt');
    expect(await listMergedNames(db, 99999)).toEqual([]);
  });

  it('removeRenameRule splits the credits off, keeps known_role and moves the note with its speaker', async () => {
    const db = await createTestDb();
    const { workId, moblit } = await mergedMoblit(db);
    const one = await speakerId(db, 'Sprecher Eins');
    const two = await speakerId(db, 'Sprecher Zwei');
    await setKnown(db, moblit, one, true);
    await setKnown(db, moblit, two, true);
    await setRoleNote(db, workId, moblit, two, 'ab Folge 20');

    const rule = (await listMergedNames(db, moblit)).find((m) => m.fromName === 'Moblit (2. Stimme)')!;
    await removeRenameRule(db, rule.ruleId);

    expect((await credits(db, workId)).map((c) => [c.role, c.speaker])).toEqual([
      ['Moblit', 'Sprecher Eins'],
      ['Moblit (2. Stimme)', 'Sprecher Zwei'],
      ['Hanji', 'Sprecher Drei']
    ]);
    const split = (await characterId(db, `w:${workId}`, 'Moblit (2. Stimme)'))!;
    expect(await db.select('SELECT id FROM character WHERE scope = ? AND name = ?', [`w:${workId}`, 'Moblit'])).toEqual([
      { id: moblit }
    ]);
    // known_role bleibt bei der Rolle, die den Namen behält
    expect(
      await db.select('SELECT character_id, speaker_id FROM known_role ORDER BY speaker_id')
    ).toEqual([
      { character_id: moblit, speaker_id: one },
      { character_id: moblit, speaker_id: two }
    ]);
    // Notiz folgt dem Sprecher auf die abgetrennte Rolle
    expect(await notes(db)).toEqual([{ work_id: workId, character_id: split, speaker_id: two, note: 'ab Folge 20' }]);
    // die andere Regel bleibt, die entfernte ist weg
    expect((await listMergedNames(db, moblit)).map((m) => m.fromName)).toEqual(['Moblit (1. Stimme)']);
  });

  it('removeRenameRule for a rule on a role that only has that source name restores the original role', async () => {
    const db = await createTestDb();
    const adapters = fakeAdapter({ [URL1]: page([credit('Hershel Layton', 'Mario Hassert', 1)]) });
    const { workId } = await workWithImport(db, 'Layton', URL1, adapters);
    const old = (await credits(db, workId))[0];
    await renameCharacter(db, old.character_id, 'Professor Layton');
    const prof = (await characterId(db, `w:${workId}`, 'Professor Layton'))!;
    const s = await speakerId(db, 'Mario Hassert');
    await setKnown(db, prof, s, true);

    const [m] = await listMergedNames(db, prof);
    await removeRenameRule(db, m.ruleId);

    const back = (await characterId(db, `w:${workId}`, 'Hershel Layton'))!;
    expect(await characterId(db, `w:${workId}`, 'Professor Layton')).toBeNull();
    expect(await db.select('SELECT character_id, speaker_id FROM known_role')).toEqual([
      { character_id: back, speaker_id: s }
    ]);
  });

  it('removeRenameRule throws for an unknown rule and changes nothing', async () => {
    const db = await createTestDb();
    const { workId } = await mergedMoblit(db);
    const before = await credits(db, workId);
    await expect(removeRenameRule(db, 99999)).rejects.toThrow('99999');
    expect(await credits(db, workId)).toEqual(before);
    expect(await db.select('SELECT id FROM rename_rule')).toHaveLength(2);
  });
});
