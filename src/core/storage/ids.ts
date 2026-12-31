/**
 * Document and Skill identifiers (spec §4.2).
 *
 * An ID is a type prefix plus a ULID: `note_01M7G2DHM0V40J8YM54W3BFHD6`.
 *
 * Why ULIDs: they sort by creation time and two devices never produce the same one, which a
 * daily counter (`note_20261201_001`) would in the hybrid deployment. The prefix lets a reader
 * (human or agent) tell what an ID refers to without looking it up.
 */
import { decodeTime, monotonicFactory } from 'ulid';

/** Document types a knowledge document can have (spec §4.1). Skills are not documents. */
export const DOCUMENT_TYPES = [
  'note',
  'fact',
  'instruction',
  'decision',
  'project',
  'reference',
  'task',
] as const;

/** One of the document types above. */
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

/**
 * Every prefix an ID may carry: the document types, `skill` for Skills and `conversation` for
 * saved conversations (which live in their own store, not in the repository).
 */
export const ID_PREFIXES = [...DOCUMENT_TYPES, 'skill', 'conversation'] as const;

/** One of the allowed ID prefixes. */
export type IdPrefix = (typeof ID_PREFIXES)[number];

/**
 * Shape of a valid ID: lowercase prefix, underscore, then a 26-character ULID.
 * - Crockford base32: digits and capital letters, without I, L, O and U.
 * - The first ULID character is 0–7 because the 48-bit timestamp must not overflow.
 * Capital letters only: the same ULID is never allowed in two spellings.
 */
export const ID_PATTERN = /^([a-z]+)_([0-7][0-9A-HJKMNP-TV-Z]{25})$/;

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
export function createIdGenerator(clock: () => number = Date.now): IdGenerator {
  const nextUlid = monotonicFactory();
  return (prefix) => `${prefix}_${nextUlid(clock())}`;
}

/**
 * Creates a new ID using the real clock.
 *
 * @param prefix What the ID refers to (a document type, or `skill`).
 * @example generateId('note') // 'note_01M7G2DHM0V40J8YM54W3BFHD6'
 */
export const generateId: IdGenerator = createIdGenerator();

/**
 * Splits an ID into prefix and ULID.
 *
 * @returns The parts, or `null` when the text is not a well-formed ID with a known prefix.
 */
export function parseId(id: string): ParsedId | null {
  const match = ID_PATTERN.exec(id);
  const prefix = match?.[1];
  const ulid = match?.[2];
  if (prefix === undefined || ulid === undefined || !isIdPrefix(prefix)) {
    return null;
  }
  return { prefix, ulid };
}

/**
 * True when `id` is well formed, optionally with a specific prefix.
 *
 * @param expectedPrefix When given, the ID must also carry this prefix.
 */
export function isValidId(id: string, expectedPrefix?: IdPrefix): boolean {
  const parsed = parseId(id);
  return parsed !== null && (expectedPrefix === undefined || parsed.prefix === expectedPrefix);
}

/**
 * When the ID was created. Useful to order documents without reading their frontmatter.
 *
 * @throws If `id` is not a valid ID. Check with {@link isValidId} first for untrusted input.
 */
export function idCreatedAt(id: string): Date {
  const parsed = parseId(id);
  if (parsed === null) {
    throw new Error(`Not a valid Haversack ID: ${id}`);
  }
  return new Date(decodeTime(parsed.ulid));
}

/** Narrows a string to {@link IdPrefix}. */
function isIdPrefix(value: string): value is IdPrefix {
  return (ID_PREFIXES as readonly string[]).includes(value);
}

/** Narrows a string to {@link DocumentType}. */
export function isDocumentType(value: string): value is DocumentType {
  return (DOCUMENT_TYPES as readonly string[]).includes(value);
}
