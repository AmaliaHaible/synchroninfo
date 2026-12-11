import { describe, it, expect } from 'vitest';
import type { Db } from '$lib/db/db';
import { importMapping } from '$lib/domain/importer';
import {
  getCharacterTargets,
  getCollectionView,
  getDbSummary,
  getSpeakerView,
  getWorkView,
  compareRelease,
  creditDetails,
  findRenameTarget,
  listCollections,
  listWorks,
  searchAll
} from '$lib/domain/queries';
import type { DetailCredit, DetailWork } from '$lib/domain/queries';
import type { RoleEntry, WorkRef } from '$lib/domain/types';
import type { SourceAdapter, SourceCredit, SourceWorkPage } from '$lib/sources/types';
import {
  addManualCredit,
  addMapping,
  createCollection,
  createWork,
  renameCharacter,
  setCreditOverride,
  setKnown,
  setMyVersion,
  setRoleNote,
  setSeen,
  setWorkCollection
} from '$lib/domain/works';
import { normName } from '$lib/text/normalize';
import { createTestDb } from '../helpers/test-db';

const SPEAKERS: Record<string, number> = { 'Tobias Meister': 1, 'Katrin Fröhlich': 2, 'Andere Person': 3 };

function credit(roleName: string, speakerName: string, position: number, isMain: boolean | null = null): SourceCredit {
  return {
    roleName,
    speakerName,
    speakerUrl: `https://www.synchronkartei.de/sprecher/${SPEAKERS[speakerName]}`,
    isMain,
    position,
    imageUrl: null
  };
}

/** Fake-Adapter, der je URL die hinterlegte Seite liefert. */
function fakeAdapter(pages: Map<string, SourceWorkPage>): SourceAdapter {
  return {
    id: 'synchronkartei',
    kinds: ['film', 'serie'],
    search: async () => [],
    fetchWork: async (url) => {
      const p = pages.get(url);
      if (!p) throw new Error(`unbekannt: ${url}`);
      return p;
    }
  };
}

function skCredit(roleName: string, speakerName: string, position: number, isMain: boolean | null = null): SourceCredit {
  return {
    roleName,
    speakerName,
    speakerUrl: `https://www.synchronkartei.de/sprecher/${normName(speakerName).replace(/ /g, '-')}`,
    isMain,
    position,
    imageUrl: null
  };
}

function aniCredit(roleName: string, speakerName: string, position: number, isMain: boolean | null = null): SourceCredit {
  return {
    roleName,
    speakerName,
    speakerUrl: `https://www.anisearch.de/person/${position}`,
    isMain,
    position,
    imageUrl: null
  };
}

/** Legt eine aniSearch-Zuordnung an und importiert deren Besetzung. */
async function importAnisearch(db: Db, workId: number, credits: SourceCredit[]): Promise<number> {
  const url = `https://www.anisearch.de/anime/${workId}`;
  const mappingId = await addMapping(db, workId, 'anisearch', url);
  const adapter: SourceAdapter = {
    id: 'anisearch',
    kinds: ['film', 'serie'],
    search: async () => [],
    fetchWork: async () => ({ title: 'Werk', year: null, versionLabel: null, credits })
  };
  const r = await importMapping(db, { anisearch: adapter }, mappingId);
  expect(r.error).toBeNull();
  return mappingId;
}

/** Legt eine Synchronkartei-Zuordnung an und importiert die Besetzung. */
async function importCast(
  db: Db,
  workId: number,
  credits: SourceCredit[],
  versionLabel: string | null = null,
  url = `https://www.synchronkartei.de/film/${workId}`
): Promise<number> {
  const mappingId = await addMapping(db, workId, 'synchronkartei', url);
  const pages = new Map([[url, { title: 'Werk', year: null, versionLabel, credits }]]);
  const r = await importMapping(db, { synchronkartei: fakeAdapter(pages) }, mappingId);
  expect(r.error).toBeNull();
  return mappingId;
}

async function speakerId(db: Db, name: string): Promise<number> {
  const rows = await db.select<{ id: number }>('SELECT id FROM speaker WHERE name = ?', [name]);
  return rows[0].id;
}

async function characterId(db: Db, name: string): Promise<number> {
  const rows = await db.select<{ id: number }>('SELECT id FROM character WHERE name = ?', [name]);
  return rows[0].id;
}

function summary(entries: RoleEntry[]): { name: string; works: string[] }[] {
  return entries.map((e) => ({ name: e.characterName, works: e.works.map((w) => w.title) }));
}

const IRON_MAN = 'Tony Stark / Iron Man';

/** Szenario aus der Spec: Tobias Meister als Iron Man in drei Marvel-Filmen (zwei gesehen), Detective Y in Nebenfilm X. */
async function scenario(db: Db) {
  const marvel = await createCollection(db, 'Marvel');
  const films: [string, number, boolean][] = [
    ['Iron Man', 2008, true],
    ['Avengers', 2012, true],
    ['Iron Man 3', 2013, false]
  ];
  const ids: number[] = [];
  for (const [title, year, seen] of films) {
    const id = await createWork(db, { type: 'film', title, year });
    await setWorkCollection(db, id, marvel);
    await setSeen(db, id, seen);
    await importCast(db, id, [credit(IRON_MAN, 'Tobias Meister', 1, true), credit('Pepper Potts', 'Katrin Fröhlich', 2)]);
    ids.push(id);
  }
  const nebenfilm = await createWork(db, { type: 'film', title: 'Nebenfilm X', year: 2015 });
  await importCast(db, nebenfilm, [credit('Detective Y', 'Tobias Meister', 1)]);
  const meister = await speakerId(db, 'Tobias Meister');
  return { marvel, ironMan: ids[0], avengers: ids[1], ironMan3: ids[2], nebenfilm, meister };
}

