import { describe, it, expect } from 'vitest';
import type { Db } from '$lib/db/db';
import { importMapping } from '$lib/domain/importer';
import {
  acceptCollectionSuggestion,
  acceptRoleSuggestion,
  collectionSuggestions,
  type RoleSuggestion,
  countSuggestions,
  dismissSuggestion,
  listSuggestions,
  roleSuggestions,
  speakerSuggestions
} from '$lib/domain/suggestions';
import type { SourceAdapter, SourceCredit, SourceId } from '$lib/sources/types';
import { addMapping, createCollection, createWork, renameCharacter, setWorkCollection } from '$lib/domain/works';
import { normName } from '$lib/text/normalize';
import { createTestDb } from '../helpers/test-db';

function cr(
  roleName: string,
  speakerName: string,
  position: number,
  url: string,
  isMain: boolean | null = null
): SourceCredit {
  return { roleName, speakerName, speakerUrl: url, isMain, position, imageUrl: null };
}

function sk(roleName: string, speakerName: string, position: number, isMain: boolean | null = null): SourceCredit {
  return cr(
    roleName,
    speakerName,
    position,
    `https://www.synchronkartei.de/sprecher/${normName(speakerName).replace(/ /g, '-')}`,
    isMain
  );
}

function ani(roleName: string, speakerName: string, position: number): SourceCredit {
  return cr(
    roleName,
    speakerName,
    position,
    `https://www.anisearch.de/person/${normName(speakerName).replace(/ /g, '-')}`
  );
}

let urlCounter = 0;

/** Legt eine Zuordnung der Quelle an und importiert die Besetzung über einen Fake-Adapter. */
async function importSource(
  db: Db,
  source: SourceId,
  workId: number,
  credits: SourceCredit[],
  versionLabel: string | null = null
): Promise<number> {
  const url =
    source === 'anisearch'
      ? `https://www.anisearch.de/anime/${++urlCounter}`
      : `https://www.synchronkartei.de/film/${++urlCounter}`;
  const mappingId = await addMapping(db, workId, source, url);
  const adapter: SourceAdapter = {
    id: source,
    kinds: ['film', 'serie'],
    search: async () => [],
    fetchWork: async () => ({ title: 'Werk', year: null, versionLabel, credits })
  };
  const r = await importMapping(db, { [source]: adapter }, mappingId);
  expect(r.error).toBeNull();
  return mappingId;
}

async function speakerId(db: Db, name: string): Promise<number> {
  const rows = await db.select<{ id: number }>('SELECT id FROM speaker WHERE name = ?', [name]);
  return rows[0].id;
}

/** Sichtbare Rollennamen eines Sprechers in einem Werk (sortiert). */
async function rolesOf(db: Db, workId: number, speakerName: string): Promise<string[]> {
  const rows = await db.select<{ name: string }>(
    `SELECT DISTINCT ch.name FROM credit c JOIN character ch ON ch.id = c.character_id JOIN speaker s ON s.id = c.speaker_id
     WHERE c.work_id = ? AND s.name = ? AND c.hidden = 0 ORDER BY ch.name`,
    [workId, speakerName]
  );
  return rows.map((r) => r.name);
}

/** Werk mit Besetzung aus [Sprecher, Position]-Paaren (Rollen R1, R2, …). */
async function workWith(db: Db, title: string, cast: [string, number][]): Promise<number> {
  const w = await createWork(db, { type: 'serie', title });
  await importSource(
    db,
    'synchronkartei',
    w,
    cast.map(([name, pos], i) => sk(`R${i}`, name, pos))
  );
  return w;
}

