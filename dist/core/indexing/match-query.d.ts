/**
 * Turns what a person (or an agent) typed into a safe SQLite FTS5 query.
 *
 * FTS5 has its own query language (`AND`, `NEAR`, `-`, `*`, `"`, `:`). Passing user text to it
 * as-is makes ordinary input such as `plans/2027` or `don't` a syntax error. So the text is
 * reduced to its words, and each word is quoted, which makes it a plain search term.
 */
/** How the words combine. */
export type MatchMode = 
/** Every word must appear. The last word also matches as a prefix ("trav" finds "travel"). */
'all'
/** Any word may appear; documents with more of them rank higher. */
 | 'any';
/** The searchable words of a text: letters and digits from any language. */
export declare function queryWords(text: string): string[];
/**
 * Builds the FTS5 `MATCH` expression for a text.
 *
 * @returns The expression, or `null` when the text has no searchable words.
 */
export declare function buildMatchQuery(text: string, mode: MatchMode): string | null;
