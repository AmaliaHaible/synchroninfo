import { describe, it, expect } from 'vitest';
import { parseSynchronkarteiUrl } from '$lib/sources/urls';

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
