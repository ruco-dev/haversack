/**
 * Reading and writing Markdown files with YAML frontmatter (spec §4.2, §10.1).
 *
 * The rule that shapes everything here: **Haversack never rewrites what it was not asked to change.**
 * People edit these files by hand in Obsidian or VS Code, and every byte Haversack changes shows up
 * in Git history. Every write changes the `updated` field, so this matters on every single write.
 *
 * - A file that is read and written back unchanged comes out byte for byte identical.
 * - Changing a field edits only that field's text in the YAML. Other fields, their order, their
 *   comments and their style (`[a, b]` versus a list) stay exactly as they were.
 * - Rare edits that cannot be made in place (removing or restyling a multi-line value) fall
 *   back to re-rendering the whole frontmatter. Content is still preserved; only style may change.
 * - The body (everything after the frontmatter) is never touched by frontmatter edits.
 * - Windows line endings (CRLF) are kept.
 *
 * This module knows about YAML and Markdown only. What the fields *mean* (and whether they are
 * valid) is decided by `schema.ts`.
 *
 * Invariant: `file.doc` is always exactly what you get by parsing `file.yaml`.
 */
import { Document } from 'yaml';
import { type ParseError, type Result } from './result.js';
/** Line ending used by a file. */
export type LineEnding = '\n' | '\r\n';
/**
 * A Markdown file split into frontmatter and body.
 * Immutable: the functions below return a new file instead of changing this one.
 */
export interface MarkdownFile {
    /** The opening fence line, exactly as on disk (e.g. `---\n`). */
    readonly opening: string;
    /** The frontmatter text exactly as on disk, between the fences. Empty when there are no fields. */
    readonly yaml: string;
    /** The closing fence line, exactly as on disk (e.g. `---\n`, or `---` at the very end of a file). */
    readonly closing: string;
    /** Everything after the closing fence, exactly as on disk. */
    readonly body: string;
    /** The file's line ending, used for any new frontmatter text. */
    readonly eol: LineEnding;
    /** The parsed frontmatter (always the parse of `yaml`); gives positions for in-place edits. */
    readonly doc: Document;
}
/** The raw pieces of a file, before the YAML is parsed. */
interface FrontmatterParts {
    readonly opening: string;
    readonly yaml: string;
    readonly closing: string;
    readonly body: string;
    readonly eol: LineEnding;
}
/**
 * Splits a file into its opening fence, YAML text, closing fence and body, without parsing YAML.
 *
 * @returns The parts, or `null` when the file has no complete frontmatter block.
 */
export declare function splitFrontmatter(text: string): FrontmatterParts | null;
/**
 * Reads a file's text as frontmatter plus body.
 *
 * Never throws for bad input: a file without frontmatter, with broken YAML, with duplicate keys
 * or with frontmatter that is not a `key: value` mapping returns an error with its line number.
 */
export declare function parseMarkdownFile(text: string): Result<MarkdownFile, ParseError>;
/** Writes a file back to text. An unchanged file produces exactly the text it was read from. */
export declare function serializeMarkdownFile(file: MarkdownFile): string;
/**
 * The frontmatter as a plain object, for validation and reading.
 * Dates stay as text (`2026-11-15T17:00:00Z` is a string, not a Date) because Haversack uses
 * the YAML 1.2 core schema; that is what lets timestamps round-trip unchanged.
 */
export declare function frontmatterToObject(file: MarkdownFile): Record<string, unknown>;
/**
 * Sets frontmatter fields and returns the new file; the original is not changed.
 *
 * - An existing field is changed in place: same position, same comment on its line.
 * - A new field is added at the end.
 * - An array written inline (`tags: [a, b]`) stays inline when replaced by another array.
 * - Fields not mentioned are not touched.
 *
 * @throws TypeError If a value is `undefined`; use {@link removeFields} to delete a field.
 */
export declare function setFields(file: MarkdownFile, fields: Readonly<Record<string, unknown>>): MarkdownFile;
/** Removes frontmatter fields (missing ones are ignored) and returns the new file. */
export declare function removeFields(file: MarkdownFile, keys: readonly string[]): MarkdownFile;
/** Replaces the body and returns the new file. The frontmatter is not touched. */
export declare function setBody(file: MarkdownFile, body: string): MarkdownFile;
/**
 * Builds a brand-new file from fields and a body.
 * A blank line separates the frontmatter from the body, as in the fixture repository.
 *
 * @param eol Line ending for the new file. Defaults to `\n`.
 */
export declare function createMarkdownFile(fields: Readonly<Record<string, unknown>>, body: string, eol?: LineEnding): MarkdownFile;
export {};
