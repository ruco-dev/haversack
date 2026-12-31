import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SearchIndex } from '../indexing/search-index.js';
import { FIXTURE_REPO } from '../../../test/helpers.js';
import { InFlight } from './fs.js';
import { GitRepository } from './git.js';
import { DocumentStore } from './store.js';
import { RepositoryWatcher, type SyncResult } from './watcher.js';

const TRAVEL = 'knowledge/notes/travel-plans-2027.md';
const AWS = 'AKIA' + 'IOSFODNN7EXAMPLE';

let root: string;
let git: GitRepository;
let index: SearchIndex;
let inFlight: InFlight;
let watcher: RepositoryWatcher;
let syncs: SyncResult[];
let errors: unknown[];

/** Runs a plain git command in the test repository, for assertions. */
function raw(...args: string[]): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
}

/** Waits until `condition` is true, or fails after a few seconds. */
async function waitFor(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for: ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Gives the watcher time to react, for tests that expect it to do nothing. */
const settle = (ms = 400): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'haversack-watch-'));
  await cp(FIXTURE_REPO, root, { recursive: true });
  git = new GitRepository(root);
  await git.init();
  index = new SearchIndex(root, ':memory:');
  await index.reindex();
  inFlight = new InFlight();
  syncs = [];
  errors = [];
  watcher = new RepositoryWatcher({
    root,
    git,
    index,
    inFlight,
    debounceMs: 60,
    onSync: (result) => syncs.push(result),
    onError: (error) => errors.push(error),
  });
});

afterEach(async () => {
  await watcher.stop();
  index.close();
  await rm(root, { recursive: true, force: true });
  expect(errors).toEqual([]);
});

describe('syncNow', () => {
  it('commits edits made while nothing was watching, as `user`, and refreshes the index', async () => {
    await writeFile(
      join(root, TRAVEL),
      `${await readFile(join(root, TRAVEL), 'utf8')}\nAlso Porto.\n`,
    );
    const result = await watcher.syncNow();
    expect(result.committed).toEqual([TRAVEL]);
    expect(result.indexed).toEqual([TRAVEL]);
    expect(raw('log', '-1', '--format=%an|%cn|%s')).toBe(`user|haversack|Edit ${TRAVEL}\n`);
    expect(index.search('porto').map((h) => h.path)).toEqual([TRAVEL]);
    expect(await git.pendingChanges()).toEqual([]);
  });

  it('does nothing when nothing changed', async () => {
    const head = raw('rev-parse', 'HEAD');
    const result = await watcher.syncNow();
    expect(result).toMatchObject({ committed: [], commit: null, indexed: [], quarantined: [] });
    expect(raw('rev-parse', 'HEAD')).toBe(head);
    expect(syncs).toEqual([]);
  });

  it('commits several files together and handles new and deleted ones', async () => {
    await writeFile(join(root, 'knowledge/notes/new.md'), 'x');
    await rm(join(root, TRAVEL));
    const result = await watcher.syncNow();
    expect([...result.committed].sort()).toEqual(['knowledge/notes/new.md', TRAVEL].sort());
    expect(raw('log', '-1', '--format=%s').trim()).toBe('Edit 2 files');
    expect(index.search('kyoto')).toEqual([]);
  });

  it('holds back a file with a secret: not committed, not indexed, reported once', async () => {
    const original = await readFile(join(root, TRAVEL), 'utf8');
    const head = raw('rev-parse', 'HEAD');
    await writeFile(join(root, TRAVEL), `${original}\nkey ${AWS}\n`);

    const first = await watcher.syncNow();
    expect(first.quarantined).toEqual([
      {
        path: TRAVEL,
        findings: [
          {
            rule: 'aws-access-key',
            line: expect.any(Number) as number,
            preview: expect.any(String) as string,
          },
        ],
      },
    ]);
    expect(first.committed).toEqual([]);
    expect(raw('rev-parse', 'HEAD')).toBe(head);
    expect(index.search('kyoto')).toEqual([]); // no longer searchable, so the secret cannot leak
    expect(JSON.stringify(first)).not.toContain(AWS);
    expect(syncs).toHaveLength(1);

    await watcher.syncNow(); // same file, same findings: not news again
    expect(syncs).toHaveLength(1);

    await writeFile(join(root, TRAVEL), original); // the person removed the secret
    const fixed = await watcher.syncNow();
    expect(fixed.quarantined).toEqual([]);
    expect(index.search('kyoto').map((h) => h.path)).toEqual([TRAVEL]);
  });

  it('commits the clean files and holds back only the one with the secret', async () => {
    await writeFile(join(root, 'knowledge/notes/ok.md'), 'fine');
    await writeFile(join(root, 'knowledge/notes/bad.md'), `key ${AWS}`);
    const result = await watcher.syncNow();
    expect(result.committed).toEqual(['knowledge/notes/ok.md']);
    expect(result.quarantined.map((q) => q.path)).toEqual(['knowledge/notes/bad.md']);
    expect(await git.pendingChanges()).toEqual(['knowledge/notes/bad.md']);
  });

  it('skips paths the store is writing, and commits them once it is done', async () => {
    await writeFile(join(root, TRAVEL), 'changed by hand');
    inFlight.add(TRAVEL);
    const busy = await watcher.syncNow();
    expect(busy.deferred).toEqual([TRAVEL]);
    expect(busy.committed).toEqual([]);

    inFlight.delete(TRAVEL);
    const done = await watcher.syncNow();
    expect(done.committed).toEqual([TRAVEL]);
  });

  it('works without Git or without an index', async () => {
    const onlyIndex = new RepositoryWatcher({ root, index });
    await writeFile(
      join(root, 'knowledge/notes/solo.md'),
      '---\nid: note_01M7G2DHM0V40J8YM54W3BFHD7\ntitle: Solo\ntype: note\ncreated: 2026-12-02T10:00:00Z\nupdated: 2026-12-02T10:00:00Z\n---\nSolo text\n',
    );
    onlyIndex['touched'].add('knowledge/notes/solo.md');
    expect((await onlyIndex.syncNow()).indexed).toEqual(['knowledge/notes/solo.md']);
    expect(index.search('solo').length).toBe(1);

    const onlyGit = new RepositoryWatcher({ root, git });
    expect((await onlyGit.syncNow()).committed).toEqual(['knowledge/notes/solo.md']);
  });
});

