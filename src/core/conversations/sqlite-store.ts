/**
 * Conversations in their own SQLite database, outside the repository (spec §4.1).
 *
 * Why not in Git: transcripts grow fast, nobody reviews them line by line, and a transcript
 * committed once stays in the history even if deleted. Here, deleting really deletes.
 *
 * This database is the **only copy** of the conversations: it is not derived from anything and
 * must not live under `.haversack/`, which may be wiped and rebuilt at any time.
 *
 * Rules kept here:
 * - Every value reaches SQL as a bound parameter. No outside text is ever part of a statement.
 * - The folder is mode 0700 and the database 0600, like the client registry.
 * - Messages and their search entries are written in one transaction, so they never disagree.
 */
import Database from 'better-sqlite3';
import { existsSync, chmodSync, closeSync, mkdirSync, openSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildMatchQuery } from '../indexing/match-query.js';
import { generateId } from '../storage/ids.js';
import { err, ok, type Result } from '../storage/result.js';
import type { PrivacyClass } from '../storage/schema.js';
import {
  CONVERSATION_PRIVACY,
  type Conversation,
  type ConversationError,
  type ConversationHit,
  type ConversationMessage,
  type ConversationPrivacy,
  type ConversationRole,
  type ConversationStore,
  type GetOptions,
  type RecentEntry,
  type SaveConversationInput,
  type SavedConversation,
  type VisibleTo,
} from './types.js';
import { checkSave, DEFAULT_MAX_CHARS } from './validation.js';

/** Version of the table layout, kept in `PRAGMA user_version`. */
const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE conversations (
  id            TEXT PRIMARY KEY,
  app           TEXT NOT NULL,
  source_id     TEXT NOT NULL,
  part          INTEGER NOT NULL,
  title         TEXT NOT NULL,
  started       TEXT,
  saved         TEXT NOT NULL,
  message_count INTEGER NOT NULL,
  highlights    TEXT,
  privacy       TEXT NOT NULL,
  origin_client TEXT NOT NULL,
  UNIQUE (app, source_id, part)
) STRICT;

CREATE TABLE messages (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  position        INTEGER NOT NULL,
  role            TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  at              TEXT,
  text            TEXT NOT NULL,
  PRIMARY KEY (conversation_id, position)
) STRICT;

