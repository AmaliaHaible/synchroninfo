import { describe, expect, it } from 'vitest';
import type { Db } from '$lib/db/db';
import { fetchCollectionLists, getCachedHit, getCachedMissing, storeListMembers } from '$lib/domain/listcache';
import { createCollection, createWork } from '$lib/domain/works';
import { CancelledError, type MetaHit, type TvdbClient } from '$lib/meta/tvdb';
import { createTestDb } from '../helpers/test-db';

function hit(
  externalId: string,
  title = `Film ${externalId}`,
  releaseDate: string | null = null,
  kind: 'movie' | 'series' = 'movie'
): MetaHit {
  return {
    provider: 'tvdb',
    externalId,
    kind,
    title,
    originalTitle: null,
    year: null,
    imageUrl: null,
    releaseDate
  };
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

/** Fake-listMembers: meldet jedes Mitglied per onProgress (in Listenreihenfolge) und liefert dann alle. */
function membersOf(lists: Record<string, MetaHit[]>): TvdbClient['listMembers'] {
  return async (listId, onProgress) => {
    const members = lists[listId] ?? [];
    members.forEach((m, i) => onProgress?.(i + 1, members.length, m));
    return members;
  };
}

async function setupCollection(db: Db, ...listIds: string[]): Promise<number> {
  const cid = await createCollection(db, 'Reihe', { provider: 'tvdb', externalId: listIds[0], name: 'Liste' });
  for (const id of listIds.slice(1)) {
    await db.execute(
      "INSERT INTO collection_ref (collection_id, provider, external_id, name) VALUES (?, 'tvdb', ?, ?)",
      [cid, id, `Liste ${id}`]
    );
  }
  return cid;
}

async function releaseDate(db: Db, workId: number): Promise<string | null> {
  const [r] = await db.select<{ release_date: string | null }>('SELECT release_date FROM work WHERE id = ?', [workId]);
  return r.release_date;
}

describe('getCachedMissing', () => {
  it('getCachedMissing is empty and incomplete before first fetch', async () => {
    const db = await createTestDb();
    const cid = await setupCollection(db, '20');
    expect(await getCachedMissing(db, cid)).toEqual({ items: [], fetchedAt: null, complete: false });
  });

  it('store then getCachedMissing returns non-local members in list order', async () => {
    const db = await createTestDb();
    const cid = await setupCollection(db, '20');
    await createWork(db, { type: 'film', title: 'Lokal', tvdbId: '2', tvdbKind: 'movie' });
    const a = hit('1', 'A', '2001-05-01');
    const c = hit('3', 'C');
    await storeListMembers(db, '20', [a, hit('2', 'B'), c]);
    const r = await getCachedMissing(db, cid);
    expect(r.items).toEqual([a, c]);
    expect(r.complete).toBe(true);
    expect(r.fetchedAt).not.toBeNull();
  });

  it('keeps a series whose id equals a local movie id and dedupes across lists', async () => {
    const db = await createTestDb();
    const cid = await setupCollection(db, '20', '30');
    await createWork(db, { type: 'film', title: 'Film', tvdbId: '5', tvdbKind: 'movie' });
    const series = hit('5', 'Serie', null, 'series');
    await storeListMembers(db, '20', [hit('5'), series, hit('6')]);
    await storeListMembers(db, '30', [hit('7'), hit('6')]);
    const r = await getCachedMissing(db, cid);
    expect(r.items.map((m) => `${m.kind}:${m.externalId}`)).toEqual(['series:5', 'movie:6', 'movie:7']);
  });

  it('is incomplete while one of several lists was never fetched', async () => {
    const db = await createTestDb();
    const cid = await setupCollection(db, '20', '30');
    await storeListMembers(db, '20', [hit('1')]);
    const r = await getCachedMissing(db, cid);
    expect(r.complete).toBe(false);
    expect(r.fetchedAt).toBeNull();
    expect(r.items.map((m) => m.externalId)).toEqual(['1']);
  });
});

describe('getCachedHit', () => {
  it('returns the full cached hit by kind and id, else null', async () => {
    const db = await createTestDb();
    const movie = { ...hit('5', 'Film 5', '2009-12-19'), originalTitle: 'Eiga 5', year: 2009, imageUrl: 'https://x/5.jpg' };
    const series = hit('5', 'Serie 5', null, 'series');
    await storeListMembers(db, 'L1', [movie, series]);
    await storeListMembers(db, 'L2', [movie]);
    expect(await getCachedHit(db, 'movie', '5')).toEqual(movie);
    expect(await getCachedHit(db, 'series', '5')).toEqual(series);
    expect(await getCachedHit(db, 'movie', '6')).toBeNull();
  });
});

describe('storeListMembers', () => {
  it('storeListMembers replaces the previous state of that list', async () => {
    const db = await createTestDb();
    const cid = await setupCollection(db, '20');
    await storeListMembers(db, '20', [hit('a'), hit('b')]);
    await storeListMembers(db, '20', [hit('b')]);
    expect((await getCachedMissing(db, cid)).items.map((m) => m.externalId)).toEqual(['b']);
  });

  it('storeListMembers backfills release_date', async () => {
    const db = await createTestDb();
    const w = await createWork(db, { type: 'film', title: 'Lokal', tvdbId: '1', tvdbKind: 'movie' });
    const s = await createWork(db, { type: 'serie', title: 'Serie', tvdbId: '1', tvdbKind: 'series' });
    await storeListMembers(db, '20', [hit('1', 'Lokal', '2008-04-30')]);
    expect(await releaseDate(db, w)).toBe('2008-04-30');
    expect(await releaseDate(db, s)).toBeNull();
  });

  it('backfill never overwrites', async () => {
    const db = await createTestDb();
    const w = await createWork(db, {
      type: 'film',
      title: 'Lokal',
      tvdbId: '1',
      tvdbKind: 'movie',
      releaseDate: '2000-01-01'
    });
    await storeListMembers(db, '20', [hit('1', 'Lokal', '2008-04-30')]);
    expect(await releaseDate(db, w)).toBe('2000-01-01');
  });
});

describe('fetchCollectionLists', () => {
  it('fetch failure keeps old cache', async () => {
    const db = await createTestDb();
    const cid = await setupCollection(db, '20');
    await storeListMembers(db, '20', [hit('a'), hit('b')]);
    const tvdb = fakeTvdb({
      async listMembers() {
        throw new Error('offline');
      }
    });
    await expect(fetchCollectionLists(db, tvdb, cid)).rejects.toThrow('offline');
    expect((await getCachedMissing(db, cid)).items.map((m) => m.externalId)).toEqual(['a', 'b']);
  });

  it('fetchCollectionLists reports missing items progressively', async () => {
    const db = await createTestDb();
    const cid = await setupCollection(db, '20', '30');
    await createWork(db, { type: 'film', title: 'Lokal', tvdbId: '2', tvdbKind: 'movie' });
    const tvdb = fakeTvdb({
      listMembers: membersOf({ '20': [hit('1'), hit('2')], '30': [hit('3'), hit('1')] })
    });
    const calls: { done: number; total: number; missing: string[] }[] = [];
    const result = await fetchCollectionLists(db, tvdb, cid, (p) =>
      calls.push({ done: p.done, total: p.total, missing: p.missing.map((m) => m.externalId) })
    );
    expect(result.map((r) => [r.listId, r.members.map((m) => m.externalId)])).toEqual([
      ['20', ['1', '2']],
      ['30', ['3', '1']]
    ]);
    expect(calls).toEqual([
      { done: 1, total: 2, missing: ['1'] },
      { done: 2, total: 2, missing: ['1'] },
      { done: 3, total: 4, missing: ['1', '3'] },
      { done: 4, total: 4, missing: ['1', '3'] }
    ]);
    const last = calls[calls.length - 1];
    expect(last.done).toBe(last.total);
    // keine DB-Schreibzugriffe
    expect((await getCachedMissing(db, cid)).complete).toBe(false);
  });

  it('keeps list order even when members of a list complete out of order', async () => {
    const db = await createTestDb();
    const cid = await setupCollection(db, '20', '30');
    const tvdb = fakeTvdb({
      async listMembers(listId, onProgress) {
        if (listId === '20') {
          onProgress?.(1, 2, hit('2'));
          onProgress?.(2, 2, hit('1'));
          return [hit('1'), hit('2')];
        }
        onProgress?.(1, 1, hit('3'));
        return [hit('3')];
      }
    });
    const calls: string[][] = [];
    await fetchCollectionLists(db, tvdb, cid, (p) => calls.push(p.missing.map((m) => m.externalId)));
    expect(calls).toEqual([['2'], ['2', '1'], ['1', '2', '3']]);
  });

  it('counts progress in list entries even when some are skipped', async () => {
    const db = await createTestDb();
    const cid = await setupCollection(db, '20', '30');
    const tvdb = fakeTvdb({
      async listMembers(listId, onProgress) {
        if (listId === '20') {
          onProgress?.(1, 3, hit('1'));
          onProgress?.(2, 3, null);
          onProgress?.(3, 3, null);
          return [hit('1')];
        }
        onProgress?.(1, 2, hit('2'));
        onProgress?.(2, 2, hit('3'));
        return [hit('2'), hit('3')];
      }
    });
    const calls: [number, number][] = [];
    await fetchCollectionLists(db, tvdb, cid, (p) => calls.push([p.done, p.total]));
    expect(calls).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
      [4, 5],
      [5, 5]
    ]);
  });

  it('ignores progress that arrives after a failure', async () => {
    const db = await createTestDb();
    const cid = await setupCollection(db, '20');
    let late: ((done: number, total: number, hit: MetaHit | null) => void) | undefined;
    const tvdb = fakeTvdb({
      async listMembers(_id, onProgress) {
        late = onProgress;
        onProgress?.(1, 3, hit('1'));
        throw new Error('HTTP 500');
      }
    });
    const calls: number[] = [];
    await expect(fetchCollectionLists(db, tvdb, cid, (p) => calls.push(p.done))).rejects.toThrow('HTTP 500');
    late?.(2, 3, hit('2'));
    expect(calls).toEqual([1]);
  });

  it('passes the signal on and stops between lists when cancelled', async () => {
    const db = await createTestDb();
    const cid = await setupCollection(db, '20', '30');
    let cancelled = false;
    const asked: string[] = [];
    const signals: unknown[] = [];
    const signal = { cancelled: () => cancelled };
    const tvdb = fakeTvdb({
      async listMembers(listId, _onProgress, sig) {
        asked.push(listId);
        signals.push(sig);
        cancelled = true; // Abbruch, während die erste Liste noch läuft
        return [hit('1')];
      }
    });
    await expect(fetchCollectionLists(db, tvdb, cid, undefined, signal)).rejects.toBeInstanceOf(CancelledError);
    expect(asked).toEqual(['20']);
    expect(signals[0]).toBe(signal);
  });
});