describe('getSpeakerView', () => {
  it('returns null for unknown speaker', async () => {
    const db = await createTestDb();
    expect(await getSpeakerView(db, 999)).toBeNull();
  });

  it('known roles section', async () => {
    const db = await createTestDb();
    const s = await scenario(db);
    await setKnown(db, await characterId(db, IRON_MAN), s.meister, true);

    const view = (await getSpeakerView(db, s.meister))!;
    expect(view.name).toBe('Tobias Meister');
    expect(view.refs).toEqual([
      expect.objectContaining({ source: 'synchronkartei', url: 'https://www.synchronkartei.de/sprecher/1' })
    ]);
    expect(view.known).toHaveLength(1);
    const known = view.known[0];
    expect(known.characterName).toBe(IRON_MAN);
    expect(known.collectionId).toBe(s.marvel);
    expect(known.collectionName).toBe('Marvel');
    expect(known.isMain).toBe(true);
    expect(known.works.map((w) => w.title)).toEqual(['Iron Man 3', 'Avengers', 'Iron Man']);
    expect(summary(view.seen.film)).toEqual([]);
    expect(summary(view.other.film)).toEqual([{ name: 'Detective Y', works: ['Nebenfilm X'] }]);
  });

  it('seen and other split', async () => {
    const db = await createTestDb();
    const s = await scenario(db);

    const view = (await getSpeakerView(db, s.meister))!;
    expect(view.known).toEqual([]);
    expect(summary(view.seen.film)).toEqual([{ name: IRON_MAN, works: ['Avengers', 'Iron Man'] }]);
    expect(view.seen.film[0].isMain).toBe(true);
    expect(view.seen.film[0].collectionName).toBe('Marvel');
    // Hauptrolle zuerst, auch wenn Nebenfilm X jünger ist.
    expect(summary(view.other.film)).toEqual([
      { name: IRON_MAN, works: ['Iron Man 3'] },
      { name: 'Detective Y', works: ['Nebenfilm X'] }
    ]);
    expect(view.other.film[1].collectionId).toBeNull();
    expect(view.other.film[1].collectionName).toBeNull();
    expect(view.seen.serie).toEqual([]);
    expect(view.other.spiel).toEqual([]);
  });

  it('sorts non-main entries by most recent year', async () => {
    const db = await createTestDb();
    const old = await createWork(db, { type: 'film', title: 'Alt', year: 1990 });
    const recent = await createWork(db, { type: 'film', title: 'Neu', year: 2020 });
    const undated = await createWork(db, { type: 'film', title: 'Ohne Jahr' });
    await importCast(db, old, [credit('Rolle Alt', 'Tobias Meister', 1)]);
    await importCast(db, undated, [credit('Rolle Ohne', 'Tobias Meister', 1)]);
    await importCast(db, recent, [credit('Rolle Neu', 'Tobias Meister', 1)]);

    const view = (await getSpeakerView(db, await speakerId(db, 'Tobias Meister')))!;
    expect(view.other.film.map((e) => e.characterName)).toEqual(['Rolle Neu', 'Rolle Alt', 'Rolle Ohne']);
  });

  it('groups by work type', async () => {
    const db = await createTestDb();
    const serie = await createWork(db, { type: 'serie', title: 'Eine Serie', year: 2001 });
    await setSeen(db, serie, true);
    await addManualCredit(db, serie, 'Held', 'Tobias Meister', false);
    const spiel = await createWork(db, { type: 'spiel', title: 'Ein Spiel', year: 2002 });
    await addManualCredit(db, spiel, 'Spielheld', 'Tobias Meister', true);

    const view = (await getSpeakerView(db, await speakerId(db, 'Tobias Meister')))!;
    expect(summary(view.seen.serie)).toEqual([{ name: 'Held', works: ['Eine Serie'] }]);
    expect(summary(view.other.spiel)).toEqual([{ name: 'Spielheld', works: ['Ein Spiel'] }]);
    expect(view.other.spiel[0].isMain).toBe(true);
    expect(view.other.spiel[0].versionLabels).toEqual([]);
    expect(view.seen.film).toEqual([]);
  });

  it('my version excludes other dub from seen', async () => {
    const db = await createTestDb();
    const work = await createWork(db, { type: 'film', title: 'Klassiker', year: 1980 });
    await setSeen(db, work, true);
    const a = await importCast(
      db,
      work,
      [credit('Held', 'Tobias Meister', 1)],
      'Kinofassung',
      'https://www.synchronkartei.de/film/klassiker-a'
    );
    await importCast(
      db,
      work,
      [credit('Held', 'Katrin Fröhlich', 1)],
      'TV-Fassung',
      'https://www.synchronkartei.de/film/klassiker-b'
    );
    const froehlich = await speakerId(db, 'Katrin Fröhlich');

    let view = (await getSpeakerView(db, froehlich))!;
    expect(summary(view.seen.film)).toEqual([{ name: 'Held', works: ['Klassiker'] }]);
    expect(view.seen.film[0].versionLabels).toEqual(['TV-Fassung']);

    await setMyVersion(db, work, a);
    view = (await getSpeakerView(db, froehlich))!;
    expect(view.seen.film).toEqual([]);
    expect(summary(view.other.film)).toEqual([{ name: 'Held', works: ['Klassiker'] }]);

    const meister = (await getSpeakerView(db, await speakerId(db, 'Tobias Meister')))!;
    expect(summary(meister.seen.film)).toEqual([{ name: 'Held', works: ['Klassiker'] }]);
    expect(meister.seen.film[0].versionLabels).toEqual(['Kinofassung']);
  });

  it('seen entry shows only labels of seen versions', async () => {
    const db = await createTestDb();
    const work = await createWork(db, { type: 'film', title: 'Klassiker', year: 1980 });
    await setSeen(db, work, true);
    const a = await importCast(
      db,
      work,
      [credit('Held', 'Tobias Meister', 1)],
      'Kinofassung',
      'https://www.synchronkartei.de/film/klassiker-a'
    );
    await importCast(
      db,
      work,
      [credit('Held', 'Tobias Meister', 1)],
      'TV-Fassung',
      'https://www.synchronkartei.de/film/klassiker-b'
    );
    await setMyVersion(db, work, a);

    const view = (await getSpeakerView(db, await speakerId(db, 'Tobias Meister')))!;
    expect(summary(view.seen.film)).toEqual([{ name: 'Held', works: ['Klassiker'] }]);
    expect(view.seen.film[0].versionLabels).toEqual(['Kinofassung']);
    expect(view.other.film).toEqual([]);
  });

  it('manual credits count as seen even with a chosen version', async () => {
    const db = await createTestDb();
    const work = await createWork(db, { type: 'film', title: 'Klassiker', year: 1980 });
    await setSeen(db, work, true);
    const a = await importCast(db, work, [credit('Held', 'Tobias Meister', 1)], 'Kinofassung');
    await setMyVersion(db, work, a);
    await addManualCredit(db, work, 'Nebenfigur', 'Katrin Fröhlich', false);

    const view = (await getSpeakerView(db, await speakerId(db, 'Katrin Fröhlich')))!;
    expect(summary(view.seen.film)).toEqual([{ name: 'Nebenfigur', works: ['Klassiker'] }]);
  });

  it('hidden credits excluded', async () => {
    const db = await createTestDb();
    const s = await scenario(db);
    const [c] = await db.select<{ id: number }>('SELECT id FROM credit WHERE work_id = ? AND speaker_id = ?', [
      s.nebenfilm,
      s.meister
    ]);
    await setCreditOverride(db, c.id, { hidden: true });

    const view = (await getSpeakerView(db, s.meister))!;
    expect(summary(view.other.film)).toEqual([{ name: IRON_MAN, works: ['Iron Man 3'] }]);
  });
});

