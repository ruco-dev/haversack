import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BROKEN_FIXTURE, FIXTURE_REPO } from '../../../test/helpers.js';
import { DocumentStore } from '../storage/store.js';
import { openIndexDatabase } from './database.js';
import { SearchIndex } from './search-index.js';

const TRAVEL = 'knowledge/notes/travel-plans-2027.md';
const CONTACT = 'knowledge/notes/owner-contact-example.md';

let root: string;
let index: SearchIndex;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'haversack-index-'));
  await cp(FIXTURE_REPO, root, { recursive: true });
  index = new SearchIndex(root, ':memory:');
});

afterEach(async () => {
  index.close();
  await rm(root, { recursive: true, force: true });
});

describe('reindex', () => {
  it('indexes the fixture repository and reports the broken file instead of failing', async () => {
    const result = await index.reindex();
    expect(result.indexed).toBe(14 + 2 + 1); // documents + Skills + the invalid file
    expect(result.unchanged).toBe(0);
    expect(result.removed).toBe(0);
    expect(result.invalid.map((i) => i.path)).toEqual([BROKEN_FIXTURE]);
    expect(result.invalid[0]?.message).toBeTruthy();
    expect(result.duplicateIds).toEqual([]);
    expect(index.stats()).toEqual({ documents: 14, skills: 2, invalidFiles: 1 });
  });

  it('does not index Skill support files, attachments, audit or config', async () => {
    await index.reindex();
    expect(index.search('methodology', { limit: 50 }).map((h) => h.path)).not.toContain(
      'skills/property-valuation/references/valuation-methodology.md',
    );
    expect(index.stats().skills).toBe(2);
  });

  it('reads only what changed on the next run', async () => {
    await index.reindex();
    const again = await index.reindex();
    expect(again).toMatchObject({ indexed: 0, unchanged: 17, removed: 0 });

    await writeFile(
      join(root, TRAVEL),
      `${await readFile(join(root, TRAVEL), 'utf8')}\nAlso Porto.\n`,
    );
    expect(await index.reindex()).toMatchObject({ indexed: 1, unchanged: 16 });
    expect(index.search('porto').map((h) => h.path)).toEqual([TRAVEL]);
  });

  it('removes files that were deleted', async () => {
    await index.reindex();
    await rm(join(root, TRAVEL));
    expect(await index.reindex()).toMatchObject({ removed: 1, indexed: 0 });
    expect(index.search('kyoto')).toEqual([]);
    expect(index.stats().documents).toBe(13);
  });

  it('picks up a broken file once it is fixed, and a good file once it breaks', async () => {
    await index.reindex();
    await writeFile(join(root, TRAVEL), 'no frontmatter any more');
    const broken = await index.reindex();
    expect(broken.invalid.map((i) => i.path)).toContain(TRAVEL);
    expect(index.search('kyoto')).toEqual([]);

    await cp(join(FIXTURE_REPO, TRAVEL), join(root, TRAVEL));
    const fixed = await index.reindex();
    expect(fixed.invalid.map((i) => i.path)).not.toContain(TRAVEL);
    expect(index.search('kyoto')).toHaveLength(1);
  });

  it('rebuild gives the same result as an incremental run', async () => {
    await index.reindex();
    const before = index.search('haversack', { limit: 50 }).map((h) => h.path);
    const rebuilt = await index.reindex({ rebuild: true });
    expect(rebuilt.indexed).toBe(17);
    expect(index.search('haversack', { limit: 50 }).map((h) => h.path)).toEqual(before);
  });

  it('reports an ID used by two files, and still indexes both', async () => {
    await cp(join(root, TRAVEL), join(root, 'knowledge/notes/travel-copy.md'));
    const result = await index.reindex();
    expect(result.duplicateIds).toEqual(['note_01M7G2DHM0V40J8YM54W3BFHD6']);
    expect(index.findById('note_01M7G2DHM0V40J8YM54W3BFHD6')).toEqual([
      'knowledge/notes/travel-copy.md',
      TRAVEL,
    ]);
  });

  it('works on a repository with none of the usual folders', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'haversack-empty-'));
    const emptyIndex = new SearchIndex(empty, ':memory:');
    try {
      expect(await emptyIndex.reindex()).toMatchObject({ indexed: 0, invalid: [] });
    } finally {
      emptyIndex.close();
      await rm(empty, { recursive: true, force: true });
    }
  });
});

