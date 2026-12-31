/**
 * Personas: named styles the user can call ("Haversack, chama a <nome>").
 *
 * Each one is a Markdown file, `personas/<name>.md`, written by the user. Agents only read
 * them: no MCP tool writes outside `knowledge/`. A persona changes how an agent talks, never
 * what it may see or do.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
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
 * Reads a persona by name, ignoring case and accents ("Maria" finds `maria.md`).
 *
 * Only names returned by {@link listPersonas} are ever opened, so the input cannot be used to
 * reach another file.
 *
 * @returns the persona, or `null` when there is none with that name
 */
export async function readPersona(root: string, name: string): Promise<Persona | null> {
  const wanted = normalizeTag(name);
  const found = (await listPersonas(root)).find((known) => normalizeTag(known) === wanted);
  if (found === undefined) {
    return null;
  }
  const path = `personas/${found}.md`;
  return { name: found, path, text: await readFile(join(root, path), 'utf8') };
}
