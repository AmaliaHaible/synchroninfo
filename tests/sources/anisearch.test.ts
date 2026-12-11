import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  createAnisearch,
  formatAnisearchName,
  parseAnisearchKindText,
  parseRelations,
  parseSeiyuuPage
} from '$lib/sources/anisearch';
import { PageStructureError } from '$lib/sources/types';
import type { Fetcher } from '$lib/net/fetcher';

const fx = (name: string) =>
  readFileSync(resolve(process.cwd(), 'tests/fixtures/anisearch', name), 'utf8');

describe('formatAnisearchName', () => {
  it.each([
    ['Corinna DORENKAMP', 'Corinna Dorenkamp'],
    ['Philip SÜSS', 'Philip Süss'],
    ['Jan-David RÖNFELDT', 'Jan-David Rönfeldt'],
    ['Kyousuke IKEDA', 'Kyousuke Ikeda'],
    ['Conan O’BRIEN', 'Conan O’Brien'],
    ["Conan O'BRIEN", "Conan O'Brien"],
    ['Kristina VON WELTZIEN', 'Kristina von Weltzien'],
    ['Hans VON DER LIPPE', 'Hans von der Lippe'],
    ['Martial LE MINOUX', 'Martial le Minoux'],
    ['Ludovica DE CARO', 'Ludovica de Caro'],
    ['VAN HELSING', 'Van Helsing'],
    ['Mario HASSERT', 'Mario Hassert']
  ])('%s -> %s', (input, expected) => {
    expect(formatAnisearchName(input)).toBe(expected);
  });

  it('leaves mixed-case words and single capitals untouched', () => {
    expect(formatAnisearchName('Christopher Robin Miller')).toBe('Christopher Robin Miller');
    expect(formatAnisearchName('Anna K')).toBe('Anna K');
    expect(formatAnisearchName('Mc Donald')).toBe('Mc Donald');
  });
});

describe('parseAnisearchKindText', () => {
  it('maps Film to film and everything else to serie', () => {
    expect(parseAnisearchKindText('Film, 1 (2009)')).toBe('film');
    expect(parseAnisearchKindText('Film')).toBe('film');
    expect(parseAnisearchKindText('TV-Serie, 13 (2024)')).toBe('serie');
    expect(parseAnisearchKindText('OVA, 2 (2010)')).toBe('serie');
    expect(parseAnisearchKindText('')).toBe('serie');
  });
});

