import { errorMessage } from '$lib/errors';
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
  /** Film- und Serientreffer gemischt (abwechselnd); ein ausgefallener Teil landet in `errors`. */
  searchBoth(query: string): Promise<{ hits: MetaHit[]; errors: string[] }>;
  /**
   * Mitglieder einer Liste in Listenreihenfolge. `onProgress` meldet jedes erledigte Mitglied
   * (auch übersprungene, dann mit `hit` null) in Abschlussreihenfolge. Meldet `signal.cancelled()` true,
   * werden keine weiteren Abfragen gestartet und der Aufruf endet mit `CancelledError`.
   */
  listMembers(
    listId: string,
    onProgress?: (done: number, total: number, hit: MetaHit | null) => void,
    signal?: CancelSignal
  ): Promise<MetaHit[]>;
  /** Ein Werk mit deutschem Titel und Erscheinungsdatum; null, wenn es bei TVDB nicht (mehr) existiert. */
  details(kind: 'movie' | 'series', externalId: string): Promise<MetaHit | null>;
}

/** Abbruch von außen: `cancelled()` wird vor jeder neuen Abfrage geprüft. */
export interface CancelSignal {
  cancelled(): boolean;
}

export class CancelledError extends Error {
  constructor() {
    super('Abgebrochen');
    this.name = 'CancelledError';
  }
}

/** Anzahl paralleler Abfragen pro Liste (entspricht dem Limit des TVDB-Fetchers). */
const MEMBER_WORKERS = 5;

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

export function createTvdbClient(fetcher: Fetcher, getApiKey: () => Promise<string | null>): TvdbClient {
  let token: string | null = null;
  // Gleichzeitige Aufrufe ohne Token teilen sich eine einzige Anmeldung.
  let loginInFlight: Promise<string> | null = null;

  function login(): Promise<string> {
    loginInFlight ??= doLogin().finally(() => {
      loginInFlight = null;
    });
    return loginInFlight;
  }

  async function doLogin(): Promise<string> {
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
  async function search(query: string, kind: 'movie' | 'series'): Promise<MetaHit[]> {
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
  }

  async function searchBoth(query: string): Promise<{ hits: MetaHit[]; errors: string[] }> {
    const [movies, series] = await Promise.allSettled([search(query, 'movie'), search(query, 'series')]);
    const errors: string[] = [];
    const parts: MetaHit[][] = [];
    for (const r of [movies, series]) {
      if (r.status === 'fulfilled') {
        parts.push(r.value);
      } else if (r.reason instanceof MissingApiKeyError) {
        throw r.reason;
      } else {
        parts.push([]);
        errors.push(errorMessage(r.reason));
      }
    }
    const hits: MetaHit[] = [];
    const [m, s] = parts;
    for (let i = 0; i < Math.max(m.length, s.length); i++) {
      if (i < m.length) hits.push(m[i]);
      if (i < s.length) hits.push(s[i]);
    }
    return { hits, errors };
  }

  return {
    details,
    search,
    searchBoth,

    async lists(externalId, kind) {
      const res = await get<{ data: ExtendedRecord }>(`/${segment(kind)}/${encodeURIComponent(externalId)}/extended`);
      return (res.data.lists ?? []).map((l) => ({
        provider: 'tvdb' as const,
        externalId: String(l.id),
        name: l.name,
        official: l.isOfficial === true
      }));
    },

    async listMembers(listId, onProgress, signal) {
      if (signal?.cancelled()) throw new CancelledError();
      const res = await get<{ data: ListExtended }>(`/lists/${encodeURIComponent(listId)}/extended`);
      const entities = res.data.entities ?? [];
      const results: (MetaHit | null)[] = new Array(entities.length).fill(null);
      let next = 0;
      let done = 0;
      let failure: { error: unknown } | null = null;
      // Feste Arbeiterzahl statt aller Abfragen auf einmal: Abbruch oder Fehler stoppt den Nachschub,
      // sodass keine verworfenen Abfragen die gemeinsame Warteschlange blockieren.
      async function worker(): Promise<void> {
        while (!failure && !signal?.cancelled() && next < entities.length) {
          const index = next++;
          const e = entities[index];
          const kind = e.movieId ? 'movie' : e.seriesId ? 'series' : null;
          try {
            const hit = kind ? await details(kind, String(kind === 'movie' ? e.movieId : e.seriesId)) : null;
            results[index] = hit;
            if (!signal?.cancelled()) onProgress?.(++done, entities.length, hit);
          } catch (err) {
            failure ??= { error: err };
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(MEMBER_WORKERS, entities.length) }, worker));
      if (failure) throw (failure as { error: unknown }).error;
      if (signal?.cancelled()) throw new CancelledError();
      return results.filter((h): h is MetaHit => h !== null);
    }
  };
}
