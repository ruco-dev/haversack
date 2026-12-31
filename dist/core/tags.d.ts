/**
 * Tag standardisation for documents written by agents.
 *
 * Documents are organised by tags, not by folders, so the vocabulary has to stay small. The
 * rules that code can check are applied here; "singular" and "Portuguese" are asked of the
 * agent in the server instructions and tool descriptions.
 */
/** The most tags a document written by an agent may carry. */
export declare const MAX_TAGS = 5;
/** Lower case, no accents, words joined by "-". Folder-like "/" becomes "-" too. */
export declare function normalizeTag(tag: string): string;
/**
 * Normalises the tags and reuses the spelling already in the repository when one matches.
 *
 * @param tags what the agent asked for
 * @param existing tags in use, most used first (so the most common spelling wins)
 * @returns the tags to store, without duplicates or empty values
 */
export declare function standardizeTags(tags: readonly string[], existing: readonly string[]): string[];
