/**
 * Guards the fixture repository that every later test runs against.
 * If a fixture is changed by accident, this fails before the real tests give confusing results.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import matter from 'gray-matter';
import { describe, expect, it } from 'vitest';

const REPO = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'repo');

/** ULID with Haversack's type prefix, e.g. note_01M7G2DHM0V40J8YM54W3BFHD6 (spec §4.2). */
const PREFIXED_ULID = /^[a-z]+_[0-9A-HJKMNP-TV-Z]{26}$/;
const PRIVACY_CLASSES = ['public', 'personal', 'client', 'restricted'];
const BROKEN_FILE = 'knowledge/notes/broken-frontmatter.md';

/** Recursively lists files under `dir`, as paths relative to the fixture repo. */
function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full) : [relative(REPO, full)];
  });
}

/** Parses a file's frontmatter without gray-matter's cache (cached results hide parse errors). */
function parse(path: string): matter.GrayMatterFile<string> {
  return matter(readFileSync(join(REPO, path), 'utf8'), {});
}

const markdownDocs = listFiles(REPO).filter(
  (p) => (p.startsWith('knowledge/') || p.startsWith('instructions/')) && p.endsWith('.md'),
);
const validDocs = markdownDocs.filter((p) => p !== BROKEN_FILE);

describe('fixture repository', () => {
  it('has the documents the test plan relies on', () => {
    expect(validDocs.length).toBeGreaterThanOrEqual(13);
    expect(validDocs).toContain('knowledge/notes/travel-plans-2027.md');
  });

  it.each(validDocs)('%s has a prefixed ULID, type and privacy class', (path) => {
    const { data } = parse(path);
    expect(data['id']).toMatch(PREFIXED_ULID);
    expect(typeof data['type']).toBe('string');
    expect(String(data['id']).startsWith(`${String(data['type'])}_`)).toBe(true);
    expect(PRIVACY_CLASSES).toContain(data['privacy']);
  });

  it('has unique IDs across documents and Skills', () => {
    const ids = validDocs.map((p) => String(parse(p).data['id']));
    const skillIds = ['property-valuation', 'proposal-writing'].map((name) => {
      const meta = parse(`skills/${name}/SKILL.md`).data['metadata'] as Record<string, unknown>;
      return String(meta['skwyre-id']);
    });
    const all = [...ids, ...skillIds];
    expect(new Set(all).size).toBe(all.length);
  });

  it('keeps the intentionally broken file broken', () => {
    expect(() => parse(BROKEN_FILE)).toThrow();
  });

  it('includes one client-class document for privacy tests', () => {
    const clientDocs = validDocs.filter((p) => parse(p).data['privacy'] === 'client');
    expect(clientDocs).toEqual(['knowledge/notes/owner-contact-example.md']);
  });

  it('includes one restriction and two conflicting preferences on the same topic', () => {
    const instructions = validDocs
      .filter((p) => p.startsWith('instructions/'))
      .map((p) => parse(p).data);
    expect(instructions.filter((d) => d['kind'] === 'restriction')).toHaveLength(1);
    const prefs = instructions.filter((d) => d['kind'] === 'preference');
    expect(prefs).toHaveLength(2);
    expect(new Set(prefs.map((d) => String(d['topic']))).size).toBe(1);
    expect(prefs.map((d) => String(d['level'])).sort()).toEqual(['domain', 'project']);
  });

  it('includes an unknown frontmatter field that updates must preserve', () => {
    expect(parse('knowledge/notes/haversack-architecture.md').data).toHaveProperty('review_note');
  });
});

describe('fixture Skills follow the Agent Skills format', () => {
  const skills = ['property-valuation', 'proposal-writing'];

  it.each(skills)('%s: name equals folder, Haversack fields live under metadata', (folder) => {
    const { data } = parse(`skills/${folder}/SKILL.md`);
    expect(data['name']).toBe(folder);
    expect(String(data['name'])).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(String(data['description']).length).toBeGreaterThan(20);
    // Only standard top-level keys (spec §6.1).
    const allowed = [
      'name',
      'description',
      'license',
      'compatibility',
      'allowed-tools',
      'metadata',
    ];
    expect(Object.keys(data).every((k) => allowed.includes(k))).toBe(true);
  });

  it('has one agent-created draft and one user Skill', () => {
    const meta = (folder: string): Record<string, unknown> =>
      parse(`skills/${folder}/SKILL.md`).data['metadata'] as Record<string, unknown>;
    expect(meta('property-valuation')).toMatchObject({
      'skwyre-status': 'draft',
      'skwyre-trust': 'unreviewed',
    });
    expect(meta('proposal-writing')).toMatchObject({
      'skwyre-status': 'active',
      'skwyre-trust': 'user',
    });
  });

  it('records the real SHA-256 of the draft Skill script', () => {
    const meta = parse('skills/property-valuation/SKILL.md').data['metadata'] as Record<
      string,
      unknown
    >;
    const [path, hash] = String(meta['skwyre-script-hashes']).split('=sha256:');
    expect(path).toBe('scripts/calculate-comparables.py');
    const actual = createHash('sha256')
      .update(readFileSync(join(REPO, 'skills/property-valuation', path ?? '')))
      .digest('hex');
    expect(hash).toBe(actual);
  });
});