describe('roleSuggestions', () => {
  it('suggests merging roles of the same speaker from different sources in one work', async () => {
    const db = await createTestDb();
    const w = await createWork(db, { type: 'serie', title: 'Frieren' });
    await importSource(db, 'synchronkartei', w, [sk('Ernest', 'Alexander Merbeth', 1)]);
    await importSource(db, 'anisearch', w, [ani('Ernest Drowrig', 'Alexander Merbeth', 1)]);
    const s = await roleSuggestions(db);
    expect(s).toHaveLength(1);
    expect(s[0].from.name).toBe('Ernest');
    expect(s[0].to.name).toBe('Ernest Drowrig');
    expect(s[0].speaker.name).toBe('Alexander Merbeth');
    expect(s[0].workId).toBe(w);
    expect(s[0].scope).toBe(`w:${w}`);
    expect(s[0].key).toBe(`${Math.min(s[0].from.id, s[0].to.id)}-${Math.max(s[0].from.id, s[0].to.id)}`);
  });

  it('no suggestion for one-source multi-role', async () => {
    const db = await createTestDb();
    const w = await createWork(db, { type: 'serie', title: 'Frieren' });
    await importSource(db, 'anisearch', w, [ani('Wache', 'Peter Müller', 1), ani('Bote', 'Peter Müller', 2)]);
    expect(await roleSuggestions(db)).toEqual([]);
  });

  it('suggests roles with a shared word within one collection', async () => {
    const db = await createTestDb();
    const coll = await createCollection(db, 'Layton');
    const a = await createWork(db, { type: 'spiel', title: 'Professor Layton und das geheimnisvolle Dorf' });
    const b = await createWork(db, { type: 'spiel', title: 'Professor Layton und die Schatulle der Pandora' });
    await setWorkCollection(db, a, coll);
    await setWorkCollection(db, b, coll);
    await importSource(db, 'synchronkartei', a, [sk('Hershel Layton', 'Mario Hassert', 1)]);
    await importSource(db, 'synchronkartei', b, [sk('Professor Layton', 'Mario Hassert', 1)]);
    const s = await roleSuggestions(db);
    expect(s).toHaveLength(1);
    expect(s[0].scope).toBe(`c:${coll}`);
    expect(s[0].collectionId).toBe(coll);
    expect(s[0].workId).toBeNull();
    expect([s[0].from.name, s[0].to.name].sort()).toEqual(['Hershel Layton', 'Professor Layton']);
  });

  it('no collection suggestion for roles one mapping lists together', async () => {
    const db = await createTestDb();
    const coll = await createCollection(db, 'Layton');
    const a = await createWork(db, { type: 'spiel', title: 'A' });
    await setWorkCollection(db, a, coll);
    await importSource(db, 'synchronkartei', a, [sk('Wache 1', 'Peter Müller', 1), sk('Wache 2', 'Peter Müller', 2)]);
    expect(await roleSuggestions(db)).toEqual([]);
  });

  it('role reason names the versions of different Synchronkartei mappings', async () => {
    const db = await createTestDb();
    const w = await createWork(db, { type: 'film', title: 'Film' });
    await importSource(db, 'synchronkartei', w, [sk('Ernest', 'Alexander Merbeth', 1)], 'Kinofassung');
    await importSource(db, 'synchronkartei', w, [sk('Ernest Drowrig', 'Alexander Merbeth', 1)], 'Neusynchro');
    const s = await roleSuggestions(db);
    expect(s).toHaveLength(1);
    expect(s[0].reason).toContain('Kinofassung');
    expect(s[0].reason).toContain('Neusynchro');
  });

  it('no role suggestion across different collections', async () => {
    const db = await createTestDb();
    const c1 = await createCollection(db, 'Layton 1');
    const c2 = await createCollection(db, 'Layton 2');
    const a = await createWork(db, { type: 'spiel', title: 'A' });
    const b = await createWork(db, { type: 'spiel', title: 'B' });
    await setWorkCollection(db, a, c1);
    await setWorkCollection(db, b, c2);
    await importSource(db, 'synchronkartei', a, [sk('Hershel Layton', 'Mario Hassert', 1)]);
    await importSource(db, 'synchronkartei', b, [sk('Professor Layton', 'Mario Hassert', 1)]);
    expect(await roleSuggestions(db)).toEqual([]);
  });

  it('carries work title and collection name', async () => {
    const db = await createTestDb();
    const w = await createWork(db, { type: 'serie', title: 'Frieren' });
    await importSource(db, 'synchronkartei', w, [sk('Ernest', 'Alexander Merbeth', 1)]);
    await importSource(db, 'anisearch', w, [ani('Ernest Drowrig', 'Alexander Merbeth', 1)]);
    const coll = await createCollection(db, 'Layton');
    const a = await createWork(db, { type: 'spiel', title: 'A' });
    const b = await createWork(db, { type: 'spiel', title: 'B' });
    await setWorkCollection(db, a, coll);
    await setWorkCollection(db, b, coll);
    await importSource(db, 'synchronkartei', a, [sk('Hershel Layton', 'Mario Hassert', 1)]);
    await importSource(db, 'synchronkartei', b, [sk('Professor Layton', 'Mario Hassert', 1)]);
    const s = await roleSuggestions(db);
    expect(s.map((x) => [x.workTitle, x.collectionName])).toEqual([
      ['Frieren', null],
      [null, 'Layton']
    ]);
  });

  it('generic role words alone are no match within a collection', async () => {
    const db = await createTestDb();
    const coll = await createCollection(db, 'MCU');
    const a = await createWork(db, { type: 'film', title: 'A' });
    const b = await createWork(db, { type: 'film', title: 'B' });
    await setWorkCollection(db, a, coll);
    await setWorkCollection(db, b, coll);
    await importSource(db, 'synchronkartei', a, [
      sk('SHIELD-Pilot', 'Andreas Hosang', 1),
      sk('Secret Service Agent', 'Klaus Lochthove', 2),
      sk('Junger Soldat', 'Peter Müller', 3)
    ]);
    await importSource(db, 'synchronkartei', b, [
      sk('SHIELD-Lieutenant', 'Andreas Hosang', 1),
      sk('Agent Jasper Sitwell', 'Klaus Lochthove', 2),
      sk('Alter Soldat', 'Peter Müller', 3)
    ]);
    expect(await roleSuggestions(db)).toEqual([]);
  });

  it('recast role: the role shared by several speakers becomes the target', async () => {
    const db = await createTestDb();
    const w = await createWork(db, { type: 'serie', title: 'Attack on Titan' });
    await importSource(db, 'synchronkartei', w, [
      sk('Moblit (1. Stimme)', 'Christopher Kohn', 1),
      sk('Moblit (2. Stimme)', 'Johannes Walenta', 2)
    ]);
    await importSource(db, 'anisearch', w, [
      ani('Moblit', 'Christopher Kohn', 1),
      ani('Moblit', 'Johannes Walenta', 2)
    ]);
    const s = await roleSuggestions(db);
    expect(s.map((x) => [x.speaker.name, x.from.name, x.to.name])).toEqual([
      ['Christopher Kohn', 'Moblit (1. Stimme)', 'Moblit'],
      ['Johannes Walenta', 'Moblit (2. Stimme)', 'Moblit']
    ]);
    expect(s[0].reason).toContain('betrifft auch: Johannes Walenta');

    await acceptRoleSuggestion(db, s[0], s[0].to.name);
    expect(await rolesOf(db, w, 'Christopher Kohn')).toEqual(['Moblit']);
    expect(await rolesOf(db, w, 'Johannes Walenta')).toEqual(['Moblit', 'Moblit (2. Stimme)']);
  });

  it('skips a pair when both roles are shared by other speakers', async () => {
    const db = await createTestDb();
    const w = await createWork(db, { type: 'serie', title: 'Attack on Titan' });
    await importSource(db, 'synchronkartei', w, [
      sk('Moblit Berner', 'Christopher Kohn', 1),
      sk('Moblit Berner', 'Johannes Walenta', 2)
    ]);
    await importSource(db, 'anisearch', w, [
      ani('Moblit', 'Christopher Kohn', 1),
      ani('Moblit', 'Johannes Walenta', 2)
    ]);
    expect(await roleSuggestions(db)).toEqual([]);
  });

  describe('acceptRoleSuggestion', () => {
    async function frieren(): Promise<{ db: Db; w: number; s: RoleSuggestion }> {
      const db = await createTestDb();
      const w = await createWork(db, { type: 'serie', title: 'Frieren' });
      await importSource(db, 'synchronkartei', w, [sk('Ernest', 'Alexander Merbeth', 1)]);
      await importSource(db, 'anisearch', w, [ani('Ernest Drowrig', 'Alexander Merbeth', 1)]);
      const [s] = await roleSuggestions(db);
      return { db, w, s };
    }

    it('default target merges into the target role', async () => {
      const { db, w, s } = await frieren();
      await acceptRoleSuggestion(db, s, 'Ernest Drowrig');
      expect(await rolesOf(db, w, 'Alexander Merbeth')).toEqual(['Ernest Drowrig']);
      expect(await roleSuggestions(db)).toEqual([]);
    });

    it('case-only change of the target spelling', async () => {
      const { db, w, s } = await frieren();
      await acceptRoleSuggestion(db, s, ' Ernest DROWRIG ');
      expect(await rolesOf(db, w, 'Alexander Merbeth')).toEqual(['Ernest DROWRIG']);
    });

    it('target = the source role name keeps the source role', async () => {
      const { db, w, s } = await frieren();
      await acceptRoleSuggestion(db, s, 'Ernest');
      expect(await rolesOf(db, w, 'Alexander Merbeth')).toEqual(['Ernest']);
      expect(await roleSuggestions(db)).toEqual([]);
    });

    it('third name renames both roles', async () => {
      const { db, w, s } = await frieren();
      await acceptRoleSuggestion(db, s, 'Ernest der Magier');
      expect(await rolesOf(db, w, 'Alexander Merbeth')).toEqual(['Ernest der Magier']);
    });

    it('blank name throws before writing', async () => {
      const { db, s } = await frieren();
      await expect(acceptRoleSuggestion(db, s, '  ')).rejects.toThrow();
      expect(await db.select('SELECT * FROM rename_rule')).toEqual([]);
    });
  });

  it('accepting via renameCharacter makes the suggestion disappear', async () => {
    const db = await createTestDb();
    const w = await createWork(db, { type: 'serie', title: 'Frieren' });
    await importSource(db, 'synchronkartei', w, [sk('Ernest', 'Alexander Merbeth', 1)]);
    await importSource(db, 'anisearch', w, [ani('Ernest Drowrig', 'Alexander Merbeth', 1)]);
    const [s] = await roleSuggestions(db);
    await renameCharacter(db, s.from.id, s.to.name);
    expect(await roleSuggestions(db)).toEqual([]);
  });
});

