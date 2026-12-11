import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSpielestimmen, parseGamePage, parseSearchJson } from '$lib/sources/spielestimmen';
import { PageStructureError } from '$lib/sources/types';
import type { Fetcher } from '$lib/net/fetcher';

const fx = (name: string) =>
  readFileSync(resolve(process.cwd(), 'tests/fixtures/spielestimmen', name), 'utf8');

describe('parseSearchJson', () => {
  const cands = parseSearchJson(JSON.parse(fx('search-layton.json')));

  it('maps all hits to spiel candidates', () => {
    expect(cands).toHaveLength(8);
    expect(cands[0]).toEqual({
      source: 'spielestimmen',
      url: 'https://spielestimmen.de/spiele/professor-layton-und-die-neue-welt-des-dampfes/',
      title: 'Professor Layton und die Neue Welt des Dampfes',
      year: null,
      kind: 'spiel',
      versionLabel: null
    });
    expect(cands.every((c) => c.kind === 'spiel' && c.source === 'spielestimmen')).toBe(true);
  });

  it('decodes HTML entities in titles', () => {
    expect(cands.map((c) => c.title)).toContain(
      'Layton’s Mystery Journey: Katrielle und die Verschwörung der Millionäre'
    );
  });

  it('extracts a trailing (YYYY) as year', () => {
    const [c] = parseSearchJson([
      { link: 'https://spielestimmen.de/spiele/x/', title: { rendered: 'Foo &amp; Bar (2015)' } }
    ]);
    expect(c).toMatchObject({ title: 'Foo & Bar', year: 2015 });
  });

  it('throws on a non-array response (WP error object)', () => {
    expect(() => parseSearchJson({ code: 'rest_no_route' })).toThrow(PageStructureError);
  });
});

describe('parseGamePage (Maske der Wunder)', () => {
  const p = parseGamePage(fx('game-maske-der-wunder.html'));

  it('reads title, original title, year and release date', () => {
    expect(p.title).toBe('Professor Layton und die Maske der Wunder');
    expect(p.originalTitle).toBe('レイトン教授と奇跡の仮面, Reiton-kyōju to Kiseki no Kamen');
    expect(p.year).toBe(2012);
    expect(p.releaseDate).toBe('2012-10-26');
    expect(p.versionLabel).toBeNull();
  });

  it('reads main and supporting roles with speaker links', () => {
    expect(p.credits[0]).toEqual({
      roleName: 'Emmeline „Emmy“ Altava',
      speakerName: 'Anja Welzel',
      speakerUrl: 'https://spielestimmen.de/personen/anja-welzel/',
      isMain: true,
      position: 0,
      imageUrl: null
    });
    expect(p.credits).toContainEqual(
      expect.objectContaining({
        roleName: 'Professor Hershel Layton',
        speakerName: 'Mario Hassert',
        speakerUrl: 'https://spielestimmen.de/personen/mario-hassert/',
        isMain: true
      })
    );
    expect(p.credits.filter((c) => c.isMain === true)).toHaveLength(5);
    expect(p.credits.filter((c) => c.isMain === false)).toHaveLength(16);
    expect(p.credits).toContainEqual(
      expect.objectContaining({ roleName: 'Alphonse Dalston', speakerName: 'Bernd Vollbrecht', isMain: false })
    );
  });

  it('has strictly increasing positions', () => {
    p.credits.forEach((c, i) => expect(c.position).toBe(i));
  });
});

describe('parseGamePage (Neue Welt des Dampfes)', () => {
  const p = parseGamePage(fx('game-neue-welt-des-dampfes.html'));

  it('reads metadata', () => {
    expect(p.title).toBe('Professor Layton und die Neue Welt des Dampfes');
    expect(p.originalTitle).toBe('Professor Layton and the New World of Steam');
    expect(p.year).toBe(2026);
    expect(p.releaseDate).toBe('2026-12-09');
  });

  it('appends Weitere Rollen as non-main credits after the tables', () => {
    const weitere = p.credits.filter((c) => c.roleName === 'Weitere Rollen');
    expect(weitere.map((c) => c.speakerName)).toEqual(['Mi Thao Nguyen', 'Philine Peters-Arnolds']);
    expect(weitere[0]).toMatchObject({
      speakerUrl: 'https://spielestimmen.de/personen/mi-thao-nguyen/',
      isMain: false
    });
    expect(weitere[0].position).toBe(p.credits.length - 2);
    expect(weitere[1].position).toBe(p.credits.length - 1);
  });
});

