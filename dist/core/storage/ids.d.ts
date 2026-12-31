/** Document types a knowledge document can have (spec §4.1). Skills are not documents. */
export declare const DOCUMENT_TYPES: readonly ["note", "fact", "instruction", "decision", "project", "reference", "task"];
/** One of the document types above. */
export type DocumentType = (typeof DOCUMENT_TYPES)[number];
/**
 * Every prefix an ID may carry: the document types, `skill` for Skills and `conversation` for
 * saved conversations (which live in their own store, not in the repository).
 */
export declare const ID_PREFIXES: readonly ["note", "fact", "instruction", "decision", "project", "reference", "task", "skill", "conversation"];
/** One of the allowed ID prefixes. */
export type IdPrefix = (typeof ID_PREFIXES)[number];
/**
 * Shape of a valid ID: lowercase prefix, underscore, then a 26-character ULID.
 * - Crockford base32: digits and capital letters, without I, L, O and U.
 * - The first ULID character is 0–7 because the 48-bit timestamp must not overflow.
 * Capital letters only: the same ULID is never allowed in two spellings.
 */
export declare const ID_PATTERN: RegExp;
/** An ID split into its two parts. */
export interface ParsedId {
    readonly prefix: IdPrefix;
    readonly ulid: string;
}
/** Creates IDs; see {@link createIdGenerator}. */
export type IdGenerator = (prefix: IdPrefix) => string;
/**
 * Builds an ID generator with its own ordering state.
 *
 * The generator is *monotonic*: IDs made in the same millisecond still sort in creation order,
 * and its clock never goes backwards (if the clock does, the last time is reused). That is
 * what keeps IDs unique and sorted, but it also means one generator cannot create an ID
 * "in the past" after it created one "now". Tests therefore build their own generator with a
 * fixed clock instead of sharing the application's.
 *
 * @param clock Returns the current time in milliseconds since the epoch.
 */
export declare function createIdGenerator(clock?: () => number): IdGenerator;
/**
 * Creates a new ID using the real clock.
 *
 * @param prefix What the ID refers to (a document type, or `skill`).
 * @example generateId('note') // 'note_01M7G2DHM0V40J8YM54W3BFHD6'
 */
export declare const generateId: IdGenerator;
/**
 * Splits an ID into prefix and ULID.
 *
 * @returns The parts, or `null` when the text is not a well-formed ID with a known prefix.
 */
export declare function parseId(id: string): ParsedId | null;
/**
 * True when `id` is well formed, optionally with a specific prefix.
 *
 * @param expectedPrefix When given, the ID must also carry this prefix.
 */
export declare function isValidId(id: string, expectedPrefix?: IdPrefix): boolean;
/**
 * When the ID was created. Useful to order documents without reading their frontmatter.
 *
 * @throws If `id` is not a valid ID. Check with {@link isValidId} first for untrusted input.
 */
export declare function idCreatedAt(id: string): Date;
/** Narrows a string to {@link DocumentType}. */
export declare function isDocumentType(value: string): value is DocumentType;
