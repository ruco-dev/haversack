/** Who made a change: \`user\`, \`haversack\`, or \`agent:<client>\`. */
export type Actor = string;
/** True when `value` is a valid {@link Actor}. */
export declare function isActor(value: string): boolean;
/** A Git command failed. */
export declare class GitCommandError extends Error {
    readonly args: readonly string[];
    readonly stderr: string;
    readonly exitCode: number | null;
    constructor(args: readonly string[], stderr: string, exitCode: number | null);
}
/** One entry of a file's history. */
export interface HistoryEntry {
    /** Full commit hash. */
    readonly commit: string;
    /** The actor that made the change. */
    readonly author: string;
    /** When, as an ISO 8601 timestamp. */
    readonly date: string;
    /** First line of the commit message. */
    readonly subject: string;
}
/** What a {@link GitRepository.sync} did. */
export type GitSyncResult = 
/** The repository has no `origin` remote. Add one with `git remote add origin <url>`. */
{
    readonly status: 'no_remote';
} | {
    readonly status: 'up_to_date';
}
/** Local commits were sent to the remote. */
 | {
    readonly status: 'pushed';
    readonly pushed: number;
}
/** Remote commits were brought in. `changed` lists the files they touched. */
 | {
    readonly status: 'pulled';
    readonly pulled: number;
    readonly changed: readonly string[];
}
/** Both sides had new commits: remote ones were brought in first, then ours sent. */
 | {
    readonly status: 'merged';
    readonly pulled: number;
    readonly pushed: number;
    readonly changed: readonly string[];
}
/** Both sides changed the same lines. Nothing was changed or sent; these files need a person. */
 | {
    readonly status: 'conflict';
    readonly files: readonly string[];
};
/** What to commit. */
export interface CommitInput {
    /** Repository-relative paths; added, modified or deleted files. Others are left alone. */
    readonly paths: readonly string[];
    readonly message: string;
    readonly actor: Actor;
}
/** A Git repository that holds the Haversack files. */
export declare class GitRepository {
    readonly root: string;
    private readonly gitBinary;
    private readonly lock;
    /**
     * @param root Absolute path of the repository folder.
     * @param gitBinary The `git` executable. Defaults to `git` on the PATH.
     */
    constructor(root: string, gitBinary?: string);
    /** True when the folder is already a Git repository. */
    isInitialized(): Promise<boolean>;
    /**
     * Makes the folder a Git repository, if it is not one: creates `.git`, a `.gitignore`, and
     * a first commit holding whatever files are already there.
     *
     * @returns `true` when the repository was created, `false` when it already existed.
     */
    init(): Promise<boolean>;
    /**
     * Commits changes to the given paths, and only those, in one commit.
     * Paths with no changes are ignored.
     *
     * @returns The new commit's hash, or `null` when none of the paths had changes.
     */
    commit(input: CommitInput): Promise<string | null>;
    /** Same as {@link commit}; this is the name the document store calls. */
    record(change: CommitInput): Promise<string | null>;
    /**
     * Paths with uncommitted changes (new, modified or deleted), e.g. files a person edited in
     * Obsidian since the last commit. Ignored files are not listed.
     */
    pendingChanges(): Promise<string[]>;
    /**
     * Commits every pending change in one commit. Used for human edits, which Haversack did not
     * make and so did not commit (the actor is normally `user`).
     *
     * @returns The new commit's hash, or `null` when there was nothing to commit.
     */
    commitPending(options: {
        actor: Actor;
        message?: string;
    }): Promise<string | null>;
    /**
     * The commits that touched a file, newest first. Empty when the file has no history yet.
     *
     * @param limit Maximum number of entries.
     */
    history(path: string, limit?: number): Promise<HistoryEntry[]>;
    /**
     * A file's content as of a commit.
     *
     * @param commit A commit hash (7–40 hex characters). Anything else is refused, so a value
     *   can never be taken for a Git option.
     * @returns The text, or `null` when the file did not exist in that commit.
     */
    fileAt(commit: string, path: string): Promise<string | null>;
    /** The URL of the `origin` remote, or `null` when there is none. */
    remoteUrl(): Promise<string | null>;
    /** Sets the `origin` remote, adding it or changing its URL. */
    setRemote(url: string): Promise<void>;
    /**
     * Brings this repository and its `origin` remote in step, without ever overwriting anything.
     *
     * 1. Fetches the remote.
     * 2. If the remote has new commits, puts ours on top of them (a rebase, so history stays a
     *    straight line). Uncommitted changes are set aside and put back.
     * 3. If that fails because both sides changed the same lines, undoes it completely and reports
     *    the files: the repository is exactly as it was, and nothing is sent.
     * 4. Sends our commits.
     *
     * Callers should commit pending edits first (the CLI does), so they travel too.
     */
    sync(): Promise<GitSyncResult>;
    /** {@link remoteUrl} for code that already holds the lock. */
    private remoteUrlUnlocked;
    /** True when a ref (a branch, a remote branch) exists. */
    private refExists;
    /** The identity Git needs to replay commits during a rebase (the committer is always Haversack). */
    private systemIdentity;
    /** True when the repository has at least one commit. */
    private hasCommits;
    /** Changed paths, optionally limited to some paths. Call with the lock held. */
    private changedPaths;
    /** Runs `git` in the repository folder. */
    private git;
}
