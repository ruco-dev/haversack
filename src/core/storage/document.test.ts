import { describe, expect, it } from 'vitest';
import {
  BROKEN_FIXTURE,
  fixtureDocumentPaths,
  fixtureSkillPaths,
  readFixture,
} from '../../../test/helpers.js';
import { parseKnowledgeDocument, parseSkill } from './document.js';
import { frontmatterToObject, serializeMarkdownFile, setFields } from './markdown.js';
import type { ParseError } from './result.js';

/** A valid ID and timestamp to build small test files from. */
const ID = 'note_01M7G2DHM0V40J8YM54W3BFHD6';
const TS = '2026-12-02T19:30:00Z';

/** Builds a document file from frontmatter lines, filling in the required fields. */
function doc(
  extra = '',
  required = `id: ${ID}\ntitle: T\ntype: note\ncreated: ${TS}\nupdated: ${TS}`,
): string {
  return `---\n${required}\n${extra}${extra === '' ? '' : '\n'}---\nBody\n`;
}

/** Parses a document that must be invalid and returns its error. */
function documentError(text: string): ParseError {
  const result = parseKnowledgeDocument(text);
  if (result.ok) {
    throw new Error('Expected an invalid document');
  }
  return result.error;
}

/** Parses a Skill that must be invalid and returns its error. */
function skillError(text: string, folder = 'my-skill'): ParseError {
  const result = parseSkill(text, folder);
  if (result.ok) {
    throw new Error('Expected an invalid Skill');
  }
  return result.error;
}

/** A small valid Skill with optional extra `metadata` lines. */
function skill(metadata = '', name = 'my-skill'): string {
  const block = metadata === '' ? '' : `metadata:\n${metadata}\n`;
  return `---\nname: ${name}\ndescription: Does a thing. Use when asked to do the thing.\n${block}---\n# Steps\n`;
}

const validDocuments = fixtureDocumentPaths().filter((p) => p !== BROKEN_FIXTURE);

describe('fixture documents', () => {
  it.each(validDocuments)('%s is valid', (path) => {
    const result = parseKnowledgeDocument(readFixture(path));
    expect(result).toMatchObject({ ok: true });
  });

  it('reports the broken fixture as invalid YAML, without throwing', () => {
    expect(documentError(readFixture(BROKEN_FIXTURE)).code).toBe('invalid_yaml');
  });

  it('reads the travel note from the "Haversack, where is the place…" scenario', () => {
    const result = parseKnowledgeDocument(readFixture('knowledge/notes/travel-plans-2027.md'));
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.meta).toMatchObject({
      type: 'note',
      title: 'Travel plans for 2027',
      privacy: 'personal',
      tags: ['travel', 'personal', 'plans/2027'],
      origin: { kind: 'user', client: 'obsidian' },
    });
    expect(result.value.file.body).toContain('Kyoto');
  });

  it('reads the client-class document with its privacy class', () => {
    const result = parseKnowledgeDocument(readFixture('knowledge/notes/owner-contact-example.md'));
    expect(result.ok && result.value.meta.privacy).toBe('client');
  });

  it('reads instructions with their kind and level', () => {
    const read = (path: string) => {
      const result = parseKnowledgeDocument(readFixture(path));
      if (!result.ok) throw new Error(result.error.message);
      return result.value.meta;
    };
    expect(read('instructions/general/no-owner-phone-public.md')).toMatchObject({
      kind: 'restriction',
      level: 'general',
    });
    expect(read('instructions/domains/real-estate-listing-languages.md')).toMatchObject({
      kind: 'preference',
      level: 'domain',
      domain: 'real-estate',
      topic: 'listing-languages',
    });
    expect(read('instructions/projects/casa-ruco-listing-languages.md')).toMatchObject({
      level: 'project',
      project: 'casa-ruco',
    });
  });
});

