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
import { Document, isMap, isScalar, isSeq, parseDocument, type Pair } from 'yaml';
import { err, ok, type ParseError, type Result } from './result.js';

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

/** A value that fits on one line of YAML. */
type SimpleValue = string | number | boolean | null;

/** A line that is exactly `---` (spaces or tabs allowed after it), at the start of the file. */
const OPENING_FENCE = /^---[ \t]*(\r?\n)/;
/** The first later line that is exactly `---`. `----` or `--- text` do not count. */
const CLOSING_FENCE = /^---[ \t]*(?:\r?\n|$)/m;

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

/**
 * Splits a file into its opening fence, YAML text, closing fence and body, without parsing YAML.
 *
 * @returns The parts, or `null` when the file has no complete frontmatter block.
 */
export function splitFrontmatter(text: string): FrontmatterParts | null {
  const open = OPENING_FENCE.exec(text);
  const lineBreak = open?.[1];
  if (open === null || lineBreak === undefined) {
    return null;
  }
  const afterOpening = text.slice(open[0].length);
  const close = CLOSING_FENCE.exec(afterOpening);
  if (close === null) {
    return null;
  }
  return {
    opening: open[0],
    yaml: afterOpening.slice(0, close.index),
    closing: close[0],
    body: afterOpening.slice(close.index + close[0].length),
    eol: lineBreak === '\r\n' ? '\r\n' : '\n',
  };
}

/**
 * Reads a file's text as frontmatter plus body.
 *
 * Never throws for bad input: a file without frontmatter, with broken YAML, with duplicate keys
 * or with frontmatter that is not a `key: value` mapping returns an error with its line number.
 */
export function parseMarkdownFile(text: string): Result<MarkdownFile, ParseError> {
  const parts = splitFrontmatter(text);
  if (parts === null) {
    return err({
      code: 'no_frontmatter',
      message: 'The file must start with a "---" line, then YAML fields, then another "---" line.',
    });
  }

  // `uniqueKeys` (the default) makes a repeated key an error instead of silently keeping one.
  const doc = parseDocument(parts.yaml, { uniqueKeys: true });

  const problem = doc.errors[0];
  if (problem !== undefined) {
    // yaml reports lines relative to the YAML text; +1 skips the opening fence line.
    const yamlLine = problem.linePos?.[0].line;
    return err({
      code: 'invalid_yaml',
      message: firstLine(problem.message),
      ...(yamlLine === undefined ? {} : { line: yamlLine + 1 }),
    });
  }
  if (doc.contents !== null && !isMap(doc.contents)) {
    return err({
      code: 'invalid_yaml',
      message: 'The frontmatter must be fields written as "key: value" lines.',
      line: 2,
    });
  }

  return ok({ ...parts, doc });
}

/** Writes a file back to text. An unchanged file produces exactly the text it was read from. */
export function serializeMarkdownFile(file: MarkdownFile): string {
  return file.opening + file.yaml + file.closing + file.body;
}

/**
 * The frontmatter as a plain object, for validation and reading.
 * Dates stay as text (`2026-11-15T17:00:00Z` is a string, not a Date) because Haversack uses
 * the YAML 1.2 core schema; that is what lets timestamps round-trip unchanged.
 */
export function frontmatterToObject(file: MarkdownFile): Record<string, unknown> {
  const value: unknown = file.doc.toJS();
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

// ---------------------------------------------------------------------------------------------
// Changing
// ---------------------------------------------------------------------------------------------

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
export function setFields(
  file: MarkdownFile,
  fields: Readonly<Record<string, unknown>>,
): MarkdownFile {
  let current = file;
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) {
      throw new TypeError(`Cannot set "${key}" to undefined; use removeFields to delete it.`);
    }
    const yaml =
      replaceInPlace(current, key, value) ??
      appendField(current, key, value) ??
      rerenderWithField(current, key, value);
    current = withYaml(current, yaml);
  }
  return current;
}

/** Removes frontmatter fields (missing ones are ignored) and returns the new file. */
export function removeFields(file: MarkdownFile, keys: readonly string[]): MarkdownFile {
  let current = file;
  for (const key of keys) {
    if (findPair(current.doc, key) === undefined) {
      continue;
    }
    const yaml = removeInPlace(current, key) ?? rerenderWithoutField(current, key);
    current = withYaml(current, yaml);
  }
  return current;
}

