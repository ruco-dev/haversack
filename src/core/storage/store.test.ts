import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FIXTURE_REPO } from '../../../test/helpers.js';
import {
  atomicWriteFile,
  checkRelativePath,
  computeRevision,
  KeyedLock,
  resolveInside,
} from './fs.js';
import { createIdGenerator } from './ids.js';
import { DocumentStore, type StoredDocument } from './store.js';

const ARCH = 'knowledge/notes/haversack-architecture.md';

let root: string;
let clockMs: number;
let store: DocumentStore;

/** Unwraps a successful result or fails the test with the error. */
function must<T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T {
  if (!result.ok) {
    throw new Error(`Unexpected failure: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

/** The error code of a failed result, or the string "ok". */
function codeOf(result: { ok: boolean; error?: { code: string } }): string {
  return result.ok ? 'ok' : (result.error?.code ?? '?');
}

beforeEach(async () => {
  // Every test gets its own copy of the fixture repository and a fixed, advancing clock.
  root = await mkdtemp(join(tmpdir(), 'haversack-store-'));
  await cp(FIXTURE_REPO, root, { recursive: true });
  clockMs = Date.parse('2026-12-02T20:00:00Z');
  store = new DocumentStore(root, {
    now: () => new Date((clockMs += 1000)),
    generateId: createIdGenerator(() => clockMs),
  });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('checkRelativePath', () => {
  it.each([
    ['knowledge/notes/a.md', null],
    ['', 'empty'],
    ['a\0.md', 'empty'],
    ['/etc/passwd.md', 'absolute'],
    ['C:/x.md', 'absolute'],
    ['knowledge\\a.md', 'absolute'],
    ['../outside.md', 'escapes_root'],
    ['knowledge/../../x.md', 'escapes_root'],
    ['knowledge//a.md', 'escapes_root'],
    ['./a.md', 'escapes_root'],
    ['.git/config.md', 'reserved'],
    ['.trash/a.md', 'reserved'],
    ['.haversack/index.md', 'reserved'],
    ['knowledge/a.txt', 'not_markdown'],
  ])('%j → %s', (path, expected) => {
    expect(checkRelativePath(path)).toBe(expected);
  });
});

describe('resolveInside', () => {
  it('refuses a symlinked folder that points outside the repository', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'haversack-outside-'));
    try {
      await symlink(outside, join(root, 'knowledge', 'escape'));
      const result = await resolveInside(root, 'knowledge/escape/x.md');
      expect(result).toEqual({ ok: false, problem: 'escapes_root' });
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('accepts a path whose folders do not exist yet', async () => {
    expect((await resolveInside(root, 'knowledge/new-folder/x.md')).ok).toBe(true);
  });
});

describe('atomicWriteFile', () => {
  it('replaces a file and leaves no temporary file behind', async () => {
    const target = join(root, 'knowledge', 'notes', 'tmp-test.md');
    await atomicWriteFile(target, 'one');
    await atomicWriteFile(target, 'two');
    expect(await readFile(target, 'utf8')).toBe('two');
    const names = await readdir(join(root, 'knowledge', 'notes'));
    expect(names.filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('with overwrite:false fails on an existing file and leaves it untouched', async () => {
    const target = join(root, 'knowledge', 'notes', 'once.md');
    await atomicWriteFile(target, 'first', { overwrite: false });
    await expect(atomicWriteFile(target, 'second', { overwrite: false })).rejects.toMatchObject({
      code: 'EEXIST',
    });
    expect(await readFile(target, 'utf8')).toBe('first');
    const names = await readdir(join(root, 'knowledge', 'notes'));
    expect(names.filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('writes accented text as UTF-8', async () => {
    const target = join(root, 'knowledge', 'notes', 'utf8.md');
    await atomicWriteFile(target, 'Lousã — café');
    expect(await readFile(target, 'utf8')).toBe('Lousã — café');
  });
});

describe('computeRevision', () => {
  it('is stable and sensitive to every byte', () => {
    expect(computeRevision('a')).toBe(computeRevision('a'));
    expect(computeRevision('a')).not.toBe(computeRevision('a '));
    expect(computeRevision('a')).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('KeyedLock', () => {
  it('runs tasks for the same key in order, even when one fails', async () => {
    const lock = new KeyedLock();
    const order: string[] = [];
    const slow = lock.run('k', async () => {
      await new Promise((r) => setTimeout(r, 20));
      order.push('slow');
    });
    const failing = lock.run('k', () => {
      order.push('failing');
      return Promise.reject(new Error('boom'));
    });
    const last = lock.run('k', () => {
      order.push('last');
      return Promise.resolve();
    });
    await slow;
    await expect(failing).rejects.toThrow('boom');
    await last;
    expect(order).toEqual(['slow', 'failing', 'last']);
  });
});

describe('read', () => {
  it('reads a fixture with its revision', async () => {
    const stored = must(await store.read(ARCH));
    expect(stored.document.meta.type).toBe('note');
    expect(stored.revision).toBe(computeRevision(await readFile(join(root, ARCH), 'utf8')));
  });

  it('reports missing files, bad paths and invalid documents with distinct codes', async () => {
    expect(codeOf(await store.read('knowledge/notes/nope.md'))).toBe('not_found');
    expect(codeOf(await store.read('knowledge/notes'))).toBe('invalid_path');
    expect(codeOf(await store.read('../x.md'))).toBe('invalid_path');
    const broken = (await readdir(join(root, 'knowledge'), { recursive: true })).find((n) =>
      n.includes('broken'),
    );
    expect(broken).toBeDefined();
    expect(codeOf(await store.read(`knowledge/${broken ?? ''}`))).toBe('invalid_document');
  });
});

describe('create', () => {
  const input = {
    path: 'knowledge/notes/new-idea.md',
    type: 'note' as const,
    title: 'A new idea',
    body: 'Some text.\n',
    fields: { tags: ['ideas'], privacy: 'personal' },
  };

  it('writes a valid document with a fresh ID and equal created/updated', async () => {
    const created = must(await store.create(input));
    const meta = created.document.meta;
    expect(meta.id).toMatch(/^note_[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    expect(meta.created).toBe(meta.updated);
    expect(meta.tags).toEqual(['ideas']);
    const onDisk = await readFile(join(root, input.path), 'utf8');
    expect(onDisk.startsWith('---\nid: note_')).toBe(true);
    expect(onDisk.endsWith('Some text.\n')).toBe(true);
    expect(created.revision).toBe(computeRevision(onDisk));
  });

  it('refuses to overwrite an existing file', async () => {
    must(await store.create(input));
    expect(codeOf(await store.create(input))).toBe('already_exists');
    expect(codeOf(await store.create({ ...input, path: ARCH }))).toBe('already_exists');
  });

  it('creates missing folders', async () => {
    must(await store.create({ ...input, path: 'knowledge/deep/er/idea.md' }));
    expect(await readFile(join(root, 'knowledge/deep/er/idea.md'), 'utf8')).toContain('A new idea');
  });

  it('refuses reserved fields, unknown types and values that break the schema, writing nothing', async () => {
    expect(codeOf(await store.create({ ...input, fields: { id: 'note_x' } }))).toBe(
      'invalid_request',
    );
    expect(codeOf(await store.create({ ...input, type: 'memo' as never }))).toBe('invalid_request');
    expect(codeOf(await store.create({ ...input, fields: { privacy: 'secret' } }))).toBe(
      'invalid_document',
    );
    expect(codeOf(await store.create({ ...input, fields: { tags: undefined } }))).toBe(
      'invalid_request',
    );
    expect(codeOf(await store.read(input.path))).toBe('not_found');
  });

  it('refuses reserved and escaping paths', async () => {
    expect(codeOf(await store.create({ ...input, path: '.trash/x.md' }))).toBe('invalid_path');
    expect(codeOf(await store.create({ ...input, path: '../x.md' }))).toBe('invalid_path');
  });

  it('lets exactly one of two simultaneous creates win', async () => {
    const results = await Promise.all([store.create(input), store.create(input)]);
    expect(results.map(codeOf).sort()).toEqual(['already_exists', 'ok']);
  });

  it('creates instructions only when kind and level are given', async () => {
    const base = { path: 'instructions/general/x.md', type: 'instruction' as const, title: 'X' };
    expect(codeOf(await store.create(base))).toBe('invalid_document');
    expect(
      codeOf(await store.create({ ...base, fields: { kind: 'restriction', level: 'general' } })),
    ).toBe('ok');
  });
});

describe('update', () => {
  it('changes only what was asked, keeps unknown fields and bumps `updated`', async () => {
    const before = await readFile(join(root, ARCH), 'utf8');
    const stored = must(await store.read(ARCH));

    const updated = must(
      await store.update(ARCH, {
        expectedRevision: stored.revision,
        fields: { tags: ['haversack', 'ai'] },
      }),
    );

    const after = await readFile(join(root, ARCH), 'utf8');
    expect(after).toContain('review_note: this unknown field must survive any update');
    expect(after).toContain('tags: [haversack, ai]');
    expect(updated.document.meta.updated).not.toBe(stored.document.meta.updated);
    expect(updated.document.meta.created).toBe(stored.document.meta.created);
    expect(updated.revision).toBe(computeRevision(after));
    // Only the tags and `updated` lines differ from the original.
    const changed = after.split('\n').filter((line, i) => line !== before.split('\n')[i]);
    expect(changed).toHaveLength(2);
  });

  it('replaces the body and leaves the frontmatter alone', async () => {
    const stored = must(await store.read(ARCH));
    must(await store.update(ARCH, { expectedRevision: stored.revision, body: '\nNew body.\n' }));
    const after = await readFile(join(root, ARCH), 'utf8');
    expect(after.endsWith('\nNew body.\n')).toBe(true);
    expect(after).toContain('review_note:');
  });

  it('removes fields', async () => {
    const stored = must(await store.read(ARCH));
    must(
      await store.update(ARCH, {
        expectedRevision: stored.revision,
        removeFields: ['review_note'],
      }),
    );
    expect(await readFile(join(root, ARCH), 'utf8')).not.toContain('review_note');
  });

  it('detects a stale revision and reports the current one, writing nothing', async () => {
    const stored = must(await store.read(ARCH));
    must(
      await store.update(ARCH, { expectedRevision: stored.revision, fields: { title: 'First' } }),
    );
    const onDisk = await readFile(join(root, ARCH), 'utf8');

    const stale = await store.update(ARCH, {
      expectedRevision: stored.revision,
      fields: { title: 'Second' },
    });
    expect(stale).toMatchObject({
      ok: false,
      error: { code: 'conflict', currentRevision: computeRevision(onDisk) },
    });
    expect(await readFile(join(root, ARCH), 'utf8')).toBe(onDisk);
  });

  it('detects an edit made by a human outside Haversack', async () => {
    const stored = must(await store.read(ARCH));
    const text = await readFile(join(root, ARCH), 'utf8');
    await writeFile(join(root, ARCH), `${text}\nA line typed in Obsidian.\n`);
    const result = await store.update(ARCH, {
      expectedRevision: stored.revision,
      fields: { title: 'X' },
    });
    expect(codeOf(result)).toBe('conflict');
  });

  it('lets exactly one of two concurrent updates from the same revision win', async () => {
    const stored = must(await store.read(ARCH));
    const results = await Promise.all([
      store.update(ARCH, { expectedRevision: stored.revision, fields: { title: 'A' } }),
      store.update(ARCH, { expectedRevision: stored.revision, fields: { title: 'B' } }),
    ]);
    expect(results.map(codeOf).sort()).toEqual(['conflict', 'ok']);
  });

  it('does not write when nothing changes', async () => {
    const stored = must(await store.read(ARCH));
    const same = must(
      await store.update(ARCH, {
        expectedRevision: stored.revision,
        fields: { title: stored.document.meta.title },
      }),
    );
    expect(same.revision).toBe(stored.revision);
    expect(await readFile(join(root, ARCH), 'utf8')).toBe(
      await readFile(join(FIXTURE_REPO, ARCH), 'utf8'),
    );
  });

  it('refuses to change id, type or created, and undefined values', async () => {
    const stored = must(await store.read(ARCH));
    for (const fields of [
      { id: 'note_x' },
      { type: 'task' },
      { created: '2020-01-01T00:00:00Z' },
    ]) {
      expect(codeOf(await store.update(ARCH, { expectedRevision: stored.revision, fields }))).toBe(
        'invalid_request',
      );
    }
    expect(
      codeOf(await store.update(ARCH, { expectedRevision: stored.revision, removeFields: ['id'] })),
    ).toBe('invalid_request');
    expect(
      codeOf(
        await store.update(ARCH, {
          expectedRevision: stored.revision,
          fields: { title: undefined },
        }),
      ),
    ).toBe('invalid_request');
  });

  it('refuses a change that would make the document invalid, writing nothing', async () => {
    const stored = must(await store.read(ARCH));
    const result = await store.update(ARCH, {
      expectedRevision: stored.revision,
      fields: { privacy: 'secret' },
    });
    expect(codeOf(result)).toBe('invalid_document');
    expect(await readFile(join(root, ARCH), 'utf8')).toBe(
      await readFile(join(FIXTURE_REPO, ARCH), 'utf8'),
    );
  });

  it('reports a missing file', async () => {
    expect(
      codeOf(await store.update('knowledge/notes/nope.md', { expectedRevision: 'x', body: 'y' })),
    ).toBe('not_found');
  });
});

describe('archive', () => {
  it('moves the file to .trash/ with its relative path', async () => {
    const stored = must(await store.read(ARCH));
    const { trashPath } = must(await store.archive(ARCH, stored.revision));
    expect(trashPath).toBe(`.trash/${ARCH}`);
    expect(codeOf(await store.read(ARCH))).toBe('not_found');
    expect(await readFile(join(root, trashPath), 'utf8')).toBe(
      await readFile(join(FIXTURE_REPO, ARCH), 'utf8'),
    );
  });

  it('never overwrites an earlier archived file', async () => {
    const input = { path: 'knowledge/notes/again.md', type: 'note' as const, title: 'Again' };
    let current: StoredDocument = must(await store.create(input));
    const first = must(await store.archive(input.path, current.revision));
    current = must(await store.create(input));
    const second = must(await store.archive(input.path, current.revision));
    expect(first.trashPath).toBe('.trash/knowledge/notes/again.md');
    expect(second.trashPath).toMatch(/^\.trash\/knowledge\/notes\/again\.\d{8}T\d{6}Z\.md$/);
    expect(await readFile(join(root, first.trashPath), 'utf8')).toContain('Again');
  });

  it('checks the revision like an update does', async () => {
    expect(codeOf(await store.archive(ARCH, 'stale'))).toBe('conflict');
    expect(codeOf(await store.read(ARCH))).toBe('ok');
  });

  it('refuses files already in the trash and missing files', async () => {
    expect(codeOf(await store.archive('.trash/x.md', 'x'))).toBe('invalid_path');
    expect(codeOf(await store.archive('knowledge/notes/nope.md', 'x'))).toBe('not_found');
  });

  it('creates the parent folder inside .trash when needed', async () => {
    await mkdir(join(root, 'knowledge', 'fresh'), { recursive: true });
    const created = must(
      await store.create({ path: 'knowledge/fresh/x.md', type: 'note', title: 'X' }),
    );
    must(await store.archive('knowledge/fresh/x.md', created.revision));
    expect(await readdir(join(root, '.trash', 'knowledge', 'fresh'))).toEqual(['x.md']);
  });
});

describe('secret scanning', () => {
  const AWS = 'AKIA' + 'IOSFODNN7EXAMPLE';
  const base = { path: 'knowledge/notes/keys.md', type: 'note' as const, title: 'Keys' };

  it('refuses a create whose text holds a secret, writes nothing and never echoes it', async () => {
    const result = await store.create({ ...base, body: `The key is ${AWS}\n` });
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'secret_detected',
        findings: [{ rule: 'aws-access-key', line: expect.any(Number) as number }],
      },
    });
    expect(JSON.stringify(result)).not.toContain(AWS);
    expect(codeOf(await store.read(base.path))).toBe('not_found');
  });

  it('also scans the frontmatter fields', async () => {
    const result = await store.create({
      ...base,
      title: `Key ${AWS}`,
    });
    expect(codeOf(result)).toBe('secret_detected');
  });

  it('lets the user, and only the user, write it anyway', async () => {
    expect(
      codeOf(await store.create({ ...base, body: AWS, actor: 'agent:claude', allowSecrets: true })),
    ).toBe('secret_detected');
    expect(codeOf(await store.create({ ...base, body: AWS, allowSecrets: true }))).toBe('ok');
  });

  it('blocks an update that adds a secret, but not one that leaves an old secret alone', async () => {
    const created = must(await store.create({ ...base, body: `Old ${AWS}\n`, allowSecrets: true }));
    const unrelated = must(
      await store.update(base.path, {
        expectedRevision: created.revision,
        fields: { tags: ['a'] },
      }),
    );
    const added = await store.update(base.path, {
      expectedRevision: unrelated.revision,
      body: `Old ${AWS}\nNew ${'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'}\n`,
    });
    expect(codeOf(added)).toBe('secret_detected');
    expect(await readFile(join(root, base.path), 'utf8')).not.toContain('ghp_');
  });

  it('can be switched off for tests only', async () => {
    const open = new DocumentStore(root, { scanSecrets: false });
    expect(codeOf(await open.create({ ...base, body: AWS }))).toBe('ok');
  });
});
