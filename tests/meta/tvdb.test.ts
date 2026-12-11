import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CancelledError, createTvdbClient, MissingApiKeyError } from '$lib/meta/tvdb';
import { HttpError, type Fetcher, type FetchInit } from '$lib/net/fetcher';
import { getSetting, setSetting } from '$lib/domain/settings';
import { createTestDb } from '../helpers/test-db';

const fx = (name: string) => JSON.parse(readFileSync(join(__dirname, '../fixtures/tvdb', `${name}.json`), 'utf8'));

interface Call {
  url: string;
  init?: FetchInit;
}

function fakeFetcher(routes: Record<string, unknown | (() => unknown)>, latencyMs = 0) {
  const calls: Call[] = [];
  const fetcher: Fetcher = {
    async text() {
      throw new Error('not used');
    },
    async json<T>(url: string, init?: FetchInit): Promise<T> {
      calls.push({ url, init });
      if (latencyMs) await new Promise((r) => setTimeout(r, latencyMs));
      const key = Object.keys(routes).find((k) => url.includes(k));
      if (!key) throw new HttpError(404, url);
      const v = routes[key];
      const out = typeof v === 'function' ? (v as () => unknown)() : v;
      if (out instanceof Error) throw out;
      return out as T;
    }
  };
  return { fetcher, calls };
}

const key = async () => 'secret-key';

