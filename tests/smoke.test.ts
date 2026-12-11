import { describe, expect, it } from 'vitest';

describe('smoke', () => {
  it('parst HTML via DOMParser (jsdom)', () => {
    expect(
      new DOMParser().parseFromString('<p>x</p>', 'text/html').querySelector('p')?.textContent
    ).toBe('x');
  });
});
