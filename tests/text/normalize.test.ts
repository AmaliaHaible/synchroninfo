import { describe, it, expect } from 'vitest';
import { normName, normTitle, parseYearRange, searchText } from '$lib/text/normalize';

describe('normName', () => {
  it('strips diacritics, lowercases, collapses whitespace', () => {
    expect(normName('  Katrin  Fröhlich ')).toBe('katrin frohlich');
  });
  it('maps ß to ss', () => {
    expect(normName('Groß')).toBe('gross');
  });
});

describe('normTitle', () => {
  it('moves trailing article to the front', () => {
    expect(normTitle('unbesiegbare Iron Man, Der')).toBe('der unbesiegbare iron man');
    expect(normTitle('Invincible Iron Man, The')).toBe('the invincible iron man');
  });
  it('replaces punctuation with spaces', () => {
    expect(normTitle('Iron Man: Rise of Technovore')).toBe('iron man rise of technovore');
  });
  it('only moves an article when the title ends with ", <article>"', () => {
    expect(normTitle('Der Herr der Ringe')).toBe('der herr der ringe');
    expect(normTitle('Tom, Der Hund')).toBe('tom der hund');
  });
  it('collapses whitespace after punctuation replacement', () => {
    expect(normTitle('Spider-Man  &  Friends!')).toBe('spider man friends');
  });
});

describe('parseYearRange', () => {
  it('parses ranges', () => {
    expect(parseYearRange('(2009-2012)')).toEqual({ from: 2009, to: 2012 });
    expect(parseYearRange('(2025-)')).toEqual({ from: 2025, to: null });
    expect(parseYearRange('(1951)')).toEqual({ from: 1951, to: 1951 });
  });
  it('returns nulls for empty or non-matching input', () => {
    expect(parseYearRange('')).toEqual({ from: null, to: null });
    expect(parseYearRange('keine Jahre')).toEqual({ from: null, to: null });
  });
  it('ignores dashes in trailing text', () => {
    expect(parseYearRange('(1999, TV-Film)')).toEqual({ from: 1999, to: 1999 });
  });
  it('accepts an en dash', () => {
    expect(parseYearRange('(2009–2012)')).toEqual({ from: 2009, to: 2012 });
  });
  it('uses only the first group', () => {
    expect(parseYearRange('Foo (2001) (2005-2007)')).toEqual({ from: 2001, to: 2001 });
  });
  it('finds the first year group anywhere in the string', () => {
    expect(parseYearRange('Iron Man (2009-2012) [Serie]')).toEqual({ from: 2009, to: 2012 });
  });
});

describe('searchText', () => {
  it('joins normalised parts, skipping null/undefined', () => {
    expect(searchText('Iron Man', null, 'Tony Stark')).toBe('iron man tony stark');
    expect(searchText(undefined, 'Müller')).toBe('muller');
    expect(searchText('Iron', '   ', 'Man')).toBe('iron man');
  });
});
