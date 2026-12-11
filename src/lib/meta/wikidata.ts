import type { Fetcher } from '$lib/net/fetcher';

const ENDPOINT = 'https://query.wikidata.org/sparql';

/** Wikidata-Eigenschaften der TVDB-IDs (Serie bzw. Film) und der aniSearch-Anime-ID. */
const TVDB_PROPERTY = { series: 'P4835', movie: 'P12196' } as const;
const ANISEARCH_PROPERTY = 'P12477';

interface SparqlResponse {
  results?: { bindings?: { as?: { value?: string } }[] };
}

export interface Wikidata {
  /** aniSearch-Anime-ID zum TVDB-Werk laut Wikidata; null, wenn Wikidata keine kennt. */
  anisearchIdFor(tvdbKind: 'movie' | 'series', tvdbId: string): Promise<string | null>;
}

export function createWikidata(fetcher: Fetcher): Wikidata {
  return {
    async anisearchIdFor(tvdbKind, tvdbId) {
      // Die ID landet im SPARQL-Text, daher strikt prüfen.
      if (!/^\d+$/u.test(tvdbId)) throw new Error(`Wikidata: ungültige TVDB-ID: ${tvdbId}`);
      const query = `SELECT ?as WHERE { ?item wdt:${TVDB_PROPERTY[tvdbKind]} "${tvdbId}" . ?item wdt:${ANISEARCH_PROPERTY} ?as } LIMIT 1`;
      const res = await fetcher.json<SparqlResponse>(`${ENDPOINT}?query=${encodeURIComponent(query)}`, {
        headers: { Accept: 'application/sparql-results+json' }
      });
      const value = res.results?.bindings?.[0]?.as?.value?.trim() ?? '';
      return /^\d+$/u.test(value) ? value : null;
    }
  };
}
