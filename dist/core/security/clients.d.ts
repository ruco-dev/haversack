/** What a client may do: `read` searches and reads, `write` also creates and updates. */
export type ClientScope = 'read' | 'write';
/** A client as stored on disk. */
interface StoredClient {
    readonly id: string;
    readonly name: string;
    readonly scopes: readonly ClientScope[];
    /** Hex SHA-256 of the token. */
    readonly tokenHash: string;
    readonly created: string;
    readonly lastUsed?: string;
    readonly revoked?: string;
}
/** A client as shown to people and programs: everything except the token hash. */
export type ClientRecord = Omit<StoredClient, 'tokenHash'>;
/** Who a valid token belongs to. */
export interface VerifiedClient {
    readonly id: string;
    readonly name: string;
    readonly scopes: readonly ClientScope[];
}
/** Prefix that makes a Haversack token recognisable (and easy for secret scanners to flag). */
export declare const TOKEN_PREFIX = "skw_";
/** The registry could not be read or understood. It is never replaced silently. */
export declare class RegistryError extends Error {
    constructor(message: string);
}
/** Options for {@link ClientRegistry}. */
export interface ClientRegistryOptions {
    /** Folder that holds `clients.json`. Defaults to {@link ClientRegistry.defaultDir}. */
    readonly dir?: string;
    /** The current time. Tests pass a fixed one. */
    readonly now?: () => Date;
}
/** Reads and manages the registry file. Every call re-reads it, so a revoke is immediate. */
export declare class ClientRegistry {
    private readonly dir;
    private readonly now;
    /** Writes of one instance run one after the other. */
    private queue;
    constructor(options?: ClientRegistryOptions);
    /**
     * `$HAVERSACK_CONFIG_DIR`, or `~/.config/haversack`. Before the rename this was `skwyre`: that
     * name's variable and folder are still honoured so existing client tokens keep working.
     */
    static defaultDir(env?: NodeJS.ProcessEnv): string;
    /** Absolute path of the registry file. */
    get file(): string;
    /**
     * Creates a client and its token.
     *
     * @returns the client and the token. **The token cannot be recovered later.**
     * @throws RegistryError If the name is invalid or an active client already has it.
     */
    add(name: string, options?: {
        readOnly?: boolean;
        internal?: boolean;
    }): Promise<{
        client: ClientRecord;
        token: string;
    }>;
    /** Every client, revoked ones included. Never contains a token or a hash. */
    list(): Promise<ClientRecord[]>;
    /**
     * Revokes the active client with this name. Its token stops working at once.
     *
     * @returns the revoked client, or `null` when no active client has that name
     */
    revoke(name: string): Promise<ClientRecord | null>;
    /**
     * Finds who a token belongs to.
     *
     * @returns the client, or `null` for an unknown or revoked token (the caller must not say which)
     */
    verify(token: string): Promise<VerifiedClient | null>;
    /** Records the use of a client, at most once a minute. A failure here never blocks access. */
    private touch;
    /** Reads the registry. A missing file is an empty registry; a damaged one is an error. */
    private load;
    /** Reads, changes and writes the registry, one change at a time. */
    private update;
}
export {};
