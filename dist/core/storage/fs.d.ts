/**
 * The revision of a file's content: the first 16 hex characters of its SHA-256.
 * Any change to any byte gives a different revision; 64 bits is plenty to detect edits.
 */
export declare function computeRevision(content: string | Uint8Array): string;
/** Why a repository path was refused. */
export type PathProblem = 'empty' | 'absolute' | 'escapes_root' | 'reserved' | 'not_markdown';
/** Checks a repository-relative path without touching the disk. */
export declare function checkRelativePath(path: string): PathProblem | null;
/**
 * Resolves a repository-relative Markdown path to an absolute one.
 *
 * Besides the textual checks in {@link checkRelativePath}, this follows symlinks on the
 * existing part of the path, so a link inside the repository cannot point a write outside it.
 *
 * @returns The absolute path, or the reason it was refused.
 */
export declare function resolveInside(root: string, path: string): Promise<{
    ok: true;
    absolute: string;
} | {
    ok: false;
    problem: PathProblem;
}>;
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
export declare function atomicWriteFile(absolutePath: string, content: string, options?: AtomicWriteOptions): Promise<void>;
/** True when `error` is a Node file-system error with the given code (e.g. `ENOENT`). */
export declare function isErrno(error: unknown, code: string): boolean;
/**
 * Runs async operations one at a time per key. Operations on different keys run in parallel.
 *
 * The revision check and the write in an update are two steps; this makes sure that, inside
 * this process, no other update to the same file slips in between them.
 */
export declare class KeyedLock {
    private readonly tails;
    /** Runs `task` after every earlier task for `key` has finished (successfully or not). */
    run<T>(key: string, task: () => Promise<T>): Promise<T>;
}
/**
 * The paths the store is writing right now. The file watcher skips them, so it never commits
 * a half-finished store operation as a human edit (the store commits its own writes).
 * Counted, so overlapping operations on the same path release it only when both are done.
 */
export declare class InFlight {
    private readonly counts;
    /** Marks a path as being written. */
    add(path: string): void;
    /** Releases one mark on a path. */
    delete(path: string): void;
    /** True while any operation is writing the path. */
    has(path: string): boolean;
}
