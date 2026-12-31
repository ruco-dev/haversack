/**
 * The Git layer (spec §10): every change to the repository becomes a commit, so any version
 * of any file can be read back or restored.
 *
 * - Runs the `git` command line (no extra dependency). Commands are serialised: Git's index
 *   cannot be used by two commands at once.
 * - Ignores the user's global and system Git configuration, so results do not depend on the
 *   machine (signing, hooks, default branch name, `core.autocrlf`, …).
 * - The commit author is the *actor*: `user` for the human, `agent:<client>` for an agent,
 *   `haversack` for the system. The committer is always `haversack`.
 */
import { spawn } from 'node:child_process';
import { access, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { KeyedLock } from './fs.js';
/** What is never committed: derived data and our own temporary files. */
const GITIGNORE = `# Derived data, rebuilt by \`haversack reindex\`.
# (.skwyre/ is the same folder under the name used before the rename.)
.haversack/
.skwyre/
# Temporary files left by an interrupted atomic write.
*.tmp
`;
/** Allowed actors. The agent client name is lowercase letters, digits, dots, hyphens, underscores. */
const ACTOR_PATTERN = /^(?:user|haversack|skwyre|agent:[a-z0-9][a-z0-9._-]*)$/;
/** True when `value` is a valid {@link Actor}. */
export function isActor(value) {
    return ACTOR_PATTERN.test(value);
}
/** A Git command failed. */
export class GitCommandError extends Error {
    args;
    stderr;
    exitCode;
    constructor(args, stderr, exitCode) {
        super(`git ${args.slice(0, 3).join(' ')} failed (exit ${String(exitCode)}): ${stderr.trim()}`);
        this.args = args;
        this.stderr = stderr;
        this.exitCode = exitCode;
        this.name = 'GitCommandError';
    }
}
/** Runs one command and returns its stdout. */
function runGit(gitBinary, cwd, args, env, input) {
    return new Promise((resolve, reject) => {
        const child = spawn(gitBinary, [...args], {
            cwd,
            env: {
                ...process.env,
                // Same behaviour on every machine, whatever the user configured globally.
                GIT_CONFIG_NOSYSTEM: '1',
                GIT_CONFIG_GLOBAL: '/dev/null',
                GIT_TERMINAL_PROMPT: '0',
                LC_ALL: 'C',
                ...env,
            },
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        const out = [];
        const errOut = [];
        child.stdout.on('data', (chunk) => out.push(chunk));
        child.stderr.on('data', (chunk) => errOut.push(chunk));
        child.on('error', reject);
        child.on('close', (code) => {
            if (code === 0) {
                resolve(Buffer.concat(out).toString('utf8'));
            }
            else {
                reject(new GitCommandError(args, Buffer.concat(errOut).toString('utf8'), code));
            }
        });
        // A closed pipe (git exiting early) must not crash the process; the exit code reports it.
        child.stdin.on('error', () => undefined);
        child.stdin.end(input ?? '');
    });
}
/** A Git repository that holds the Haversack files. */
export class GitRepository {
    root;
    gitBinary;
    lock = new KeyedLock();
    /**
     * @param root Absolute path of the repository folder.
     * @param gitBinary The `git` executable. Defaults to `git` on the PATH.
     */
    constructor(root, gitBinary = 'git') {
        this.root = root;
        this.gitBinary = gitBinary;
    }
    /** True when the folder is already a Git repository. */
    async isInitialized() {
        try {
            await access(join(this.root, '.git'));
            return true;
        }
        catch {
            return false;
        }
    }
    /**
     * Makes the folder a Git repository, if it is not one: creates `.git`, a `.gitignore`, and
     * a first commit holding whatever files are already there.
     *
     * @returns `true` when the repository was created, `false` when it already existed.
     */
    async init() {
        if (await this.isInitialized()) {
            return false;
        }
        await this.git(['init', '--quiet', '-b', 'main']);
        try {
            await access(join(this.root, '.gitignore'));
        }
        catch {
            await writeFile(join(this.root, '.gitignore'), GITIGNORE, 'utf8');
        }
        await this.commitPending({ actor: 'haversack', message: 'Initialize Haversack repository' });
        return true;
    }
    /**
     * Commits changes to the given paths, and only those, in one commit.
     * Paths with no changes are ignored.
     *
     * @returns The new commit's hash, or `null` when none of the paths had changes.
     */
    async commit(input) {
        return this.lock.run('git', async () => {
            const changed = await this.changedPaths(input.paths);
            if (changed.length === 0) {
                return null;
            }
            const list = `${changed.join('\0')}\0`;
            const pathspec = ['--pathspec-from-file=-', '--pathspec-file-nul'];
            await this.git(['add', '-A', ...pathspec], {}, list);
            const author = actorIdentity(input.actor);
            await this.git(['commit', '--quiet', '--no-verify', '--no-gpg-sign', '-m', input.message, ...pathspec], {
                GIT_AUTHOR_NAME: author.name,
                GIT_AUTHOR_EMAIL: author.email,
                GIT_COMMITTER_NAME: 'haversack',
                GIT_COMMITTER_EMAIL: 'haversack@haversack.invalid',
            }, list);
            return (await this.git(['rev-parse', 'HEAD'])).trim();
        });
    }
    /** Same as {@link commit}; this is the name the document store calls. */
    record(change) {
        return this.commit(change);
    }
    /**
     * Paths with uncommitted changes (new, modified or deleted), e.g. files a person edited in
     * Obsidian since the last commit. Ignored files are not listed.
     */
    async pendingChanges() {
        return this.lock.run('git', () => this.changedPaths());
    }
    /**
     * Commits every pending change in one commit. Used for human edits, which Haversack did not
     * make and so did not commit (the actor is normally `user`).
     *
     * @returns The new commit's hash, or `null` when there was nothing to commit.
     */
    async commitPending(options) {
        const paths = await this.pendingChanges();
        if (paths.length === 0) {
            return null;
        }
        const message = options.message ??
            (paths.length === 1 ? `Edit ${paths[0] ?? ''}` : `Edit ${String(paths.length)} files`);
        return this.commit({ paths, message, actor: options.actor });
    }
    /**
     * The commits that touched a file, newest first. Empty when the file has no history yet.
     *
     * @param limit Maximum number of entries.
     */
    async history(path, limit = 20) {
        if (!(await this.hasCommits())) {
            return [];
        }
        const format = ['%H', '%an', '%aI', '%s'].join('%x1f');
        const out = await this.lock.run('git', () => this.git([
            'log',
            `-n${String(Math.max(1, Math.floor(limit)))}`,
            `--format=${format}%x1e`,
            '--',
            path,
        ]));
        return out
            .split('\x1e')
            .map((record) => record.trim())
            .filter((record) => record !== '')
            .map((record) => {
            const [commit = '', author = '', date = '', subject = ''] = record.split('\x1f');
            return { commit, author, date, subject };
        });
    }
    /**
     * A file's content as of a commit.
     *
     * @param commit A commit hash (7–40 hex characters). Anything else is refused, so a value
     *   can never be taken for a Git option.
     * @returns The text, or `null` when the file did not exist in that commit.
     */
    async fileAt(commit, path) {
        if (!/^[0-9a-f]{7,40}$/.test(commit)) {
            throw new TypeError(`"${commit}" is not a commit hash.`);
        }
        return this.lock.run('git', async () => {
            try {
                return await this.git(['show', `${commit}:${path}`]);
            }
            catch (error) {
                if (error instanceof GitCommandError &&
                    /exists on disk, but not in|does not exist in|invalid object name|bad object|unknown revision/.test(error.stderr)) {
                    return null;
                }
                throw error;
            }
        });
    }
    /** The URL of the `origin` remote, or `null` when there is none. */
    remoteUrl() {
        return this.remoteUrlUnlocked();
    }
    /** Sets the `origin` remote, adding it or changing its URL. */
    async setRemote(url) {
        await this.lock.run('git', async () => {
            const verb = (await this.remoteUrlUnlocked()) === null ? 'add' : 'set-url';
            await this.git(['remote', verb, 'origin', url]);
        });
    }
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
    async sync() {
        return this.lock.run('git', async () => {
            if ((await this.remoteUrlUnlocked()) === null) {
                return { status: 'no_remote' };
            }
            await this.git(['fetch', '--quiet', 'origin']);
            const branch = (await this.git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
            const upstream = `origin/${branch}`;
            if (!(await this.refExists(`refs/remotes/${upstream}`))) {
                const pushed = Number((await this.git(['rev-list', '--count', 'HEAD'])).trim());
                await this.git(['push', '--quiet', '-u', 'origin', 'HEAD']);
                return { status: 'pushed', pushed };
            }
            const counts = (await this.git(['rev-list', '--left-right', '--count', `HEAD...${upstream}`]))
                .trim()
                .split(/\s+/)
                .map(Number);
            const ahead = counts[0] ?? 0;
            const behind = counts[1] ?? 0;
            if (ahead === 0 && behind === 0) {
                return { status: 'up_to_date' };
            }
            let changed = [];
            if (behind > 0) {
                const before = (await this.git(['rev-parse', 'HEAD'])).trim();
                try {
                    await this.git(['rebase', '--autostash', upstream], this.systemIdentity());
                }
                catch (error) {
                    if (!(error instanceof GitCommandError)) {
                        throw error;
                    }
                    const files = (await this.git(['diff', '--name-only', '--diff-filter=U']))
                        .split('\n')
                        .filter((line) => line !== '');
                    // Put everything back exactly as it was before the attempt.
                    await this.git(['rebase', '--abort']).catch(() => undefined);
                    return { status: 'conflict', files };
                }
                changed = (await this.git(['diff', '--name-only', before, 'HEAD']))
                    .split('\n')
                    .filter((line) => line !== '');
            }
            if (ahead > 0) {
                await this.git(['push', '--quiet', 'origin', 'HEAD']);
            }
            if (behind === 0) {
                return { status: 'pushed', pushed: ahead };
            }
            if (ahead === 0) {
                return { status: 'pulled', pulled: behind, changed };
            }
            return { status: 'merged', pulled: behind, pushed: ahead, changed };
        });
    }
    /** {@link remoteUrl} for code that already holds the lock. */
    async remoteUrlUnlocked() {
        try {
            return (await this.git(['remote', 'get-url', 'origin'])).trim();
        }
        catch (error) {
            if (error instanceof GitCommandError) {
                return null;
            }
            throw error;
        }
    }
    /** True when a ref (a branch, a remote branch) exists. */
    async refExists(ref) {
        try {
            await this.git(['rev-parse', '--verify', '--quiet', ref]);
            return true;
        }
        catch (error) {
            if (error instanceof GitCommandError && error.exitCode === 1) {
                return false;
            }
            throw error;
        }
    }
    /** The identity Git needs to replay commits during a rebase (the committer is always Haversack). */
    systemIdentity() {
        return { GIT_COMMITTER_NAME: 'haversack', GIT_COMMITTER_EMAIL: 'haversack@haversack.invalid' };
    }
    /** True when the repository has at least one commit. */
    async hasCommits() {
        try {
            await this.git(['rev-parse', '--verify', '--quiet', 'HEAD']);
            return true;
        }
        catch (error) {
            if (error instanceof GitCommandError && error.exitCode === 1) {
                return false;
            }
            throw error;
        }
    }
    /** Changed paths, optionally limited to some paths. Call with the lock held. */
    async changedPaths(only = []) {
        const args = ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'];
        // The paths come from the store (one or two), so they fit on the command line.
        const out = await this.git(only.length === 0 ? args : [...args, '--', ...only]);
        // Each entry is "XY path"; the path starts at the fourth character.
        return out
            .split('\0')
            .filter((entry) => entry.length > 3)
            .map((entry) => entry.slice(3));
    }
    /** Runs `git` in the repository folder. */
    git(args, env = {}, input) {
        return runGit(this.gitBinary, this.root, args, env, input);
    }
}
/** The Git author name and e-mail for an actor. */
function actorIdentity(actor) {
    if (!isActor(actor)) {
        throw new TypeError(`"${actor}" is not a valid actor (user, haversack or agent:<client>).`);
    }
    return { name: actor, email: `${actor.replace(/[^a-z0-9.-]+/g, '-')}@haversack.invalid` };
}
//# sourceMappingURL=git.js.map