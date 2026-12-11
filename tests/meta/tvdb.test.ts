import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTvdbClient, MissingApiKeyError } from '$lib/meta/tvdb';
import { HttpError, type Fetcher, type FetchInit } from '$lib/net/fetcher';
import { getSetting, setSetting } from '$lib/domain/settings';
import { createTestDb } from '../helpers/test-db';

const fx = (name: string) =>
  JSON.parse(readFileSync(join(__dirname, '../fixtures/tvdb', `${name}.json`), 'utf8'));

interface Call {
  url: string;
  init?: FetchInit;
}

function fakeFetcher(routes: Record<string, unknown | (() => unknown)>) {
  const calls: Call[] = [];
  const fetcher: Fetcher = {
    async text() {
      throw new Error('not used');
    },
    async json<T>(url: string, init?: FetchInit): Promise<T> {
      calls.push({ url, init });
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
    await expect(createTvdbClient(fetcher, key).search('Hulk', 'movie')).rejects.toBeInstanceOf(
      HttpError
    );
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
    expect(calls.some((c) => c.url === 'https://api4.thetvdb.com/v4/movies/5678/extended')).toBe(
      true
    );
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

  it('listMembers caches results per list for the session', async () => {
    const { fetcher, calls } = fakeFetcher({
      '/login': fx('login'),
      '/lists/111/extended': fx('list-extended'),
      '/movies/5678/extended': fx('member-movie-5678'),
      '/series/4321/extended': fx('member-series-4321')
    });
    const client = createTvdbClient(fetcher, key);
    const first = await client.listMembers('111');
    const before = calls.length;
    expect(await client.listMembers('111')).toEqual(first);
    expect(calls.length).toBe(before);
  });

  it('listMembers does not cache failures', async () => {
    let fail = true;
    const { fetcher } = fakeFetcher({
      '/login': fx('login'),
      '/lists/111/extended': () => (fail ? new HttpError(500, 'x') : fx('list-extended')),
      '/movies/5678/extended': fx('member-movie-5678'),
      '/series/4321/extended': fx('member-series-4321')
    });
    const client = createTvdbClient(fetcher, key);
    await expect(client.listMembers('111')).rejects.toMatchObject({ status: 500 });
    fail = false;
    expect(await client.listMembers('111')).toHaveLength(2);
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
