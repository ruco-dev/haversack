import { describe, expect, it } from 'vitest';
import { buildMatchQuery, queryWords } from './match-query.js';

describe('queryWords', () => {
  it('keeps letters and digits from any language, lowercased and without repeats', () => {
    expect(queryWords('Lousã, Serra — Lousã 2027!')).toEqual(['lousã', 'serra', '2027']);
    expect(queryWords('東京 Kyoto')).toEqual(['東京', 'kyoto']);
  });

  it('splits on punctuation and finds nothing in symbols', () => {
    expect(queryWords("plans/2027 don't")).toEqual(['plans', '2027', 'don', 't']);
    expect(queryWords('  "" -- () * ')).toEqual([]);
  });

  it('limits the number of words', () => {
    expect(queryWords('a1 b2 c3 d4 e5 f6 g7 h8 i9 j10 k11 l12 m13 n14')).toHaveLength(12);
  });
});

describe('buildMatchQuery', () => {
  it('quotes every word, with a prefix match on the last one for "all"', () => {
    expect(buildMatchQuery('travel next yea', 'all')).toBe('"travel" AND "next" AND "yea"*');
  });

  it('does not make a one-letter last word a prefix', () => {
    expect(buildMatchQuery('plan b', 'all')).toBe('"plan" AND "b"');
  });

  it('joins with OR and no prefixes for "any"', () => {
    expect(buildMatchQuery('travel next year', 'any')).toBe('"travel" OR "next" OR "year"');
  });

  it('returns null when there is nothing to search', () => {
    expect(buildMatchQuery('', 'all')).toBeNull();
    expect(buildMatchQuery('***', 'any')).toBeNull();
  });

  it.each(['NEAR(a b)', 'a AND OR b', 'title:secret', '"unclosed', "it's", 'a* -b', '^x'])(
    'turns FTS5 syntax such as %j into plain words',
    (text) => {
      const query = buildMatchQuery(text, 'all');
      expect(query).not.toBeNull();
      // Only quoted words, ANDs, and at most one trailing star.
      expect(query).toMatch(/^"[\p{L}\p{N}]+"(?: AND "[\p{L}\p{N}]+")*\*?$/u);
    },
  );
});
