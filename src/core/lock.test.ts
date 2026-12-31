import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { acquireLock, lockPath, readLiveLock, ServerLockError } from './lock.js';

/** A process id that no machine uses: far above any pid limit. */
const DEAD_PID = 2_000_000_000;

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'haversack-lock-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Writes a lock file as another process would have left it. */
async function plantLock(pid: number, port = 8790): Promise<void> {
  await mkdir(join(root, '.haversack'), { recursive: true });
  await writeFile(lockPath(root), JSON.stringify({ pid, port, started: '2026-12-11T10:00:00Z' }));
}

describe('server lock', () => {
  it('records pid, port and start time, readable only by the owner', async () => {
    const lock = await acquireLock(root, 8790, () => new Date('2026-12-11T12:00:00Z'));
    expect(JSON.parse(await readFile(lockPath(root), 'utf8'))).toEqual({
      pid: process.pid,
      port: 8790,
      started: '2026-12-11T12:00:00.000Z',
    });
    expect((await stat(lockPath(root))).mode & 0o777).toBe(0o600);
    expect(await readLiveLock(root)).toMatchObject({ pid: process.pid, port: 8790 });
    await lock.release();
  });

  it('refuses a second server while the first is alive', async () => {
    const first = await acquireLock(root, 8790);
    await expect(acquireLock(root, 8791)).rejects.toBeInstanceOf(ServerLockError);
    // The first lock is untouched.
    expect(await readLiveLock(root)).toMatchObject({ port: 8790 });
    await first.release();
  });

  it('takes over a lock left by a process that is gone', async () => {
    await plantLock(DEAD_PID);
    expect(await readLiveLock(root)).toBeNull();
    const lock = await acquireLock(root, 8791);
    expect(await readLiveLock(root)).toMatchObject({ pid: process.pid, port: 8791 });
    await lock.release();
  });

  it('treats a damaged lock file as stale', async () => {
    await mkdir(join(root, '.haversack'), { recursive: true });
    await writeFile(lockPath(root), 'not json');
    expect(await readLiveLock(root)).toBeNull();
    const lock = await acquireLock(root, 8790);
    await lock.release();
  });

  it('releases only a lock that is still its own, and can be released twice', async () => {
    const lock = await acquireLock(root, 8790);
    await lock.release();
    await expect(stat(lockPath(root))).rejects.toThrow();
    await lock.release();

    // Someone else's lock appears after ours was taken over: releasing must not remove it.
    const mine = await acquireLock(root, 8790);
    await plantLock(process.ppid, 9999);
    await mine.release();
    expect(await readLiveLock(root)).toMatchObject({ port: 9999 });
  });

  it('has no lock to read when none was taken', async () => {
    expect(await readLiveLock(root)).toBeNull();
  });
});
