import { HttpError, type Fetcher } from '$lib/net/fetcher';

const BASE = 'https://api4.thetvdb.com/v4';

export interface MetaHit {
  provider: 'tvdb';
  externalId: string;
  kind: 'movie' | 'series';
  title: string;
  originalTitle: string | null;
  year: number | null;
  imageUrl: string | null;
  /** ISO-Datum (YYYY-MM-DD) der Erstveröffentlichung, falls bekannt. */
  releaseDate: string | null;
}

export interface MetaList {
  provider: 'tvdb';
  externalId: string;
  name: string;
  official: boolean;
}

export interface TvdbClient {
  search(query: string, kind: 'movie' | 'series'): Promise<MetaHit[]>;
  lists(externalId: string, kind: 'movie' | 'series'): Promise<MetaList[]>;
  listMembers(listId: string): Promise<MetaHit[]>;
  /** Ein Werk mit deutschem Titel und Erscheinungsdatum; null, wenn es bei TVDB nicht (mehr) existiert. */
  details(kind: 'movie' | 'series', externalId: string): Promise<MetaHit | null>;
}

export class MissingApiKeyError extends Error {
  constructor() {
    super('TVDB-API-Key fehlt');
    this.name = 'MissingApiKeyError';
  }
}

interface SearchItem {
  tvdb_id?: string;
  id?: string;
  name?: string;
  translations?: Record<string, string> | null;
  year?: string | null;
  image_url?: string | null;
  first_air_time?: string | null;
}

interface ExtendedRecord {
  id: number;
  name?: string;
  year?: string | null;
  image?: string | null;
  /** Filme */
  first_release?: { date?: string | null } | null;
  /** Serien */
  firstAired?: string | null;
  translations?: { nameTranslations?: { name?: string; language?: string }[] } | null;
  lists?: { id: number; name: string; isOfficial?: boolean }[] | null;
}

interface ListExtended {
  entities?: { movieId?: number | null; seriesId?: number | null }[] | null;
}

const GERMAN = 'deu';

function parseYear(year: string | null | undefined): number | null {
  const m = year ? /^\d{4}/.exec(year.trim()) : null;
  return m ? Number(m[0]) : null;
}

function parseDate(date: string | null | undefined): string | null {
  const m = date ? /^\d{4}-\d{2}-\d{2}/.exec(date.trim()) : null;
  return m ? m[0] : null;
}

function makeHit(
  kind: 'movie' | 'series',
  externalId: string,
  name: string,
  german: string | undefined,
  year: string | null | undefined,
  image: string | null | undefined,
  releaseDate: string | null | undefined
): MetaHit {
  const title = german?.trim() || name;
  return {
    provider: 'tvdb',
    externalId,
    kind,
    title,
    originalTitle: name !== title ? name : null,
    year: parseYear(year),
    imageUrl: image || null,
    releaseDate: parseDate(releaseDate)
  };
}

export function createTvdbClient(
  fetcher: Fetcher,
  getApiKey: () => Promise<string | null>
): TvdbClient {
  let token: string | null = null;
  // Pro Sitzung: Listenmitglieder kosten eine Anfrage je Mitglied (1 Anfrage/s), daher nur einmal laden.
  const memberCache = new Map<string, MetaHit[]>();

  async function login(): Promise<string> {
    const apikey = (await getApiKey())?.trim();
    if (!apikey) throw new MissingApiKeyError();
    const res = await fetcher.json<{ data: { token: string } }>(`${BASE}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ apikey })
    });
    token = res.data.token;
    return token;
  }

  async function get<T>(path: string): Promise<T> {
    const attempt = async (): Promise<T> => {
      const t = token ?? (await login());
      return fetcher.json<T>(`${BASE}${path}`, {
        headers: { Authorization: `Bearer ${t}`, Accept: 'application/json' }
      });
    };
    try {
      return await attempt();
    } catch (e) {
      if (e instanceof HttpError && e.status === 401) {
        token = null;
        return attempt();
      }
      throw e;
    }
  }

  const segment = (kind: 'movie' | 'series') => (kind === 'movie' ? 'movies' : 'series');

  /** Ein Aufruf liefert Name, Jahr, Bild, Erscheinungsdatum und (mit meta=translations) den deutschen Titel. */
  async function details(kind: 'movie' | 'series', id: string): Promise<MetaHit | null> {
    let rec: ExtendedRecord;
    try {
      rec = (
        await get<{ data: ExtendedRecord }>(
          `/${segment(kind)}/${encodeURIComponent(id)}/extended?meta=translations&short=true`
        )
      ).data;
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return null;
      throw err;
    }
    if (!rec.name) return null;
    const german = rec.translations?.nameTranslations?.find((t) => t.language === GERMAN)?.name;
    const date = kind === 'movie' ? rec.first_release?.date : rec.firstAired;
    return makeHit(kind, id, rec.name, german, rec.year, rec.image, date);
  }

  return {
    details,

    async search(query, kind) {
      const params = new URLSearchParams({ query, type: kind, limit: '20' });
      const res = await get<{ data?: SearchItem[] | null }>(`/search?${params.toString()}`);
      const hits: MetaHit[] = [];
      for (const item of res.data ?? []) {
        const externalId = item.tvdb_id ?? item.id?.replace(/^[a-z]+-/, '');
        if (!externalId || !item.name) continue;
        hits.push(
          makeHit(
            kind,
            externalId,
            item.name,
            item.translations?.[GERMAN],
            item.year,
            item.image_url,
            item.first_air_time
          )
        );
      }
      return hits;
    },

    async lists(externalId, kind) {
      const res = await get<{ data: ExtendedRecord }>(
        `/${segment(kind)}/${encodeURIComponent(externalId)}/extended`
      );
      return (res.data.lists ?? []).map((l) => ({
        provider: 'tvdb' as const,
        externalId: String(l.id),
        name: l.name,
        official: l.isOfficial === true
      }));
    },

    async listMembers(listId) {
      const cached = memberCache.get(listId);
      if (cached) return cached;
      const res = await get<{ data: ListExtended }>(`/lists/${encodeURIComponent(listId)}/extended`);
      const hits: MetaHit[] = [];
      for (const e of res.data.entities ?? []) {
        const kind = e.movieId ? 'movie' : e.seriesId ? 'series' : null;
        if (!kind) continue;
        const id = String(kind === 'movie' ? e.movieId : e.seriesId);
        const hit = await details(kind, id);
        if (hit) hits.push(hit);
      }
      memberCache.set(listId, hits);
      return hits;
    }
  };
}
