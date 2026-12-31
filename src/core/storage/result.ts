/**
 * A small success-or-error type.
 *
 * Reading a file that a human edited can fail in ordinary ways (broken YAML, a missing field).
 * Those are expected outcomes, not crashes, so parsing functions return a {@link Result} and
 * the caller decides what to do (for example: index the file as `status: invalid`, spec §10.3).
 */

/** Either a value (`ok: true`) or an error (`ok: false`). */
export type Result<T, E> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

/** Wraps a value as a successful {@link Result}. */
export function ok<T>(value: T): { readonly ok: true; readonly value: T } {
  return { ok: true, value };
}

/** Wraps an error as a failed {@link Result}. */
export function err<E>(error: E): { readonly ok: false; readonly error: E } {
  return { ok: false, error };
}

/** Why a file could not be read as a Haversack document or Skill. */
export type ParseErrorCode =
  /** The file does not start with a `---` frontmatter block. */
  | 'no_frontmatter'
  /** The frontmatter is not valid YAML, or is not a `key: value` mapping. */
  | 'invalid_yaml'
  /** The YAML is fine but does not match the Haversack schema (missing or wrong fields). */
  | 'invalid_schema';

/** One problem found while checking a schema. */
export interface ParseIssue {
  /** Where, as a dotted path in the frontmatter, e.g. `relations.0.id`. Empty = whole frontmatter. */
  readonly path: string;
  /** What is wrong, in plain words. */
  readonly message: string;
}

/** A typed, user-presentable reason a file could not be read. */
export interface ParseError {
  readonly code: ParseErrorCode;
  /** One-line summary, safe to show to a person or an agent. */
  readonly message: string;
  /** Line in the file (1-based) where the problem starts, when known. */
  readonly line?: number;
  /** Individual schema problems, for `invalid_schema`. */
  readonly issues?: readonly ParseIssue[];
}