describe('getWorkView', () => {
  it('returns null for unknown work', async () => {
    const db = await createTestDb();
    expect(await getWorkView(db, 999)).toBeNull();
  });

  it('lists work, collection, mappings and all credits', async () => {
    const db = await createTestDb();
    const s = await scenario(db);
    await setKnown(db, await characterId(db, IRON_MAN), s.meister, true);
    const [pepper] = await db.select<{ id: number }>(
      "SELECT c.id FROM credit c JOIN character ch ON ch.id = c.character_id WHERE c.work_id = ? AND ch.name = 'Pepper Potts'",
      [s.avengers]
    );
    await setCreditOverride(db, pepper.id, { hidden: true });
    await addManualCredit(db, s.avengers, 'Nick Fury', 'Andere Person', false);

    const view = (await getWorkView(db, s.avengers))!;
    expect(view.work).toMatchObject({ id: s.avengers, type: 'film', title: 'Avengers', year: 2012, seen: 1 });
    expect(view.collection).toEqual({ id: s.marvel, name: 'Marvel' });
    expect(view.mappings).toHaveLength(1);
    expect(view.mappings[0]).toMatchObject({ source: 'synchronkartei', lastError: null });
    expect(view.mappings[0].lastFetchedAt).not.toBeNull();
    expect(
      view.credits.map((c) => [c.characterName, c.speakerName, c.isMain, c.hidden, c.manual, c.known])
    ).toEqual([
      [IRON_MAN, 'Tobias Meister', true, false, false, true],
      ['Pepper Potts', 'Katrin Fröhlich', false, true, false, false],
      ['Nick Fury', 'Andere Person', false, false, true, false]
    ]);
  });

  it('work view merges sources into one row', async () => {
    const db = await createTestDb();
    const work = await createWork(db, { type: 'serie', title: 'Anime', year: 2010 });
    await importCast(db, work, [skCredit('Ernest', 'Alexander Merbeth', 1)], 'TV');
    await importAnisearch(db, work, [aniCredit('Ernest', 'Alexander MERBETH', 1)]);

    const view = (await getWorkView(db, work))!;
    expect(view.credits).toHaveLength(2);
    expect(view.rows).toHaveLength(1);
    const row = view.rows[0];
    expect(row).toMatchObject({
      characterName: 'Ernest',
      speakerName: 'Alexander Merbeth',
      sources: ['synchronkartei', 'anisearch'],
      versionLabels: ['TV'],
      isMain: false,
      hidden: false,
      known: false,
      manualCreditId: null
    });
    expect(row.creditIds.sort((a, b) => a - b)).toEqual(view.credits.map((c) => c.id).sort());
    expect(row.key).toBe(`${row.characterId}:${row.speakerId}:0`);
  });

  it('row isMain if any source marks it', async () => {
    const db = await createTestDb();
    const work = await createWork(db, { type: 'serie', title: 'Anime', year: 2010 });
    await importCast(db, work, [skCredit('Nebenrolle', 'Andere Person', 1), skCredit('Ernest', 'Alexander Merbeth', 2)]);
    await importAnisearch(db, work, [aniCredit('Ernest', 'Alexander Merbeth', 1, true)]);
    const manualId = await addManualCredit(db, work, 'Ernest', 'Alexander Merbeth', false);

    const view = (await getWorkView(db, work))!;
    expect(view.rows.map((r) => [r.characterName, r.isMain, r.sources, r.manualCreditId])).toEqual([
      ['Ernest', true, ['synchronkartei', 'anisearch', 'manual'], manualId],
      ['Nebenrolle', false, ['synchronkartei'], null]
    ]);
  });

  it('hidden credits form their own row', async () => {
    const db = await createTestDb();
    const work = await createWork(db, { type: 'serie', title: 'Anime', year: 2010 });
    await importCast(db, work, [skCredit('Ernest', 'Alexander Merbeth', 1)]);
    await importAnisearch(db, work, [aniCredit('Ernest', 'Alexander Merbeth', 1)]);
    const [ani] = await db.select<{ id: number }>('SELECT id FROM credit WHERE raw_speaker_url LIKE ?', [
      '%anisearch%'
    ]);
    await setCreditOverride(db, ani.id, { hidden: true });

    const view = (await getWorkView(db, work))!;
    expect(view.rows.map((r) => [r.hidden, r.sources, r.creditIds])).toEqual([
      [false, ['synchronkartei'], [expect.any(Number)]],
      [true, ['anisearch'], [ani.id]]
    ]);
  });

  it('versionCount counts only synchronkartei mappings', async () => {
    const db = await createTestDb();
    const work = await createWork(db, { type: 'serie', title: 'Anime', year: 2010 });
    expect((await getWorkView(db, work))!.versionCount).toBe(0);
    await importCast(db, work, [skCredit('Ernest', 'Alexander Merbeth', 1)], 'TV', 'https://www.synchronkartei.de/serie/1');
    await importCast(db, work, [skCredit('Ernest', 'Andere Person', 1)], 'DVD', 'https://www.synchronkartei.de/serie/2');
    await importAnisearch(db, work, [aniCredit('Ernest', 'Alexander Merbeth', 1)]);
    const view = (await getWorkView(db, work))!;
    expect(view.mappings).toHaveLength(3);
    expect(view.versionCount).toBe(2);
  });

  it('work without collection', async () => {
    const db = await createTestDb();
    const s = await scenario(db);
    const view = (await getWorkView(db, s.nebenfilm))!;
    expect(view.collection).toBeNull();
    expect(view.credits.map((c) => c.characterName)).toEqual(['Detective Y']);
  });
});

