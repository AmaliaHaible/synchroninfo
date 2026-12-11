import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { commitAdd, findSourceCandidates, prepareAdd, WorkExistsError } from '$lib/domain/matching';
import { createCollection, createWork } from '$lib/domain/works';
import type { MetaHit, MetaList, TvdbClient } from '$lib/meta/tvdb';
import type { Wikidata } from '$lib/meta/wikidata';
import type { AnisearchAdapter } from '$lib/sources/anisearch';
import { parseSearch } from '$lib/sources/synchronkartei';
import type { SourceAdapter, SourceCandidate } from '$lib/sources/types';
import { createTestDb } from '../helpers/test-db';

const BASE = 'https://www.synchronkartei.de';
const ironManCands = parseSearch(
  readFileSync(resolve(process.cwd(), 'tests/fixtures/synchronkartei/search-iron-man.html'), 'utf8')
);

function fakeAdapter(cands: SourceCandidate[], opts: { fail?: boolean } = {}): SourceAdapter {
  return {
    id: 'synchronkartei',
    kinds: ['film', 'serie'],
    async search() {
      if (opts.fail) throw new Error('offline');
      return cands;
    },
    async fetchWork() {
      return {
        title: 'Iron Man',
        year: 2008,
        versionLabel: null,
        credits: [
          {
            roleName: 'Tony Stark',
            speakerName: 'Tobias Meister',
            speakerUrl: null,
            isMain: null,
            position: 0,
            imageUrl: null
          }
        ]
      };
    }
  };
}

function cand(url: string, title: string, year: number, versionLabel: string | null): SourceCandidate {
  return {
    source: 'synchronkartei',
    url,
    title,
    year,
    kind: 'film',
    versionLabel
  };
}

function hit(externalId: string, title = 'Iron Man', year: number | null = 2008): MetaHit {
  return {
    provider: 'tvdb',
    externalId,
    kind: 'movie',
    title,
    originalTitle: null,
    year,
    imageUrl: null,
    releaseDate: null
  };
}

function list(externalId: string, name: string, official = true): MetaList {
  return { provider: 'tvdb', externalId, name, official };
}

function fakeTvdb(over: Partial<TvdbClient> = {}): TvdbClient {
  return {
    async search() {
      return [];
    },
    async searchBoth() {
      return { hits: [], errors: [] };
    },
    async lists() {
      return [];
    },
    async listMembers() {
      return [];
    },
    async details() {
      return null;
    },
    ...over
  };
}

function fakeExtra(anisearchId: string | null) {
  const lookups: { tvdbKind: string; tvdbId: string }[] = [];
  const wikidata: Wikidata = {
    async anisearchIdFor(tvdbKind, tvdbId) {
      lookups.push({ tvdbKind, tvdbId });
      return anisearchId;
    }
  };
  const anisearch = {
    id: 'anisearch',
    kinds: ['film', 'serie'],
    async search() {
      throw new Error('aniSearch search must never be called');
    },
    async fetchWork() {
      throw new Error('unused');
    },
    async fetchWorkInfo(url: string) {
      return {
        title: 'Professor Layton und die ewige Diva',
        year: 2009,
        versionLabel: null,
        credits: [],
        kind: 'film',
        anisearchId: url.split('/').pop()
      };
    },
    async related() {
      return [];
    }
  } as unknown as AnisearchAdapter;
  return { extra: { wikidata, anisearch }, lookups };
}

const noAnisearch = fakeExtra(null).extra;

