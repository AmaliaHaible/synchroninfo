import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findAnisearchCandidates } from '$lib/domain/anisearch-match';
import type { Wikidata } from '$lib/meta/wikidata';
import { parseRelations, type AnisearchAdapter, type AnisearchRelation } from '$lib/sources/anisearch';

const rel17452 = parseRelations(
  readFileSync(resolve(process.cwd(), 'tests/fixtures/anisearch/relations-17452.html'), 'utf8')
);

function fakeWikidata(id: string | null): Wikidata {
  return {
    async anisearchIdFor() {
      return id;
    }
  };
}

function fakeAnisearch(opts: { relatedFails?: boolean } = {}) {
  const relatedCalls: string[] = [];
  const relations: Record<string, AnisearchRelation[]> = {
    '17452': rel17452,
    // Zurück zum Vorgänger: darf nicht doppelt erscheinen.
    '18488': [{ anisearchId: '17452', title: 'Oshi no Ko', year: 2023, kind: 'serie', relation: 'Prequel' }]
  };
  const adapter = {
    id: 'anisearch',
    kinds: ['film', 'serie'],
    async search() {
      return [];
    },
    async fetchWork() {
      throw new Error('unused');
    },
    async fetchWorkInfo(url: string) {
      const id = /anime\/(\d+)/.exec(url)![1];
      return { title: 'Oshi no Ko', year: 2023, versionLabel: null, credits: [], kind: 'serie', anisearchId: id };
    },
    async related(id: string) {
      relatedCalls.push(id);
      if (opts.relatedFails) throw new Error('aniSearch down');
      return relations[id] ?? [];
    }
  } as unknown as AnisearchAdapter;
  return { adapter, relatedCalls };
}

const WORK = { kind: 'serie' as const, tvdbKind: 'series' as const, tvdbId: '355774' };
const url = (id: string) => `https://www.anisearch.de/anime/${id}`;

describe('findAnisearchCandidates', () => {
  it('no wikidata hit → empty, no error', async () => {
    const { adapter, relatedCalls } = fakeAnisearch();
    const r = await findAnisearchCandidates(fakeWikidata(null), adapter, WORK);
    expect(r).toEqual({ source: 'anisearch', candidates: [], autoPicked: [], error: null });
    expect(relatedCalls).toEqual([]);
  });

  it('hit 17452 → hit plus sequel chain, hit autopicked', async () => {
    const { adapter } = fakeAnisearch();
    const r = await findAnisearchCandidates(fakeWikidata('17452'), adapter, WORK);
    expect(r.error).toBeNull();
    expect(r.candidates.map((c) => c.url)).toEqual([url('17452'), url('18488')]);
    expect(r.autoPicked.map((c) => c.url)).toEqual([url('17452')]);
    expect(r.candidates[0]).toEqual({
      source: 'anisearch',
      url: url('17452'),
      title: 'Oshi no Ko',
      year: 2023,
      kind: 'serie',
      versionLabel: null
    });
    expect(r.candidates[1]).toMatchObject({ title: 'Oshi no Ko: Mein Star - Season 2', year: 2024, kind: 'serie' });
  });

  it('skips chain entries of another kind', async () => {
    const { adapter } = fakeAnisearch();
    const r = await findAnisearchCandidates(fakeWikidata('17452'), adapter, {
      ...WORK,
      kind: 'film',
      tvdbKind: 'movie'
    });
    expect(r.candidates.map((c) => c.url)).toEqual([url('17452')]);
  });

  it('does not autopick a hit of another kind', async () => {
    const { adapter } = fakeAnisearch();
    const r = await findAnisearchCandidates(fakeWikidata('17452'), adapter, {
      ...WORK,
      kind: 'film',
      tvdbKind: 'movie'
    });
    expect(r.candidates.map((c) => c.url)[0]).toBe(url('17452'));
    expect(r.autoPicked).toEqual([]);
  });

  it('stops after 6 entries', async () => {
    const { adapter, relatedCalls } = fakeAnisearch();
    (adapter as { related: AnisearchAdapter['related'] }).related = async (id) => {
      relatedCalls.push(id);
      const next = String(Number(id) + 1);
      return [{ anisearchId: next, title: `Teil ${next}`, year: 2000, kind: 'serie', relation: 'Sequel' }];
    };
    const r = await findAnisearchCandidates(fakeWikidata('100'), adapter, WORK);
    expect(r.candidates.map((c) => c.url)).toEqual(['100', '101', '102', '103', '104', '105'].map(url));
    expect(relatedCalls).toEqual(['100', '101', '102', '103', '104']);
  });

  it('related failing → error set, hit kept', async () => {
    const { adapter } = fakeAnisearch({ relatedFails: true });
    const r = await findAnisearchCandidates(fakeWikidata('17452'), adapter, WORK);
    expect(r.error).toBe('aniSearch down');
    expect(r.candidates.map((c) => c.url)).toEqual([url('17452')]);
    expect(r.autoPicked.map((c) => c.url)).toEqual([url('17452')]);
  });

  it('work info failing → hit offered unchecked with error', async () => {
    const { adapter, relatedCalls } = fakeAnisearch();
    (adapter as { fetchWorkInfo: AnisearchAdapter['fetchWorkInfo'] }).fetchWorkInfo = async () => {
      throw new Error('aniSearch down');
    };
    const r = await findAnisearchCandidates(fakeWikidata('17452'), adapter, WORK);
    expect(r).toEqual({
      source: 'anisearch',
      candidates: [
        {
          source: 'anisearch',
          url: url('17452'),
          title: 'aniSearch #17452',
          year: null,
          kind: 'serie',
          versionLabel: null
        }
      ],
      autoPicked: [],
      error: 'aniSearch down'
    });
    expect(relatedCalls).toEqual([]);
  });

  it('wikidata failing → error set, nothing found', async () => {
    const { adapter } = fakeAnisearch();
    const wd: Wikidata = {
      async anisearchIdFor() {
        throw new Error('wikidata down');
      }
    };
    const r = await findAnisearchCandidates(wd, adapter, WORK);
    expect(r).toEqual({ source: 'anisearch', candidates: [], autoPicked: [], error: 'wikidata down' });
  });
});
