/**
 * The document store: reads, creates, updates and archives knowledge documents on disk.
 *
 * Rules it enforces (spec §4, §10):
 * - Every update names the revision it was based on (`expectedRevision`). If the file changed
 *   since, nothing is written and the caller gets a `conflict` with the current revision.
 * - Only the fields and body the caller changed are touched. Unknown fields, comments and
 *   formatting survive (see markdown.ts).
 * - `id`, `type` and `created` never change after creation.
 * - A write that would produce an invalid document is refused before touching the disk.
 * - "Delete" means moving to `.trash/`; nothing is destroyed.
 * - With a journal (the Git layer) every write becomes one commit, authored by the `actor`.
 * - Paths are repository-relative and cannot leave the repository.
 */
import { mkdir, readFile, rename, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseKnowledgeDocument, type KnowledgeDocument } from './document.js';
import {
  atomicWriteFile,
  computeRevision,
  InFlight,
  isErrno,
  KeyedLock,
  resolveInside,
  type PathProblem,
} from './fs.js';
import { newSecretFindings, type SecretFinding } from '../security/secrets.js';
import { isActor, type Actor } from './git.js';
import { generateId, isDocumentType, type DocumentType, type IdGenerator } from './ids.js';
import {
  createMarkdownFile,
  removeFields,
  serializeMarkdownFile,
  setBody,
  setFields,
} from './markdown.js';
import { err, ok, type ParseError, type Result } from './result.js';

/** Fields a caller may never change through an update. */
const IMMUTABLE_FIELDS: ReadonlySet<string> = new Set(['id', 'type', 'created']);

/** Fields the store sets itself on create. A caller passing them in `fields` is an error. */
const RESERVED_ON_CREATE: ReadonlySet<string> = new Set([
  'id',
  'type',
  'title',
  'created',
  'updated',
]);

/** Why a store operation failed. */
export type StoreErrorCode =
  /** The path is not a valid repository-relative Markdown path (see `problem`). */
  | 'invalid_path'
  | 'not_found'
  | 'already_exists'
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