describe('tvdb client', () => {
  it('search maps german title', async () => {
    const { fetcher, calls } = fakeFetcher({
      '/login': fx('login'),
      '/search': fx('search-movie')
    });
    const hits = await createTvdbClient(fetcher, key).search('Hulk', 'movie');
    expect(hits[0]).toEqual({
      provider: 'tvdb',
      externalId: '1234',
      kind: 'movie',
      title: 'Der unglaubliche Hulk',
      originalTitle: 'The Incredible Hulk',
      year: 2008,
      imageUrl: 'https://artworks.thetvdb.com/banners/movies/1234/posters/hulk.jpg',
      releaseDate: '2009-12-01'
    });
    // ohne deutsche Übersetzung: Titel = name, kein originalTitle
    expect(hits[1].title).toBe('Iron Man');
    expect(hits[1].originalTitle).toBeNull();
    // ohne Jahr/Bild
    expect(hits[2].year).toBeNull();
    expect(hits[2].imageUrl).toBeNull();
    expect(hits[2].releaseDate).toBeNull();
    const search = calls.find((c) => c.url.includes('/search'))!;
    expect(search.url).toContain('https://api4.thetvdb.com/v4/search?');
    expect(search.url).toContain('query=Hulk');
    expect(search.url).toContain('type=movie');
    expect(search.url).toContain('limit=20');
  });

  it('search parses releaseDate', async () => {
    const { fetcher } = fakeFetcher({
      '/login': fx('login'),
      '/search': fx('search-movie')
    });
    const hits = await createTvdbClient(fetcher, key).search('Hulk', 'movie');
    expect(hits.map((h) => h.releaseDate)).toEqual(['2009-12-01', null, null]);
  });

  it('search keeps only the date part and rejects malformed dates', async () => {
    const item = (id: string, first: string) => ({ tvdb_id: id, name: `N${id}`, first_air_time: first });
    const { fetcher } = fakeFetcher({
      '/login': fx('login'),
      '/search': {
        data: [item('1', '2009-12-01T10:00:00Z'), item('2', 'not a date'), item('3', '2009')]
      }
    });
    const hits = await createTvdbClient(fetcher, key).search('x', 'movie');
    expect(hits.map((h) => h.releaseDate)).toEqual(['2009-12-01', null, null]);
  });

  it('details returns hit with releaseDate for a movie', async () => {
    const { fetcher, calls } = fakeFetcher({
      '/login': fx('login'),
      '/movies/5678/extended': fx('member-movie-5678')
    });
    const hit = await createTvdbClient(fetcher, key).details('movie', '5678');
    expect(hit).toEqual({
      provider: 'tvdb',
      externalId: '5678',
      kind: 'movie',
      title: 'Iron Man',
      originalTitle: null,
      year: 2008,
      imageUrl: 'https://artworks.thetvdb.com/banners/movies/5678/posters/ironman.jpg',
      releaseDate: '2008-04-30'
    });
    const url = calls.find((c) => c.url.includes('/movies/5678/extended'))!.url;
    expect(url).toContain('meta=translations');
    expect(url).toContain('short=true');
  });

  it('details returns hit with releaseDate for a series', async () => {
    const { fetcher } = fakeFetcher({
      '/login': fx('login'),
      '/series/4321/extended': fx('member-series-4321')
    });
    const hit = await createTvdbClient(fetcher, key).details('series', '4321');
    expect(hit).toMatchObject({
      kind: 'series',
      title: "Marvel's Agents of S.H.I.E.L.D.",
      originalTitle: 'Agents of S.H.I.E.L.D.',
      releaseDate: '2018-04-08'
    });
  });

  it('details returns null on 404', async () => {
    const { fetcher } = fakeFetcher({ '/login': fx('login') });
    expect(await createTvdbClient(fetcher, key).details('movie', '1')).toBeNull();
  });

  it('logs in once and reuses token', async () => {
    const { fetcher, calls } = fakeFetcher({
      '/login': fx('login'),
      '/search': fx('search-movie')
    });
    const client = createTvdbClient(fetcher, key);
    await client.search('Hulk', 'movie');
    await client.search('Iron', 'movie');
    const logins = calls.filter((c) => c.url.endsWith('/login'));
    expect(logins).toHaveLength(1);
    expect(logins[0].init?.method).toBe('POST');
    expect(JSON.parse(logins[0].init!.body!)).toEqual({ apikey: 'secret-key' });
    const searches = calls.filter((c) => c.url.includes('/search'));
    expect(searches).toHaveLength(2);
    for (const s of searches) expect(s.init?.headers?.Authorization).toBe('Bearer test-token');
  });

  it('relogin on 401', async () => {
    let searchCount = 0;
    const { fetcher, calls } = fakeFetcher({
      '/login': fx('login'),
      '/search': () => (++searchCount === 1 ? new HttpError(401, 'x') : fx('search-movie'))
    });
    const hits = await createTvdbClient(fetcher, key).search('Hulk', 'movie');
    expect(hits).toHaveLength(3);
    expect(calls.filter((c) => c.url.endsWith('/login'))).toHaveLength(2);
    expect(searchCount).toBe(2);
  });

  it('does not retry endlessly on repeated 401', async () => {
    const { fetcher, calls } = fakeFetcher({
      '/login': fx('login'),
      '/search': () => new HttpError(401, 'x')
    });
    await expect(createTvdbClient(fetcher, key).search('Hulk', 'movie')).rejects.toBeInstanceOf(HttpError);
    expect(calls.filter((c) => c.url.includes('/search'))).toHaveLength(2);
  });

  it('missing key throws MissingApiKeyError', async () => {
    const { fetcher, calls } = fakeFetcher({});
    const client = createTvdbClient(fetcher, async () => null);
    await expect(client.search('Hulk', 'movie')).rejects.toBeInstanceOf(MissingApiKeyError);
    expect(calls).toHaveLength(0);
    const empty = createTvdbClient(fetcher, async () => '  ');
    await expect(empty.search('Hulk', 'movie')).rejects.toBeInstanceOf(MissingApiKeyError);
  });

  it('lists returns official flag', async () => {
    const { fetcher, calls } = fakeFetcher({
      '/login': fx('login'),
      '/movies/5678/extended': fx('movie-extended')
    });
    const lists = await createTvdbClient(fetcher, key).lists('5678', 'movie');
    expect(lists).toEqual([
      { provider: 'tvdb', externalId: '111', name: 'Marvel Cinematic Universe', official: true },
      { provider: 'tvdb', externalId: '222', name: 'Meine Lieblingsfilme', official: false }
    ]);
    expect(calls.some((c) => c.url === 'https://api4.thetvdb.com/v4/movies/5678/extended')).toBe(true);
  });

  it('lists uses series endpoint and tolerates missing lists', async () => {
    const { fetcher, calls } = fakeFetcher({
      '/login': fx('login'),
      '/series/4321/extended': { status: 'success', data: { id: 4321, name: 'X' } }
    });
    expect(await createTvdbClient(fetcher, key).lists('4321', 'series')).toEqual([]);
    expect(calls.some((c) => c.url.includes('/series/4321/extended'))).toBe(true);
  });

  it('listMembers returns movies and series of a list', async () => {
    const { fetcher } = fakeFetcher({
      '/login': fx('login'),
      '/lists/111/extended': fx('list-extended'),
      '/movies/5678/extended': fx('member-movie-5678'),
      '/series/4321/extended': fx('member-series-4321')
    });
    const members = await createTvdbClient(fetcher, key).listMembers('111');
    expect(members).toEqual([
      {
        provider: 'tvdb',
        externalId: '5678',
        kind: 'movie',
        title: 'Iron Man',
        originalTitle: null,
        year: 2008,
        imageUrl: 'https://artworks.thetvdb.com/banners/movies/5678/posters/ironman.jpg',
        releaseDate: '2008-04-30'
      },
      {
        provider: 'tvdb',
        externalId: '4321',
        kind: 'series',
        title: "Marvel's Agents of S.H.I.E.L.D.",
        originalTitle: 'Agents of S.H.I.E.L.D.',
        year: 2013,
        imageUrl: 'https://artworks.thetvdb.com/banners/posters/4321-1.jpg',
        releaseDate: '2018-04-08'
      }
    ]);
  });

  it('listMembers requests short records', async () => {
    const { fetcher, calls } = fakeFetcher({
      '/login': fx('login'),
      '/lists/111/extended': fx('list-extended'),
      '/movies/5678/extended': fx('member-movie-5678'),
      '/series/4321/extended': fx('member-series-4321')
    });
    await createTvdbClient(fetcher, key).listMembers('111');
    const member = calls.find((c) => c.url.includes('/movies/5678/extended'))!;
    expect(member.url).toContain('meta=translations');
    expect(member.url).toContain('short=true');
  });

  it('listMembers skips members that are gone (404) but rethrows other errors', async () => {
    const routes = {
      '/login': fx('login'),
      '/lists/111/extended': fx('list-extended'),
      '/movies/5678/extended': () => new HttpError(404, 'x'),
      '/series/4321/extended': fx('member-series-4321')
    };
    const { fetcher } = fakeFetcher(routes);
    const members = await createTvdbClient(fetcher, key).listMembers('111');
    expect(members.map((m) => m.externalId)).toEqual(['4321']);

    const failing = fakeFetcher({
      ...routes,
      '/movies/5678/extended': () => new HttpError(500, 'x')
    });
    await expect(createTvdbClient(failing.fetcher, key).listMembers('111')).rejects.toMatchObject({
      status: 500
    });
  });

  it('listMembers treats id 0 like null', async () => {
    const { fetcher, calls } = fakeFetcher({
      '/login': fx('login'),
      '/lists/111/extended': {
        data: {
          entities: [
            { order: 0, movieId: 0, seriesId: null },
            { order: 1, movieId: 0, seriesId: 4321 },
            { order: 2, movieId: null, seriesId: 0 }
          ]
        }
      },
      '/series/4321/extended': fx('member-series-4321')
    });
    const members = await createTvdbClient(fetcher, key).listMembers('111');
    expect(members.map((m) => `${m.kind}:${m.externalId}`)).toEqual(['series:4321']);
    expect(calls.some((c) => c.url.includes('/movies/'))).toBe(false);
    expect(calls.some((c) => c.url.includes('/series/0'))).toBe(false);
  });
});