describe('unknown fields', () => {
  it('are kept in the validated meta and in the file', () => {
    const result = parseKnowledgeDocument(readFixture('knowledge/notes/haversack-architecture.md'));
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.meta['review_note']).toBe('this unknown field must survive any update');
    expect(frontmatterToObject(result.value.file)['review_note']).toBe(
      'this unknown field must survive any update',
    );
  });

  it('survive an update of known fields (spec §4.2) and change nothing else', () => {
    const text = readFixture('knowledge/notes/haversack-architecture.md');
    const result = parseKnowledgeDocument(text);
    if (!result.ok) throw new Error(result.error.message);

    const updated = serializeMarkdownFile(
      setFields(result.value.file, { updated: '2026-12-02T20:15:00Z', tags: ['haversack', 'ai'] }),
    );

    // Same file, with exactly the two fields changed: a one-line diff for `updated`,
    // and the tags lines (the original was written as an inline array).
    expect(updated).toContain('review_note: this unknown field must survive any update');
    expect(updated).toContain('updated: 2026-12-02T20:15:00Z');
    expect(updated).toContain('tags: [haversack, ai]');
    expect(
      updated
        .replace('2026-12-02T20:15:00Z', '2026-12-01T18:30:00Z')
        .replace('[haversack, ai]', '[haversack, architecture, ai]'),
    ).toBe(text);

    const reread = parseKnowledgeDocument(updated);
    expect(reread.ok && reread.value.meta['review_note']).toBe(
      'this unknown field must survive any update',
    );
  });
});

describe('defaults are the cautious value', () => {
  it('fills in privacy, origin, scope, relations, tags and status when missing', () => {
    const result = parseKnowledgeDocument(doc());
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.meta).toMatchObject({
      privacy: 'personal',
      origin: { kind: 'user' },
      scope: [],
      relations: [],
      tags: [],
      status: 'active',
    });
  });

  it('does not write the defaults into the file', () => {
    const text = doc();
    const result = parseKnowledgeDocument(text);
    if (!result.ok) throw new Error(result.error.message);
    expect(serializeMarkdownFile(result.value.file)).toBe(text);
  });
});

describe('document errors', () => {
  it('reports a file without frontmatter', () => {
    expect(documentError('# Just text\n').code).toBe('no_frontmatter');
  });

  it('lists every missing required field', () => {
    const error = documentError('---\ntags: [a]\n---\n');
    expect(error.code).toBe('invalid_schema');
    expect(error.issues?.map((i) => i.path).sort()).toEqual([
      'created',
      'id',
      'title',
      'type',
      'updated',
    ]);
  });

  it('rejects an ID whose prefix disagrees with the type', () => {
    const error = documentError(
      doc(
        '',
        `id: task_01M7G2DHM0V40J8YM54W3BFHD6\ntitle: T\ntype: note\ncreated: ${TS}\nupdated: ${TS}`,
      ),
    );
    expect(error.issues).toContainEqual({
      path: 'id',
      message: 'starts with "task_" but type is "note"',
    });
  });

  it.each([
    [
      'old daily-counter ID',
      `id: note_20261201_001\ntitle: T\ntype: note\ncreated: ${TS}\nupdated: ${TS}`,
      'id',
    ],
    ['empty title', `id: ${ID}\ntitle: ""\ntype: note\ncreated: ${TS}\nupdated: ${TS}`, 'title'],
    ['unknown type', `id: ${ID}\ntitle: T\ntype: memo\ncreated: ${TS}\nupdated: ${TS}`, 'type'],
    [
      'skill as a document type',
      `id: ${ID}\ntitle: T\ntype: skill\ncreated: ${TS}\nupdated: ${TS}`,
      'type',
    ],
    [
      'date without a time',
      `id: ${ID}\ntitle: T\ntype: note\ncreated: 2026-12-02\nupdated: ${TS}`,
      'created',
    ],
    [
      'text instead of a date',
      `id: ${ID}\ntitle: T\ntype: note\ncreated: yesterday\nupdated: ${TS}`,
      'created',
    ],
  ])('rejects %s', (_label, required, path) => {
    const error = documentError(doc('', required));
    expect(error.issues?.some((i) => i.path === path)).toBe(true);
  });

  it.each([
    ['privacy: secret', 'privacy'],
    ['status: done', 'status'],
    ['tags: [has space]', 'tags.0'],
    ['tags: ["a//b"]', 'tags.0'],
    ['tags: bare-text', 'tags'],
    ['origin: { kind: robot }', 'origin.kind'],
    ['relations: [{ rel: likes, id: project_01M7NAMV80EYNDK01M8X56SPK7 }]', 'relations.0.rel'],
    ['relations: [{ rel: belongs_to, id: nope }]', 'relations.0.id'],
  ])('rejects "%s" at %s', (extra, path) => {
    const error = documentError(doc(extra));
    expect(error.issues?.some((i) => i.path === path)).toBe(true);
  });

  it('accepts accented and nested tags, numbers as tags, and timestamps with an offset', () => {
    const text = doc('tags: [lousã, plans/2027, 2027]').replace(
      `updated: ${TS}`,
      'updated: 2026-12-02T19:30:00+01:00',
    );
    const result = parseKnowledgeDocument(text);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.meta.tags).toEqual(['lousã', 'plans/2027', '2027']);
  });

  it('summarises many problems in one short line', () => {
    const error = documentError('---\ntags: [a b]\n---\n');
    expect(error.message).toContain('Invalid frontmatter.');
    expect(error.message).toContain('(and ');
    expect(error.message).not.toContain('\n');
  });
});