describe('getCollectionView', () => {
  it('returns null for unknown collection', async () => {
    const db = await createTestDb();
    expect(await getCollectionView(db, 999)).toBeNull();
  });

  it('getCollectionView lists works without mappings', async () => {
    const db = await createTestDb();
    const s = await scenario(db);
    const bare = await createWork(db, { type: 'film', title: 'Ohne Zuordnung', year: 2019 });
    await setWorkCollection(db, bare, s.marvel);
    await setKnown(db, await characterId(db, IRON_MAN), s.meister, true);

    const view = (await getCollectionView(db, s.marvel))!;
    expect(view.name).toBe('Marvel');
    expect(view.refs).toEqual([]);
    expect(view.works.map((w) => [w.title, w.seen, w.mappingCount])).toEqual([
      ['Iron Man', true, 1],
      ['Avengers', true, 1],
      ['Iron Man 3', false, 1],
      ['Ohne Zuordnung', false, 0]
    ]);
    expect(view.characters.map((c) => c.name)).toEqual(['Pepper Potts', IRON_MAN]);
    const iron = view.characters[1];
    expect(iron.speakers.map((sp) => [sp.id, sp.name, sp.known])).toEqual([[s.meister, 'Tobias Meister', true]]);
    expect(iron.speakers[0].works.map((w) => w.title)).toEqual(['Iron Man', 'Avengers', 'Iron Man 3']);
  });

  it('collection view assigns works per speaker', async () => {
    const db = await createTestDb();
    const col = await createCollection(db, 'Luke Triton');
    const w2018 = await createWork(db, { type: 'spiel', title: 'Layton 2018', year: 2018 });
    const w2009 = await createWork(db, { type: 'spiel', title: 'Layton 2009', year: 2009 });
    await setWorkCollection(db, w2018, col);
    await setWorkCollection(db, w2009, col);
    await importCast(db, w2018, [credit('Luke Triton', 'Tobias Meister', 1)], null, 'https://www.synchronkartei.de/film/a');
    await importCast(db, w2009, [credit('Luke Triton', 'Katrin Fröhlich', 1)], null, 'https://www.synchronkartei.de/film/b');

    const view = (await getCollectionView(db, col))!;
    const luke = view.characters.find((c) => c.name === 'Luke Triton')!;
    expect(luke.speakers.map((sp) => [sp.name, sp.works.map((w) => w.title)])).toEqual([
      ['Katrin Fröhlich', ['Layton 2009']],
      ['Tobias Meister', ['Layton 2018']]
    ]);
  });

  it('collection view flags main roles', async () => {
    const db = await createTestDb();
    const col = await createCollection(db, 'Layton');
    const w = await createWork(db, { type: 'spiel', title: 'Layton 2009', year: 2009 });
    await setWorkCollection(db, w, col);
    await importCast(
      db,
      w,
      [credit('Professor Layton', 'Mario Hassert', 1, true), credit('Inspektor Chelmey', 'Tilo Schmitz', 2, false)],
      null,
      'https://www.synchronkartei.de/film/c'
    );
    const view = (await getCollectionView(db, col))!;
    expect(view.characters.map((c) => [c.name, c.isMain])).toEqual([
      ['Inspektor Chelmey', false],
      ['Professor Layton', true]
    ]);
  });

  it('single speaker keeps all works', async () => {
    const db = await createTestDb();
    const s = await scenario(db);
    const view = (await getCollectionView(db, s.marvel))!;
    const pepper = view.characters.find((c) => c.name === 'Pepper Potts')!;
    expect(pepper.speakers).toHaveLength(1);
    expect(pepper.speakers[0].works.map((w) => w.title)).toEqual(['Iron Man', 'Avengers', 'Iron Man 3']);
  });

  it('includes refs', async () => {
    const db = await createTestDb();
    const id = await createCollection(db, 'Marvel', { provider: 'tvdb', externalId: '42', name: 'MCU' });
    const view = (await getCollectionView(db, id))!;
    expect(view.refs).toEqual([{ provider: 'tvdb', externalId: '42', name: 'MCU' }]);
    expect(view.works).toEqual([]);
    expect(view.characters).toEqual([]);
  });
});

