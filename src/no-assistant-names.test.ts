import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/** The `src/` folder of this repository. */
const SRC = dirname(fileURLToPath(import.meta.url));

/**
 * Names of assistants (personas) that must never appear in the program itself. Personas are data
 * in the user's repository: Haversack serves any number of them and knows none by name.
 */
const FORBIDDEN = [/\bjane\b/i];

/** Every non-test TypeScript file under `dir`, with its path. */
async function sourceFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await sourceFiles(path)));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      found.push(path);
    }
  }
  return found;
}

describe('assistants in the code', () => {
  it('are not named anywhere in non-test source files', async () => {
    const offenders: string[] = [];
    for (const file of await sourceFiles(SRC)) {
      const text = await readFile(file, 'utf8');
      if (FORBIDDEN.some((pattern) => pattern.test(text))) {
        offenders.push(file.slice(SRC.length + 1));
      }
    }
    expect(offenders).toEqual([]);
  });
});
