/** What the lock file says. */
export interface LockInfo {
    readonly pid: number;
    readonly port: number;
    /** ISO time the server started. */
    readonly started: string;
}
/** Another server already holds the lock. */
export declare class ServerLockError extends Error {
    readonly holder: LockInfo;
    constructor(holder: LockInfo);
}
/** A held lock. */
export interface ServerLock {
    /** Removes the lock, if it is still ours. Safe to call twice. */
    release(): Promise<void>;
}
/** Folder with the files that belong to this machine, not to the repository's content. */
export declare function stateDir(root: string): string;
/** Path of the lock file. */
export declare function lockPath(root: string): string;
/** The lock, if a live process holds it. */
export declare function readLiveLock(root: string): Promise<LockInfo | null>;
/**
 * Takes the lock for this process.
 *
 * @throws ServerLockError If a live process already holds it.
 */
export declare function acquireLock(root: string, port: number, now?: () => Date): Promise<ServerLock>;