describe('compareRelease', () => {
  const ref = (id: number, title: string, year: number | null, releaseDate: string | null): WorkRef => ({
    id,
    title,
    year,
    releaseDate,
    type: 'film'
  });

  it('compareRelease orders by date, then year, missing last, then title', () => {
    const items = [
      ref(1, 'Ohne', null, null),
      ref(2, 'Jahr 2010', 2010, null),
      ref(3, 'Datum 2010-06', 2010, '2010-06-01'),
      ref(4, 'B gleich', 2005, null),
      ref(5, 'a gleich', 2005, null),
      ref(6, 'Datum früh', 2010, '2010-02-01'),
      ref(7, 'Ohne', null, null)
    ];
    expect([...items].sort(compareRelease).map((w) => w.id)).toEqual([5, 4, 2, 6, 3, 1, 7]);
  });
});

describe('listWorks', () => {
  it('listWorks returns newest first with collection name and seen', async () => {
    const db = await createTestDb();
    const col = await createCollection(db, 'Marvel');
    const a = await createWork(db, { type: 'film', title: 'Alt', year: 2000 });
    const b = await createWork(db, { type: 'serie', title: 'Neu', year: 1990 });
    await setWorkCollection(db, a, col);
    await setSeen(db, b, true);

    const list = await listWorks(db);
    expect(list.map((w) => w.title)).toEqual(['Neu', 'Alt']);
    expect(list[0]).toMatchObject({ id: b, seen: true, collectionId: null, collectionName: null, type: 'serie' });
    expect(list[1]).toMatchObject({ id: a, seen: false, collectionId: col, collectionName: 'Marvel', year: 2000 });
  });
});

describe('searchAll', () => {
  it('searchAll finds partial and accent-insensitive', async () => {
    const db = await createTestDb();
    const s = await scenario(db);

    expect(await searchAll(db, 'frohl')).toEqual([
      { kind: 'speaker', id: await speakerId(db, 'Katrin Fröhlich'), label: 'Katrin Fröhlich', sub: null }
    ]);
    expect(await searchAll(db, 'iron')).toEqual([
      { kind: 'character', id: await characterId(db, IRON_MAN), label: IRON_MAN, sub: 'Marvel' },
      { kind: 'work', id: s.ironMan, label: 'Iron Man', sub: '2008' },
      { kind: 'work', id: s.ironMan3, label: 'Iron Man 3', sub: '2013' }
    ]);
  });

  it('requires all parts and orders kinds', async () => {
    const db = await createTestDb();
    const s = await scenario(db);
    expect((await searchAll(db, 'MAN  iron 3')).map((h) => h.label)).toEqual(['Iron Man 3']);
    expect((await searchAll(db, 'marv')).map((h) => [h.kind, h.id])).toEqual([['collection', s.marvel]]);
    expect((await searchAll(db, 'detective')).map((h) => h.sub)).toEqual(['Nebenfilm X']);
    expect((await searchAll(db, 'e')).map((h) => [h.kind, h.label])).toEqual([
      ['speaker', 'Tobias Meister'],
      ['character', 'Detective Y'],
      ['character', 'Pepper Potts'],
      ['work', 'Avengers'],
      ['work', 'Nebenfilm X'],
      ['collection', 'Marvel']
    ]);
  });

  it('empty query and limit', async () => {
    const db = await createTestDb();
    await scenario(db);
    expect(await searchAll(db, '   ')).toEqual([]);
    expect((await searchAll(db, 'e', 3)).map((h) => h.label)).toEqual(['Tobias Meister', 'Detective Y', 'Pepper Potts']);
  });

  it('restricts to the given kinds so earlier kinds cannot starve the limit', async () => {
    const db = await createTestDb();
    const s = await scenario(db);
    // Ohne Einschränkung füllen Sprecher und Rollen das Limit.
    expect((await searchAll(db, 'e', 3)).map((h) => h.kind)).toEqual(['speaker', 'character', 'character']);
    expect((await searchAll(db, 'e', 3, ['work'])).map((h) => h.label)).toEqual(['Avengers', 'Nebenfilm X']);
    expect((await searchAll(db, 'marv', 50, ['work', 'speaker'])).map((h) => h.kind)).toEqual([]);
    expect((await searchAll(db, 'marv', 50, ['collection'])).map((h) => h.id)).toEqual([s.marvel]);
  });

  it('treats LIKE wildcards literally', async () => {
    const db = await createTestDb();
    await createWork(db, { type: 'film', title: '100% Wolf' });
    await createWork(db, { type: 'film', title: '100 Wolf' });
    expect((await searchAll(db, '100%')).map((h) => h.label)).toEqual(['100% Wolf']);
    await createWork(db, { type: 'film', title: 'a_b' });
    await createWork(db, { type: 'film', title: 'axb' });
    expect((await searchAll(db, 'a_b')).map((h) => h.label)).toEqual(['a_b']);
  });
});

