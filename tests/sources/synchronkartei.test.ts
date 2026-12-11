import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSynchronkartei, parseSearch, parseWorkPage } from '$lib/sources/synchronkartei';
import { PageStructureError } from '$lib/sources/types';
import type { Fetcher } from '$lib/net/fetcher';

const fx = (name: string) =>
  readFileSync(resolve(process.cwd(), 'tests/fixtures/synchronkartei', name), 'utf8');

const BASE = 'https://www.synchronkartei.de';

describe('parseSearch', () => {
  const cands = parseSearch(fx('search-iron-man.html'));

  it('finds films and series only', () => {
    expect(cands.filter((c) => c.kind === 'film')).toHaveLength(8);
    expect(cands.filter((c) => c.kind === 'serie')).toHaveLength(5);
    expect(cands.every((c) => c.source === 'synchronkartei')).toBe(true);
    expect(cands.find((c) => c.url === `${BASE}/film/43904`)).toBeUndefined();
  });

  it('parses title, year and version label', () => {
    expect(cands).toContainEqual({
      source: 'synchronkartei',
      url: `${BASE}/film/12006`,
      title: 'Iron Man',
      year: 2008,
      kind: 'film',
      versionLabel: null
    });
    expect(cands).toContainEqual(
      expect.objectContaining({
        url: `${BASE}/film/26135`,
        title: 'Roboter der Sterne',
        year: 1974,
        versionLabel: 'Synchro (1977)'
      })
    );
    expect(cands).toContainEqual(
      expect.objectContaining({
        url: `${BASE}/serie/17063`,
        title: 'Iron Man - Die Zukunft beginnt',
        year: 2009
      })
    );
  });

  it('keeps site titles and decodes entities', () => {
    expect(cands.find((c) => c.url === `${BASE}/serie/43450`)?.title).toBe('unbesiegbare Iron Man, Der');
    expect(cands.find((c) => c.url === `${BASE}/film/49981`)?.title).toBe(
      'Iron Man & Hulk: Heroes United'
    );
    expect(cands.find((c) => c.url === `${BASE}/serie/63117`)?.year).toBe(2025);
  });
});

describe('parseWorkPage', () => {
  it('film', () => {
    const p = parseWorkPage(fx('film-12006.html'));
    expect(p.title).toBe('Iron Man');
    expect(p.year).toBe(2008);
    expect(p.versionLabel).toBeNull();
    expect(p.credits[0]).toEqual({
      roleName: 'Tony Stark / Iron Man',
      speakerName: 'Tobias Meister',
      speakerUrl: `${BASE}/person/6_nwyFOBb/sprecher`,
      isMain: null,
      position: 0,
      imageUrl: null
    });
    expect(p.credits[1].roleName).toBe("Virginia 'Pepper' Potts");
    expect(p.credits[1].speakerName).toBe('Katrin Fröhlich');
    expect(p.credits.map((c) => c.position)).toEqual(p.credits.map((_, i) => i));
  });

  it('version label', () => {
    const p = parseWorkPage(fx('film-26135.html'));
    expect(p.title).toBe('Roboter der Sterne');
    expect(p.year).toBe(1974);
    expect(p.versionLabel).toBe('Synchro (1977)');
  });

  it('series', () => {
    const p = parseWorkPage(fx('serie-23541.html'));
    expect(p.title).toBe('Iron Man');
    expect(p.year).toBe(2010);
    expect(p.credits[0].roleName).toBe('Tony Stark / Iron Man');
    expect(p.credits[0].speakerName).toBe('Peter Lontzek');
  });

  const page = (rows: string) => `<html><body><h1>X <small>(2000)</small></h1>
    <table class="table"><thead><tr><th>D</th><th>S</th><th>R</th><th>Ep</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
  const row = (speaker: string, role: string, ep = '') =>
    `<tr><td><a href="/person/d/darsteller">D</a></td><td><a href="/person/${speaker}/sprecher">Sprecher ${speaker}</a></td><td>${role}</td><td>${ep}</td></tr>`;

  it('dedupes repeated series rows', () => {
    const p = parseWorkPage(page(row('a', 'Held', '1') + row('a', 'Held', '2') + row('b', 'Held', '1')));
    expect(p.credits.map((c) => c.speakerName)).toEqual(['Sprecher a', 'Sprecher b']);
    expect(p.credits.map((c) => c.position)).toEqual([0, 1]);
  });

  it('collapses whitespace in role names', () => {
    const p = parseWorkPage(page(row('a', '  Held\n   Mann ')));
    expect(p.credits[0].roleName).toBe('Held Mann');
  });

  it('throws PageStructureError without cast table', () => {
    expect(() => parseWorkPage('<html><h1>X</h1></html>')).toThrow(PageStructureError);
  });

  it('returns no credits for an empty table', () => {
    expect(parseWorkPage(page('')).credits).toEqual([]);
  });

  it('skips rows without speaker link', () => {
    const unknown = '<tr><td>D</td><td>unbekannt</td><td>Statist</td><td></td></tr>';
    const p = parseWorkPage(page(unknown + row('a', 'Held')));
    expect(p.credits).toHaveLength(1);
    expect(p.credits[0].speakerName).toBe('Sprecher a');
  });
});

describe('createSynchronkartei', () => {
  it('searches and fetches via the fetcher', async () => {
    const urls: string[] = [];
    const fetcher: Fetcher = {
      async text(url) {
        urls.push(url);
        return url.includes('/suche') ? fx('search-iron-man.html') : fx('film-12006.html');
      },
      async json() {
        throw new Error('unused');
      }
    };
    const a = createSynchronkartei(fetcher);
    expect(a.id).toBe('synchronkartei');
    expect(a.kinds).toEqual(['film', 'serie']);
    expect(await a.search('Iron Man & Co')).toHaveLength(13);
    expect((await a.fetchWork(`${BASE}/film/12006`)).title).toBe('Iron Man');
    expect(urls[0]).toBe(`${BASE}/suche?q=Iron%20Man%20%26%20Co`);
  });
});
