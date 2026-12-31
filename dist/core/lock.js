/**
 * The server lock (Phase 2b, Step 3): exactly one process writes a repository.
 *
 * `haversack serve` takes `<repo>/.haversack/server.lock` while it runs. Anything else that wants to
 * change the repository (the stdio bridge, `haversack sync`, `haversack reindex`) looks at the lock
 * first and, when a server holds it, asks that server to do the work instead of racing it.
 *
 * A lock whose process is gone (a crash, a power cut) is stale and is taken over. `.haversack/`
 * is git-ignored, so the lock never travels to GitHub.
 */
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isErrno } from './storage/fs.js';
/** Another server already holds the lock. */
export class ServerLockError extends Error {
    holder;
    constructor(holder) {
        super(`A Haversack server is already running for this repository (pid ${String(holder.pid)}, port ${String(holder.port)}).`);
        this.holder = holder;
        this.name = 'ServerLockError';
    }
}
/** Folder with the files that belong to this machine, not to the repository's content. */
export function stateDir(root) {
    return join(root, '.haversack');
}
/** Path of the lock file. */
export function lockPath(root) {
    return join(stateDir(root), 'server.lock');
}
/** Whether a process with this id exists. */
function isAlive(pid) {
    try {
        process.kill(pid, 0); // Signal 0 only checks.
        return true;
    }
    catch (error) {
        // EPERM: it exists but belongs to someone else.
        return isErrno(error, 'EPERM');
    }
}
/** Reads a lock file. `null` when it is missing or not a lock. */
async function readLockFile(root) {
    let text;
    try {
        text = await readFile(lockPath(root), 'utf8');
    }
    catch (error) {
        if (isErrno(error, 'ENOENT')) {
            return null;
        }
        throw error;
    }
    try {
        const value = JSON.parse(text);
        if (Number.isInteger(value.pid) &&
            Number.isInteger(value.port) &&
            typeof value.started === 'string') {
            return value;
        }
    }
    catch {
        // Falls through: a damaged lock is treated as stale.
    }
    return null;
}
/** The lock, if a live process holds it. */
export async function readLiveLock(root) {
    const lock = await readLockFile(root);
    return lock !== null && isAlive(lock.pid) ? lock : null;
}
/**
 * Takes the lock for this process.
 *
 * @throws ServerLockError If a live process already holds it.
 */
export async function acquireLock(root, port, now = () => new Date()) {
    await mkdir(stateDir(root), { recursive: true });
    const info = { pid: process.pid, port, started: now().toISOString() };
    // Two tries: the second one follows the removal of a stale lock.
    for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
            // `wx` fails if the file exists, so two servers cannot both win.
            await writeFile(lockPath(root), `${JSON.stringify(info)}\n`, { flag: 'wx', mode: 0o600 });
            let released = false;
            return {
                async release() {
                    if (released) {
                        return;
                    }
                    released = true;
                    const current = await readLockFile(root);
                    if (current?.pid === process.pid) {
                        await unlink(lockPath(root)).catch(() => undefined);
                    }
                },
            };
        }
        catch (error) {
            if (!isErrno(error, 'EEXIST')) {
                throw error;
            }
            const holder = await readLockFile(root);
            if (holder !== null && isAlive(holder.pid)) {
                throw new ServerLockError(holder);
            }
            await unlink(lockPath(root)).catch(() => undefined); // Stale: take it over.
        }
    }
    throw new Error('Could not take the server lock: another process keeps creating it.');
}
//# sourceMappingURL=lock.js.map