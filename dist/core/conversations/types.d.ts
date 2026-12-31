/**
 * Conversation memory: what the store promises (spec `conversation-memory.md`).
 *
 * The MCP tools depend on {@link ConversationStore} and on nothing else. Today the only
 * implementation is SQLite on the Mac; another database can replace it without changing a tool,
 * as long as it passes the same contract test.
 */
import type { Result } from '../storage/result.js';
import type { PrivacyClass } from '../storage/schema.js';
/** Who said it. Anything else is refused. */
export declare const CONVERSATION_ROLES: readonly ["user", "assistant"];
/** One of the allowed roles. */
export type ConversationRole = (typeof CONVERSATION_ROLES)[number];
/** Privacy classes a saved conversation may have (never more open than `personal`). */
export declare const CONVERSATION_PRIVACY: readonly ["personal", "client", "restricted"];
/** One of the privacy classes a conversation can be saved with. */
export type ConversationPrivacy = (typeof CONVERSATION_PRIVACY)[number];
/** One turn of a conversation. */
export interface ConversationMessage {
    readonly role: ConversationRole;
    readonly text: string;
    /** When it was said, as an ISO timestamp, if the host knows. */
    readonly at?: string;
}
/** What an assistant sends to save one part of a conversation. */
export interface SaveConversationInput {
    /** The host the conversation came from: a short slug such as `claude`. */
    readonly app: string;
    /** The host's own identifier of the conversation. Stored as text, never used as a path. */
    readonly sourceId: string;
    /** 1 for the first save; a conversation that went on is saved again as part 2, 3... */
    readonly part: number;
    readonly title?: string;
    /** When the conversation started, as an ISO timestamp. */
    readonly started?: string;
    /** A few lines on what was decided and what is pending: what is loaded when starting. */
    readonly highlights?: string;
    readonly privacy: ConversationPrivacy;
    /** The authenticated client that saved it (never what the client says about itself). */
    readonly originClient: string;
    readonly messages: readonly ConversationMessage[];
}
/** A saved part, without its text. */
export interface SavedConversation {
    /** `conversation_` plus a ULID. Each part has its own. */
    readonly id: string;
    readonly app: string;
    readonly sourceId: string;
    readonly part: number;
    readonly title: string;
    /** Number of messages in this part. */
    readonly messages: number;
    /** When it was saved, as an ISO timestamp. */
    readonly saved: string;
    readonly privacy: ConversationPrivacy;
}
/** One page of a saved part's transcript. */
export interface Conversation extends SavedConversation {
    readonly started?: string;
    readonly highlights?: string;
    readonly originClient: string;
    readonly transcript: readonly ConversationMessage[];
    /** Where the next page starts, or `null` when this page reaches the end. */
    readonly nextOffset: number | null;
}
/** A search result: a snippet, never the whole text. */
export interface ConversationHit {
    readonly id: string;
    readonly app: string;
    readonly sourceId: string;
    readonly part: number;
    readonly title: string;
    /** Position of the matching message, or `null` when the title matched. */
    readonly position: number | null;
    /** The matching text with the matched words in [brackets], at most 200 characters. */
    readonly snippet: string;
    /** Higher is more relevant. Only meaningful within one search. */
    readonly score: number;
}
/** One entry of the start-up digest. */
export interface RecentEntry {
    readonly id: string;
    readonly app: string;
    readonly part: number;
    readonly title: string;
    readonly saved: string;
    readonly highlights?: string;
}
/** Why a conversation call failed. */
export type ConversationErrorCode = 'invalid_request' | 'already_saved' | 'too_large' | 'secret_detected' | 'not_found' | 'backup_failed';
/** A typed, presentable reason. The message never contains any of the conversation's text. */
export interface ConversationError {
    readonly code: ConversationErrorCode;
    readonly message: string;
}
/** Which conversations a read may return. Omitted means all (the user's own commands). */
export interface VisibleTo {
    readonly privacy?: readonly PrivacyClass[];
}
/** Options for reading a transcript page. */
export interface GetOptions extends VisibleTo {
    /** First message to return (0-based). Defaults to 0. */
    readonly offset?: number;
    /** Most messages in the page. Defaults to 50. */
    readonly limit?: number;
    /** Most characters of text in the page. Defaults to 20,000. */
    readonly maxChars?: number;
}
/** Everything the tools and the user's commands need from a conversation store. */
export interface ConversationStore {
    /** Everything saved for this app: enough to see what is missing or has grown. */
    list(app: string, options?: VisibleTo): Promise<SavedConversation[]>;
    /** Saves one part. Refuses a key that exists, input that is too large or holds a secret. */
    save(input: SaveConversationInput): Promise<Result<SavedConversation, ConversationError>>;
    /** Reads a page of a part's transcript. */
    get(id: string, options?: GetOptions): Promise<Result<Conversation, ConversationError>>;
    /** Full-text search; snippets only. */
    search(query: string, options: VisibleTo & {
        readonly limit: number;
    }): Promise<ConversationHit[]>;
    /** The latest saved parts, with their highlights, in at most `maxChars` characters. */
    recent(options: VisibleTo & {
        readonly limit: number;
        readonly maxChars: number;
    }): Promise<RecentEntry[]>;
    /** Deletes a part and every other part of the same conversation; returns how many parts. */
    remove(id: string): Promise<Result<number, ConversationError>>;
    /** Every saved part, oldest first, with its whole transcript. */
    exportAll(): AsyncIterable<Conversation>;
    /** A consistent copy of the store in `file`, created with mode 0600. Refuses to overwrite. */
    backupTo(file: string): Promise<Result<void, ConversationError>>;
    /** Counts, for `haversack conversations status`. */
    stats(): Promise<{
        conversations: number;
        messages: number;
        bytes: number;
        /** Where the data is kept, for the user to find it. */
        location: string;
    }>;
    /** Releases the database. */
    close(): void;
}
