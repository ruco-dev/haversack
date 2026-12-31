/**
 * Architecture rule: the core knows nothing about the ways of reaching it.
 *
 * `src/core/` holds the knowledge base, search, security, conversations, personas and tags.
 * `src/adapters/` holds the entrances (MCP, command line, background service) and, later,
 * HTTP, chat apps and others. Adapters depend on the core, never the other way round, and
 * adapters do not depend on each other except through the core, with one exception: `cli` is
 * the program's entry point, so it starts the others (`mcp`, `service`). Splitting that wiring into
 * its own composition root is a later step.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('.', import.meta.url));

/** All non-test .ts files under `dir`, as paths relative to `SRC`. */
async function sourceFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(SRC, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await sourceFiles(path)));
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) found.push(path);
  }
  return found;
}

/** Every module specifier imported by a file (static `from '…'` and `import('…')`). */
function importsOf(text: string): string[] {
  return [...text.matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1] ?? '');
}

describe('architecture', () => {
  it('the core imports no adapter', async () => {
    const offenders: string[] = [];
    for (const file of await sourceFiles('core')) {
      const text = await readFile(join(SRC, file), 'utf8');
      for (const spec of importsOf(text)) {
        if (/(^|\/)adapters(\/|$)/.test(spec)) offenders.push(`${file} -> ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the core uses no transport library (MCP SDK, HTTP)', async () => {
    const offenders: string[] = [];
    for (const file of await sourceFiles('core')) {
      const text = await readFile(join(SRC, file), 'utf8');
      for (const spec of importsOf(text)) {
        if (spec.startsWith('@modelcontextprotocol/') || /^(node:)?https?$/.test(spec)) {
          offenders.push(`${file} -> ${spec}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('adapters do not import one another', async () => {
    const offenders: string[] = [];
    for (const file of await sourceFiles('adapters')) {
      const own = file.split('/')[1] ?? '';
      if (own === 'cli') continue; // entry point: wires the other adapters (see header)
      const text = await readFile(join(SRC, file), 'utf8');
      for (const spec of importsOf(text)) {
        if (!spec.startsWith('.')) continue;
        // Resolve against the importing file: `../mcp/x.js` from `adapters/cli/` is `adapters/mcp/x.js`.
        const target = posix.normalize(posix.join(posix.dirname(file), spec));
        const parts = target.split('/');
        if (parts[0] === 'adapters' && parts[1] !== own) offenders.push(`${file} -> ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