const dummies = new WeakMap<Db, { work: number; character: number }>();

/** Eigenes Dummy-Werk mit einer Dummy-Rolle für Sprecher-Fixtures. */
async function dummy(db: Db): Promise<{ work: number; character: number }> {
  let d = dummies.get(db);
  if (!d) {
    const work = await createWork(db, { type: 'film', title: 'Dummy' });
    const character = (
      await db.execute('INSERT INTO character (scope, name, norm_name) VALUES (?, ?, ?)', [`w:${work}`, 'R', 'r'])
    ).lastInsertId;
    d = { work, character };
    dummies.set(db, d);
  }
  return d;
}

async function addSpeaker(db: Db, name: string, credits = 1, source = 'synchronkartei'): Promise<number> {
  const d = await dummy(db);
  const id = (await db.execute('INSERT INTO speaker (name, norm_name) VALUES (?, ?)', [name, normName(name)]))
    .lastInsertId;
  await db.execute('INSERT INTO speaker_ref (speaker_id, source, url) VALUES (?, ?, ?)', [
    id,
    source,
    `https://x/${id}`
  ]);
  for (let i = 0; i < credits; i++) {
    await db.execute(
      `INSERT INTO credit (work_id, mapping_id, character_id, speaker_id, raw_role, raw_speaker) VALUES (?, NULL, ?, ?, 'R', ?)`,
      [d.work, d.character, id, name]
    );
  }
  return id;
}

