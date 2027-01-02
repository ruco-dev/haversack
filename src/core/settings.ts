/**
 * The user's repository settings, `config/settings.yaml` (spec `persona-full-names.md` §4.3).
 *
 * Everything is optional, and nothing in this file can stop the server: a value that cannot be
 * used falls back to its default and is reported, so `haversack status` can say why. Keys this
 * module does not know are ignored, and the file is never written.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { PRODUCT_NAME } from './names.js';
import { isErrno } from './storage/fs.js';

/** Where the settings live, relative to the repository. */
export const SETTINGS_PATH = 'config/settings.yaml';

/** The surname personas carry. */
export interface PersonaSettings {
  readonly surname: string;
  /** Other spellings voice dictation produces for the surname. Never sent to agents. */
  readonly heardAs: readonly string[];
}

/** The settings, plus what was wrong with the file. */
export interface Settings {
  readonly personas: PersonaSettings;
  /** One line for each value that was ignored. Empty when everything could be used. */
  readonly problems: readonly string[];
}

export const DEFAULT_PERSONA_SETTINGS: PersonaSettings = { surname: PRODUCT_NAME, heardAs: [] };

/**
 * A name: 2 to 30 letters, spaces, hyphens or apostrophes, starting and ending with a letter.
 * The surname goes into the instructions sent to agents, so line breaks, quotes and other
 * punctuation are refused: it must not be able to carry text of its own.
 */
const nameSchema = z
  .string()
  .transform((value) => value.normalize('NFC'))
  .pipe(z.string().regex(/^(?=.{2,30}$)\p{L}[\p{L} '’-]*\p{L}$/u));

const heardAsSchema = z.array(nameSchema).max(10);

/** `value` as a mapping, or `null` when it is something else. */
function asMapping(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Reads the settings of the repository at `root`. A missing file means the defaults. */
export async function loadSettings(root: string): Promise<Settings> {
  const problems: string[] = [];
  const defaults = (): Settings => ({ personas: DEFAULT_PERSONA_SETTINGS, problems });
  const ignored = (what: string): void => {
    problems.push(`${SETTINGS_PATH}: ${what}`);
  };

  let document: unknown;
  try {
    document = parse(await readFile(join(root, SETTINGS_PATH), 'utf8'));
  } catch (error) {
    if (!isErrno(error, 'ENOENT')) ignored('could not be read as YAML');
    return defaults();
  }

  // An empty file, or one without the key, is not a mistake.
  if (document === null || document === undefined) return defaults();
  const top = asMapping(document);
  if (top === null) {
    ignored('is not a list of "key: value" lines');
    return defaults();
  }
  if (top['personas'] === undefined || top['personas'] === null) return defaults();
  const personas = asMapping(top['personas']);
  if (personas === null) {
    ignored('"personas" is not a list of "key: value" lines');
    return defaults();
  }

  /** One value: absent means the fallback, unusable means the fallback and a report. */
  function field<T>(key: string, schema: z.ZodType<T>, fallback: T, rule: string): T {
    const value = personas?.[key];
    if (value === undefined || value === null) return fallback;
    const checked = schema.safeParse(value);
    if (checked.success) return checked.data;
    ignored(`"personas.${key}" ignored, it must be ${rule}`);
    return fallback;
  }

  const rule = '2 to 30 letters, spaces, hyphens or apostrophes';
  return {
    personas: {
      surname: field('surname', nameSchema, DEFAULT_PERSONA_SETTINGS.surname, rule),
      heardAs: field('heard_as', heardAsSchema, [], `at most 10 names of ${rule}`),
    },
    problems,
  };
}
