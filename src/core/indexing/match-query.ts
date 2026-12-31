/**
 * Turns what a person (or an agent) typed into a safe SQLite FTS5 query.
 *
 * FTS5 has its own query language (`AND`, `NEAR`, `-`, `*`, `"`, `:`). Passing user text to it
 * as-is makes ordinary input such as `plans/2027` or `don't` a syntax error. So the text is
 * reduced to its words, and each word is quoted, which makes it a plain search term.
 */

/** Most words used in one query; extra words add noise, not precision. */
const MAX_TERMS = 12;

/** How the words combine. */
export type MatchMode =
  /** Every word must appear. The last word also matches as a prefix ("trav" finds "travel"). */
  | 'all'
  /** Any word may appear; documents with more of them rank higher. */
  | 'any';

/** The searchable words of a text: letters and digits from any language. */
export function queryWords(text: string): string[] {
  const words = text.normalize('NFC').match(/[\p{L}\p{N}]+/gu) ?? [];
  // The same word twice adds nothing. Keep the first occurrence, in order.
  return [...new Set(words.map((word) => word.toLowerCase()))].slice(0, MAX_TERMS);
}

/**
 * Builds the FTS5 `MATCH` expression for a text.
 *
 * @returns The expression, or `null` when the text has no searchable words.
 */
export function buildMatchQuery(text: string, mode: MatchMode): string | null {
  const words = queryWords(text);
  if (words.length === 0) {
    return null;
  }
  // A quoted word cannot contain a quote: queryWords keeps only letters and digits.
  const terms = words.map((word, index) => {
    const quoted = `"${word}"`;
    const isLast = index === words.length - 1;
    return mode === 'all' && isLast && word.length >= 2 ? `${quoted}*` : quoted;
  });
  return terms.join(mode === 'all' ? ' AND ' : ' OR ');
}