describe('getDbSummary', () => {
  it('returns zeros on empty db and counts after import', async () => {
    const db = await createTestDb();
    expect(await getDbSummary(db)).toEqual({ works: 0, speakers: 0, collections: 0 });
    await scenario(db);
    expect(await getDbSummary(db)).toEqual({ works: 4, speakers: 2, collections: 1 });
  });
});

describe('getCharacterTargets', () => {
  it('resolves collection and work targets with speakers', async () => {
    const db = await createTestDb();
    expect((await getCharacterTargets(db, [])).size).toBe(0);
    const s = await scenario(db);
    const ironId = await characterId(db, IRON_MAN);
    const detId = await characterId(db, 'Detective Y');

    const targets = await getCharacterTargets(db, [ironId, detId]);
    expect(targets.get(ironId)).toEqual({
      characterId: ironId,
      targetKind: 'collection',
      targetId: s.marvel,
      speakers: [{ id: s.meister, name: 'Tobias Meister' }]
    });
    expect(targets.get(detId)).toEqual({
      characterId: detId,
      targetKind: 'work',
      targetId: s.nebenfilm,
      speakers: [{ id: s.meister, name: 'Tobias Meister' }]
    });
  });
});

describe('listCollections', () => {
  it('returns collections sorted case-insensitively by name', async () => {
    const db = await createTestDb();
    expect(await listCollections(db)).toEqual([]);
    const starWars = await createCollection(db, 'Star Wars');
    const anime = await createCollection(db, 'anime');
    const marvel = await createCollection(db, 'Marvel');
    expect(await listCollections(db)).toEqual([
      { id: anime, name: 'anime' },
      { id: marvel, name: 'Marvel' },
      { id: starWars, name: 'Star Wars' }
    ]);
  });
});

describe('findRenameTarget', () => {
  it('finds another role with the same normalized name in the same scope only', async () => {
    const db = await createTestDb();
    const col = await createCollection(db, 'Layton');
    const a = await createWork(db, { type: 'spiel', title: 'A', year: 2009 });
    const b = await createWork(db, { type: 'spiel', title: 'B', year: 2010 });
    const other = await createWork(db, { type: 'spiel', title: 'C', year: 2011 });
    await setWorkCollection(db, a, col);
    await setWorkCollection(db, b, col);
    await importCast(db, a, [credit('Hershel Layton', 'Mario Hassert', 1)], null, 'https://www.synchronkartei.de/film/x1');
    await importCast(db, b, [credit('Professor Layton', 'Mario Hassert', 1)], null, 'https://www.synchronkartei.de/film/x2');
    await importCast(db, other, [credit('Luke', 'Sprecher Z', 1)], null, 'https://www.synchronkartei.de/film/x3');
    const view = (await getCollectionView(db, col))!;
    const hershel = view.characters.find((c) => c.name === 'Hershel Layton')!;
    const prof = view.characters.find((c) => c.name === 'Professor Layton')!;
    expect(await findRenameTarget(db, hershel.id, '  professor LAYTON ')).toEqual({ id: prof.id, name: 'Professor Layton' });
    expect(await findRenameTarget(db, hershel.id, 'Hershel Layton')).toBeNull();
    expect(await findRenameTarget(db, hershel.id, 'Luke')).toBeNull();
  });
});

