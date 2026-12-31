import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FIXTURE_REPO } from '../../../test/helpers.js';
import { computeRevision, InFlight } from './fs.js';
import { GitCommandError, GitRepository, isActor } from './git.js';
import { createIdGenerator } from './ids.js';
import { DocumentStore } from './store.js';

const ARCH = 'knowledge/notes/haversack-architecture.md';

let root: string;
let git: GitRepository;

/** Runs a plain git command in the test repository, for assertions. */
function raw(...args: string[]): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'haversack-git-'));
  await cp(FIXTURE_REPO, root, { recursive: true });
  git = new GitRepository(root);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('isActor', () => {
  it.each(['user', 'haversack', 'agent:claude', 'agent:claude-desktop', 'agent:a.b_c'])(
    'accepts %s',
    (actor) => {
      expect(isActor(actor)).toBe(true);
    },
  );
  it.each(['', 'root', 'agent:', 'agent:Claude', 'agent:a b', 'user\nx', 'agent:-x', 'AGENT:x'])(
    'rejects %j',
    (actor) => {
      expect(isActor(actor)).toBe(false);
    },
  );
});

describe('init', () => {
  it('creates the repository, a .gitignore and a first commit with the existing files', async () => {
    expect(await git.init()).toBe(true);
    expect(await readFile(join(root, '.gitignore'), 'utf8')).toContain('.haversack/');
    expect(raw('rev-list', '--count', 'HEAD').trim()).toBe('1');
    expect(raw('log', '-1', '--format=%an|%cn|%s')).toBe(
      'haversack|haversack|Initialize Haversack repository\n',
    );
    expect(raw('ls-files', ARCH).trim()).toBe(ARCH);
    expect(await git.pendingChanges()).toEqual([]);
  });

  it('does nothing when the repository already exists', async () => {
    await git.init();
    const head = raw('rev-parse', 'HEAD');
    expect(await git.init()).toBe(false);
    expect(raw('rev-parse', 'HEAD')).toBe(head);
  });

  it('does not track the derived index or temporary files', async () => {
    await git.init();
    await writeFile(join(root, '.x.md.abc.tmp'), 'half');
    await writeFile(join(root, 'knowledge', 'notes', '.y.md.abc.tmp'), 'half');
    await rm(join(root, '.haversack'), { recursive: true, force: true });
    await writeFile(join(root, 'knowledge', 'ignored.tmp'), 'x');
    expect(await git.pendingChanges()).toEqual([]);
  });
});