describe('instruction rules', () => {
  const instruction = (extra: string): string =>
    doc(
      extra,
      `id: instruction_01M7S2T240QQAP20QV3DFSKPTN\ntitle: T\ntype: instruction\ncreated: ${TS}\nupdated: ${TS}`,
    );

  it('needs a kind and a level', () => {
    const error = documentError(instruction(''));
    expect(error.issues?.map((i) => i.path).sort()).toEqual(['kind', 'level']);
  });

  it('needs a domain at domain level and a project at project level', () => {
    expect(
      documentError(instruction('kind: preference\nlevel: domain')).issues?.map((i) => i.path),
    ).toEqual(['domain']);
    expect(
      documentError(instruction('kind: preference\nlevel: project')).issues?.map((i) => i.path),
    ).toEqual(['project']);
  });

  it('accepts general and task level without a domain or project', () => {
    expect(parseKnowledgeDocument(instruction('kind: restriction\nlevel: general')).ok).toBe(true);
    expect(parseKnowledgeDocument(instruction('kind: preference\nlevel: task')).ok).toBe(true);
  });

  it('does not require kind or level for other types', () => {
    expect(parseKnowledgeDocument(doc()).ok).toBe(true);
  });
});

describe('fixture Skills', () => {
  it.each(fixtureSkillPaths())('%s is valid', (path) => {
    const folder = path.split('/').at(-2) ?? '';
    expect(parseSkill(readFixture(path), folder)).toMatchObject({ ok: true });
  });

  it('reads the agent-created draft with its script hash', () => {
    const result = parseSkill(
      readFixture('skills/property-valuation/SKILL.md'),
      'property-valuation',
    );
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.haversack).toMatchObject({
      'skwyre-status': 'draft',
      'skwyre-trust': 'unreviewed',
      'skwyre-origin': 'agent:claude-desktop',
      'skwyre-tags': ['real-estate', 'valuation'],
    });
    expect(Object.keys(result.value.haversack['skwyre-script-hashes'])).toEqual([
      'scripts/calculate-comparables.py',
    ]);
    expect(result.value.haversack['skwyre-id']).toMatch(/^skill_/);
  });

  it('reads the user-written Skill as active and trusted', () => {
    const result = parseSkill(readFixture('skills/proposal-writing/SKILL.md'), 'proposal-writing');
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.haversack).toMatchObject({
      'skwyre-status': 'active',
      'skwyre-trust': 'user',
      'skwyre-origin': 'user',
    });
  });
});

describe('Skills from elsewhere', () => {
  it('without Haversack fields are untrusted drafts of unknown origin', () => {
    const result = parseSkill(skill(), 'my-skill');
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.haversack).toMatchObject({
      'skwyre-status': 'draft',
      'skwyre-trust': 'unreviewed',
      'skwyre-origin': 'imported',
      'skwyre-tags': [],
      'skwyre-script-hashes': {},
    });
  });

  it('may carry other metadata and extra top-level fields, which are kept', () => {
    const text = skill('  author: someone\n  version: 1.0\n  flag: true').replace(
      'description:',
      'argument-hint: "[file]"\ndescription:',
    );
    const result = parseSkill(text, 'my-skill');
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.frontmatter.metadata).toMatchObject({
      author: 'someone',
      version: '1',
      flag: 'true',
    });
    expect(result.value.frontmatter['argument-hint']).toBe('[file]');
    expect(serializeMarkdownFile(result.value.file)).toBe(text);
  });
});

