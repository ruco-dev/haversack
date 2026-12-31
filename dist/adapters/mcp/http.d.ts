import type { AuditLog } from '../../core/audit/index.js';
import type { ConversationActions, ConversationStore } from '../../core/conversations/index.js';
import type { SearchIndex } from '../../core/indexing/search-index.js';
import type { ClientRegistry } from '../../core/security/clients.js';
import type { DocumentStore } from '../../core/storage/store.js';
/**
 * Work that only programs on this Mac may ask the server to do (Step 3), so that `haversack sync`
 * and `haversack reindex` do not become a second writer while the server runs.
 */
export interface LocalActions {
    /** Commits hand edits, syncs with the remote and reindexes. The result is sent back as JSON. */
    sync(): Promise<unknown>;
    /** Brings the index up to date, or rebuilds it. The result is sent back as JSON. */
    reindex(rebuild: boolean): Promise<unknown>;
    /** The user's own conversation commands (status, backup, export, delete). */
    readonly conversations?: ConversationActions;
}
/** Options for {@link startHttpServer}. */
export interface HttpServerOptions {
    readonly root: string;
    readonly store: DocumentStore;
    readonly index: SearchIndex;
    /** Where conversations are kept; without it the conversation tools are not offered. */
    readonly conversations?: ConversationStore;
    readonly registry: ClientRegistry;
    /** TCP port. `0` lets the system choose (tests). */
    readonly port: number;
    /** Public host names the server answers to, besides the local ones (the Tailscale name). */
    readonly publicHosts?: readonly string[];
    /** A session idle for longer than this is closed. Defaults to 30 minutes. */
    readonly idleMs?: number;
    /** How often idle and revoked sessions are looked for. Defaults to one minute. */
    readonly sweepMs?: number;
    /** Largest request body accepted. Defaults to 1 MiB. */
    readonly maxBodyBytes?: number;
    /** Failed attempts, within `failureWindowMs`, that lock the door. Defaults to 10. */
    readonly failureLimit?: number;
    /** The window above, and how long the door stays locked. Defaults to 5 minutes. */
    readonly failureWindowMs?: number;
    /** The current time in milliseconds. Tests pass their own. */
    readonly now?: () => number;
    /** Where tool calls, refused requests and revocations are recorded. */
    readonly audit?: AuditLog;
    /**
     * Receives one line per request once it is answered: method, path (no query string), status and
     * the client's self-declared program name. Never tokens, headers or bodies.
     */
    readonly accessLog?: (line: string) => void;
    /** What `/local/*` may do. Without it those paths do not exist. */
    readonly local?: LocalActions;
    /** Called with unexpected errors (never with tokens). */
    readonly onError?: (error: unknown) => void;
}
/** A running server. */
export interface RunningHttpServer {
    /** The port it listens on. */
    readonly port: number;
    /** How many sessions are open. */
    sessionCount(): number;
    /** Closes idle sessions and those of revoked clients. Also runs on a timer. */
    sweep(): Promise<void>;
    /** Stops listening and closes every session. */
    close(): Promise<void>;
}
/** Starts the server. It is ready to accept connections when this resolves. */
export declare function startHttpServer(options: HttpServerOptions): Promise<RunningHttpServer>;