describe('parseGamePage edge cases', () => {
  const page = (inner: string, extra = '') =>
    `<html><body>${extra}<h1 class="elementor-heading-title">Spiel</h1>
     <div class="elementor-widget-shortcode"><div class="elementor-shortcode">${inner}</div></div></body></html>`;

  it('handles rows without link and skips empty speakers', () => {
    const p = parseGamePage(
      page(
        `<h2>Hauptrollen</h2><table><tbody>
         <tr><td>A</td><td>Ohne Link</td></tr>
         <tr><td>B</td><td></td></tr>
         <tr><td>C</td><td><a href="/personen/x/">X Y</a></td></tr></tbody></table>`
      )
    );
    expect(p.credits).toEqual([
      { roleName: 'A', speakerName: 'Ohne Link', speakerUrl: null, isMain: true, position: 0, imageUrl: null },
      {
        roleName: 'C',
        speakerName: 'X Y',
        speakerUrl: 'https://spielestimmen.de/personen/x/',
        isMain: true,
        position: 1,
        imageUrl: null
      }
    ]);
  });

  it('year-only release gives null releaseDate and null originalTitle', () => {
    const p = parseGamePage(
      page(
        '<h2>Hauptrollen</h2><table><tbody><tr><td>A</td><td>B</td></tr></tbody></table>',
        '<div class="elementor-widget-text-editor"><b>Erstveröffentlichung:</b><br>2009</div>'
      )
    );
    expect(p.year).toBe(2009);
    expect(p.releaseDate).toBeNull();
    expect(p.originalTitle).toBeNull();
  });

  it('throws when no role heading is recognised (renamed heading)', () => {
    expect(() =>
      parseGamePage(page('<h2>Sprecher</h2><table><tbody><tr><td>A</td><td>B</td></tr></tbody></table>'))
    ).toThrow(PageStructureError);
  });

  it('throws when a role heading has no table', () => {
    expect(() => parseGamePage(page('<h2>Hauptrollen</h2><div><p>x</p></div>'))).toThrow(PageStructureError);
  });

  it('accepts a heading with an empty table as zero credits', () => {
    const p = parseGamePage(page('<h2>Hauptrollen</h2><table><thead><tr><th>Rolle</th></tr></thead><tbody></tbody></table>'));
    expect(p.credits).toEqual([]);
  });

  it('rejects impossible dates but keeps the year', () => {
    const p = parseGamePage(
      page(
        '<h2>Hauptrollen</h2><table><tbody></tbody></table>',
        '<div class="elementor-widget-text-editor"><b>Erstveröffentlichung:</b><br>31. Februar 2012</div>'
      )
    );
    expect(p.year).toBe(2012);
    expect(p.releaseDate).toBeNull();
  });

  it('throws PageStructureError without cast container or title', () => {
    expect(() => parseGamePage('<html><body><h1 class="elementor-heading-title">X</h1></body></html>')).toThrow(
      PageStructureError
    );
    expect(() => parseGamePage('<html><body><p>nope</p></body></html>')).toThrow(PageStructureError);
  });
});

describe('createSpielestimmen', () => {
  it('searches via WP REST and fetches game pages', async () => {
    const calls: string[] = [];
    const fetcher: Fetcher = {
      async text(url) {
        calls.push(url);
        return fx('game-maske-der-wunder.html');
      },
      async json<T>(url: string) {
        calls.push(url);
        return JSON.parse(fx('search-layton.json')) as T;
      }
    };
    const a = createSpielestimmen(fetcher);
    expect(a.id).toBe('spielestimmen');
    expect(a.kinds).toEqual(['spiel']);
    expect(await a.search('Layton & Co')).toHaveLength(8);
    expect(calls[0]).toBe(
      'https://spielestimmen.de/wp-json/wp/v2/spiele?search=Layton%20%26%20Co&per_page=20&_fields=id,title,link,slug'
    );
    const w = await a.fetchWork('https://spielestimmen.de/spiele/professor-layton-und-die-maske-der-wunder/');
    expect(w.title).toBe('Professor Layton und die Maske der Wunder');
  });
});