describe('creditDetails', () => {
  /** Standard: die Rolle hat im Werk zwei sichtbare Sprecher (Umbesetzung). */
  const details = (...[work, name, credits, roleSpeakers = 2]: [DetailWork, string, DetailCredit[], number?]) =>
    creditDetails(work, name, credits, roleSpeakers);
  const aot = { title: 'Attack on Titan', type: 'serie' as const, anisearchMappings: 4, synchronkarteiMappings: 1 };
  const ani = (mappingId: number, mappingTitle: string | null, rawRole = 'Moblit') => ({
    source: 'anisearch' as const,
    mappingId,
    mappingTitle,
    versionLabel: null,
    rawRole
  });
  const sk = (rawRole: string, versionLabel: string | null = null, mappingId = 1) => ({
    source: 'synchronkartei' as const,
    mappingId,
    mappingTitle: 'Attack on Titan',
    versionLabel,
    rawRole
  });

  it('omits seasons when the speaker voices the role in every aniSearch season', () => {
    const two = { ...aot, anisearchMappings: 2 };
    expect(details(two, 'Eren', [ani(1, 'Attack on Titan', 'Eren'), ani(2, 'Attack on Titan: Staffel 2', 'Eren')], 1)).toEqual([]);
  });

  it('strips the work title from aniSearch mapping titles, in mapping order, deduplicated', () => {
    expect(
      details(aot, 'Moblit', [
        ani(5, 'Attack on Titan: Staffel 3 (Teil 2)'),
        ani(3, 'ATTACK ON TITAN - Staffel 2'),
        ani(3, 'ATTACK ON TITAN - Staffel 2'),
        ani(4, 'Attack on Titan:Staffel 3')
      ])
    ).toEqual(['Staffel 2', 'Staffel 3', 'Staffel 3 (Teil 2)']);
  });

  it('the plain work title is „Staffel 1“ only for a serie with at least two aniSearch mappings', () => {
    expect(details(aot, 'Moblit', [ani(2, 'Attack on Titan')])).toEqual(['Staffel 1']);
    expect(details({ ...aot, anisearchMappings: 1 }, 'Moblit', [ani(2, 'Attack on Titan')])).toEqual([]);
    expect(details({ ...aot, type: 'film' }, 'Moblit', [ani(2, 'Attack on Titan')])).toEqual([]);
  });

  it('only strips the title at a word boundary; unrelated titles show in full with several mappings', () => {
    expect(details(aot, 'Moblit', [ani(2, 'Attack on Titans Junior High')])).toEqual(['Attack on Titans Junior High']);
    expect(details(aot, 'Moblit', [ani(2, 'Shingeki no Kyojin')])).toEqual(['Shingeki no Kyojin']);
    expect(details({ ...aot, anisearchMappings: 1 }, 'Moblit', [ani(2, 'Shingeki no Kyojin')])).toEqual([]);
    expect(details(aot, 'Moblit', [ani(2, null)])).toEqual([]);
  });

  it('a single aniSearch mapping adds no season detail', () => {
    const hxh = { title: 'Hunter x Hunter', type: 'serie' as const, anisearchMappings: 1, synchronkarteiMappings: 1 };
    expect(details(hxh, 'Gon', [ani(2, 'Hunter x Hunter (2011)', 'Gon')])).toEqual([]);
    expect(details({ ...hxh, anisearchMappings: 2 }, 'Gon', [ani(2, 'Hunter x Hunter (2011)', 'Gon')])).toEqual([
      '(2011)'
    ]);
  });

  it('adds raw-role details only when the role has at least two speakers in the work', () => {
    expect(details(aot, 'Moblit', [sk('Moblit (2. Stimme)')], 1)).toEqual([]);
    expect(details(aot, 'Professor Layton', [sk('Hershel Layton')], 1)).toEqual([]);
    expect(details(aot, 'Professor Layton', [sk('Hershel Layton')], 2)).toEqual(['als Hershel Layton']);
  });

  it('adds the remainder of a Synchronkartei/Spielestimmen raw role, else „als <raw role>“', () => {
    expect(details(aot, 'Moblit', [sk('Moblit (2. Stimme)'), sk('Moblit (2. Stimme)')])).toEqual(['2. Stimme']);
    expect(details(aot, 'Moblit', [sk('Moblit, jung')])).toEqual(['jung']);
    expect(details(aot, 'Moblit', [sk('moblit'), sk('Moblit -')])).toEqual([]);
    expect(details(aot, 'Moblit', [sk('Moblitz')])).toEqual(['als Moblitz']);
    expect(details(aot, 'Moblit', [{ ...sk('Hauptmann Moblit'), source: 'spielestimmen' as const }])).toEqual([
      'als Hauptmann Moblit'
    ]);
    // aniSearch-Rohrollen und manuelle Credits liefern keine Rollen-Details.
    expect(details({ ...aot, anisearchMappings: 1 }, 'Moblit', [ani(2, 'Attack on Titan', 'Moblit jung')])).toEqual([]);
    expect(
      details(aot, 'Moblit', [
        { source: null, mappingId: null, mappingTitle: null, versionLabel: null, rawRole: 'Moblit (alt)' }
      ])
    ).toEqual([]);
  });

  it('adds the Synchronkartei version label only with at least two Synchronkartei mappings', () => {
    expect(details(aot, 'Moblit', [sk('Moblit', 'TV')])).toEqual([]);
    expect(
      details({ ...aot, synchronkarteiMappings: 2 }, 'Moblit', [
        sk('Moblit (2. Stimme)', 'TV'),
        ani(3, 'Attack on Titan: Staffel 2'),
        sk('Moblit', 'DVD', 2)
      ])
    ).toEqual(['Staffel 2', 'TV', 'DVD', '2. Stimme']);
  });
});

