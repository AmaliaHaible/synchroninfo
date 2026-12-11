import { describe, it, expect } from 'vitest';
import { parseSourceUrl, parseSynchronkarteiUrl } from '$lib/sources/urls';

describe('parseSynchronkarteiUrl', () => {
  it('accepts valid synchronkartei film and serie URLs and strips trailing slash', () => {
    expect(parseSynchronkarteiUrl('https://www.synchronkartei.de/film/12345')).toEqual({
      ok: true,
      source: 'synchronkartei',
      url: 'https://www.synchronkartei.de/film/12345',
      kind: 'film'
    });
    expect(parseSynchronkarteiUrl('  https://www.synchronkartei.de/serie/42/  ')).toEqual({
      ok: true,
      source: 'synchronkartei',
      url: 'https://www.synchronkartei.de/serie/42',
      kind: 'serie'
    });
  });

  it('rejects non-synchronkartei or malformed URLs', () => {
    for (const bad of [
      '',
      'http://www.synchronkartei.de/film/123',
      'https://synchronkartei.de/film/123',
      'https://www.synchronkartei.de/film/abc',
      'https://www.synchronkartei.de/sprecher/123',
      'https://www.synchronkartei.de/film/123/extra',
      'https://www.anisearch.de/anime/123'
    ]) {
      expect(parseSynchronkarteiUrl(bad).ok).toBe(false);
    }
  });
});

describe('parseSourceUrl', () => {
  it('keeps synchronkartei behaviour', () => {
    expect(parseSourceUrl('https://www.synchronkartei.de/film/12345')).toEqual({
      ok: true,
      source: 'synchronkartei',
      url: 'https://www.synchronkartei.de/film/12345',
      kind: 'film'
    });
  });

  it('normalizes aniSearch anime URLs with unknown kind', () => {
    const expected = { ok: true, source: 'anisearch', url: 'https://www.anisearch.de/anime/12883', kind: null };
    for (const input of [
      'https://www.anisearch.de/anime/12883,professor-layton-und-die-ewige-diva/seiyuu',
      'https://anisearch.de/anime/12883',
      'https://www.anisearch.de/anime/12883,slug?foo=bar',
      '  https://www.anisearch.de/anime/12883/  '
    ]) {
      expect(parseSourceUrl(input)).toEqual(expected);
    }
  });

  it('normalizes Spielestimmen game URLs', () => {
    const expected = { ok: true, source: 'spielestimmen', url: 'https://spielestimmen.de/spiele/xel/', kind: 'spiel' };
    for (const input of [
      'https://spielestimmen.de/spiele/xel',
      'https://spielestimmen.de/spiele/xel/',
      'https://www.spielestimmen.de/spiele/xel/'
    ]) {
      expect(parseSourceUrl(input)).toEqual(expected);
    }
  });

  it('rejects garbage and lists the accepted forms', () => {
    for (const bad of [
      '',
      'nonsense',
      'http://www.anisearch.de/anime/123',
      'https://www.anisearch.de/manga/123',
      'https://www.anisearch.de/anime/abc',
      'https://spielestimmen.de/spiele/',
      'https://spielestimmen.de/sprecher/xel'
    ]) {
      const r = parseSourceUrl(bad);
      expect(r.ok).toBe(false);
    }
    const r = parseSourceUrl('nonsense');
    if (!r.ok) {
      expect(r.error).toContain('synchronkartei.de');
      expect(r.error).toContain('anisearch.de');
      expect(r.error).toContain('spielestimmen.de');
    }
  });
});