describe('commit', () => {
  beforeEach(async () => {
    await git.init();
  });

  it('commits only the named paths, authored by the actor', async () => {
    await writeFile(join(root, 'knowledge/notes/one.md'), 'one');
    await writeFile(join(root, 'knowledge/notes/two.md'), 'two');
    const hash = await git.commit({
      paths: ['knowledge/notes/one.md'],
      message: 'Add one',
      actor: 'agent:claude-desktop',
    });
    expect(hash).toMatch(/^[0-9a-f]{40}$/);
    expect(raw('log', '-1', '--format=%an|%ae|%cn|%s')).toBe(
      'agent:claude-desktop|agent-claude-desktop@haversack.invalid|haversack|Add one\n',
    );
    expect(raw('show', '--name-only', '--format=', 'HEAD').trim()).toBe('knowledge/notes/one.md');
    expect(await git.pendingChanges()).toEqual(['knowledge/notes/two.md']);
  });

  it('returns null when the paths have no changes, even if they do not exist', async () => {
    expect(
      await git.commit({ paths: [ARCH, 'knowledge/notes/ghost.md'], message: 'x', actor: 'user' }),
    ).toBeNull();
  });

  it('records deletions and moves', async () => {
    await rm(join(root, ARCH));
    const hash = await git.commit({ paths: [ARCH], message: 'Remove', actor: 'user' });
    expect(hash).not.toBeNull();
    expect(raw('ls-files', ARCH)).toBe('');
  });

  it('keeps accented and spaced file names intact', async () => {
    const path = 'knowledge/notes/lousã é bom.md';
    await writeFile(join(root, path), 'x');
    await git.commit({ paths: [path], message: 'Add', actor: 'user' });
    expect(await git.pendingChanges()).toEqual([]);
    expect(raw('-c', 'core.quotepath=off', 'ls-files', path).trim()).toBe(path);
  });

  it('refuses an invalid actor and treats a message starting with "-" as text', async () => {
    await writeFile(join(root, 'knowledge/notes/a.md'), 'a');
    await expect(
      git.commit({ paths: ['knowledge/notes/a.md'], message: 'x', actor: 'root' }),
    ).rejects.toThrow(TypeError);
    await git.commit({ paths: ['knowledge/notes/a.md'], message: '--amend', actor: 'user' });
    expect(raw('log', '-1', '--format=%s').trim()).toBe('--amend');
  });

  it('ignores the machine-wide Git configuration (signing, hooks)', async () => {
    // A hook that always fails must not stop Haversack: hooks are skipped.
    await writeFile(join(root, '.git/hooks/pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await writeFile(join(root, 'knowledge/notes/h.md'), 'h');
    expect(
      await git.commit({ paths: ['knowledge/notes/h.md'], message: 'h', actor: 'user' }),
    ).not.toBeNull();
  });

  it('runs concurrent commits one after the other without losing any', async () => {
    const names = ['a', 'b', 'c', 'd', 'e'].map((n) => `knowledge/notes/${n}.md`);
    await Promise.all(names.map((n) => writeFile(join(root, n), n)));
    const hashes = await Promise.all(
      names.map((n) => git.commit({ paths: [n], message: `Add ${n}`, actor: 'user' })),
    );
    expect(new Set(hashes).size).toBe(5);
    expect(await git.pendingChanges()).toEqual([]);
  });
});

describe('human edits', () => {
  beforeEach(async () => {
    await git.init();
  });

  it('are listed as pending and committed together as `user`', async () => {
    await writeFile(join(root, ARCH), `${await readFile(join(root, ARCH), 'utf8')}\nMore.\n`);
    await writeFile(join(root, 'knowledge/notes/new.md'), 'new');
    const [fact = ''] = await readdir(join(root, 'knowledge/facts'));
    await rm(join(root, 'knowledge/facts', fact));

    expect((await git.pendingChanges()).sort()).toHaveLength(3);
    const hash = await git.commitPending({ actor: 'user' });
    expect(hash).not.toBeNull();
    expect(raw('log', '-1', '--format=%an|%s')).toBe('user|Edit 3 files\n');
    expect(await git.pendingChanges()).toEqual([]);
    expect(await git.commitPending({ actor: 'user' })).toBeNull();
  });

  it('uses the file name in the message for a single file', async () => {
    await writeFile(join(root, ARCH), 'changed');
    await git.commitPending({ actor: 'user' });
    expect(raw('log', '-1', '--format=%s').trim()).toBe(`Edit ${ARCH}`);
  });
});

describe('history and fileAt', () => {
  beforeEach(async () => {
    await git.init();
  });

  it('lists a file’s commits newest first, and is empty for unknown files', async () => {
    await writeFile(join(root, ARCH), 'v2');
    await git.commit({ paths: [ARCH], message: 'Second', actor: 'agent:claude' });
    const history = await git.history(ARCH);
    expect(history.map((h) => [h.author, h.subject])).toEqual([
      ['agent:claude', 'Second'],
      ['haversack', 'Initialize Haversack repository'],
    ]);
    expect(history[0]?.date).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(await git.history('knowledge/notes/ghost.md')).toEqual([]);
    expect(await git.history(ARCH, 1)).toHaveLength(1);
  });

  it('has no history before the first commit', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'haversack-empty-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: empty });
      expect(await new GitRepository(empty).history('a.md')).toEqual([]);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });

  it('reads a file as of a commit, or null when it did not exist', async () => {
    const original = await readFile(join(root, ARCH), 'utf8');
    const first = raw('rev-parse', 'HEAD').trim();
    await writeFile(join(root, ARCH), 'v2');
    await git.commit({ paths: [ARCH], message: 'Second', actor: 'user' });
    expect(await git.fileAt(first, ARCH)).toBe(original);
    expect(await git.fileAt(first, 'knowledge/notes/ghost.md')).toBeNull();
  });

  it('refuses anything that is not a commit hash', async () => {
    await expect(git.fileAt('--output=/tmp/x', ARCH)).rejects.toThrow(TypeError);
    await expect(git.fileAt('HEAD', ARCH)).rejects.toThrow(TypeError);
    await expect(git.fileAt('abcdef1234567', ARCH)).resolves.toBeNull();
  });
});

describe('errors', () => {
  it('reports a Git failure with its message', async () => {
    const broken = new GitRepository(root, 'git');
    await expect(broken.pendingChanges()).rejects.toBeInstanceOf(GitCommandError);
  });
});

describe('DocumentStore with the Git journal', () => {
  let store: DocumentStore;
  let clockMs: number;

  beforeEach(async () => {
    await git.init();
    clockMs = Date.parse('2026-12-02T20:00:00Z');
    store = new DocumentStore(root, {
      now: () => new Date((clockMs += 1000)),
      generateId: createIdGenerator(() => clockMs),
      journal: git,
    });
  });

  it('commits a create, with the actor as author', async () => {
    const created = await store.create({
      path: 'knowledge/notes/idea.md',
      type: 'note',
      title: 'Idea',
      actor: 'agent:claude',
    });
    if (!created.ok) throw new Error(created.error.message);
    expect(created.value.commit).toBe(raw('rev-parse', 'HEAD').trim());
    expect(raw('log', '-1', '--format=%an|%s')).toBe(
      'agent:claude|Create note: knowledge/notes/idea.md\n',
    );
    expect(await git.pendingChanges()).toEqual([]);
  });

  it('commits each update as its own revision, readable later', async () => {
    const before = await readFile(join(root, ARCH), 'utf8');
    const stored = await store.read(ARCH);
    if (!stored.ok) throw new Error(stored.error.message);
    const updated = await store.update(ARCH, {
      expectedRevision: stored.value.revision,
      fields: { title: 'Renamed' },
      actor: 'agent:claude',
    });
    if (!updated.ok) throw new Error(updated.error.message);
    const history = await git.history(ARCH);
    expect(history.map((h) => h.author)).toEqual(['agent:claude', 'haversack']);
    const firstCommit = history[1]?.commit ?? '';
    expect(await git.fileAt(firstCommit, ARCH)).toBe(before);
  });

  it('does not commit when an update changes nothing', async () => {
    const stored = await store.read(ARCH);
    if (!stored.ok) throw new Error(stored.error.message);
    const head = raw('rev-parse', 'HEAD');
    const same = await store.update(ARCH, {
      expectedRevision: stored.value.revision,
      fields: { title: stored.value.document.meta.title },
    });
    expect(same.ok && same.value.commit).toBeFalsy();
    expect(raw('rev-parse', 'HEAD')).toBe(head);
  });

  it('commits an archive as one commit with the move', async () => {
    const stored = await store.read(ARCH);
    if (!stored.ok) throw new Error(stored.error.message);
    const archived = await store.archive(ARCH, stored.value.revision, 'user');
    if (!archived.ok) throw new Error(archived.error.message);
    // One commit holds the whole move (Git shows it as a rename).
    expect(raw('show', '--name-status', '--format=%s', 'HEAD').trim().split('\n')).toEqual([
      `Archive ${ARCH}`,
      '',
      `R100\t${ARCH}\t.trash/${ARCH}`,
    ]);
  });

  it('treats a human edit made before our write as a conflict, not a lost update', async () => {
    const stored = await store.read(ARCH);
    if (!stored.ok) throw new Error(stored.error.message);
    await writeFile(
      join(root, ARCH),
      `${await readFile(join(root, ARCH), 'utf8')}\nTyped by hand.\n`,
    );
    const result = await store.update(ARCH, {
      expectedRevision: stored.value.revision,
      fields: { title: 'X' },
    });
    expect(result.ok).toBe(false);
    // The human edit is committed as `user`, and nothing was lost.
    await git.commitPending({ actor: 'user' });
    expect(await readFile(join(root, ARCH), 'utf8')).toContain('Typed by hand.');
    expect(raw('log', '-1', '--format=%an').trim()).toBe('user');
  });

  it('refuses an invalid actor without writing', async () => {
    const result = await store.create({
      path: 'knowledge/notes/bad.md',
      type: 'note',
      title: 'Bad',
      actor: 'root',
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_request' } });
    expect(await git.pendingChanges()).toEqual([]);
  });

  it('keeps the file when the journal fails, and a sweep commits it later', async () => {
    const failing = new DocumentStore(root, {
      journal: {
        record: () => Promise.reject(new Error('disk full')),
        fileAt: () => Promise.resolve(null),
      },
    });
    const created = await failing.create({
      path: 'knowledge/notes/kept.md',
      type: 'note',
      title: 'Kept',
    });
    expect(created.ok).toBe(true);
    expect(created.ok && created.value.commit).toBeUndefined();
    expect(await git.pendingChanges()).toEqual(['knowledge/notes/kept.md']);
    expect(await git.commitPending({ actor: 'user' })).not.toBeNull();
  });
});

describe('DocumentStore.restore', () => {
  let store: DocumentStore;
  let original: string;
  let firstCommit: string;

  beforeEach(async () => {
    await git.init();
    store = new DocumentStore(root, { journal: git });
    original = await readFile(join(root, ARCH), 'utf8');
    firstCommit = raw('rev-parse', 'HEAD').trim();
  });

  /** Changes the title and returns the new revision. */
  async function change(title: string): Promise<string> {
    const stored = await store.read(ARCH);
    if (!stored.ok) throw new Error(stored.error.message);
    const updated = await store.update(ARCH, {
      expectedRevision: stored.value.revision,
      fields: { title },
    });
    if (!updated.ok) throw new Error(updated.error.message);
    return updated.value.revision;
  }

  it('puts an earlier version back as a new commit, with `updated` set to now', async () => {
    const revision = await change('Changed');
    const restored = await store.restore(ARCH, {
      commit: firstCommit,
      expectedRevision: revision,
      actor: 'user',
    });
    if (!restored.ok) throw new Error(restored.error.message);
    expect(restored.value.document.meta.title).toBe('Haversack Architecture');
    const text = await readFile(join(root, ARCH), 'utf8');
    expect(text).toContain('review_note: this unknown field must survive any update');
    expect(text).not.toBe(original); // `updated` moved on
    expect(restored.value.revision).toBe(computeRevision(text));
    expect(raw('log', '-1', '--format=%s').trim()).toBe(
      `Restore ${ARCH} to ${firstCommit.slice(0, 7)}`,
    );
    expect(raw('rev-list', '--count', 'HEAD').trim()).toBe('3');
  });

  it('checks the revision, and rejects bad hashes, missing history and unknown commits', async () => {
    const revision = await change('Changed');
    expect(
      await store.restore(ARCH, { commit: firstCommit, expectedRevision: 'stale' }),
    ).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await store.restore(ARCH, { commit: 'HEAD', expectedRevision: revision })).toMatchObject(
      { ok: false, error: { code: 'invalid_request' } },
    );
    expect(
      await store.restore('knowledge/notes/ghost.md', {
        commit: firstCommit,
        expectedRevision: revision,
      }),
    ).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(
      await new DocumentStore(root).restore(ARCH, {
        commit: firstCommit,
        expectedRevision: revision,
      }),
    ).toMatchObject({ ok: false, error: { code: 'invalid_request' } });
  });

  it('repairs a file that a human broke', async () => {
    await writeFile(join(root, ARCH), 'not a document at all');
    const revision = computeRevision('not a document at all');
    const restored = await store.restore(ARCH, { commit: firstCommit, expectedRevision: revision });
    expect(restored.ok).toBe(true);
    expect((await store.read(ARCH)).ok).toBe(true);
  });

  it('does nothing when the file already equals that version', async () => {
    const head = raw('rev-parse', 'HEAD');
    const restored = await store.restore(ARCH, {
      commit: firstCommit,
      expectedRevision: computeRevision(original),
    });
    expect(restored.ok).toBe(true);
    expect(raw('rev-parse', 'HEAD')).toBe(head);
  });
});

describe('DocumentStore in-flight marking', () => {
  it('holds the path while the write is recorded, and releases it afterwards', async () => {
    await git.init();
    const inFlight = new InFlight();
    const seen: boolean[] = [];
    const store = new DocumentStore(root, {
      inFlight,
      journal: {
        record: (change) => {
          seen.push(...change.paths.map((p) => inFlight.has(p)));
          return Promise.resolve(null);
        },
        fileAt: () => Promise.resolve(null),
      },
    });
    const created = await store.create({ path: 'knowledge/notes/f.md', type: 'note', title: 'F' });
    if (!created.ok) throw new Error(created.error.message);
    await store.archive('knowledge/notes/f.md', created.value.revision);
    expect(seen).toEqual([true, true, true]); // create; archive: source and trash path
    expect(inFlight.has('knowledge/notes/f.md')).toBe(false);
    expect(inFlight.has('.trash/knowledge/notes/f.md')).toBe(false);
  });
});
