import { SearchIndex, type ReindexResult } from '../../core/indexing/search-index.js';
import { GitRepository, type GitSyncResult } from '../../core/storage/git.js';
import { RepositoryWatcher, type SyncResult } from '../../core/storage/watcher.js';
/** What a command may use from its surroundings. */
export interface CliContext {
    /** The folder the program was started in. */
    readonly cwd: string;
    /** Prints a line to the normal output. */
    readonly out: (line: string) => void;
    /** Prints a line to the error output. */
    readonly err: (line: string) => void;
    /** Piped input, or `null` when the program is run from a terminal. */
    readonly readStdin: () => Promise<string | null>;
    /** The current time. */
    readonly now: () => Date;
}
/** Exit codes: 0 fine, 1 something failed, 2 needs a person's attention (conflict, secret). */
export type ExitCode = 0 | 1 | 2;
/** An error to show the user plainly, without a stack trace. */
export declare class CliError extends Error {
    readonly exitCode: ExitCode;
    constructor(message: string, exitCode?: ExitCode);
}
/** Options every command accepts. */
export declare const COMMON_OPTIONS: {
    readonly repo: {
        readonly type: "string";
    };
    readonly json: {
        readonly type: "boolean";
        readonly default: false;
    };
};
/** Prints a value as JSON. */
export declare function printJson(ctx: CliContext, value: unknown): void;
/**
 * Finds the repository: the `--repo` folder or `$HAVERSACK_REPO`, else the nearest folder above
 * the current one that has `.git` and a `knowledge/` folder.
 */
export declare function findRepository(ctx: CliContext, explicit: string | undefined): Promise<string>;
/** `haversack init [path]` */
export declare function initCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode>;
/** A running server for this repository, and the token that proves we are local. */
export interface LocalServer {
    readonly port: number;
    readonly token: string;
}
/**
 * The server that holds this repository, if one is running and answers.
 *
 * While one runs it is the only writer, so commands that would change the repository ask it to
 * do the work. `null` means: no server, so do it here as before.
 */
export declare function findLocalServer(root: string): Promise<LocalServer | null>;
/** Asks the running server to do `path` and returns its answer. */
export declare function askLocalServer<T>(server: LocalServer, path: string, body: unknown): Promise<T>;
/** `haversack reindex [--rebuild]` */
export declare function reindexCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode>;
/** `haversack search <query…>` */
export declare function searchCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode>;
/** `haversack status` */
export declare function statusCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode>;
/** A short file-name-safe version of a text. */
export declare function slugify(text: string): string;
/** `haversack inbox add|list` */
export declare function inboxCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode>;
/** `haversack remote set <url>` */
export declare function remoteCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode>;
/** What one `haversack sync` did. */
export interface SyncOutcome {
    readonly local: SyncResult;
    readonly remote: GitSyncResult;
    readonly reindexed: ReindexResult;
}
/**
 * The three steps of a sync, on objects the caller owns (the server passes its own).
 *
 * 1. Commit edits made by hand (secrets are held back), so they travel too.
 * 2. Bring in and send.
 * 3. Whatever arrived must be searchable.
 */
export declare function syncRepository(parts: {
    readonly git: GitRepository;
    readonly watcher: RepositoryWatcher;
    readonly index: SearchIndex;
}): Promise<SyncOutcome>;
/** `haversack sync` */
export declare function syncCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode>;
/**
 * `haversack mcp`: serves the repository to an AI agent over standard input and output.
 *
 * Standard output belongs to the protocol, so nothing else may be printed there: messages go
 * to the error output. Runs until the agent closes the connection.
 */
export declare function mcpCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode>;
/**
 * `haversack serve [--port 8790] [--public-host <name>]`: serves the repository over HTTP to the
 * clients created with `haversack client add`. It listens on 127.0.0.1 only; use Tailscale to
 * reach it from other devices. Runs until stopped (Ctrl+C).
 */
export declare function serveCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode>;
/**
 * `haversack client add <name> [--read-only] | list | revoke <name>`
 *
 * Clients are the devices and apps allowed to use a Haversack server over the network. They are
 * kept in the user's configuration folder, not in the data repository. The token is printed
 * once, when the client is created.
 */
export declare function clientCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode>;
/** `haversack audit [--client <name>] [--last 50]`: what the clients did, newest last. */
export declare function auditCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode>;
