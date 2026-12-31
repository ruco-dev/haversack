import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitRepository } from './git.js';

let base: string;
let remote: string;
let aDir: string;
let bDir: string;
let a: GitRepository;
let b: GitRepository;

const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t.invalid',
};

/** Runs git in a folder, for setup and assertions. */
function raw(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV });
}

/** Writes a file (creating folders) and commits it as `user` through the repository class. */
async function commitFile(
  repo: GitRepository,
  dir: string,
  path: string,
  content: string,
): Promise<void> {
  await mkdir(join(dir, path, '..'), { recursive: true });
  await writeFile(join(dir, path), content);
  await repo.commit({ paths: [path], message: `Write ${path}`, actor: 'user' });
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'haversack-sync-'));
  remote = join(base, 'remote.git');
  aDir = join(base, 'a');
  bDir = join(base, 'b');
  raw(base, 'init', '--bare', '-q', '-b', 'main', remote);
  await mkdir(aDir);
  a = new GitRepository(aDir);
  await a.init();
  await commitFile(a, aDir, 'knowledge/notes/shared.md', 'line1\nline2\nline3\n');
  raw(aDir, 'remote', 'add', 'origin', remote);
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

/** Makes a second computer: a clone of the remote. Call after A's first sync. */
function cloneB(): void {
  raw(base, 'clone', '-q', remote, bDir);
  b = new GitRepository(bDir);
}

describe('sync', () => {
  it('says so when there is no remote', async () => {
    const lonely = await mkdtemp(join(tmpdir(), 'haversack-lonely-'));
    try {
      const repo = new GitRepository(lonely);
      await repo.init();
      expect(await repo.remoteUrl()).toBeNull();
      expect(await repo.sync()).toEqual({ status: 'no_remote' });
    } finally {
      await rm(lonely, { recursive: true, force: true });
    }
  });

  it('sends everything on the first sync and then has nothing to do', async () => {
    expect(await a.remoteUrl()).toBe(remote);
    expect(await a.sync()).toEqual({ status: 'pushed', pushed: 2 });
    expect(raw(remote, 'rev-list', '--count', 'main').trim()).toBe('2');
    expect(await a.sync()).toEqual({ status: 'up_to_date' });
  });

  it('brings in a file added elsewhere, such as an inbox note from a phone', async () => {
    await a.sync();
    cloneB();
    await commitFile(b, bDir, 'inbox/idea.md', 'a thought from the phone');
    raw(bDir, 'push', '-q', 'origin', 'HEAD');

    expect(await a.sync()).toEqual({ status: 'pulled', pulled: 1, changed: ['inbox/idea.md'] });
    expect(await readFile(join(aDir, 'inbox/idea.md'), 'utf8')).toBe('a thought from the phone');
  });

  it('sends local commits when the remote has nothing new', async () => {
    await a.sync();
    await commitFile(a, aDir, 'knowledge/notes/new.md', 'new');
    expect(await a.sync()).toEqual({ status: 'pushed', pushed: 1 });
    expect(raw(remote, 'ls-tree', '-r', '--name-only', 'main')).toContain('knowledge/notes/new.md');
  });

  it('combines changes to different files on both sides, keeping a straight history', async () => {
    await a.sync();
    cloneB();
    await commitFile(b, bDir, 'inbox/from-b.md', 'b');
    raw(bDir, 'push', '-q', 'origin', 'HEAD');
    await commitFile(a, aDir, 'knowledge/notes/from-a.md', 'a');

    expect(await a.sync()).toEqual({
      status: 'merged',
      pulled: 1,
      pushed: 1,
      changed: ['inbox/from-b.md'],
    });
    expect(raw(aDir, 'rev-list', '--merges', '--count', 'HEAD').trim()).toBe('0');
    expect(raw(remote, 'ls-tree', '-r', '--name-only', 'main')).toContain(
      'knowledge/notes/from-a.md',
    );
    expect(await readFile(join(aDir, 'inbox/from-b.md'), 'utf8')).toBe('b');
  });

  it('combines edits to different parts of the same file', async () => {
    await a.sync();
    cloneB();
    await commitFile(b, bDir, 'knowledge/notes/shared.md', 'line1\nline2\nline3 changed by b\n');
    raw(bDir, 'push', '-q', 'origin', 'HEAD');
    await commitFile(a, aDir, 'knowledge/notes/shared.md', 'line1 changed by a\nline2\nline3\n');

    expect((await a.sync()).status).toBe('merged');
    expect(await readFile(join(aDir, 'knowledge/notes/shared.md'), 'utf8')).toBe(
      'line1 changed by a\nline2\nline3 changed by b\n',
    );
  });

  it('on a real conflict changes nothing, sends nothing, and names the file', async () => {
    await a.sync();
    cloneB();
    await commitFile(b, bDir, 'knowledge/notes/shared.md', 'line1\nB says this\nline3\n');
    raw(bDir, 'push', '-q', 'origin', 'HEAD');
    await commitFile(a, aDir, 'knowledge/notes/shared.md', 'line1\nA says this\nline3\n');
    const head = raw(aDir, 'rev-parse', 'HEAD');
    const remoteHead = raw(remote, 'rev-parse', 'main');

    expect(await a.sync()).toEqual({ status: 'conflict', files: ['knowledge/notes/shared.md'] });
    expect(raw(aDir, 'rev-parse', 'HEAD')).toBe(head);
    expect(raw(remote, 'rev-parse', 'main')).toBe(remoteHead);
    expect(await readFile(join(aDir, 'knowledge/notes/shared.md'), 'utf8')).toBe(
      'line1\nA says this\nline3\n',
    );
    expect(await a.pendingChanges()).toEqual([]);
    // No half-finished rebase is left behind.
    await expect(readFile(join(aDir, '.git/rebase-merge/head-name'))).rejects.toThrow();
  });

  it('keeps uncommitted edits through a pull', async () => {
    await a.sync();
    cloneB();
    await commitFile(b, bDir, 'inbox/x.md', 'x');
    raw(bDir, 'push', '-q', 'origin', 'HEAD');
    await writeFile(join(aDir, 'knowledge/notes/shared.md'), 'line1\nline2\nunsaved edit\n');

    expect((await a.sync()).status).toBe('pulled');
    expect(await readFile(join(aDir, 'knowledge/notes/shared.md'), 'utf8')).toBe(
      'line1\nline2\nunsaved edit\n',
    );
    expect(await a.pendingChanges()).toEqual(['knowledge/notes/shared.md']);
  });

  it('reports a failed fetch instead of hiding it', async () => {
    raw(aDir, 'remote', 'set-url', 'origin', join(base, 'does-not-exist.git'));
    await expect(a.sync()).rejects.toThrow(/git fetch/);
  });
});