-- Full-text search (unicode61 with remove_diacritics 2: "Lousa" finds "Lousã"). Kept in step
-- with the tables above by the same transaction that writes them.
CREATE VIRTUAL TABLE messages_fts USING fts5(
  text, conversation_id UNINDEXED, position UNINDEXED,
  tokenize = 'unicode61 remove_diacritics 2'
);
CREATE VIRTUAL TABLE titles_fts USING fts5(
  title, conversation_id UNINDEXED,
  tokenize = 'unicode61 remove_diacritics 2'
);
`;

/** Longest snippet a search returns. */
const SNIPPET_CHARS = 200;
/** Defaults for reading a page of transcript. */
const DEFAULT_PAGE_MESSAGES = 50;
const DEFAULT_PAGE_CHARS = 20_000;

/** A `conversations` row as SQLite returns it. */
interface ConversationRow {
  id: string;
  app: string;
  source_id: string;
  part: number;
  title: string;
  started: string | null;
  saved: string;
  message_count: number;
  highlights: string | null;
  privacy: string;
  origin_client: string;
}

/** A `messages` row as SQLite returns it. */
interface MessageRow {
  position: number;
  role: string;
  at: string | null;
  text: string;
}

/** Options of {@link SqliteConversationStore}. */
export interface SqliteConversationStoreOptions {
  /** Folder that holds `conversations.db`. Created (mode 0700) if missing. */
  readonly dataDir: string;
  /** Clock, for tests. */
  readonly now?: () => Date;
  /** ID source, for tests. */
  readonly newId?: () => string;
  /** Most characters of text per saved part. Defaults to 100,000. */
  readonly maxChars?: number;
  /** Refuse text that looks like a secret. Defaults to true. */
  readonly scanSecrets?: boolean;
}

/** True when the text is one of the privacy classes a conversation can have. */
function isConversationPrivacy(value: string): value is ConversationPrivacy {
  return (CONVERSATION_PRIVACY as readonly string[]).includes(value);
}

/** The ConversationStore backed by SQLite (better-sqlite3). */
export class SqliteConversationStore implements ConversationStore {
  private readonly db: Database.Database;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly maxChars: number;
  private readonly scanSecrets: boolean;
  private readonly dataDir: string;

  constructor(options: SqliteConversationStoreOptions) {
    this.dataDir = options.dataDir;
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? (() => generateId('conversation'));
    this.maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
    this.scanSecrets = options.scanSecrets ?? true;

    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    chmodSync(this.dataDir, 0o700);
    const file = join(this.dataDir, 'conversations.db');
    // Create the file with its final permissions first: SQLite gives its -wal and -shm files
    // the same ones.
    closeSync(openSync(file, 'a', 0o600));
    chmodSync(file, 0o600);

    this.db = new Database(file);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    const version = this.db.pragma('user_version', { simple: true });
    if (version === 0) {
      this.db.exec(SCHEMA);
      this.db.pragma(`user_version = ${String(SCHEMA_VERSION)}`);
    } else if (version !== SCHEMA_VERSION) {
      this.db.close();
      throw new Error(
        `The conversations database has layout version ${String(version)}; this Haversack expects ${String(SCHEMA_VERSION)}.`,
      );
    }
  }

  /**
   * `$HAVERSACK_DATA_DIR`, or `~/.local/share/haversack`.
   *
   * Installations from before the rename keep working: `$SKWYRE_DATA_DIR` is still read, and an
   * existing `~/.local/share/skwyre` is used while the new folder does not exist yet.
   */
  static defaultDataDir(env: NodeJS.ProcessEnv = process.env): string {
    const given = env['HAVERSACK_DATA_DIR'] ?? env['SKWYRE_DATA_DIR'];
    if (given !== undefined && given !== '') return given;
    const current = join(homedir(), '.local', 'share', 'haversack');
    const legacy = join(homedir(), '.local', 'share', 'skwyre');
    return !existsSync(current) && existsSync(legacy) ? legacy : current;
  }

  /** Absolute path of the database file. */
  get file(): string {
    return join(this.dataDir, 'conversations.db');
  }

  /** The privacy classes a read may see, as a list of bound-parameter placeholders and values. */
  private visible(options: VisibleTo | undefined): { marks: string; values: PrivacyClass[] } {
    const classes: readonly PrivacyClass[] = options?.privacy ?? [
      'public',
      'personal',
      'client',
      'restricted',
    ];
    return { marks: classes.map(() => '?').join(', '), values: [...classes] };
  }

  /** The compact view of a row. */
  private summary(row: ConversationRow): SavedConversation {
    return {
      id: row.id,
      app: row.app,
      sourceId: row.source_id,
      part: row.part,
      title: row.title,
      messages: row.message_count,
      saved: row.saved,
      privacy: isConversationPrivacy(row.privacy) ? row.privacy : 'restricted',
    };
  }

  list(app: string, options?: VisibleTo): Promise<SavedConversation[]> {
    const { marks, values } = this.visible(options);
    const rows = this.db
      .prepare(
        `SELECT * FROM conversations WHERE app = ? AND privacy IN (${marks})
         ORDER BY source_id, part`,
      )
      .all(app, ...values) as ConversationRow[];
    return Promise.resolve(rows.map((row) => this.summary(row)));
  }

  save(input: SaveConversationInput): Promise<Result<SavedConversation, ConversationError>> {
    const checked = checkSave(input, { maxChars: this.maxChars, scanSecrets: this.scanSecrets });
    if (!checked.ok) {
      return Promise.resolve(checked);
    }
    const id = this.newId();
    const saved = this.now().toISOString();
    const title = checked.value.title;

    const write = this.db.transaction((): boolean => {
      const exists = this.db
        .prepare('SELECT 1 FROM conversations WHERE app = ? AND source_id = ? AND part = ?')
        .get(input.app, input.sourceId, input.part);
      if (exists !== undefined) {
        return false;
      }
      this.db
        .prepare(
          `INSERT INTO conversations
             (id, app, source_id, part, title, started, saved, message_count, highlights, privacy, origin_client)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.app,
          input.sourceId,
          input.part,
          title,
          input.started ?? null,
          saved,
          input.messages.length,
          input.highlights ?? null,
          input.privacy,
          input.originClient,
        );
      const insertMessage = this.db.prepare(
        'INSERT INTO messages (conversation_id, position, role, at, text) VALUES (?, ?, ?, ?, ?)',
      );
      const insertSearch = this.db.prepare(
        'INSERT INTO messages_fts (text, conversation_id, position) VALUES (?, ?, ?)',
      );
      for (const [position, message] of input.messages.entries()) {
        insertMessage.run(id, position, message.role, message.at ?? null, message.text);
        insertSearch.run(message.text, id, position);
      }
      this.db
        .prepare('INSERT INTO titles_fts (title, conversation_id) VALUES (?, ?)')
        .run(title, id);
      return true;
    });

    if (!write()) {
      return Promise.resolve(
        err({
          code: 'already_saved',
          message: `Part ${String(input.part)} of this conversation is already saved. A conversation that went on is saved as the next part.`,
        }),
      );
    }
    return Promise.resolve(
      ok({
        id,
        app: input.app,
        sourceId: input.sourceId,
        part: input.part,
        title,
        messages: input.messages.length,
        saved,
        privacy: input.privacy,
      }),
    );
  }

  get(id: string, options: GetOptions = {}): Promise<Result<Conversation, ConversationError>> {
    const { marks, values } = this.visible(options);
    const row = this.db
      .prepare(`SELECT * FROM conversations WHERE id = ? AND privacy IN (${marks})`)
      .get(id, ...values) as ConversationRow | undefined;
    if (row === undefined) {
      return Promise.resolve(err({ code: 'not_found', message: 'No such conversation.' }));
    }
    const offset = Math.max(0, options.offset ?? 0);
    const limit = Math.min(Math.max(1, options.limit ?? DEFAULT_PAGE_MESSAGES), 500);
    const budget = Math.max(1, options.maxChars ?? DEFAULT_PAGE_CHARS);
    const rows = this.db
      .prepare(
        `SELECT position, role, at, text FROM messages
         WHERE conversation_id = ? AND position >= ? ORDER BY position LIMIT ?`,
      )
      .all(id, offset, limit) as MessageRow[];

    // Fill the page up to the character budget; a single huge message is cut, never skipped.
    const transcript: ConversationMessage[] = [];
    let used = 0;
    let next = offset;
    for (const message of rows) {
      const room = budget - used;
      if (room <= 0) {
        break;
      }
      const text = message.text.length > room ? `${message.text.slice(0, room)}…` : message.text;
      transcript.push({
        role: message.role as ConversationRole,
        text,
        ...(message.at === null ? {} : { at: message.at }),
      });
      used += text.length;
      next = message.position + 1;
    }
    return Promise.resolve(
      ok({
        ...this.summary(row),
        ...(row.started === null ? {} : { started: row.started }),
        ...(row.highlights === null ? {} : { highlights: row.highlights }),
        originClient: row.origin_client,
        transcript,
        nextOffset: next < row.message_count ? next : null,
      }),
    );
  }

  search(
    query: string,
    options: VisibleTo & { readonly limit: number },
  ): Promise<ConversationHit[]> {
    const match = buildMatchQuery(query, 'all');
    if (match === null) {
      return Promise.resolve([]);
    }
    const { marks, values } = this.visible(options);
    const limit = Math.min(Math.max(1, options.limit), 50);

    const inMessages = this.db
      .prepare(
        `SELECT c.*, messages_fts.position AS position,
                snippet(messages_fts, 0, '[', ']', '…', 14) AS snippet,
                bm25(messages_fts) AS rank
         FROM messages_fts JOIN conversations c ON c.id = messages_fts.conversation_id
         WHERE messages_fts MATCH ? AND c.privacy IN (${marks})
         ORDER BY rank LIMIT ?`,
      )
      .all(match, ...values, limit) as (ConversationRow & {
      position: number;
      snippet: string;
      rank: number;
    })[];
    const inTitles = this.db
      .prepare(
        `SELECT c.*, snippet(titles_fts, 0, '[', ']', '…', 14) AS snippet, bm25(titles_fts) AS rank
         FROM titles_fts JOIN conversations c ON c.id = titles_fts.conversation_id
         WHERE titles_fts MATCH ? AND c.privacy IN (${marks})
         ORDER BY rank LIMIT ?`,
      )
      .all(match, ...values, limit) as (ConversationRow & { snippet: string; rank: number })[];

    const hits: ConversationHit[] = [
      ...inMessages.map((row) => ({ row, position: row.position, rank: row.rank })),
      ...inTitles.map((row) => ({ row, position: null, rank: row.rank })),
    ]
      .sort((a, b) => a.rank - b.rank)
      .slice(0, limit)
      .map(({ row, position, rank }) => ({
        id: row.id,
        app: row.app,
        sourceId: row.source_id,
        part: row.part,
        title: row.title,
        position,
        snippet: row.snippet.slice(0, SNIPPET_CHARS),
        score: -rank,
      }));
    return Promise.resolve(hits);
  }

  recent(
    options: VisibleTo & { readonly limit: number; readonly maxChars: number },
  ): Promise<RecentEntry[]> {
    const { marks, values } = this.visible(options);
    const limit = Math.min(Math.max(1, options.limit), 50);
    const rows = this.db
      .prepare(
        `SELECT * FROM conversations WHERE privacy IN (${marks})
         ORDER BY saved DESC, id DESC LIMIT ?`,
      )
      .all(...values, limit) as ConversationRow[];

    const entries: RecentEntry[] = [];
    let budget = Math.max(1, options.maxChars);
    for (const row of rows) {
      if (budget <= 0) {
        break;
      }
      const title = row.title.slice(0, budget);
      budget -= title.length;
      const highlights =
        row.highlights === null || budget <= 0 ? undefined : row.highlights.slice(0, budget);
      budget -= highlights?.length ?? 0;
      entries.push({
        id: row.id,
        app: row.app,
        part: row.part,
        title,
        saved: row.saved,
        ...(highlights === undefined ? {} : { highlights }),
      });
    }
    return Promise.resolve(entries);
  }

  remove(id: string): Promise<Result<number, ConversationError>> {
    const row = this.db.prepare('SELECT app, source_id FROM conversations WHERE id = ?').get(id) as
      { app: string; source_id: string } | undefined;
    if (row === undefined) {
      return Promise.resolve(err({ code: 'not_found', message: 'No such conversation.' }));
    }
    const erase = this.db.transaction((): number => {
      const ids = (
        this.db
          .prepare('SELECT id FROM conversations WHERE app = ? AND source_id = ?')
          .all(row.app, row.source_id) as { id: string }[]
      ).map((part) => part.id);
      for (const part of ids) {
        this.db.prepare('DELETE FROM messages_fts WHERE conversation_id = ?').run(part);
        this.db.prepare('DELETE FROM titles_fts WHERE conversation_id = ?').run(part);
        // The messages follow (ON DELETE CASCADE).
        this.db.prepare('DELETE FROM conversations WHERE id = ?').run(part);
      }
      return ids.length;
    });
    return Promise.resolve(ok(erase()));
  }

  async *exportAll(): AsyncGenerator<Conversation> {
    const rows = this.db
      .prepare('SELECT * FROM conversations ORDER BY saved, id')
      .all() as ConversationRow[];
    for (const row of rows) {
      const messages = this.db
        .prepare(
          'SELECT position, role, at, text FROM messages WHERE conversation_id = ? ORDER BY position',
        )
        .all(row.id) as MessageRow[];
      yield {
        ...this.summary(row),
        ...(row.started === null ? {} : { started: row.started }),
        ...(row.highlights === null ? {} : { highlights: row.highlights }),
        originClient: row.origin_client,
        transcript: messages.map((message) => ({
          role: message.role as ConversationRole,
          text: message.text,
          ...(message.at === null ? {} : { at: message.at }),
        })),
        nextOffset: null,
      };
      await Promise.resolve();
    }
  }

  async backupTo(file: string): Promise<Result<void, ConversationError>> {
    try {
      // Create it ourselves, so it has mode 0600 from the start and nothing is overwritten.
      closeSync(openSync(file, 'wx', 0o600));
    } catch {
      return err({
        code: 'backup_failed',
        message: 'Could not create the backup file: its folder must exist and the file must not.',
      });
    }
    try {
      await this.db.backup(file);
      chmodSync(file, 0o600);
      return ok(undefined);
    } catch {
      return err({ code: 'backup_failed', message: 'The backup did not complete.' });
    }
  }

  stats(): Promise<{
    conversations: number;
    messages: number;
    bytes: number;
    location: string;
  }> {
    const count = (table: string): number =>
      (this.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
    return Promise.resolve({
      conversations: count('conversations'),
      messages: count('messages'),
      bytes: statSync(this.file).size,
      location: this.file,
    });
  }

  close(): void {
    this.db.close();
  }
}