describe('tvdb client: listMembers cancellation', () => {
  const entities = Array.from({ length: 12 }, (_, i) => ({ order: i, movieId: i + 1, seriesId: null }));
  const memberRoutes = (overrides: Record<string, unknown> = {}) => ({
    '/login': fx('login'),
    '/lists/111/extended': { data: { entities } },
    ...Object.fromEntries(entities.map((e) => [`/movies/${e.movieId}/extended`, fx('member-movie-5678')])),
    ...overrides
  });
  const memberCalls = (calls: Call[]) => calls.filter((c) => c.url.includes('/movies/')).length;

  it('starts no further details() calls after a member failed', async () => {
    const { fetcher, calls } = fakeFetcher(
      memberRoutes({ '/movies/1/extended': () => new HttpError(500, 'x') }),
      5
    );
    await expect(createTvdbClient(fetcher, key).listMembers('111')).rejects.toMatchObject({ status: 500 });
    // nur die erste Welle der 5 Arbeiter lief los, kein Nachschub für die übrigen 7
    expect(memberCalls(calls)).toBeLessThanOrEqual(5);
  });

  it('starts no further details() calls after cancel and rejects with CancelledError', async () => {
    const { fetcher, calls } = fakeFetcher(memberRoutes(), 5);
    let cancelled = false;
    const progress: number[] = [];
    let callsAtCancel = -1;
    const result = createTvdbClient(fetcher, key).listMembers(
      '111',
      (done) => {
        progress.push(done);
        if (done === 2) {
          cancelled = true;
          callsAtCancel = memberCalls(calls);
        }
      },
      { cancelled: () => cancelled }
    );
    await expect(result).rejects.toBeInstanceOf(CancelledError);
    expect(callsAtCancel).toBeGreaterThan(0);
    expect(memberCalls(calls)).toBe(callsAtCancel);
    expect(memberCalls(calls)).toBeLessThan(12);
    // nach dem Abbruch keine weiteren Fortschrittsmeldungen
    expect(progress).toEqual([1, 2]);
  });

  it('does not even fetch the list when already cancelled', async () => {
    const { fetcher, calls } = fakeFetcher(memberRoutes());
    await expect(
      createTvdbClient(fetcher, key).listMembers('111', undefined, { cancelled: () => true })
    ).rejects.toBeInstanceOf(CancelledError);
    expect(calls).toHaveLength(0);
  });

  it('keeps list order and reports progress per entity with 5 workers', async () => {
    const { fetcher } = fakeFetcher(memberRoutes(), 2);
    const progress: [number, number][] = [];
    const members = await createTvdbClient(fetcher, key).listMembers('111', (d, t) => progress.push([d, t]));
    expect(members).toHaveLength(12);
    expect(progress[0]).toEqual([1, 12]);
    expect(progress[11]).toEqual([12, 12]);
  });
});

