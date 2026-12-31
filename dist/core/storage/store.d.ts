import { type KnowledgeDocument } from './document.js';
import { InFlight, type PathProblem } from './fs.js';
import { type SecretFinding } from '../security/secrets.js';
import { type Actor } from './git.js';
import { type DocumentType, type IdGenerator } from './ids.js';
import { type ParseError, type Result } from './result.js';
/** Why a store operation failed. */
export type StoreErrorCode = 
/** The path is not a valid repository-relative Markdown path (see `problem`). */
'invalid_path' | 'not_found' | 'already_exists'
/** The file changed since `expectedRevision`. Re-read, then retry. */
 | 'conflict'
/** The file exists but is not a valid document, or the requested change would make it invalid. */
 | 'invalid_document'
/** The request itself is wrong (immutable field, unknown type, undefined value). */
 | 'invalid_request'
/** The new text contains something that looks like a secret (key, password, IBAN, card…). */
 | 'secret_detected';
/** A typed, user-presentable failure. */
export interface StoreError {
    readonly code: StoreErrorCode;
    readonly message: string;
    /** For `invalid_path`: what was wrong with it. */
    readonly problem?: PathProblem;
    /** For `conflict`: the revision the file has now. */
    readonly currentRevision?: string;
    /** For `invalid_document`: the underlying parse error. */
    readonly parseError?: ParseError;
    /** For `secret_detected`: what was found. Masked; never contains the secret itself. */
    readonly findings?: readonly SecretFinding[];
}
/** A document as stored on disk, with the revision to quote in the next update. */
export interface StoredDocument {
    /** Repository-relative path, with `/` separators. */
    readonly path: string;
    readonly document: KnowledgeDocument;
    /** Identifies this exact content. Pass it back as `expectedRevision`. */
    readonly revision: string;
    /**
     * The commit that recorded this write. Absent for reads, for writes that changed nothing,
     * and when the journal failed (the file is still saved; the next sweep commits it).
     */
    readonly commit?: string;
}
/** Who is acting, and what to record. See {@link DocumentStoreOptions.journal}. */
export interface ChangeJournal {
    /** Records a change; returns the commit hash, or `null` if there was nothing to record. */
    record(change: {
        paths: readonly string[];
        message: string;
        actor: Actor;
    }): Promise<string | null>;
    /** A file's text as of a commit, or `null` if it did not exist then. */
    fileAt(commit: string, path: string): Promise<string | null>;
}
/** Input for {@link DocumentStore.create}. */
export interface CreateInput {
    /** Where to put it, e.g. `knowledge/notes/travel-plans.md`. Must not exist yet. */
    readonly path: string;
    readonly type: DocumentType;
    readonly title: string;
    readonly body?: string;
    /** Other frontmatter fields (`tags`, `privacy`, `origin`, …). Not `id`, `type`, `title` or dates. */
    readonly fields?: Readonly<Record<string, unknown>>;
    /** Who is creating it. Defaults to `user`. The server decides this, never the file. */
    readonly actor?: Actor;
    /** Write even if a secret is found. Honoured only for the `user` actor, never for agents. */
    readonly allowSecrets?: boolean;
}
/** Input for {@link DocumentStore.update}. */
export interface UpdateInput {
    /** The revision the caller last read. */
    readonly expectedRevision: string;
    /** Fields to set. Unlisted fields are left alone. */
    readonly fields?: Readonly<Record<string, unknown>>;
    /** Fields to delete. */
    readonly removeFields?: readonly string[];
    /** New body; omit to keep the current one. */
    readonly body?: string;
    /** Who is changing it. Defaults to `user`. */
    readonly actor?: Actor;
    /** Write even if the change adds a secret. Honoured only for the `user` actor. */
    readonly allowSecrets?: boolean;
}
/** Test seams: the clock and the ID source. */
export interface DocumentStoreOptions {
    readonly now?: () => Date;
    readonly generateId?: IdGenerator;
    /** Where writes are recorded (normally a `GitRepository`). Without one, nothing is committed. */
    readonly journal?: ChangeJournal;
    /** Share this with the file watcher so it leaves paths the store is writing alone. */
    readonly inFlight?: InFlight;
    /** Scan writes for secrets. Defaults to `true`; only tests switch it off. */
    readonly scanSecrets?: boolean;
}
/** Reads and writes knowledge documents under one repository root. */
export declare class DocumentStore {
    private readonly root;
    private readonly locks;
    private readonly now;
    private readonly newId;
    private readonly journal;
    private readonly inFlight;
    private readonly scanSecrets;
    /** @param root Absolute path of the repository folder (it must already exist). */
    constructor(root: string, options?: DocumentStoreOptions);
    /** Reads one document. */
    read(path: string): Promise<Result<StoredDocument, StoreError>>;
    /** Creates a document with a new ID. Never overwrites an existing file. */
    create(input: CreateInput): Promise<Result<StoredDocument, StoreError>>;
    /**
     * Changes a document. Fails with `conflict` if the file is no longer at `expectedRevision`.
     * `updated` is set to now only when something actually changed.
     */
    update(path: string, input: UpdateInput): Promise<Result<StoredDocument, StoreError>>;
    /**
     * Puts a file back to how it was in an earlier commit. The restored content is written as a
     * new change (history is never rewritten), with `updated` set to now.
     * Fails with `conflict` if the file is no longer at `expectedRevision`.
     */
    restore(path: string, input: {
        commit: string;
        expectedRevision: string;
        actor?: Actor;
    }): Promise<Result<StoredDocument, StoreError>>;
    /**
     * Moves a document to `.trash/`, keeping its relative path. If that name is taken the move
     * gets a timestamp suffix; nothing in the trash is ever overwritten.
     *
     * @returns The path inside the repository where the file now is.
     */
    archive(path: string, expectedRevision: string, actor?: Actor): Promise<Result<{
        trashPath: string;
        commit?: string;
    }, StoreError>>;
    /** Runs a write on one path: one at a time, and marked in flight for the file watcher. */
    private guarded;
    /**
     * The `secret_detected` error if `after` adds a secret that `before` did not have, unless the
     * user (and only the user) chose to write it anyway. `null` means the write may go ahead.
     */
    private secretsBlockingWrite;
    /**
     * Records a write in the journal. A journal failure never undoes the write: the file is
     * already saved, and a later sweep (`commitPending`) will commit it.
     */
    private record;
    /** Validates a repository path and returns its absolute form. */
    private locate;
    /** Reads and parses the file at an absolute path. */
    private load;
}