describe('Skill errors', () => {
  it('needs the name to equal the folder', () => {
    const error = skillError(skill('', 'other-name'), 'my-skill');
    expect(error.issues).toEqual([
      { path: 'name', message: 'must equal the folder name "my-skill", but is "other-name"' },
    ]);
  });

  it.each([
    ['uppercase', 'My-Skill'],
    ['underscore', 'my_skill'],
    ['double hyphen', 'my--skill'],
    ['leading hyphen', '-my-skill'],
    ['trailing hyphen', 'my-skill-'],
    ['spaces', 'my skill'],
    ['65 characters', 'a'.repeat(65)],
  ])('rejects a name with %s', (_label, name) => {
    expect(skillError(skill('', name), name).issues?.[0]?.path).toBe('name');
  });

  it('needs a description of 1 to 1024 characters', () => {
    expect(skillError('---\nname: my-skill\n---\n').issues?.[0]?.path).toBe('description');
    expect(
      skillError(`---\nname: my-skill\ndescription: ${'x'.repeat(1025)}\n---\n`).issues?.[0]?.path,
    ).toBe('description');
  });

  it('reports a file without frontmatter', () => {
    expect(skillError('# No frontmatter').code).toBe('no_frontmatter');
  });

  const HASH = 'a'.repeat(64);
  it.each([
    ['skwyre-status: live', 'metadata.skwyre-status'],
    ['skwyre-trust: trusted', 'metadata.skwyre-trust'],
    ['skwyre-origin: "agent:"', 'metadata.skwyre-origin'],
    ['skwyre-origin: robot', 'metadata.skwyre-origin'],
    ['skwyre-id: note_01M7G2DHM0V40J8YM54W3BFHD6', 'metadata.skwyre-id'],
    ['skwyre-created: yesterday', 'metadata.skwyre-created'],
    ['skwyre-tags: "has space"', 'metadata.skwyre-tags.0'],
    ['skwyre-script-hashes: run.py=sha256:abc', 'metadata.skwyre-script-hashes'],
    [`skwyre-script-hashes: ../run.py=sha256:${HASH}`, 'metadata.skwyre-script-hashes'],
    [`skwyre-script-hashes: /etc/run.py=sha256:${HASH}`, 'metadata.skwyre-script-hashes'],
    [
      `skwyre-script-hashes: a/../../run.py=sha256:${'A'.repeat(64)}`,
      'metadata.skwyre-script-hashes',
    ],
  ])('rejects "%s"', (line, path) => {
    const error = skillError(skill(`  ${line}`));
    expect(error.issues?.some((i) => i.path === path)).toBe(true);
  });

  it('accepts several script hashes', () => {
    const line = `  skwyre-script-hashes: a.py=sha256:${'a'.repeat(64)}, sub/b.sh=sha256:${'b'.repeat(64)}`;
    const result = parseSkill(skill(line), 'my-skill');
    if (!result.ok) throw new Error(result.error.message);
    expect(Object.keys(result.value.haversack['skwyre-script-hashes'])).toEqual([
      'a.py',
      'sub/b.sh',
    ]);
  });
});

describe('bad input never throws', () => {
  it.each([
    '',
    '---',
    '---\n---',
    '---\n---\n',
    '---\n: : :\n---\n',
    '---\n\t\ttabs: [\n---\n',
    '---\nid: &a x\nid2: *a\n---\n',
    '---\n!!binary abc\n---\n',
    '﻿---\nid: x\n---\n',
    '---\n' + 'a: '.repeat(10_000) + '\n---\n',
    '\0\0\0',
  ])('reads %j as a result', (text) => {
    expect(() => parseKnowledgeDocument(text)).not.toThrow();
    expect(() => parseSkill(text, 'x')).not.toThrow();
  });
});