describe('findSourceCandidates', () => {
  it('autopicks exact title and year', async () => {
    const r = await findSourceCandidates(fakeAdapter(ironManCands), {
      title: 'Iron Man',
      originalTitle: null,
      year: 2008,
      kind: 'film'
    });
    expect(r.autoPicked.map((c) => c.url)).toEqual([`${BASE}/film/12006`]);
    expect(r.candidates.length).toBeGreaterThan(1);
    expect(r.candidates.every((c) => c.kind === 'film')).toBe(true);
  });

  it('matches trailing article titles', async () => {
    const r = await findSourceCandidates(fakeAdapter(ironManCands), {
      title: 'Der unbesiegbare Iron Man',
      originalTitle: null,
      year: 1966,
      kind: 'serie'
    });
    expect(r.autoPicked.map((c) => c.url)).toEqual([`${BASE}/serie/43450`]);
  });

  it('multiple versions all autopicked', async () => {
    const fake = fakeAdapter([
      cand(`${BASE}/film/1`, 'Der Film', 1970, 'Synchro (1977)'),
      cand(`${BASE}/film/2`, 'Der Film', 1970, 'Synchro (2005)'),
      cand(`${BASE}/film/3`, 'Der Film 2', 1970, null)
    ]);
    const r = await findSourceCandidates(fake, {
      title: 'Der Film',
      originalTitle: null,
      year: 1970,
      kind: 'film'
    });
    expect(r.autoPicked.map((c) => c.url)).toEqual([`${BASE}/film/1`, `${BASE}/film/2`]);
  });

  it('does not autopick ambiguous matches without version labels', async () => {
    const fake = fakeAdapter([
      cand(`${BASE}/film/1`, 'Der Film', 1970, null),
      cand(`${BASE}/film/2`, 'Der Film', 1970, null)
    ]);
    const r = await findSourceCandidates(fake, {
      title: 'Der Film',
      originalTitle: null,
      year: 1970,
      kind: 'film'
    });
    expect(r.autoPicked).toEqual([]);
    expect(r.candidates).toHaveLength(2);
  });

  it('no exact match leaves choice to user', async () => {
    const r = await findSourceCandidates(fakeAdapter(ironManCands), {
      title: 'Iron Man',
      originalTitle: null,
      year: 1999,
      kind: 'film'
    });
    expect(r.autoPicked).toEqual([]);
    expect(r.candidates.length).toBeGreaterThan(0);
  });

  it('does not autopick without a year, searches original title and dedupes by url', async () => {
    const queries: string[] = [];
    const fake: SourceAdapter = {
      ...fakeAdapter(ironManCands),
      async search(q) {
        queries.push(q);
        return ironManCands;
      }
    };
    const r = await findSourceCandidates(fake, {
      title: 'Eisenmann',
      originalTitle: 'Iron Man',
      year: null,
      kind: 'film'
    });
    expect(queries).toEqual(['Eisenmann', 'Iron Man']);
    expect(r.candidates.length).toBeGreaterThan(0);
    expect(r.autoPicked).toEqual([]);
    expect(new Set(r.candidates.map((c) => c.url)).size).toBe(r.candidates.length);
  });
});

describe('findSourceCandidates (more)', () => {
  it('autopicks via original title', async () => {
    const r = await findSourceCandidates(fakeAdapter(ironManCands), {
      title: 'Eisenmann',
      originalTitle: 'Iron Man',
      year: 2008,
      kind: 'film'
    });
    expect(r.autoPicked.map((c) => c.url)).toEqual([`${BASE}/film/12006`]);
  });

  it('skips the second search for a blank original title', async () => {
    const queries: string[] = [];
    const fake: SourceAdapter = {
      ...fakeAdapter([]),
      async search(q) {
        queries.push(q);
        return [];
      }
    };
    await findSourceCandidates(fake, {
      title: 'Iron Man',
      originalTitle: ' - ',
      year: 2008,
      kind: 'film'
    });
    expect(queries).toEqual(['Iron Man']);
  });

  it('treats blank version labels as missing', async () => {
    const fake = fakeAdapter([
      cand(`${BASE}/film/1`, 'Der Film', 1970, ' '),
      cand(`${BASE}/film/2`, 'Der Film', 1970, '')
    ]);
    const r = await findSourceCandidates(fake, {
      title: 'Der Film',
      originalTitle: null,
      year: 1970,
      kind: 'film'
    });
    expect(r.autoPicked).toEqual([]);
  });

  it('returns an error result when the search fails', async () => {
    const r = await findSourceCandidates(fakeAdapter([], { fail: true }), {
      title: 'X',
      originalTitle: null,
      year: 2000,
      kind: 'film'
    });
    expect(r).toEqual({
      source: 'synchronkartei',
      candidates: [],
      autoPicked: [],
      error: 'offline'
    });
  });
});