describe('speakerSuggestions', () => {
  it('suggests names with edit distance 1; keep = more credits', async () => {
    const db = await createTestDb();
    const a = await addSpeaker(db, 'Tobias Meister', 3);
    const b = await addSpeaker(db, 'Tobias Meiser', 1, 'anisearch');
    const s = await speakerSuggestions(db);
    expect(s).toHaveLength(1);
    expect(s[0].key).toBe(`${a}-${b}`);
    expect(s[0].keep).toEqual({ id: a, name: 'Tobias Meister', credits: 3, sources: ['synchronkartei'] });
    expect(s[0].merge).toEqual({ id: b, name: 'Tobias Meiser', credits: 1, sources: ['anisearch'] });
  });

  it('counts only visible credits', async () => {
    const db = await createTestDb();
    const a = await addSpeaker(db, 'Tobias Meister', 2);
    await addSpeaker(db, 'Tobias Meiser', 1);
    await db.execute('UPDATE credit SET hidden = 1 WHERE id = (SELECT MIN(id) FROM credit WHERE speaker_id = ?)', [a]);
    const [s] = await speakerSuggestions(db);
    expect(s.keep.id).toBe(a);
    expect(s.keep.credits).toBe(1);
    expect(s.merge.credits).toBe(1);
  });

  it('suggests names with swapped parts', async () => {
    const db = await createTestDb();
    await addSpeaker(db, 'Tobias Meister');
    await addSpeaker(db, 'Meister Tobias');
    expect(await speakerSuggestions(db)).toHaveLength(1);
  });

  it('no suggestion for short names with distance 2', async () => {
    const db = await createTestDb();
    await addSpeaker(db, 'Anna Lena');
    await addSpeaker(db, 'Anna Lisa');
    expect(await speakerSuggestions(db)).toEqual([]);
  });

  it('suggests identical names kept apart by the source, with a hint', async () => {
    const db = await createTestDb();
    await addSpeaker(db, 'Peter Weis');
    await addSpeaker(db, 'Peter Weis');
    const s = await speakerSuggestions(db);
    expect(s).toHaveLength(1);
    expect(s[0].reason).toMatch(/verschiedene Personen/);
  });

  it('handles 5 000 speakers in under 2 s', async () => {
    const db = await createTestDb();
    const letters = 'abcdefghijklmnopqrstuvwxyz';
    let seed = 42;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const word = (n: number) => Array.from({ length: n }, () => letters[Math.floor(rand() * 26)]).join('');
    for (let i = 0; i < 5000; i++) {
      await addSpeaker(db, `${word(4 + Math.floor(rand() * 5))} ${word(5 + Math.floor(rand() * 6))}`);
    }
    const t0 = performance.now();
    await speakerSuggestions(db);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe('collectionSuggestions', () => {
  it('suggests a new collection for two uncollected works sharing 2 speakers', async () => {
    const db = await createTestDb();
    const a = await createWork(db, { type: 'film', title: 'Alpha' });
    const b = await createWork(db, { type: 'film', title: 'Beta' });
    await importSource(db, 'synchronkartei', a, [sk('X', 'Tobias Meister', 1), sk('Y', 'Katrin Fröhlich', 2)]);
    await importSource(db, 'synchronkartei', b, [sk('Z', 'Tobias Meister', 1), sk('W', 'Katrin Fröhlich', 2)]);
    const s = await collectionSuggestions(db);
    expect(s).toHaveLength(1);
    expect(s[0].key).toBe(`w${a}-w${b}`);
    expect(s[0].target).toEqual({ type: 'work', id: b, title: 'Beta' });
    expect(s[0].work).toEqual({ id: a, title: 'Alpha' });
    expect(s[0].sharedWord).toBeNull();
    expect(s[0].suggestedName).toBe('Beta');
    expect(s[0].sharedSpeakers.map((x) => x.name).sort()).toEqual(['Katrin Fröhlich', 'Tobias Meister']);
  });

  it('suggests an existing collection with shared word and 1 speaker', async () => {
    const db = await createTestDb();
    const coll = await createCollection(db, 'Layton');
    const a = await createWork(db, { type: 'spiel', title: 'Professor Layton und das geheimnisvolle Dorf' });
    await setWorkCollection(db, a, coll);
    await importSource(db, 'synchronkartei', a, [sk('Hershel Layton', 'Mario Hassert', 1, true)]);
    const b = await createWork(db, { type: 'spiel', title: 'Layton: Katrielle' });
    await importSource(db, 'synchronkartei', b, [sk('Hershel Layton', 'Mario Hassert', 1, true)]);
    const s = await collectionSuggestions(db);
    expect(s).toHaveLength(1);
    expect(s[0].key).toBe(`w${b}-c${coll}`);
    expect(s[0].target).toEqual({ type: 'collection', id: coll, name: 'Layton' });
    expect(s[0].sharedWord).toBe('Layton');
    expect(s[0].sharedSpeakers).toEqual([
      { id: await speakerId(db, 'Mario Hassert'), name: 'Mario Hassert', main: true }
    ]);
    expect(s[0].reason).toContain('Mario Hassert (Hauptrolle)');
  });

  it('no suggestion with only 1 shared speaker and no word', async () => {
    const db = await createTestDb();
    const a = await createWork(db, { type: 'film', title: 'Alpha' });
    const b = await createWork(db, { type: 'film', title: 'Beta' });
    await importSource(db, 'synchronkartei', a, [sk('X', 'Tobias Meister', 1)]);
    await importSource(db, 'synchronkartei', b, [sk('Z', 'Tobias Meister', 1)]);
    expect(await collectionSuggestions(db)).toEqual([]);
  });

  it('needs speakers prominent in both works for a match without a shared word', async () => {
    const db = await createTestDb();
    const extras = (n: number, from: number) =>
      Array.from({ length: n }, (_, i) => sk(`R${i}`, `Person ${from + i}`, i + 1));
    const a = await createWork(db, { type: 'film', title: 'Alpha' });
    const b = await createWork(db, { type: 'film', title: 'Beta' });
    // Beide gemeinsamen Sprecher: in Alpha vorn, in Beta erst ab Position 9, ohne Hauptrolle.
    await importSource(db, 'synchronkartei', a, [sk('X', 'Tobias Meister', 1), sk('Y', 'Katrin Fröhlich', 2)]);
    await importSource(db, 'synchronkartei', b, [
      ...extras(8, 100),
      sk('Z', 'Tobias Meister', 9),
      sk('W', 'Katrin Fröhlich', 10)
    ]);
    expect(await collectionSuggestions(db)).toEqual([]);
  });

  it('two anime sharing many speakers mostly in bit parts are no match', async () => {
    const db = await createTestDb();
    const lead = (p: string, n: number) => Array.from({ length: n }, (_, i): [string, number] => [`${p} ${i}`, i + 1]);
    const shared = Array.from({ length: 12 }, (_, i) => `Berlin ${i}`);
    // Berlin 0 vorn in beiden, Berlin 1–2 nur in Evangelion vorn, Berlin 3–4 nur in Oshi no Ko vorn, Rest Nebenrollen.
    await workWith(db, 'Neon Genesis Evangelion', [
      ['Berlin 0', 1],
      ['Berlin 1', 2],
      ['Berlin 2', 3],
      ...lead('Eva', 5).map(([n, p]): [string, number] => [n, p + 3]),
      ...shared.slice(3).map((n, i): [string, number] => [n, 20 + i])
    ]);
    await workWith(db, 'Oshi no Ko', [
      ['Berlin 0', 1],
      ['Berlin 3', 2],
      ['Berlin 4', 3],
      ...lead('Oshi', 5).map(([n, p]): [string, number] => [n, p + 3]),
      ['Berlin 1', 20],
      ['Berlin 2', 21],
      ...shared.slice(5).map((n, i): [string, number] => [n, 30 + i])
    ]);
    expect(await collectionSuggestions(db)).toEqual([]);
  });

  it('scores a collection per member work, not against the union', async () => {
    const db = await createTestDb();
    const coll = await createCollection(db, 'Reihe');
    const m1 = await workWith(db, 'Eins', [['Anna Arm', 1]]);
    const m2 = await workWith(db, 'Zwei', [['Bert Bein', 1]]);
    await setWorkCollection(db, m1, coll);
    await setWorkCollection(db, m2, coll);
    // Je ein prominenter gemeinsamer Sprecher pro Mitglied: kein Vorschlag.
    await workWith(db, 'Alpha', [
      ['Anna Arm', 1],
      ['Bert Bein', 2]
    ]);
    expect(await collectionSuggestions(db)).toEqual([]);
  });

  it('suggests a collection when one member shares 2 prominent speakers; reason lists the union', async () => {
    const db = await createTestDb();
    const coll = await createCollection(db, 'Reihe');
    const m1 = await workWith(db, 'Eins', [
      ['Anna Arm', 1],
      ['Carl Copf', 2]
    ]);
    const m2 = await workWith(db, 'Zwei', [['Bert Bein', 1]]);
    await setWorkCollection(db, m1, coll);
    await setWorkCollection(db, m2, coll);
    const x = await workWith(db, 'Alpha', [
      ['Anna Arm', 1],
      ['Bert Bein', 2],
      ['Carl Copf', 3]
    ]);
    const s = await collectionSuggestions(db);
    expect(s.map((v) => v.key)).toEqual([`w${x}-c${coll}`]);
    expect(s[0].sharedSpeakers.map((v) => v.name)).toEqual(['Anna Arm', 'Bert Bein', 'Carl Copf']);
  });

  it('a shared title word ranks before more shared speakers under the cap', async () => {
    const db = await createTestDb();
    const x = await workWith(db, 'Ghibli Alpha', [
      ['S1', 1],
      ['S2', 2],
      ['S3', 3],
      ['S4', 4],
      ['S5', 5],
      ['S6', 6],
      ['F7', 7],
      ['F8', 8],
      ['S9', 9]
    ]);
    for (const [title, a, b] of [
      ['Beta', 'S1', 'S2'],
      ['Gamma', 'S3', 'S4'],
      ['Delta', 'S5', 'S6']
    ]) {
      await workWith(db, title, [
        [a, 1],
        [b, 2]
      ]);
    }
    const g = await workWith(db, 'Ghibli Omega', [['S9', 1]]);
    const s = await collectionSuggestions(db);
    expect(s).toHaveLength(3);
    expect(s.map((v) => v.key)).toContain(`w${x}-w${g}`);
  });

  it('dismissed suggestions do not count against the cap', async () => {
    const db = await createTestDb();
    // Alpha teilt mit vier Werken je 2 prominente Sprecher; davon passen nur 3 unter die Obergrenze.
    await workWith(
      db,
      'Alpha',
      Array.from({ length: 8 }, (_, i): [string, number] => [`S${i}`, i + 1])
    );
    for (const [i, title] of ['Beta', 'Gamma', 'Delta', 'Epsilon'].entries()) {
      await workWith(db, title, [
        [`S${2 * i}`, 1],
        [`S${2 * i + 1}`, 2]
      ]);
    }
    const before = await collectionSuggestions(db);
    expect(before).toHaveLength(3);
    await dismissSuggestion(db, 'collection', before[0].key);
    const after = await collectionSuggestions(db);
    expect(after).toHaveLength(3);
    expect(after.map((v) => v.key)).not.toContain(before[0].key);
    expect((await listSuggestions(db)).filter((v) => v.kind === 'collection')).toHaveLength(3);
  });

  it('collection title words come only from the collection name', async () => {
    const db = await createTestDb();
    const coll = await createCollection(db, 'Reihe');
    const a = await createWork(db, { type: 'film', title: 'Ghibli Totoro' });
    await setWorkCollection(db, a, coll);
    await importSource(db, 'synchronkartei', a, [sk('X', 'Tobias Meister', 1)]);
    const b = await createWork(db, { type: 'film', title: 'Ghibli Chihiro' });
    await importSource(db, 'synchronkartei', b, [sk('Z', 'Tobias Meister', 1)]);
    expect(await collectionSuggestions(db)).toEqual([]);
  });

  it('stays fast and caps suggestions at 3 per work', async () => {
    const db = await createTestDb();
    const speakers: number[] = [];
    for (let i = 0; i < 25; i++) {
      speakers.push(
        (await db.execute('INSERT INTO speaker (name, norm_name) VALUES (?, ?)', [`S${i}`, `s${i}`])).lastInsertId
      );
    }
    for (let w = 0; w < 500; w++) {
      const work = await createWork(db, { type: 'film', title: `Werk ${w}` });
      const ch = (
        await db.execute('INSERT INTO character (scope, name, norm_name) VALUES (?, ?, ?)', [`w:${work}`, 'R', 'r'])
      ).lastInsertId;
      // 5 Vielsprecher in je 200 Werken, dazu 2 Gruppensprecher je Block von 25 Werken.
      const sp = [0, 1, 2, 3, 4].filter((h) => (w + h * 60) % 500 < 200).map((h) => speakers[h]);
      const block = Math.floor(w / 25);
      sp.push(speakers[5 + (block % 20)]);
      if (block < 20) sp.push(speakers[5 + ((block + 1) % 20)]);
      for (const [pos, s] of sp.entries()) {
        await db.execute(
          `INSERT INTO credit (work_id, mapping_id, character_id, speaker_id, raw_role, raw_speaker, is_main, position)
           VALUES (?, NULL, ?, ?, 'R', 'S', 1, ?)`,
          [work, ch, s, pos]
        );
      }
    }
    const t0 = performance.now();
    const s = await collectionSuggestions(db);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(s.length).toBeGreaterThan(0);
    const perWork = new Map<number, number>();
    for (const x of s) {
      for (const id of x.target.type === 'work' ? [x.work.id, x.target.id] : [x.work.id]) {
        perWork.set(id, (perWork.get(id) ?? 0) + 1);
      }
    }
    expect(Math.max(...perWork.values())).toBeLessThanOrEqual(3);
  });

  it('never suggests for works already in a collection', async () => {
    const db = await createTestDb();
    const c1 = await createCollection(db, 'Eins');
    const c2 = await createCollection(db, 'Zwei');
    const a = await createWork(db, { type: 'film', title: 'Alpha' });
    const b = await createWork(db, { type: 'film', title: 'Beta' });
    await setWorkCollection(db, a, c1);
    await setWorkCollection(db, b, c2);
    await importSource(db, 'synchronkartei', a, [sk('X', 'Tobias Meister', 1), sk('Y', 'Katrin Fröhlich', 2)]);
    await importSource(db, 'synchronkartei', b, [sk('Z', 'Tobias Meister', 1), sk('W', 'Katrin Fröhlich', 2)]);
    expect(await collectionSuggestions(db)).toEqual([]);
  });

  it('acceptCollectionSuggestion work↔work creates a collection named by the shared word', async () => {
    const db = await createTestDb();
    const a = await createWork(db, { type: 'film', title: 'Ghibli: Totoro' });
    const b = await createWork(db, { type: 'film', title: 'Ghibli: Chihiro' });
    await importSource(db, 'synchronkartei', a, [sk('X', 'Tobias Meister', 1)]);
    await importSource(db, 'synchronkartei', b, [sk('Z', 'Tobias Meister', 1)]);
    const [s] = await collectionSuggestions(db);
    expect(s.sharedWord).toBe('Ghibli');
    const id = await acceptCollectionSuggestion(db, s);
    const colls = await db.select<{ name: string }>('SELECT name FROM collection WHERE id = ?', [id]);
    expect(colls[0].name).toBe('Ghibli');
    const works = await db.select<{ id: number }>('SELECT id FROM work WHERE collection_id = ? ORDER BY id', [id]);
    expect(works.map((w) => w.id)).toEqual([a, b]);
    expect(await collectionSuggestions(db)).toEqual([]);
  });

  it('acceptCollectionSuggestion throws on a blank name before writing', async () => {
    const db = await createTestDb();
    const a = await createWork(db, { type: 'film', title: 'Ghibli: Totoro' });
    const b = await createWork(db, { type: 'film', title: 'Ghibli: Chihiro' });
    await importSource(db, 'synchronkartei', a, [sk('X', 'Tobias Meister', 1)]);
    await importSource(db, 'synchronkartei', b, [sk('Z', 'Tobias Meister', 1)]);
    const [s] = await collectionSuggestions(db);
    await expect(acceptCollectionSuggestion(db, s, '  ')).rejects.toThrow();
    expect(await db.select('SELECT * FROM collection')).toEqual([]);
  });

  it('acceptCollectionSuggestion to an existing collection assigns the work', async () => {
    const db = await createTestDb();
    const coll = await createCollection(db, 'Layton');
    const a = await createWork(db, { type: 'spiel', title: 'Professor Layton' });
    await setWorkCollection(db, a, coll);
    await importSource(db, 'synchronkartei', a, [sk('Hershel Layton', 'Mario Hassert', 1)]);
    const b = await createWork(db, { type: 'spiel', title: 'Layton Mystery' });
    await importSource(db, 'synchronkartei', b, [sk('Hershel Layton', 'Mario Hassert', 1)]);
    const [s] = await collectionSuggestions(db);
    expect(await acceptCollectionSuggestion(db, s)).toBe(coll);
    const rows = await db.select<{ collection_id: number }>('SELECT collection_id FROM work WHERE id = ?', [b]);
    expect(rows[0].collection_id).toBe(coll);
  });
});

describe('listSuggestions / dismiss', () => {
  it('omits dismissed suggestions and counts the rest', async () => {
    const db = await createTestDb();
    const w = await createWork(db, { type: 'serie', title: 'Frieren' });
    await importSource(db, 'synchronkartei', w, [sk('Ernest', 'Alexander Merbeth', 1)]);
    await importSource(db, 'anisearch', w, [ani('Ernest Drowrig', 'Alexander Merbeth', 1)]);
    await addSpeaker(db, 'Tobias Meister');
    await addSpeaker(db, 'Tobias Meiser');
    const all = await listSuggestions(db);
    expect(all.map((s) => s.kind)).toEqual(['role', 'speaker']);
    expect(await countSuggestions(db)).toBe(2);
    await dismissSuggestion(db, 'role', all[0].key);
    await dismissSuggestion(db, 'role', all[0].key);
    const rest = await listSuggestions(db);
    expect(rest.map((s) => s.kind)).toEqual(['speaker']);
    expect(await countSuggestions(db)).toBe(1);
  });
});