describe('tvdb client: parallel and combined', () => {
  it('single login under concurrency', async () => {
    const { fetcher, calls } = fakeFetcher(
      { '/login': fx('login'), '/movies/5678/extended': fx('member-movie-5678') },
      5
    );
    const client = createTvdbClient(fetcher, key);
    await Promise.all(Array.from({ length: 5 }, () => client.details('movie', '5678')));
    expect(calls.filter((c) => c.url.endsWith('/login'))).toHaveLength(1);
  });

  it('a failed login is not cached for later calls', async () => {
    let fail = true;
    const { fetcher, calls } = fakeFetcher({
      '/login': () => (fail ? new HttpError(500, 'x') : fx('login')),
      '/search': fx('search-movie')
    });
    const client = createTvdbClient(fetcher, key);
    await expect(client.search('Hulk', 'movie')).rejects.toMatchObject({ status: 500 });
    fail = false;
    expect(await client.search('Hulk', 'movie')).toHaveLength(3);
    expect(calls.filter((c) => c.url.endsWith('/login'))).toHaveLength(2);
  });

  it('searchBoth interleaves movie and series hits', async () => {
    const item = (id: string, name: string) => ({ tvdb_id: id, name });
    const { fetcher } = fakeFetcher({
      '/login': fx('login'),
      '/search': () => null
    });
    const routed: Fetcher = {
      text: fetcher.text,
      async json<T>(url: string, init?: FetchInit): Promise<T> {
        if (url.includes('/search')) {
          return {
            data: url.includes('type=movie') ? [item('1', 'M1'), item('2', 'M2'), item('3', 'M3')] : [item('10', 'S1')]
          } as T;
        }
        return fetcher.json<T>(url, init);
      }
    };
    const { hits, errors } = await createTvdbClient(routed, key).searchBoth('x');
    expect(hits.map((h) => `${h.kind}:${h.externalId}`)).toEqual(['movie:1', 'series:10', 'movie:2', 'movie:3']);
    expect(errors).toEqual([]);
  });

  it('searchBoth keeps partial results', async () => {
    const routed: Fetcher = {
      text: async () => '',
      async json<T>(url: string): Promise<T> {
        if (url.endsWith('/login')) return fx('login') as T;
        if (url.includes('type=series')) throw new HttpError(500, url);
        return fx('search-movie') as T;
      }
    };
    const { hits, errors } = await createTvdbClient(routed, key).searchBoth('Hulk');
    expect(hits).toHaveLength(3);
    expect(hits.every((h) => h.kind === 'movie')).toBe(true);
    expect(errors).toHaveLength(1);
  });

  it('searchBoth rethrows MissingApiKeyError', async () => {
    const { fetcher } = fakeFetcher({});
    await expect(createTvdbClient(fetcher, async () => null).searchBoth('x')).rejects.toBeInstanceOf(
      MissingApiKeyError
    );
  });

  it('listMembers reports progress in list order', async () => {
    const { fetcher } = fakeFetcher({
      '/login': fx('login'),
      '/lists/111/extended': {
        data: {
          entities: [
            { order: 0, movieId: 5678, seriesId: null },
            { order: 1, movieId: 9999, seriesId: null },
            { order: 2, movieId: null, seriesId: 4321 }
          ]
        }
      },
      '/movies/5678/extended': fx('member-movie-5678'),
      '/series/4321/extended': fx('member-series-4321')
    });
    const progress: [number, number, string | null][] = [];
    const members = await createTvdbClient(fetcher, key).listMembers('111', (done, total, hit) =>
      progress.push([done, total, hit?.externalId ?? null])
    );
    expect(progress.map((p) => p[0])).toEqual([1, 2, 3]);
    expect(progress.every((p) => p[1] === 3)).toBe(true);
    expect(progress.filter((p) => p[2] === null)).toHaveLength(1);
    expect(members.map((m) => m.externalId)).toEqual(['5678', '4321']);
  });
});

describe('settings', () => {
  it('settings roundtrip', async () => {
    const db = await createTestDb();
    expect(await getSetting(db, 'tvdbApiKey')).toBeNull();
    await setSetting(db, 'tvdbApiKey', 'abc');
    expect(await getSetting(db, 'tvdbApiKey')).toBe('abc');
    await setSetting(db, 'tvdbApiKey', 'def');
    expect(await getSetting(db, 'tvdbApiKey')).toBe('def');
  });
});