describe('prepareAdd', () => {
  it('prefers existing local collection', async () => {
    const db = await createTestDb();
    const cid = await createCollection(db, 'MCU', {
      provider: 'tvdb',
      externalId: '20',
      name: 'MCU'
    });
    const tvdb = fakeTvdb({
      async lists() {
        return [list('10', 'Anderes'), list('20', 'MCU'), list('30', 'Inoffiziell', false)];
      }
    });
    const plan = await prepareAdd(db, tvdb, [fakeAdapter(ironManCands)], hit('100'), noAnisearch);
    expect(plan.collectionOptions.map((l) => l.externalId)).toEqual(['10', '20']);
    expect(plan.listsError).toBeNull();
    expect(plan.existingCollectionId).toBe(cid);
    expect(plan.matches[0].autoPicked.map((c) => c.url)).toEqual([`${BASE}/film/12006`]);
  });

  it('falls back to no collection options when tvdb.lists fails', async () => {
    const db = await createTestDb();
    const tvdb = fakeTvdb({
      async lists() {
        throw new Error('tvdb down');
      }
    });
    const plan = await prepareAdd(db, tvdb, [fakeAdapter(ironManCands)], hit('100'), noAnisearch);
    expect(plan.collectionOptions).toEqual([]);
    expect(plan.listsError).toBe('tvdb down');
    expect(plan.existingCollectionId).toBeNull();
    expect(plan.matches[0].autoPicked).toHaveLength(1);
  });

  it('survives a failing source and skips adapters of other kinds', async () => {
    const db = await createTestDb();
    const spiele: SourceAdapter = {
      ...fakeAdapter([]),
      id: 'spielestimmen',
      kinds: ['spiel']
    };
    const plan = await prepareAdd(db, fakeTvdb(), [fakeAdapter([], { fail: true }), spiele], hit('100'), noAnisearch);
    expect(plan.matches).toEqual([
      {
        source: 'synchronkartei',
        candidates: [],
        autoPicked: [],
        error: 'offline'
      },
      { source: 'anisearch', candidates: [], autoPicked: [], error: null }
    ]);
    expect(plan.existingCollectionId).toBeNull();
  });
});

describe('prepareAdd (aniSearch)', () => {
  it('prepareAdd includes anisearch match', async () => {
    const db = await createTestDb();
    const { extra, lookups } = fakeExtra('5316');
    // Ein registrierter aniSearch-Adapter wird nicht durchsucht (search würde werfen).
    const plan = await prepareAdd(db, fakeTvdb(), [fakeAdapter(ironManCands), extra.anisearch], hit('100'), extra);
    expect(lookups).toEqual([{ tvdbKind: 'movie', tvdbId: '100' }]);
    expect(plan.matches.map((m) => m.source)).toEqual(['synchronkartei', 'anisearch']);
    const ani = plan.matches[1];
    expect(ani.error).toBeNull();
    expect(ani.autoPicked.map((c) => c.url)).toEqual(['https://www.anisearch.de/anime/5316']);
    expect(ani.candidates).toEqual(ani.autoPicked);
  });
});

describe('commitAdd', () => {
  const adapters = { synchronkartei: fakeAdapter([]) };

  it('rejects duplicate tvdb id', async () => {
    const db = await createTestDb();
    const id = await createWork(db, {
      type: 'film',
      title: 'Iron Man',
      tvdbId: '100',
      tvdbKind: 'movie'
    });
    const err = await commitAdd(db, adapters, hit('100'), {
      mappings: [],
      collection: null,
      seen: false
    }).catch((e) => e);
    expect(err).toBeInstanceOf(WorkExistsError);
    expect(err.workId).toBe(id);
  });

  it('a local movie with the same id does not block adding a series', async () => {
    const db = await createTestDb();
    await createWork(db, {
      type: 'film',
      title: 'Film',
      tvdbId: '100',
      tvdbKind: 'movie'
    });
    const series: MetaHit = { ...hit('100', 'Serie', 2010), kind: 'series' };
    const { workId } = await commitAdd(db, adapters, series, {
      mappings: [],
      collection: null,
      seen: false
    });
    const [w] = await db.select<{ type: string; tvdb_kind: string }>('SELECT type, tvdb_kind FROM work WHERE id = ?', [
      workId
    ]);
    expect(w).toEqual({ type: 'serie', tvdb_kind: 'series' });
  });

  it('uses an existing collection by id', async () => {
    const db = await createTestDb();
    const cid = await createCollection(db, 'Eigene');
    const { workId } = await commitAdd(db, adapters, hit('100'), {
      mappings: [],
      collection: { existingId: cid },
      seen: false
    });
    const [w] = await db.select<{ collection_id: number }>('SELECT collection_id FROM work WHERE id = ?', [workId]);
    expect(w.collection_id).toBe(cid);
  });

  it('creates work, collection and imports mappings', async () => {
    const db = await createTestDb();
    const choice = {
      mappings: [
        {
          source: 'synchronkartei' as const,
          url: `${BASE}/film/12006`,
          versionLabel: null
        }
      ],
      collection: { tvdbList: list('20', 'MCU') },
      seen: false
    };
    const { workId, results } = await commitAdd(db, adapters, hit('100'), choice);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ credits: 1, error: null });
    const [w] = await db.select<{ type: string; collection_id: number }>(
      'SELECT type, collection_id FROM work WHERE id = ?',
      [workId]
    );
    expect(w.type).toBe('film');
    const refs = await db.select<{ collection_id: number }>(
      "SELECT collection_id FROM collection_ref WHERE external_id = '20'"
    );
    expect(refs).toHaveLength(1);
    expect(w.collection_id).toBe(refs[0].collection_id);
    const chars = await db.select<{ scope: string }>('SELECT scope FROM character');
    expect(chars.map((c) => c.scope)).toEqual([`c:${w.collection_id}`]);

    // Zweites Werk mit derselben Liste verwendet die bestehende Kollektion.
    const second = await commitAdd(db, adapters, hit('101', 'Iron Man 2', 2010), {
      mappings: [],
      collection: { tvdbList: list('20', 'MCU') },
      seen: false
    });
    const [w2] = await db.select<{ collection_id: number }>('SELECT collection_id FROM work WHERE id = ?', [
      second.workId
    ]);
    expect(w2.collection_id).toBe(w.collection_id);
    expect(await db.select('SELECT id FROM collection')).toHaveLength(1);
  });
});