describe('watching', () => {
  beforeEach(async () => {
    await watcher.start();
  });

  it('notices a file edited in an editor, commits it and updates the index', async () => {
    await writeFile(
      join(root, TRAVEL),
      `${await readFile(join(root, TRAVEL), 'utf8')}\nAlso Porto.\n`,
    );
    await waitFor(() => index.search('porto').length === 1, 'the index to learn about "Porto"');
    await waitFor(() => raw('log', '-1', '--format=%an').trim() === 'user', 'the commit');
    expect(raw('log', '-1', '--format=%s').trim()).toBe(`Edit ${TRAVEL}`);
  });

  it('notices new and deleted files', async () => {
    await writeFile(
      join(root, 'knowledge/notes/zz.md'),
      '---\nid: note_01M7G2DHM0V40J8YM54W3BFHD8\ntitle: Zzz note\ntype: note\ncreated: 2026-12-02T10:00:00Z\nupdated: 2026-12-02T10:00:00Z\n---\nSleepy\n',
    );
    await waitFor(() => index.search('sleepy').length === 1, 'the new file to be indexed');
    await rm(join(root, 'knowledge/notes/zz.md'));
    await waitFor(() => index.search('sleepy').length === 0, 'the deleted file to leave the index');
    await waitFor(
      () => raw('ls-files', 'knowledge/notes/zz.md').trim() === '',
      'the deletion to be committed',
    );
  });

  it('turns a burst of saves into one commit', async () => {
    const before = Number(raw('rev-list', '--count', 'HEAD'));
    for (const n of [1, 2, 3, 4, 5]) {
      await writeFile(join(root, TRAVEL), `save ${String(n)}`);
    }
    await waitFor(() => Number(raw('rev-list', '--count', 'HEAD')) > before, 'a commit');
    await settle();
    expect(Number(raw('rev-list', '--count', 'HEAD'))).toBe(before + 1);
  });

  it('does not steal the store’s own writes: one commit, by the agent', async () => {
    const store = new DocumentStore(root, { journal: git, inFlight });
    const before = Number(raw('rev-list', '--count', 'HEAD'));
    const created = await store.create({
      path: 'knowledge/notes/agent-note.md',
      type: 'note',
      title: 'Agent note',
      body: 'Written by the agent.\n',
      actor: 'agent:claude',
    });
    expect(created.ok).toBe(true);
    await waitFor(
      () => index.search('agent note').length === 1,
      'the index to learn about the new note',
    );
    await settle();
    expect(Number(raw('rev-list', '--count', 'HEAD'))).toBe(before + 1);
    expect(raw('log', '-1', '--format=%an').trim()).toBe('agent:claude');
  });

  it('ignores hidden folders, temporary files and non-document files', async () => {
    const head = raw('rev-parse', 'HEAD');
    await writeFile(join(root, 'knowledge/notes/.half.md.abc.tmp'), 'half');
    await writeFile(join(root, '.haversack-note.md'), 'hidden');
    await settle();
    expect(raw('rev-parse', 'HEAD')).toBe(head);
    expect(syncs).toEqual([]);
  });

  it('stops reacting after stop()', async () => {
    await watcher.stop();
    const head = raw('rev-parse', 'HEAD');
    await writeFile(join(root, TRAVEL), 'after stop');
    await settle();
    expect(raw('rev-parse', 'HEAD')).toBe(head);
  });
});
