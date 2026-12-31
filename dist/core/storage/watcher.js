/**
 * The repository watcher (spec §2.5, §10.3): notices files changed outside Haversack (for example
 * a person editing in Obsidian) and brings everything else up to date.
 *
 * For every settled change it:
 * 1. scans the file for secrets; a file that has one is **held back**: not committed, not
 *    indexed, and reported (spec §11.6);
 * 2. commits the other changes to Git as the actor `user`;
 * 3. refreshes the search index for the files that changed.
 *
 * It never touches a path the document store is writing at that moment (`InFlight`): the store
 * commits its own writes, with the right author, and the watcher must not steal them.
 * `syncNow()` does the same work on demand, which also catches up on edits made while Haversack
 * was not running.
 */
import { watch } from 'chokidar';
import { readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { scanForSecrets } from '../security/secrets.js';
/** Whether a repository path is something the index reads: documents, instructions, Skills. */
function isIndexable(path) {
    if (path.startsWith('knowledge/') || path.startsWith('instructions/')) {
        return path.endsWith('.md');
    }
    return /^skills\/[^/]+\/SKILL\.md$/.test(path);
}
/** Whether the watcher should ignore a repository-relative path entirely. */
function isIgnored(path) {
    return path.split('/').some((segment) => segment.startsWith('.')) || path.endsWith('.tmp');
}
/** Watches one repository. */
export class RepositoryWatcher {
    options;
    watcher;
    timer;
    touched = new Set();
    /** Files held back for secrets; looked at again every pass, so a fixed one is picked up. */
    held = new Set();
    reported = new Map();
    queue = Promise.resolve();
    debounceMs;
    constructor(options) {
        this.options = options;
        this.debounceMs = options.debounceMs ?? 300;
    }
    /** Starts watching. Resolves when the watcher is ready to see changes. */
    async start() {
        if (this.watcher !== undefined) {
            return;
        }
        const { root } = this.options;
        const watcher = watch(root, {
            ignoreInitial: true,
            persistent: true,
            ignored: (path) => {
                const rel = relative(root, path).split(sep).join('/');
                return rel !== '' && !rel.startsWith('..') && isIgnored(rel);
            },
        });
        const note = (absolute) => {
            const rel = relative(root, absolute).split(sep).join('/');
            if (!rel.startsWith('..') && !isIgnored(rel)) {
                this.touched.add(rel);
                this.schedule();
            }
        };
        watcher.on('add', note).on('change', note).on('unlink', note);
        watcher.on('error', (error) => {
            this.options.onError?.(error);
        });
        await new Promise((resolve) => {
            watcher.once('ready', () => {
                resolve();
            });
        });
        this.watcher = watcher;
    }
    /** Stops watching and finishes any synchronisation in progress. */
    async stop() {
        if (this.timer !== undefined) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
        const watcher = this.watcher;
        this.watcher = undefined;
        await watcher?.close();
        await this.queue.catch(() => undefined);
    }
    /**
     * Processes every pending change now. Safe to call at any time, including at start-up to
     * catch up on edits made while Haversack was not running.
     */
    syncNow() {
        const run = this.queue.then(() => this.sync());
        this.queue = run.catch(() => undefined);
        return run;
    }
    /** Waits for a quiet moment, then synchronises. Every new event restarts the wait. */
    schedule() {
        if (this.timer !== undefined) {
            clearTimeout(this.timer);
        }
        this.timer = setTimeout(() => {
            this.timer = undefined;
            this.syncNow().then((result) => {
                if (result.deferred.length > 0) {
                    this.schedule(); // the store was busy with these; look again
                }
            }, (error) => this.options.onError?.(error));
        }, this.debounceMs);
    }
    /** One synchronisation. */
    async sync() {
        const { root, git, index, inFlight } = this.options;
        // What changed: whatever Git says is uncommitted, plus what the watcher saw
        // (the store's own writes are already committed but still need indexing).
        const changed = new Set([...this.touched, ...this.held]);
        this.touched.clear();
        if (git !== undefined) {
            for (const path of await git.pendingChanges()) {
                if (!isIgnored(path)) {
                    changed.add(path);
                }
            }
        }
        const deferred = [];
        const quarantined = [];
        const ready = [];
        for (const path of [...changed].sort()) {
            if (inFlight?.has(path) === true) {
                deferred.push(path);
                this.touched.add(path);
                continue;
            }
            const findings = await this.findSecrets(root, path);
            if (findings.length > 0) {
                quarantined.push({ path, findings });
                this.held.add(path);
                continue;
            }
            this.held.delete(path);
            ready.push(path);
        }
        let commit = null;
        let committed = [];
        if (git !== undefined) {
            // Only files Git sees as changed go into the commit; the others were committed already.
            const pending = new Set(await git.pendingChanges());
            committed = ready.filter((path) => pending.has(path));
            if (committed.length > 0) {
                const message = committed.length === 1
                    ? `Edit ${committed[0] ?? ''}`
                    : `Edit ${String(committed.length)} files`;
                commit = await git.commit({ paths: committed, message, actor: 'user' });
            }
        }
        const indexed = [];
        if (index !== undefined) {
            for (const { path } of quarantined) {
                if (isIndexable(path)) {
                    index.forget(path); // a secret must not stay searchable
                }
            }
            for (const path of ready.filter(isIndexable)) {
                await index.refreshFile(path);
                indexed.push(path);
            }
        }
        const result = { committed, commit, indexed, quarantined, deferred };
        if (this.isNews(result)) {
            this.options.onSync?.(result);
        }
        return result;
    }
    /** Reads a file and scans it. A missing or unreadable file has no findings. */
    async findSecrets(root, path) {
        if (!path.endsWith('.md')) {
            return [];
        }
        try {
            return scanForSecrets(await readFile(join(root, path), 'utf8'));
        }
        catch {
            return [];
        }
    }
    /**
     * True when a result is worth telling the caller about. A file held back is reported when it
     * first appears or its findings change, not on every pass.
     */
    isNews(result) {
        const keys = new Set(result.quarantined.map((q) => q.path));
        for (const path of this.reported.keys()) {
            if (!keys.has(path)) {
                this.reported.delete(path); // fixed or deleted: report it again if it comes back
            }
        }
        let newQuarantine = false;
        for (const { path, findings } of result.quarantined) {
            const key = findings.map((f) => `${f.rule}:${String(f.line)}:${f.preview}`).join('|');
            if (this.reported.get(path) !== key) {
                this.reported.set(path, key);
                newQuarantine = true;
            }
        }
        return result.committed.length > 0 || result.indexed.length > 0 || newQuarantine;
    }
}
//# sourceMappingURL=watcher.js.map