describe('commitAdd kind check', () => {
  it('skips mappings whose candidate kind differs from the work kind', async () => {
    const db = await createTestDb();
    const fetched: string[] = [];
    const anisearch: SourceAdapter = {
      ...fakeAdapter([]),
      id: 'anisearch',
      async fetchWork(u) {
        fetched.push(u);
        return fakeAdapter([]).fetchWork(u);
      }
    };
    const { workId, results } = await commitAdd(db, { synchronkartei: fakeAdapter([]), anisearch }, hit('100'), {
      mappings: [
        { source: 'anisearch', url: 'https://www.anisearch.de/anime/1', versionLabel: null, kind: 'serie' },
        { source: 'anisearch', url: 'https://www.anisearch.de/anime/2', versionLabel: null, kind: 'film' },
        { source: 'synchronkartei', url: `${BASE}/film/12006`, versionLabel: null }
      ],
      collection: null,
      seen: false
    });
    expect(results).toHaveLength(2);
    expect(fetched).toEqual(['https://www.anisearch.de/anime/2']);
    expect(await db.select('SELECT url FROM source_mapping WHERE work_id = ? ORDER BY id', [workId])).toEqual([
      { url: 'https://www.anisearch.de/anime/2' },
      { url: `${BASE}/film/12006` }
    ]);
  });
});

describe('commitAdd (seen, release date, new collection)', () => {
  const adapters = { synchronkartei: fakeAdapter([]) };

  it('sets seen and releaseDate from hit', async () => {
    const db = await createTestDb();
    const { workId } = await commitAdd(
      db,
      adapters,
      { ...hit('100'), releaseDate: '2008-04-30' },
      {
        mappings: [],
        collection: null,
        seen: true
      }
    );
    const [w] = await db.select<{ seen: number; release_date: string | null }>(
      'SELECT seen, release_date FROM work WHERE id = ?',
      [workId]
    );
    expect(w).toEqual({ seen: 1, release_date: '2008-04-30' });
  });

  it('with newName creates a collection and assigns the work', async () => {
    const db = await createTestDb();
    const { workId } = await commitAdd(db, adapters, hit('100'), {
      mappings: [],
      collection: { newName: '  Meine Reihe  ' },
      seen: false
    });
    const cols = await db.select<{ id: number; name: string }>('SELECT id, name FROM collection');
    expect(cols).toHaveLength(1);
    expect(cols[0].name).toBe('Meine Reihe');
    const [w] = await db.select<{ collection_id: number }>('SELECT collection_id FROM work WHERE id = ?', [workId]);
    expect(w.collection_id).toBe(cols[0].id);
  });

  it('with blank newName throws and creates no work', async () => {
    const db = await createTestDb();
    await expect(
      commitAdd(db, adapters, hit('100'), { mappings: [], collection: { newName: '   ' }, seen: false })
    ).rejects.toThrow('Kollektionsname fehlt');
    const [n] = await db.select<{ n: number }>('SELECT COUNT(*) AS n FROM work');
    expect(Number(n.n)).toBe(0);
    expect(await db.select('SELECT id FROM collection')).toHaveLength(0);
  });
});