describe('parseSeiyuuPage (series 12883)', () => {
  const p = parseSeiyuuPage(fx('seiyuu-12883.html'));

  it('reads title, year, kind and id', () => {
    expect(p.title).toBe('Detektei Layton: Katrielles rätselhafte Fälle');
    expect(p.year).toBe(2018);
    expect(p.kind).toBe('serie');
    expect(p.anisearchId).toBe('12883');
    expect(p.versionLabel).toBeNull();
  });

  it('marks Hauptcharakter as main and Nebencharakter as not main', () => {
    expect(p.credits.find((c) => c.roleName === 'Katrielle Layton')?.isMain).toBe(true);
    expect(p.credits.find((c) => c.roleName === 'Ernest Drowrig')?.isMain).toBe(true);
    expect(p.credits.find((c) => c.roleName === 'Sherl O.C. Kholmes')?.isMain).toBe(true);
    expect(p.credits.find((c) => c.roleName === 'Simon Wright')?.isMain).toBe(false);
  });

  it('uses the German role name, which can differ from the original', () => {
    const c = p.credits.find((x) => x.speakerName === 'Alexander Merbeth');
    expect(c).toMatchObject({
      roleName: 'Ernest Drowrig',
      speakerUrl: 'https://www.anisearch.de/person/55933',
      isMain: true
    });
    expect(p.credits[0]).toMatchObject({
      roleName: 'Katrielle Layton',
      speakerName: 'Corinna Dorenkamp',
      speakerUrl: 'https://www.anisearch.de/person/5330',
      isMain: true,
      position: 0
    });
  });

  it('has no episode annotations in any role and numbers positions in order', () => {
    expect(p.credits.every((c) => !/\(Ep/u.test(c.roleName))).toBe(true);
    expect(p.credits.map((c) => c.position)).toEqual(p.credits.map((_, i) => i));
    expect(p.credits.some((c) => c.roleName === 'Simon Wright')).toBe(true);
  });

  it('builds plain person URLs without slug and formats all names', () => {
    expect(p.credits.every((c) => /^https:\/\/www\.anisearch\.de\/person\/\d+$/u.test(c.speakerUrl!))).toBe(true);
    expect(p.credits.every((c) => c.speakerName !== '' && !/\p{Lu}{2,}/u.test(c.speakerName))).toBe(true);
  });

  it('has some image urls set and some null', () => {
    expect(p.credits.some((c) => c.imageUrl?.startsWith('https://cdn.anisearch.de/'))).toBe(true);
    expect(p.credits.some((c) => c.imageUrl === null)).toBe(true);
  });

  it('only counts German rows and lists each role/speaker pair once', () => {
    const doc = new DOMParser().parseFromString(fx('seiyuu-12883.html'), 'text/html');
    const n = doc.querySelectorAll('table.fseiyuu tbody tr:has(.seiyuuItem.seiyuu_de)').length;
    expect(n).toBeGreaterThan(0);
    expect(p.credits.length).toBeLessThanOrEqual(n);
    const keys = p.credits.map((c) => `${c.roleName}|${c.speakerName}`.toLowerCase());
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('parseSeiyuuPage (film 5316, six languages)', () => {
  const p = parseSeiyuuPage(fx('seiyuu-5316.html'));

  it('reads kind film, year and id', () => {
    expect(p.title).toBe('Professor Layton und die ewige Diva');
    expect(p.year).toBe(2009);
    expect(p.kind).toBe('film');
    expect(p.anisearchId).toBe('5316');
  });

  it('contains only German speakers', () => {
    const doc = new DOMParser().parseFromString(fx('seiyuu-5316.html'), 'text/html');
    const de = doc.querySelectorAll('.seiyuuItem.seiyuu_de');
    expect(p.credits).toHaveLength(de.length);
    expect(p.credits).toHaveLength(18);
    const names = p.credits.map((c) => c.speakerName);
    expect(names).toContain('Sophia Längert');
    expect(names).toContain('Mario Hassert');
    for (const foreign of ['Maki', 'Horikita', 'Darling', 'Ambrós', 'Zidi', 'Massironi', 'Varela']) {
      expect(names.join(' ')).not.toContain(foreign);
    }
    const luke = p.credits.find((c) => c.speakerName === 'Sophia Längert');
    expect(luke).toMatchObject({ roleName: 'Luke Triton', isMain: true });
  });
});

describe('parseSeiyuuPage (structure)', () => {
  const page = (body: string, head = '') =>
    `<html><head>${head}</head><body>${body}</body></html>`;
  const canon = '<link rel="canonical" href="https://www.anisearch.de/anime/77,foo/seiyuu">';

  it('treats a page with title and sections but no German rows as zero credits', () => {
    const html = page(
      '<h1 id="htitle">Foo <span class="release_year">(2020)</span></h1>' +
        '<section id="seiyuu1"><table class="fseiyuu"><tbody><tr><th></th><td>' +
        '<div class="seiyuuItem seiyuu_ja">X<br><a href="person/1,x">X Y</a></div></td></tr></tbody></table></section>',
      canon
    );
    const p = parseSeiyuuPage(html);
    expect(p.credits).toEqual([]);
    expect(p.title).toBe('Foo');
    expect(p.year).toBe(2020);
    expect(p.anisearchId).toBe('77');
  });

  it('treats a seiyuu page (canonical) with h1 but no sections as zero credits', () => {
    const p = parseSeiyuuPage(page('<h1 id="htitle">Foo</h1>', canon));
    expect(p.credits).toEqual([]);
    expect(p.year).toBeNull();
  });

  it('throws when h1 exists but there is no section and no seiyuu canonical link', () => {
    expect(() => parseSeiyuuPage(page('<h1 id="htitle">Foo</h1>'))).toThrow(PageStructureError);
    expect(() =>
      parseSeiyuuPage(
        page('<h1 id="htitle">Foo</h1>', '<link rel="canonical" href="https://www.anisearch.de/anime/77,foo">')
      )
    ).toThrow(PageStructureError);
  });

  it('throws without h1 and sections', () => {
    expect(() => parseSeiyuuPage(page('<p>Cloudflare</p>', canon))).toThrow(PageStructureError);
    expect(() => parseSeiyuuPage('')).toThrow(PageStructureError);
  });

  it('throws when canonical id is missing', () => {
    expect(() => parseSeiyuuPage(page('<h1 id="htitle">Foo</h1><section id="seiyuu1"></section>'))).toThrow(
      PageStructureError
    );
  });

  it('throws when sections exist but the layout has changed (no table or no rows)', () => {
    const h = '<h1 id="htitle">Foo</h1>';
    expect(() => parseSeiyuuPage(page(h + '<section id="seiyuu1"><p>Etwas anderes</p></section>', canon))).toThrow(
      PageStructureError
    );
    expect(() =>
      parseSeiyuuPage(
        page(h + '<section id="seiyuu1"><table class="neu"><tbody><tr><td>x</td></tr></tbody></table></section>', canon)
      )
    ).toThrow(PageStructureError);
    expect(() =>
      parseSeiyuuPage(
        page(
          h +
            '<section id="seiyuu1"><table class="fseiyuu"><tbody><tr><td><div class="item">x</div></td></tr></tbody></table></section>',
          canon
        )
      )
    ).toThrow(PageStructureError);
  });

  it('merges duplicate role/speaker pairs (episode rows) into one credit', () => {
    const row = (role: string, speaker: string, id: number, th = '<th></th>') =>
      `<tr>${th}<td><div class="seiyuuItem seiyuu_de">${role}<br><a href="person/${id},x-y">${speaker}</a></div></td></tr>`;
    const table = (rows: string) => `<table class="fseiyuu"><tbody>${rows}</tbody></table>`;
    const img = '<th><a class="thumb" href="character/1,l"><img src="https://cdn.anisearch.de/l.webp"></a></th>';
    const html = page(
      '<h1 id="htitle">Foo</h1>' +
        `<section id="seiyuu1">${table(row('Linda <span class="f10g">(Ep 1)</span>', 'Vivien FABER', 5))}</section>` +
        `<section id="seiyuu2">${table(
          row('Rolle', 'A B', 6) +
            row('linda <span class="f10g">(Ep 2)</span>', 'Vivien FABER', 5, img) +
            row('Linda <span class="f10g">(Ep 3)</span>', 'Anderer SPRECHER', 7)
        )}</section>`,
      canon
    );
    const p = parseSeiyuuPage(html);
    expect(p.credits.map((c) => [c.roleName, c.speakerName, c.position])).toEqual([
      ['Linda', 'Vivien Faber', 0],
      ['Rolle', 'A B', 1],
      ['Linda', 'Anderer Sprecher', 2]
    ]);
    expect(p.credits[0]).toMatchObject({ isMain: true, imageUrl: 'https://cdn.anisearch.de/l.webp' });
  });

  it('skips rows whose German role is empty', () => {
    const html = page(
      '<h1 id="htitle">Foo</h1><section id="seiyuu1"><table class="fseiyuu"><tbody>' +
        '<tr><th></th><td><div class="seiyuuItem seiyuu_de"><span class="f10g">(Ep 1)</span><br><a href="person/1,a-b">A B</a></div></td></tr>' +
        '<tr><th></th><td><div class="seiyuuItem seiyuu_de">Rolle<br><a href="person/2,c-d">C D</a></div></td></tr>' +
        '</tbody></table></section>',
      canon
    );
    const p = parseSeiyuuPage(html);
    expect(p.credits.map((c) => c.roleName)).toEqual(['Rolle']);
    expect(p.credits[0].position).toBe(0);
  });

  it('creates one credit per speaker link in a row', () => {
    const html = page(
      '<h1 id="htitle">Foo</h1><section id="seiyuu2"><table class="fseiyuu"><tbody>' +
        '<tr><th><a class="thumb" href="character/1,x"><img src="https://cdn.anisearch.de/i.webp"></a></th><td>' +
        '<div class="seiyuuItem seiyuu_de">Rolle<br><a href="person/2,c-d">C D</a><a href="person/3,e-f">E F</a></div></td></tr>' +
        '</tbody></table></section>',
      canon
    );
    const p = parseSeiyuuPage(html);
    expect(p.credits).toHaveLength(2);
    expect(p.credits.map((c) => c.speakerName)).toEqual(['C D', 'E F']);
    expect(p.credits.every((c) => c.isMain === false && c.imageUrl === 'https://cdn.anisearch.de/i.webp')).toBe(
      true
    );
  });
});

describe('parseRelations', () => {
  it('finds the Sequel of Oshi no Ko', () => {
    const rel = parseRelations(fx('relations-17452.html'));
    expect(rel).toContainEqual({
      anisearchId: '18488',
      title: 'Oshi no Ko: Mein Star - Season 2',
      year: 2024,
      kind: 'serie',
      relation: 'Sequel'
    });
  });

  it('reads films and handles relations pages in general', () => {
    const rel = parseRelations(fx('relations-12883.html'));
    expect(rel.length).toBeGreaterThan(0);
    expect(rel).toContainEqual(
      expect.objectContaining({ anisearchId: '5316', kind: 'film', year: 2009 })
    );
  });

  it('returns year null when the date has no year', () => {
    const rel = parseRelations(
      '<section id="relations_anime"><ul><li><div class="header">Sequel</div>' +
        '<a href="anime/9,x" class="anime-item"><span class="date">TV-Serie, ? (?)</span><span class="title">X</span></a></li></ul></section>'
    );
    expect(rel).toEqual([{ anisearchId: '9', title: 'X', year: null, kind: 'serie', relation: 'Sequel' }]);
  });

  it('returns an empty list without a relations section', () => {
    expect(parseRelations('<html><body></body></html>')).toEqual([]);
  });
});

describe('createAnisearch', () => {
  const mk = (text: (url: string) => string) => {
    const calls: string[] = [];
    const fetcher: Fetcher = {
      text: vi.fn(async (url: string) => {
        calls.push(url);
        return text(url);
      }),
      json: vi.fn(async () => {
        throw new Error('unexpected json');
      })
    };
    return { fetcher, calls, adapter: createAnisearch(fetcher) };
  };

  it('declares id and kinds', () => {
    const { adapter } = mk(() => '');
    expect(adapter.id).toBe('anisearch');
    expect(adapter.kinds).toEqual(['film', 'serie']);
  });

  it('search never makes a request', async () => {
    const { adapter, fetcher, calls } = mk(() => '');
    await expect(adapter.search('Layton')).resolves.toEqual([]);
    expect(calls).toEqual([]);
    expect(fetcher.text).not.toHaveBeenCalled();
    expect(fetcher.json).not.toHaveBeenCalled();
  });

  it('fetchWork requests <url>/seiyuu and returns the work page', async () => {
    const { adapter, calls } = mk(() => fx('seiyuu-12883.html'));
    const page = await adapter.fetchWork('https://www.anisearch.de/anime/12883');
    expect(calls).toEqual(['https://www.anisearch.de/anime/12883/seiyuu']);
    expect(page.title).toBe('Detektei Layton: Katrielles rätselhafte Fälle');
    expect(page.credits.length).toBeGreaterThan(0);
  });

  it('fetchWorkInfo also returns kind and id', async () => {
    const { adapter, calls } = mk(() => fx('seiyuu-5316.html'));
    const info = await adapter.fetchWorkInfo('https://www.anisearch.de/anime/5316');
    expect(calls).toEqual(['https://www.anisearch.de/anime/5316/seiyuu']);
    expect(info).toMatchObject({ kind: 'film', anisearchId: '5316' });
  });

  it('rejects non-numeric ids and foreign urls before fetching', async () => {
    const { adapter, calls } = mk(() => '');
    await expect(adapter.related('abc')).rejects.toThrow();
    await expect(adapter.related('12/../x')).rejects.toThrow();
    await expect(adapter.fetchWork('https://www.anisearch.de/anime/abc')).rejects.toThrow();
    await expect(adapter.fetchWorkInfo('https://evil.example/anime/12')).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it('related fetches /relations', async () => {
    const { adapter, calls } = mk(() => fx('relations-17452.html'));
    const rel = await adapter.related('17452');
    expect(calls).toEqual(['https://www.anisearch.de/anime/17452/relations']);
    expect(rel.some((r) => r.anisearchId === '18488')).toBe(true);
  });
});
