/**
 * Shared test helpers. Not a test file itself (the name does not end in `.test.ts`).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Absolute path of the fixture repository (see test/fixtures.test.ts for what it contains). */
export const FIXTURE_REPO = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'repo');

/** The one fixture whose YAML is broken on purpose. */
export const BROKEN_FIXTURE = 'knowledge/notes/broken-frontmatter.md';

/** Recursively lists the files under `dir`, as paths relative to the fixture repository. */
export function listFiles(dir: string = FIXTURE_REPO): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full) : [relative(FIXTURE_REPO, full)];
  });
}

/** Reads a fixture file (path relative to the fixture repository) as UTF-8 text. */
export function readFixture(path: string): string {
  return readFileSync(join(FIXTURE_REPO, path), 'utf8');
}

/** Knowledge documents and instructions in the fixture repository (including the broken one). */
export function fixtureDocumentPaths(): string[] {
  return listFiles().filter(
    (p) => (p.startsWith('knowledge/') || p.startsWith('instructions/')) && p.endsWith('.md'),
  );
}

/** Every SKILL.md in the fixture repository. */
export function fixtureSkillPaths(): string[] {
  return listFiles().filter((p) => p.startsWith('skills/') && p.endsWith('/SKILL.md'));
}