/** Formats a date as `2026-12-02T19:30:00Z` (seconds, UTC), the style the fixtures use. */
function timestamp(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Builds a {@link StoreError} result. */
function fail(error: StoreError): { readonly ok: false; readonly error: StoreError } {
  return err(error);
}

/** Reads and writes knowledge documents under one repository root. */
export class DocumentStore {
  private readonly locks = new KeyedLock();
  private readonly now: () => Date;
  private readonly newId: IdGenerator;
  private readonly journal: ChangeJournal | undefined;
  private readonly inFlight: InFlight | undefined;
  private readonly scanSecrets: boolean;

  /** @param root Absolute path of the repository folder (it must already exist). */
  constructor(
    private readonly root: string,
    options: DocumentStoreOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.newId = options.generateId ?? generateId;
    this.journal = options.journal;
    this.inFlight = options.inFlight;
    this.scanSecrets = options.scanSecrets ?? true;
  }

  /** Reads one document. */
  async read(path: string): Promise<Result<StoredDocument, StoreError>> {
    const located = await this.locate(path);
    if (!located.ok) {
      return located;
    }
    return this.load(path, located.value);
  }

  /** Creates a document with a new ID. Never overwrites an existing file. */
  async create(input: CreateInput): Promise<Result<StoredDocument, StoreError>> {
    if (!isDocumentType(input.type)) {
      return fail({
        code: 'invalid_request',
        message: `Unknown document type "${String(input.type)}".`,
      });
    }
    const reserved = Object.keys(input.fields ?? {}).filter((key) => RESERVED_ON_CREATE.has(key));
    if (reserved.length > 0) {
      return fail({
        code: 'invalid_request',
        message: `The store sets ${reserved.join(', ')} itself; do not pass them in fields.`,
      });
    }
    if (Object.values(input.fields ?? {}).some((value) => value === undefined)) {
      return fail({ code: 'invalid_request', message: 'A field value is undefined.' });
    }
    const actor = input.actor ?? 'user';
    if (!isActor(actor)) {
      return invalidActor(actor);
    }
    const located = await this.locate(input.path);
    if (!located.ok) {
      return located;
    }

    const stamp = timestamp(this.now());
    const file = createMarkdownFile(
      {
        id: this.newId(input.type),
        title: input.title,
        type: input.type,
        created: stamp,
        updated: stamp,
        ...input.fields,
      },
      input.body ?? '',
    );
    const text = serializeMarkdownFile(file);
    // Validate before touching the disk: a bad `fields` value must not leave a file behind.
    const parsed = parseKnowledgeDocument(text);
    if (!parsed.ok) {
      return fail(invalidDocument(parsed.error));
    }

    const secrets = this.secretsBlockingWrite('', text, actor, input.allowSecrets);
    if (secrets !== null) {
      return secrets;
    }

    return this.guarded(input.path, async () => {
      try {
        await atomicWriteFile(located.value, text, { overwrite: false });
      } catch (error) {
        if (isErrno(error, 'EEXIST')) {
          return fail({ code: 'already_exists', message: `${input.path} already exists.` });
        }
        throw error;
      }
      const commit = await this.record([input.path], `Create ${input.type}: ${input.path}`, actor);
      return ok({
        path: input.path,
        document: parsed.value,
        revision: computeRevision(text),
        ...(commit === undefined ? {} : { commit }),
      });
    });
  }

  /**
   * Changes a document. Fails with `conflict` if the file is no longer at `expectedRevision`.
   * `updated` is set to now only when something actually changed.
   */
  async update(path: string, input: UpdateInput): Promise<Result<StoredDocument, StoreError>> {
    const located = await this.locate(path);
    if (!located.ok) {
      return located;
    }
    const actor = input.actor ?? 'user';
    if (!isActor(actor)) {
      return invalidActor(actor);
    }
    const touched = [...Object.keys(input.fields ?? {}), ...(input.removeFields ?? [])];
    const immutable = touched.filter((key) => IMMUTABLE_FIELDS.has(key));
    if (immutable.length > 0) {
      return fail({
        code: 'invalid_request',
        message: `${immutable.join(', ')} cannot be changed after creation.`,
      });
    }
    if (Object.values(input.fields ?? {}).some((value) => value === undefined)) {
      return fail({
        code: 'invalid_request',
        message: 'A field value is undefined; use removeFields to delete a field.',
      });
    }

    return this.guarded(path, async () => {
      const current = await this.load(path, located.value);
      if (!current.ok) {
        return current;
      }
      if (current.value.revision !== input.expectedRevision) {
        return fail(conflict(path, current.value.revision));
      }

      let file = current.value.document.file;
      if (input.fields !== undefined) {
        file = setFields(file, input.fields);
      }
      if (input.removeFields !== undefined) {
        file = removeFields(file, input.removeFields);
      }
      if (input.body !== undefined) {
        file = setBody(file, input.body);
      }
      // Nothing changed (same values written again): no write, no new `updated`.
      const edited = serializeMarkdownFile(file);
      if (edited === serializeMarkdownFile(current.value.document.file)) {
        return current;
      }
      const text = serializeMarkdownFile(setFields(file, { updated: timestamp(this.now()) }));

      const parsed = parseKnowledgeDocument(text);
      if (!parsed.ok) {
        return fail(invalidDocument(parsed.error));
      }
      const secrets = this.secretsBlockingWrite(
        serializeMarkdownFile(current.value.document.file),
        text,
        actor,
        input.allowSecrets,
      );
      if (secrets !== null) {
        return secrets;
      }
      await atomicWriteFile(located.value, text);
      const commit = await this.record([path], `Update ${parsed.value.meta.type}: ${path}`, actor);
      return ok({
        path,
        document: parsed.value,
        revision: computeRevision(text),
        ...(commit === undefined ? {} : { commit }),
      });
    });
  }

  /**
   * Puts a file back to how it was in an earlier commit. The restored content is written as a
   * new change (history is never rewritten), with `updated` set to now.
   * Fails with `conflict` if the file is no longer at `expectedRevision`.
   */
  async restore(
    path: string,
    input: { commit: string; expectedRevision: string; actor?: Actor },
  ): Promise<Result<StoredDocument, StoreError>> {
    const actor = input.actor ?? 'user';
    if (!isActor(actor)) {
      return invalidActor(actor);
    }
    const journal = this.journal;
    if (journal === undefined) {
      return fail({ code: 'invalid_request', message: 'This store keeps no history.' });
    }
    if (!/^[0-9a-f]{7,40}$/.test(input.commit)) {
      return fail({ code: 'invalid_request', message: `"${input.commit}" is not a commit hash.` });
    }
    const located = await this.locate(path);
    if (!located.ok) {
      return located;
    }

    return this.guarded(path, async () => {
      // Read the raw file: restoring is how a broken file gets fixed, so it may be invalid now.
      let current: string;
      try {
        current = await readFile(located.value, 'utf8');
      } catch (error) {
        if (isErrno(error, 'ENOENT') || isErrno(error, 'EISDIR')) {
          return fail({ code: 'not_found', message: `${path} does not exist.` });
        }
        throw error;
      }
      const currentRevision = computeRevision(current);
      if (currentRevision !== input.expectedRevision) {
        return fail(conflict(path, currentRevision));
      }
      const old = await journal.fileAt(input.commit, path);
      if (old === null) {
        return fail({
          code: 'not_found',
          message: `${path} did not exist in commit ${input.commit}.`,
        });
      }
      const oldParsed = parseKnowledgeDocument(old);
      if (!oldParsed.ok) {
        return fail(invalidDocument(oldParsed.error));
      }
      if (old === current) {
        return ok({ path, document: oldParsed.value, revision: currentRevision });
      }
      const text = serializeMarkdownFile(
        setFields(oldParsed.value.file, { updated: timestamp(this.now()) }),
      );
      const parsed = parseKnowledgeDocument(text);
      if (!parsed.ok) {
        return fail(invalidDocument(parsed.error));
      }
      await atomicWriteFile(located.value, text);
      const commit = await this.record(
        [path],
        `Restore ${path} to ${input.commit.slice(0, 7)}`,
        actor,
      );
      return ok({
        path,
        document: parsed.value,
        revision: computeRevision(text),
        ...(commit === undefined ? {} : { commit }),
      });
    });
  }

  /**
   * Moves a document to `.trash/`, keeping its relative path. If that name is taken the move
   * gets a timestamp suffix; nothing in the trash is ever overwritten.
   *
   * @returns The path inside the repository where the file now is.
   */
  async archive(
    path: string,
    expectedRevision: string,
    actor: Actor = 'user',
  ): Promise<Result<{ trashPath: string; commit?: string }, StoreError>> {
    if (!isActor(actor)) {
      return invalidActor(actor);
    }
    const located = await this.locate(path);
    if (!located.ok) {
      return located;
    }
    return this.guarded(path, async () => {
      const current = await this.load(path, located.value);
      if (!current.ok) {
        return current;
      }
      if (current.value.revision !== expectedRevision) {
        return fail(conflict(path, current.value.revision));
      }
      let trashPath = `.trash/${path}`;
      if (await exists(join(this.root, trashPath))) {
        const stamp = timestamp(this.now()).replace(/[-:]/g, '');
        trashPath = `.trash/${path.replace(/\.md$/, '')}.${stamp}.md`;
      }
      const destination = join(this.root, trashPath);
      this.inFlight?.add(trashPath);
      try {
        await mkdir(dirname(destination), { recursive: true });
        await rename(located.value, destination);
        const commit = await this.record([path, trashPath], `Archive ${path}`, actor);
        return ok({ trashPath, ...(commit === undefined ? {} : { commit }) });
      } finally {
        this.inFlight?.delete(trashPath);
      }
    });
  }

  /** Runs a write on one path: one at a time, and marked in flight for the file watcher. */
  private guarded<T>(path: string, task: () => Promise<T>): Promise<T> {
    return this.locks.run(path, async () => {
      this.inFlight?.add(path);
      try {
        return await task();
      } finally {
        this.inFlight?.delete(path);
      }
    });
  }

  /**
   * The `secret_detected` error if `after` adds a secret that `before` did not have, unless the
   * user (and only the user) chose to write it anyway. `null` means the write may go ahead.
   */
  private secretsBlockingWrite(
    before: string,
    after: string,
    actor: Actor,
    allowSecrets: boolean | undefined,
  ): { readonly ok: false; readonly error: StoreError } | null {
    if (!this.scanSecrets || (allowSecrets === true && actor === 'user')) {
      return null;
    }
    const findings = newSecretFindings(before, after);
    if (findings.length === 0) {
      return null;
    }
    const where = findings.map((f) => `${f.rule} on line ${String(f.line)}`).join(', ');
    return fail({
      code: 'secret_detected',
      message: `The text looks like it contains a secret (${where}). Remove it, or keep it outside Haversack.`,
      findings,
    });
  }

  /**
   * Records a write in the journal. A journal failure never undoes the write: the file is
   * already saved, and a later sweep (`commitPending`) will commit it.
   */
  private async record(
    paths: readonly string[],
    message: string,
    actor: Actor,
  ): Promise<string | undefined> {
    if (this.journal === undefined) {
      return undefined;
    }
    try {
      return (await this.journal.record({ paths, message, actor })) ?? undefined;
    } catch {
      return undefined;
    }
  }

  /** Validates a repository path and returns its absolute form. */
  private async locate(path: string): Promise<Result<string, StoreError>> {
    const resolved = await resolveInside(this.root, path);
    if (!resolved.ok) {
      return fail({
        code: 'invalid_path',
        message: `"${path}" is not a valid repository path (${resolved.problem}).`,
        problem: resolved.problem,
      });
    }
    return ok(resolved.absolute);
  }

  /** Reads and parses the file at an absolute path. */
  private async load(path: string, absolute: string): Promise<Result<StoredDocument, StoreError>> {
    let text: string;
    try {
      text = await readFile(absolute, 'utf8');
    } catch (error) {
      if (isErrno(error, 'ENOENT') || isErrno(error, 'EISDIR')) {
        return fail({ code: 'not_found', message: `${path} does not exist.` });
      }
      throw error;
    }
    const parsed = parseKnowledgeDocument(text);
    if (!parsed.ok) {
      return fail(invalidDocument(parsed.error));
    }
    return ok({ path, document: parsed.value, revision: computeRevision(text) });
  }
}

/** The error for an actor that is not `user`, `haversack` or `agent:<client>`. */
function invalidActor(actor: string): { readonly ok: false; readonly error: StoreError } {
  return fail({
    code: 'invalid_request',
    message: `"${actor}" is not a valid actor (user, haversack or agent:<client>).`,
  });
}

/** The `conflict` error, with the revision to retry from. */
function conflict(path: string, currentRevision: string): StoreError {
  return {
    code: 'conflict',
    message: `${path} changed since you read it (now at revision ${currentRevision}). Read it again and retry.`,
    currentRevision,
  };
}

/** Wraps a parse error as a store error. */
function invalidDocument(parseError: ParseError): StoreError {
  return {
    code: 'invalid_document',
    message: parseError.message,
    parseError,
  };
}

/** True when something exists at the path. */
async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (isErrno(error, 'ENOENT')) {
      return false;
    }
    throw error;
  }
}
