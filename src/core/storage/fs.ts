/**
 * Safe file-system primitives for the repository (spec §10).
 *
 * - {@link resolveInside}: turns a repository-relative path into an absolute one, refusing
 *   anything that could leave the repository (`..`, absolute paths, symlinks pointing outside).
 * - {@link atomicWriteFile}: a reader (or a crash) never sees a half-written file.
 * - {@link computeRevision}: the token used for optimistic locking (`expected_revision`).
 * - {@link KeyedLock}: runs operations on the same path one at a time.
 */
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { link, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** Top-level folders that hold internals, never knowledge. Not readable or writable by path. */
const RESERVED_ROOTS: ReadonlySet<string> = new Set(['.git', '.trash', '.haversack', '.skwyre']);

/**
 * The revision of a file's content: the first 16 hex characters of its SHA-256.
 * Any change to any byte gives a different revision; 64 bits is plenty to detect edits.
 */
export function computeRevision(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex').slice(0, 16);
}

/** Why a repository path was refused. */
export type PathProblem = 'empty' | 'absolute' | 'escapes_root' | 'reserved' | 'not_markdown';

/** Checks a repository-relative path without touching the disk. */
export function checkRelativePath(path: string): PathProblem | null {
  if (path === '' || path.includes('\0')) {
    return 'empty';
  }
  // Accept `/` only as a separator: a Windows-style path never means anything inside the repo.
  if (isAbsolute(path) || path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.includes('\\')) {
    return 'absolute';
  }
  const segments = path.split('/');
  if (segments.some((segment) => segment === '..' || segment === '.' || segment === '')) {
    return 'escapes_root';
  }
  if (RESERVED_ROOTS.has(segments[0] ?? '')) {
    return 'reserved';
  }
  return path.endsWith('.md') ? null : 'not_markdown';
}

/**
 * Resolves a repository-relative Markdown path to an absolute one.
 *
 * Besides the textual checks in {@link checkRelativePath}, this follows symlinks on the
 * existing part of the path, so a link inside the repository cannot point a write outside it.
 *
 * @returns The absolute path, or the reason it was refused.
 */
export async function resolveInside(
  root: string,
  path: string,
): Promise<{ ok: true; absolute: string } | { ok: false; problem: PathProblem }> {
  const problem = checkRelativePath(path);
  if (problem !== null) {
    return { ok: false, problem };
  }
  const absolute = resolve(root, path);
  const realRoot = await realpath(root);
  // Walk up to the nearest existing ancestor and compare its real location with the root.
  let ancestor = dirname(absolute);
  for (;;) {
    try {
      const real = await realpath(ancestor);
      const rel = relative(realRoot, real);
      if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        return { ok: false, problem: 'escapes_root' };
      }
      break;
    } catch (error) {
      if (!isErrno(error, 'ENOENT') || ancestor === dirname(ancestor)) {
        throw error;
      }
      ancestor = dirname(ancestor);
    }
  }
  return { ok: true, absolute };
}

/** Options for {@link atomicWriteFile}. */
export interface AtomicWriteOptions {
  /**
   * `true`: replace the file if it exists. `false`: fail with `EEXIST` if it exists, and never
   * touch the existing file. Defaults to `true`.
   */
  readonly overwrite?: boolean;
  /** Permission bits of the new file. Defaults to `0o644`, what an editor would create. */
  readonly mode?: number;
}

/**
 * Writes a file so that it appears all at once.
 *
 * The content goes to a temporary file in the same folder, is flushed to disk, and is then
 * moved into place. A crash leaves either the old file or the new one, never a mix.
 * With `overwrite: false` the move is a hard link, which fails instead of replacing, so two
 * writers creating the same path cannot both succeed.
 *
 * @throws Error With `code: 'EEXIST'` when `overwrite` is `false` and the file exists.
 */
export async function atomicWriteFile(
  absolutePath: string,
  content: string,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const { overwrite = true, mode = 0o644 } = options;
  await mkdir(dirname(absolutePath), { recursive: true });
  const temp = join(
    dirname(absolutePath),
    `.${basename(absolutePath)}.${randomBytes(6).toString('hex')}.tmp`,
  );
  // `wx`: never reuse a temp name.
  const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, mode);
  try {
    await handle.writeFile(content, 'utf8');
    await handle.sync();
  } catch (error) {
    await handle.close();
    await unlink(temp).catch(() => undefined);
    throw error;
  }
  await handle.close();
  try {
    if (overwrite) {
      await rename(temp, absolutePath);
    } else {
      await link(temp, absolutePath);
      await unlink(temp);
    }
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

/** True when `error` is a Node file-system error with the given code (e.g. `ENOENT`). */
export function isErrno(error: unknown, code: string): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === code;
}

/**
 * Runs async operations one at a time per key. Operations on different keys run in parallel.
 *
 * The revision check and the write in an update are two steps; this makes sure that, inside
 * this process, no other update to the same file slips in between them.
 */
export class KeyedLock {
  private readonly tails = new Map<string, Promise<unknown>>();

  /** Runs `task` after every earlier task for `key` has finished (successfully or not). */
  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const current = previous.then(task, task);
    // Keep the chain alive even when `task` fails, and clean up when nobody is waiting.
    const tail = current.catch(() => undefined);
    this.tails.set(key, tail);
    try {
      return await current;
    } finally {
      if (this.tails.get(key) === tail) {
        this.tails.delete(key);
      }
    }
  }
}

/**
 * The paths the store is writing right now. The file watcher skips them, so it never commits
 * a half-finished store operation as a human edit (the store commits its own writes).
 * Counted, so overlapping operations on the same path release it only when both are done.
 */
export class InFlight {
  private readonly counts = new Map<string, number>();

  /** Marks a path as being written. */
  add(path: string): void {
    this.counts.set(path, (this.counts.get(path) ?? 0) + 1);
  }

  /** Releases one mark on a path. */
  delete(path: string): void {
    const left = (this.counts.get(path) ?? 0) - 1;
    if (left > 0) {
      this.counts.set(path, left);
    } else {
      this.counts.delete(path);
    }
  }

  /** True while any operation is writing the path. */
  has(path: string): boolean {
    return this.counts.has(path);
  }
}