describe('search', () => {
  beforeEach(async () => {
    await index.reindex();
  });

  it('finds the travel note from the "where am I travelling next year?" question', () => {
    const hits = index.search('where is the place I was planning to travel next year');
    expect(hits[0]).toMatchObject({
      path: TRAVEL,
      title: 'Travel plans for 2027',
      type: 'note',
      privacy: 'personal',
    });
  });

  it('shows the matching words in the snippet', () => {
    const [hit] = index.search('cherry blossoms');
    expect(hit?.path).toBe(TRAVEL);
    expect(hit?.snippet).toContain('[cherry]');
  });

  it('ignores accents and case, in both directions', () => {
    expect(index.search('SAO MIGUEL').map((h) => h.path)).toContain(TRAVEL);
    expect(index.search('são miguel').map((h) => h.path)).toContain(TRAVEL);
    expect(index.search('lousa').length).toBeGreaterThan(0);
  });

  it('matches the start of the last word', () => {
    expect(index.search('kyo').map((h) => h.path)).toEqual([TRAVEL]);
  });

  it('searches tags too', () => {
    expect(index.search('plans').map((h) => h.path)).toContain(TRAVEL);
  });

  it('ranks a title match above a body match', () => {
    const hits = index.search('haversack', { limit: 50 });
    expect(hits.length).toBeGreaterThan(1);
    const scores = hits.map((h) => h.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(hits[0]?.title.toLowerCase()).toContain('haversack');
  });

  it('never returns client or restricted documents by default', () => {
    // "owner" appears in a personal instruction too; only the client-class note is held back.
    expect(index.search('owner').map((h) => h.path)).not.toContain(CONTACT);
    expect(index.search('Maria Exemplo')).toEqual([]);
    expect(index.search('900 000 000')).toEqual([]);
  });

  it('returns them only when the caller is allowed that class', () => {
    const hits = index.search('owner', { allowedPrivacy: ['public', 'personal', 'client'] });
    expect(hits.map((h) => h.path)).toContain(CONTACT);
    expect(index.search('owner', { allowedPrivacy: ['public'] })).toEqual([]);
    expect(index.search('owner', { allowedPrivacy: [] })).toEqual([]);
  });

  it('filters by type and by tags (all of them)', () => {
    expect(index.search('haversack', { types: ['instruction'] })).toEqual([]);
    expect(index.search('travel', { tags: ['travel', 'personal'] }).map((h) => h.path)).toEqual([
      TRAVEL,
    ]);
    expect(index.search('travel', { tags: ['travel', 'nope'] })).toEqual([]);
  });

  it('respects the limit and clamps silly ones', () => {
    expect(index.search('the', { limit: 1 }).length).toBeLessThanOrEqual(1);
    expect(index.search('haversack', { limit: 0 }).length).toBe(1);
    expect(index.search('haversack', { limit: 9999 }).length).toBeLessThanOrEqual(50);
  });

  it('takes any text without a syntax error', () => {
    for (const text of ['NEAR(', '"', "don't", 'a AND', 'title:x', '*', '', '   ', '\0', '\\']) {
      expect(() => index.search(text)).not.toThrow();
    }
    expect(index.search('')).toEqual([]);
  });

  it('is not fooled by SQL in the text', () => {
    expect(() => index.search("'; DROP TABLE documents; --")).not.toThrow();
    expect(index.stats().documents).toBe(14);
  });
});

describe('searchSkills', () => {
  beforeEach(async () => {
    await index.reindex();
  });

  it('hides draft Skills by default and shows them when asked', () => {
    expect(index.searchSkills('valuation')).toEqual([]);
    const [hit] = index.searchSkills('valuation', { includeDrafts: true });
    expect(hit).toMatchObject({
      name: 'property-valuation',
      status: 'draft',
      trust: 'unreviewed',
      origin: 'agent:claude-desktop',
    });
  });

  it('finds an active Skill by the words of its description', () => {
    expect(index.searchSkills('write a proposal').map((h) => h.name)).toEqual(['proposal-writing']);
  });

  it('finds a Skill by its name written with spaces', () => {
    expect(index.searchSkills('proposal writing').map((h) => h.name)).toEqual(['proposal-writing']);
  });
});

describe('tags and refreshFile', () => {
  beforeEach(async () => {
    await index.reindex();
  });

  it('lists the tags in use with their counts', () => {
    const tags = index.tags();
    expect(tags.find((t) => t.tag === 'travel')).toEqual({ tag: 'travel', count: 1 });
    expect(tags.map((t) => t.count)).toEqual([...tags.map((t) => t.count)].sort((a, b) => b - a));
  });

  it('refreshes one file after a write, and removes it when it is gone', async () => {
    const store = new DocumentStore(root);
    const created = await store.create({
      path: 'knowledge/notes/idea.md',
      type: 'note',
      title: 'Zanzibar idea',
      body: 'Maybe a trip to Zanzibar.\n',
      fields: { tags: ['travel'] },
    });
    expect(created.ok).toBe(true);
    expect(index.search('zanzibar')).toEqual([]); // not indexed yet
    await index.refreshFile('knowledge/notes/idea.md');
    expect(index.search('zanzibar').map((h) => h.title)).toEqual(['Zanzibar idea']);
    expect(index.tags().find((t) => t.tag === 'travel')?.count).toBe(2);

    await rm(join(root, 'knowledge/notes/idea.md'));
    await index.refreshFile('knowledge/notes/idea.md');
    expect(index.search('zanzibar')).toEqual([]);
    expect(index.tags().find((t) => t.tag === 'travel')?.count).toBe(1);
  });
});

describe('the database file', () => {
  it('lives in .haversack/ and survives being reopened', async () => {
    const file = new SearchIndex(root);
    await file.reindex();
    file.close();
    const reopened = new SearchIndex(root);
    try {
      expect(reopened.stats().documents).toBe(14);
      expect(await reopened.reindex()).toMatchObject({ indexed: 0, unchanged: 17 });
    } finally {
      reopened.close();
    }
  });

  it('is rebuilt from scratch when its version is old', async () => {
    const file = new SearchIndex(root);
    await file.reindex();
    file.close();
    const db = openIndexDatabase(join(root, '.haversack', 'index.sqlite'));
    db.pragma('user_version = 0');
    db.close();
    const reopened = new SearchIndex(root);
    try {
      expect(reopened.stats().documents).toBe(0);
      expect((await reopened.reindex()).indexed).toBe(17);
    } finally {
      reopened.close();
    }
  });
});