/** Replaces the body and returns the new file. The frontmatter is not touched. */
export function setBody(file: MarkdownFile, body: string): MarkdownFile {
  // A closing fence at the very end of a file has no line break; add one before any new text.
  const needsBreak = body !== '' && !/\r?\n$/.test(file.closing);
  return { ...file, body, closing: needsBreak ? file.closing + file.eol : file.closing };
}

/**
 * Builds a brand-new file from fields and a body.
 * A blank line separates the frontmatter from the body, as in the fixture repository.
 *
 * @param eol Line ending for the new file. Defaults to `\n`.
 */
export function createMarkdownFile(
  fields: Readonly<Record<string, unknown>>,
  body: string,
  eol: LineEnding = '\n',
): MarkdownFile {
  const yaml = renderDocument(new Document(fields), eol);
  const separated = body === '' || /^\r?\n/.test(body) ? body : `${eol}${body}`;
  return withYaml(
    { opening: `---${eol}`, yaml, closing: `---${eol}`, body: separated, eol, doc: new Document() },
    yaml,
  );
}

// ---------------------------------------------------------------------------------------------
// In-place edits: change only the characters that belong to the field
// ---------------------------------------------------------------------------------------------

/**
 * Replaces an existing field's value by editing only that value's characters.
 *
 * @returns The new YAML text, or `null` when this field cannot be edited in place (the caller
 *   then uses another strategy). Handles single-line scalars, and inline arrays of scalars.
 */
function replaceInPlace(file: MarkdownFile, key: string, value: unknown): string | null {
  const node = findPair(file.doc, key)?.value;
  if (!isScalar(node) && !isSeq(node)) {
    return null;
  }
  // Anchors and tags (`&a`, `!!str`) sit next to the value; leave those to the full re-render.
  if (node.range == null || node.anchor !== undefined || node.tag !== undefined) {
    return null;
  }
  const [start, end] = node.range;
  const old = file.yaml.slice(start, end);
  // An empty value (`title:`) has no characters to replace; a multi-line one cannot be spliced.
  if (old === '' || old.includes('\n')) {
    return null;
  }

  let replacement: string | null = null;
  if (isScalar(node) && isSimpleValue(value)) {
    replacement = renderInline(value);
  } else if (isSeq(node) && node.flow === true && isSimpleList(value)) {
    replacement = renderInlineList(value);
  }
  if (replacement === null) {
    return null;
  }
  return file.yaml.slice(0, start) + replacement + file.yaml.slice(end);
}

/**
 * Adds a new field after the last line of the frontmatter.
 *
 * @returns The new YAML text, or `null` when the field already exists or the frontmatter is not
 *   written as plain `key: value` lines (e.g. `{ a: 1 }` on one line).
 */
function appendField(file: MarkdownFile, key: string, value: unknown): string | null {
  const root = file.doc.contents;
  const appendable = root === null || (isMap(root) && root.flow !== true);
  if (!appendable || findPair(file.doc, key) !== undefined) {
    return null;
  }
  const base = file.yaml === '' || file.yaml.endsWith('\n') ? file.yaml : file.yaml + file.eol;
  return base + renderDocument(new Document({ [key]: value }), file.eol);
}

/**
 * Removes a field's lines, leaving every other line as it was.
 *
 * @returns The new YAML text, or `null` when the field is not on lines of its own.
 */
function removeInPlace(file: MarkdownFile, key: string): string | null {
  const root = file.doc.contents;
  const pair = findPair(file.doc, key);
  if (!isMap(root) || root.flow === true || pair === undefined || !isScalar(pair.key)) {
    return null;
  }
  const keyRange = pair.key.range;
  if (keyRange == null) {
    return null;
  }
  const text = file.yaml;
  const lineStart = text.lastIndexOf('\n', keyRange[0] - 1) + 1;
  if (text.slice(lineStart, keyRange[0]).trim() !== '') {
    return null; // something else shares the key's line
  }

  const valueRange =
    isScalar(pair.value) || isSeq(pair.value) || isMap(pair.value) ? pair.value.range : null;
  let end = Math.max(keyRange[1], valueRange?.[1] ?? 0);
  // The yaml library may count a final line break as part of a block value; step back over it.
  while (end > keyRange[1] && /[\r\n]/.test(text[end - 1] ?? '')) {
    end -= 1;
  }
  const lineBreak = text.indexOf('\n', end);
  const lineEnd = lineBreak === -1 ? text.length : lineBreak + 1;
  return text.slice(0, lineStart) + text.slice(lineEnd);
}

