/**
 * Personas: named styles the user can call ("Haversack, chama a <nome>").
 *
 * Each one is a Markdown file, `personas/<name>.md`, written by the user. Agents only read
 * them: no MCP tool writes outside `knowledge/`. A persona changes how an agent talks, never
 * what it may see or do.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PRODUCT_NAME, PRODUCT_SPELLINGS } from './names.js';
import type { PersonaSettings } from './settings.js';
import { normalizeTag } from './tags.js';

/** A persona as read from disk. */
export interface Persona {
  readonly name: string;
  readonly path: string;
  readonly text: string;
}

/** The names of the personas in the repository, sorted. A missing folder means none. */
export async function listPersonas(root: string): Promise<string[]> {
  try {
    const entries = await readdir(join(root, 'personas'), { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && /^[^.].*\.md$/.test(entry.name))
      .map((entry) => entry.name.slice(0, -'.md'.length))
      .sort();
  } catch {
    return [];
  }
}

/**
 * Every way the surname may arrive: as written, as dictation spells it, and, while the surname
 * is the product's name, every spelling known for the product.
 */
export function surnameSpellings({ surname, heardAs }: PersonaSettings): readonly string[] {
  const isProductName = normalizeTag(surname) === normalizeTag(PRODUCT_NAME);
  return [surname, ...heardAs, ...(isProductName ? PRODUCT_SPELLINGS : [])];
}

/** The name a persona introduces itself with: file `maria-clara` → "Maria Clara <surname>". */
export function fullName(name: string, surname: string): string {
  const given = name
    .split(/[-_ ]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
  // A file that already carries the surname (`rui-haversack`) does not get it twice.
  return normalizeTag(name).endsWith(`-${normalizeTag(surname)}`) ? given : `${given} ${surname}`;
}

/**
 * Reads a persona by first or full name, ignoring case and accents ("Maria" finds `maria.md`).
 *
 * An exact match with a file name wins; otherwise a trailing surname is removed and the rest is
 * matched again. Only names returned by {@link listPersonas} are ever opened, so the input cannot
 * be used to reach another file.
 *
 * @param surnames the spellings of the surname, from {@link surnameSpellings}
 * @returns the persona, or `null` when there is none with that name
 */
export async function readPersona(
  root: string,
  name: string,
  surnames: readonly string[] = [],
): Promise<Persona | null> {
  const known = await listPersonas(root);
  const match = (wanted: string): string | undefined =>
    known.find((candidate) => normalizeTag(candidate) === wanted);

  const wanted = normalizeTag(name);
  let found = match(wanted);
  // Longest first, so that a longer spelling is never cut by a shorter one.
  const suffixes = surnames
    .map((surname) => `-${normalizeTag(surname)}`)
    .sort((a, b) => b.length - a.length);
  for (const suffix of suffixes) {
    if (found !== undefined) break;
    if (wanted.endsWith(suffix)) {
      found = match(wanted.slice(0, -suffix.length));
    }
  }
  if (found === undefined) {
    return null;
  }
  const path = `personas/${found}.md`;
  return { name: found, path, text: await readFile(join(root, path), 'utf8') };
}