describe('role details and notes in views (Attack on Titan recast)', () => {
  /** Legt eine aniSearch-Zuordnung mit Seitentitel an und importiert deren Besetzung. */
  async function importAnisearchTitled(db: Db, workId: number, n: number, title: string, credits: SourceCredit[]) {
    const mappingId = await addMapping(db, workId, 'anisearch', `https://www.anisearch.de/anime/${n}`);
    const adapter: SourceAdapter = {
      id: 'anisearch',
      kinds: ['film', 'serie'],
      search: async () => [],
      fetchWork: async () => ({ title, year: null, versionLabel: null, credits })
    };
    expect((await importMapping(db, { anisearch: adapter }, mappingId)).error).toBeNull();
  }

  /** Datenform wie in der echten DB: eine Synchronkartei-Seite mit „1./2. Stimme“, vier aniSearch-Staffeln. */
  async function attackOnTitan(db: Db, collectionId: number | null = null) {
    const work = await createWork(db, { type: 'serie', title: 'Attack on Titan', year: 2013 });
    if (collectionId != null) await setWorkCollection(db, work, collectionId);
    await importCast(
      db,
      work,
      [skCredit('Moblit (1. Stimme)', 'Kohn', 1), skCredit('Moblit (2. Stimme)', 'Walenta', 2)],
      null,
      'https://www.synchronkartei.de/serie/aot'
    );
    await importAnisearchTitled(db, work, 1, 'Attack on Titan', [aniCredit('Moblit', 'Kohn', 1)]);
    await importAnisearchTitled(db, work, 2, 'Attack on Titan: Staffel 2', [aniCredit('Moblit', 'Walenta', 2)]);
    await importAnisearchTitled(db, work, 3, 'Attack on Titan: Staffel 3', [aniCredit('Moblit', 'Walenta', 2)]);
    await importAnisearchTitled(db, work, 4, 'Attack on Titan: Staffel 3 (Teil 2)', [
      aniCredit('Moblit', 'Walenta', 2)
    ]);
    await renameCharacter(db, await characterId(db, 'Moblit (1. Stimme)'), 'Moblit');
    await renameCharacter(db, await characterId(db, 'Moblit (2. Stimme)'), 'Moblit');
    return {
      work,
      moblit: await characterId(db, 'Moblit'),
      kohn: await speakerId(db, 'Kohn'),
      walenta: await speakerId(db, 'Walenta')
    };
  }

  const KOHN = ['Staffel 1', '1. Stimme'];
  const WALENTA = ['Staffel 2', 'Staffel 3', 'Staffel 3 (Teil 2)', '2. Stimme'];

  it('work view rows carry details and the note', async () => {
    const db = await createTestDb();
    const aot = await attackOnTitan(db);
    await setRoleNote(db, aot.work, aot.moblit, aot.walenta, 'ab Staffel 2');

    const view = (await getWorkView(db, aot.work))!;
    expect(view.rows.map((r) => [r.characterName, r.speakerName, r.details, r.note])).toEqual([
      ['Moblit', 'Kohn', KOHN, null],
      ['Moblit', 'Walenta', WALENTA, 'ab Staffel 2']
    ]);
  });

  it('seasons of a role with one speaker show only on the speaker page', async () => {
    const db = await createTestDb();
    const col = await createCollection(db, 'Attack on Titan');
    const aot = await attackOnTitan(db, col);
    await importAnisearchTitled(db, aot.work, 5, 'Attack on Titan: Final Season', [aniCredit('Hannes', 'Solo', 9)]);

    const row = (await getWorkView(db, aot.work))!.rows.find((r) => r.characterName === 'Hannes')!;
    expect(row.details).toEqual([]);
    const hannes = (await getCollectionView(db, col))!.characters.find((c) => c.name === 'Hannes')!;
    expect(hannes.speakers[0].works[0].details).toEqual([]);
    const solo = (await getSpeakerView(db, await speakerId(db, 'Solo')))!;
    expect(solo.other.serie[0].works[0].details).toEqual(['Final Season']);
  });

  it('speaker view works carry details and the note', async () => {
    const db = await createTestDb();
    const aot = await attackOnTitan(db);
    await setRoleNote(db, aot.work, aot.moblit, aot.walenta, 'ab Staffel 2');

    const walenta = (await getSpeakerView(db, aot.walenta))!;
    expect(walenta.other.serie.map((e) => [e.characterName, e.works])).toEqual([
      [
        'Moblit',
        [
          {
            id: aot.work,
            title: 'Attack on Titan',
            year: 2013,
            releaseDate: null,
            type: 'serie',
            details: WALENTA,
            note: 'ab Staffel 2'
          }
        ]
      ]
    ]);
    const kohn = (await getSpeakerView(db, aot.kohn))!;
    expect(kohn.other.serie[0].works.map((w) => [w.details, w.note])).toEqual([[KOHN, null]]);

    // Auch unter „Kenne ich“ und „Gesehen“.
    await setKnown(db, aot.moblit, aot.kohn, true);
    await setSeen(db, aot.work, true);
    expect((await getSpeakerView(db, aot.kohn))!.known[0].works.map((w) => w.details)).toEqual([KOHN]);
    expect((await getSpeakerView(db, aot.walenta))!.seen.serie[0].works.map((w) => w.note)).toEqual(['ab Staffel 2']);
  });

  it('a renamed role with a single speaker shows no raw-role detail', async () => {
    const db = await createTestDb();
    const work = await createWork(db, { type: 'film', title: 'Layton', year: 2009 });
    await importCast(db, work, [skCredit('Hershel Layton', 'Mario Hassert', 1)]);
    await renameCharacter(db, await characterId(db, 'Hershel Layton'), 'Professor Layton');

    expect((await getWorkView(db, work))!.rows.map((r) => [r.characterName, r.details])).toEqual([
      ['Professor Layton', []]
    ]);
    const speaker = (await getSpeakerView(db, await speakerId(db, 'Mario Hassert')))!;
    expect(speaker.other.film[0].works.map((w) => w.details)).toEqual([[]]);
  });

  it('the note sits on the visible row when the pair also has a hidden row', async () => {
    const db = await createTestDb();
    const aot = await attackOnTitan(db);
    await setRoleNote(db, aot.work, aot.moblit, aot.walenta, 'ab Staffel 2');
    const [hide] = await db.select<{ id: number }>(
      'SELECT id FROM credit WHERE speaker_id = ? AND raw_role = ? ORDER BY id LIMIT 1',
      [aot.walenta, 'Moblit']
    );
    await setCreditOverride(db, hide.id, { hidden: true });

    const rows = (await getWorkView(db, aot.work))!.rows.filter((r) => r.speakerId === aot.walenta);
    expect(rows.map((r) => [r.hidden, r.note])).toEqual([
      [false, 'ab Staffel 2'],
      [true, null]
    ]);
  });

  it('collection view speakers carry details and the note per work', async () => {
    const db = await createTestDb();
    const col = await createCollection(db, 'Attack on Titan');
    const aot = await attackOnTitan(db, col);
    await setRoleNote(db, aot.work, aot.moblit, aot.kohn, 'Staffel 1');

    const view = (await getCollectionView(db, col))!;
    const moblit = view.characters.find((c) => c.name === 'Moblit')!;
    expect(moblit.speakers.map((sp) => [sp.name, sp.works.map((w) => [w.title, w.details, w.note])])).toEqual([
      ['Kohn', [['Attack on Titan', KOHN, 'Staffel 1']]],
      ['Walenta', [['Attack on Titan', WALENTA, null]]]
    ]);
  });
});
