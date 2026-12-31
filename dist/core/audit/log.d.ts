/** What kind of thing happened. */
export type AuditEvent = 'tool' | 'auth_failed' | 'client_revoked';
/** One line of the log. */
export interface AuditEntry {
    /** ISO time. */
    readonly time: string;
    readonly event: AuditEvent;
    /** The client name, or `-` when nobody could be identified. */
    readonly client: string;
    /** The tool called (`event: 'tool'`). */
    readonly tool?: string;
    /** The repository path the tool worked on, when it had one. */
    readonly path?: string;
    /** `ok`, or a short code such as `not_found`, `error`, `unauthorized`. */
    readonly outcome: string;
    /** How long the call took, in milliseconds. */
    readonly ms?: number;
}
/** What a caller supplies; the time is added. */
export type AuditInput = Omit<AuditEntry, 'time'>;
/** Folder with the monthly files. */
export declare function auditDir(root: string): string;
/** Appends to the audit log of one repository. */
export declare class AuditLog {
    private readonly root;
    private readonly now;
    constructor(root: string, options?: {
        now?: () => Date;
    });
    /**
     * Writes one line. Never throws: an audit problem must not stop the work it describes, so a
     * failure is handed to `onError` (if any) and otherwise ignored.
     */
    record(input: AuditInput, onError?: (error: unknown) => void): Promise<void>;
}
/** Options for {@link readAudit}. */
export interface ReadAuditOptions {
    /** Only this client. */
    readonly client?: string;
    /** How many of the latest matching entries. Defaults to 50. */
    readonly last?: number;
}
/** The latest entries, oldest first. Lines that cannot be read are skipped. */
export declare function readAudit(root: string, options?: ReadAuditOptions): Promise<AuditEntry[]>;
