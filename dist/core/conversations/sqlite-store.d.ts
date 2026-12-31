import { type Result } from '../storage/result.js';
import { type Conversation, type ConversationError, type ConversationHit, type ConversationStore, type GetOptions, type RecentEntry, type SaveConversationInput, type SavedConversation, type VisibleTo } from './types.js';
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
/** The ConversationStore backed by SQLite (better-sqlite3). */
export declare class SqliteConversationStore implements ConversationStore {
    private readonly db;
    private readonly now;
    private readonly newId;
    private readonly maxChars;
    private readonly scanSecrets;
    private readonly dataDir;
    constructor(options: SqliteConversationStoreOptions);
    /**
     * `$HAVERSACK_DATA_DIR`, or `~/.local/share/haversack`.
     *
     * Installations from before the rename keep working: `$SKWYRE_DATA_DIR` is still read, and an
     * existing `~/.local/share/skwyre` is used while the new folder does not exist yet.
     */
    static defaultDataDir(env?: NodeJS.ProcessEnv): string;
    /** Absolute path of the database file. */
    get file(): string;
    /** The privacy classes a read may see, as a list of bound-parameter placeholders and values. */
    private visible;
    /** The compact view of a row. */
    private summary;
    list(app: string, options?: VisibleTo): Promise<SavedConversation[]>;
    save(input: SaveConversationInput): Promise<Result<SavedConversation, ConversationError>>;
    get(id: string, options?: GetOptions): Promise<Result<Conversation, ConversationError>>;
    search(query: string, options: VisibleTo & {
        readonly limit: number;
    }): Promise<ConversationHit[]>;
    recent(options: VisibleTo & {
        readonly limit: number;
        readonly maxChars: number;
    }): Promise<RecentEntry[]>;
    remove(id: string): Promise<Result<number, ConversationError>>;
    exportAll(): AsyncGenerator<Conversation>;
    backupTo(file: string): Promise<Result<void, ConversationError>>;
    stats(): Promise<{
        conversations: number;
        messages: number;
        bytes: number;
        location: string;
    }>;
    close(): void;
}
