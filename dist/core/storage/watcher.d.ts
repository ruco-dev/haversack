import type { SearchIndex } from '../indexing/search-index.js';
import { type SecretFinding } from '../security/secrets.js';
import type { InFlight } from './fs.js';
import type { GitRepository } from './git.js';
/** A changed file that was held back because it looks like it contains a secret. */
export interface QuarantinedFile {
    readonly path: string;
    readonly findings: readonly SecretFinding[];
}
/** What one synchronisation did. */
export interface SyncResult {
    /** Paths committed to Git as `user`. */
    readonly committed: readonly string[];
    /** The commit that holds them, or `null` if nothing was committed. */
    readonly commit: string | null;
    /** Paths whose index entries were refreshed or removed. */
    readonly indexed: readonly string[];
    /** Paths held back because of secrets. Not committed, not indexed. */
    readonly quarantined: readonly QuarantinedFile[];
    /** Paths skipped because the store was writing them; the watcher tries again shortly. */
    readonly deferred: readonly string[];
}
/** Options for {@link RepositoryWatcher}. */
export interface WatcherOptions {
    /** Absolute path of the repository folder. */
    readonly root: string;
    /** Where human edits are committed. Without it nothing is committed. */
    readonly git?: GitRepository;
    /** The index to keep current. Without it nothing is indexed. */
    readonly index?: SearchIndex;
    /** Share this with the `DocumentStore` so its writes are left alone. */
    readonly inFlight?: InFlight;
    /** How long a file must stay quiet before it is processed. Defaults to 300 ms. */
    readonly debounceMs?: number;
    /** Called after every synchronisation that did something. */
    readonly onSync?: (result: SyncResult) => void;
    /** Called when a synchronisation fails. The watcher keeps running. */
    readonly onError?: (error: unknown) => void;
}
/** Watches one repository. */
export declare class RepositoryWatcher {
    private readonly options;
    private watcher;
    private timer;
    private readonly touched;
    /** Files held back for secrets; looked at again every pass, so a fixed one is picked up. */
    private readonly held;
    private readonly reported;
    private queue;
    private readonly debounceMs;
    constructor(options: WatcherOptions);
    /** Starts watching. Resolves when the watcher is ready to see changes. */
    start(): Promise<void>;
    /** Stops watching and finishes any synchronisation in progress. */
    stop(): Promise<void>;
    /**
     * Processes every pending change now. Safe to call at any time, including at start-up to
     * catch up on edits made while Haversack was not running.
     */
    syncNow(): Promise<SyncResult>;
    /** Waits for a quiet moment, then synchronises. Every new event restarts the wait. */
    private schedule;
    /** One synchronisation. */
    private sync;
    /** Reads a file and scans it. A missing or unreadable file has no findings. */
    private findSecrets;
    /**
     * True when a result is worth telling the caller about. A file held back is reported when it
     * first appears or its findings change, not on every pass.
     */
    private isNews;
}