// ---------------------------------------------------------------------------------------------
// Fallback: re-render the whole frontmatter (content kept, style may change)
// ---------------------------------------------------------------------------------------------

/** Sets a field by editing the parsed document and re-rendering all of the YAML. */
function rerenderWithField(file: MarkdownFile, key: string, value: unknown): string {
  const doc = file.doc.clone();
  doc.set(key, keepInlineStyle(doc, key, value));
  return renderDocument(doc, file.eol);
}

/** Removes a field by editing the parsed document and re-rendering all of the YAML. */
function rerenderWithoutField(file: MarkdownFile, key: string): string {
  const doc = file.doc.clone();
  doc.delete(key);
  return renderDocument(doc, file.eol);
}

/**
 * Prepares a value for `doc.set`. When the field currently holds an inline array and the new
 * value is also an array, the new one is written inline too.
 */
function keepInlineStyle(doc: Document, key: string, value: unknown): unknown {
  const current = doc.get(key, true);
  if (!isSeq(current) || current.flow !== true || !Array.isArray(value)) {
    return value;
  }
  const node = doc.createNode(value);
  if (isSeq(node)) {
    node.flow = true;
  }
  return node;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** Returns a copy of `file` with new YAML text, re-parsed so `doc` matches `yaml`. */
function withYaml(file: MarkdownFile, yaml: string): MarkdownFile {
  const doc = parseDocument(yaml, { uniqueKeys: true });
  const problem = doc.errors[0];
  if (problem !== undefined) {
    // Our own edit produced invalid YAML: a bug here, never a user mistake.
    throw new Error(
      `Internal error: edited frontmatter is not valid YAML: ${firstLine(problem.message)}`,
    );
  }
  return { ...file, yaml, doc };
}

/** Finds a top-level field by name. */
function findPair(doc: Document, key: string): Pair | undefined {
  const root = doc.contents;
  if (!isMap(root)) {
    return undefined;
  }
  return root.items.find((pair) => isScalar(pair.key) && pair.key.value === key);
}

/**
 * Renders a whole YAML document as text with the given line ending.
 * Long lines are never wrapped (`lineWidth: 0`), so a long tag list stays on one line.
 */
function renderDocument(doc: Document, eol: LineEnding): string {
  if (isMap(doc.contents) && doc.contents.items.length === 0) {
    return '';
  }
  const text = doc.toString({ lineWidth: 0 });
  return eol === '\n' ? text : text.replace(/\n/g, eol);
}

/**
 * Renders one value on a single line, quoted if the text needs it
 * (`a: b`, `123` as text, `null` as text, a leading `-`, and so on).
 *
 * @returns `null` when the value cannot be written on one line (e.g. text with line breaks).
 */
function renderInline(value: SimpleValue): string | null {
  const text = new Document(value).toString({ lineWidth: 0 }).replace(/\n$/, '');
  return text.includes('\n') ? null : text;
}

/** Renders an array of simple values as `[a, b, c]`, or `null` if it needs more than one line. */
function renderInlineList(values: readonly SimpleValue[]): string | null {
  const doc = new Document(values);
  if (isSeq(doc.contents)) {
    doc.contents.flow = true;
  }
  const text = doc.toString({ lineWidth: 0, flowCollectionPadding: false }).replace(/\n$/, '');
  return text.includes('\n') ? null : text;
}

/** True for text, numbers, booleans and null. */
function isSimpleValue(value: unknown): value is SimpleValue {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

/** True for an array whose items are all simple values. */
function isSimpleList(value: unknown): value is readonly SimpleValue[] {
  return Array.isArray(value) && value.every(isSimpleValue);
}

/** First line of a multi-line message (the yaml library appends a code excerpt after it). */
function firstLine(message: string): string {
  return message.split('\n')[0] ?? message;
}
