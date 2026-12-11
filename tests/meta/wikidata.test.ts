import { describe, expect, it } from 'vitest';
import { createWikidata } from '$lib/meta/wikidata';
import type { FetchInit, Fetcher } from '$lib/net/fetcher';

function fake(response: unknown) {
  const calls: { url: string; init?: FetchInit }[] = [];
  const fetcher: Fetcher = {
    async text() {
      throw new Error('unexpected text');
    },
    async json<T>(url: string, init?: FetchInit) {
      calls.push({ url, init });
      return response as T;
    }
  };
  return { calls, wikidata: createWikidata(fetcher) };
}

const HIT = { head: { vars: ['as'] }, results: { bindings: [{ as: { type: 'literal', value: '12883' } }] } };
const EMPTY = { head: { vars: ['as'] }, results: { bindings: [] } };

describe('createWikidata', () => {
  it('queries P4835 for series with the id and the SPARQL Accept header', async () => {
    const { calls, wikidata } = fake(HIT);
    await wikidata.anisearchIdFor('series', '355774');
    expect(calls).toHaveLength(1);
    expect(calls[0].url.startsWith('https://query.wikidata.org/sparql?query=')).toBe(true);
    const query = decodeURIComponent(calls[0].url.split('query=')[1]);
    expect(query).toContain('wdt:P4835 "355774"');
    expect(query).toContain('wdt:P12477 ?as');
    expect(query).not.toContain('P12196');
    expect(calls[0].init?.headers?.Accept).toBe('application/sparql-results+json');
  });

  it('queries P12196 for movies', async () => {
    const { calls, wikidata } = fake(HIT);
    await wikidata.anisearchIdFor('movie', '12345');
    const query = decodeURIComponent(calls[0].url.split('query=')[1]);
    expect(query).toContain('wdt:P12196 "12345"');
    expect(query).not.toContain('P4835');
  });

  it('returns the first binding', async () => {
    const { wikidata } = fake(HIT);
    expect(await wikidata.anisearchIdFor('series', '355774')).toBe('12883');
  });

  it('returns null on empty bindings', async () => {
    const { wikidata } = fake(EMPTY);
    expect(await wikidata.anisearchIdFor('series', '355774')).toBeNull();
  });

  it('rejects non-numeric ids without fetching', async () => {
    const { calls, wikidata } = fake(HIT);
    await expect(wikidata.anisearchIdFor('series', '1" . ?x ?y ?z')).rejects.toThrow();
    await expect(wikidata.anisearchIdFor('movie', '')).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});
