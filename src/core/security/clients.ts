import { existsSync } from 'node:fs';
/**
 * The registry of clients allowed to use a Haversack server over the network (spec §9.2).
 *
 * Every device or app that connects (the phone, OpenCode, Claude Code…) is a *client* with its
 * own token, so access can be cut for one of them without touching the others, and every
 * write can be attributed to `agent:<name>`.
 *
 * The registry lives in the user's configuration folder, **never inside the data repository**:
 * the repository is synchronised with GitHub and must not carry anything that opens the door.
 * Only a SHA-256 hash of each token is stored; the token itself is shown once, when created.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { atomicWriteFile, isErrno } from '../storage/fs.js';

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

/** The registry file. */
interface RegistryFile {
  readonly version: 1;
  readonly clients: readonly StoredClient[];
}

/** A client name: lower-case letters, digits and hyphens. It becomes the actor `agent:<name>`. */
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Prefix that makes a Haversack token recognisable (and easy for secret scanners to flag). */
export const TOKEN_PREFIX = 'skw_';

/** Names that start like this belong to the local client (see `local-client.ts`). */
const LOCAL_PREFIX = 'local-';

/** `lastUsed` is refreshed at most this often, so a busy client does not rewrite the file. */
const LAST_USED_INTERVAL_MS = 60_000;

/** The registry could not be read or understood. It is never replaced silently. */
export class RegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RegistryError';
  }
}

/** Options for {@link ClientRegistry}. */
export interface ClientRegistryOptions {
  /** Folder that holds `clients.json`. Defaults to {@link ClientRegistry.defaultDir}. */
  readonly dir?: string;
  /** The current time. Tests pass a fixed one. */
  readonly now?: () => Date;
}

/** Hex SHA-256 of a token. */
function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Compares two hex hashes in constant time. */
function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Drops the token hash. */
function publicView(client: StoredClient): ClientRecord {
  return {
    id: client.id,
    name: client.name,
    scopes: client.scopes,
    created: client.created,
    ...(client.lastUsed === undefined ? {} : { lastUsed: client.lastUsed }),
    ...(client.revoked === undefined ? {} : { revoked: client.revoked }),
  };
}

/** Reads and manages the registry file. Every call re-reads it, so a revoke is immediate. */
export class ClientRegistry {
  private readonly dir: string;
  private readonly now: () => Date;
  /** Writes of one instance run one after the other. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: ClientRegistryOptions = {}) {
    this.dir = options.dir ?? ClientRegistry.defaultDir();
    this.now = options.now ?? (() => new Date());
  }

  /**
   * `$HAVERSACK_CONFIG_DIR`, or `~/.config/haversack`. Before the rename this was `skwyre`: that
   * name's variable and folder are still honoured so existing client tokens keep working.
   */
  static defaultDir(env: NodeJS.ProcessEnv = process.env): string {
    const given = env['HAVERSACK_CONFIG_DIR'] ?? env['SKWYRE_CONFIG_DIR'];
    if (given !== undefined && given !== '') return given;
    const current = join(homedir(), '.config', 'haversack');
    const legacy = join(homedir(), '.config', 'skwyre');
    return !existsSync(current) && existsSync(legacy) ? legacy : current;
  }

  /** Absolute path of the registry file. */
  get file(): string {
    return join(this.dir, 'clients.json');
  }

  /**
   * Creates a client and its token.
   *
   * @returns the client and the token. **The token cannot be recovered later.**
   * @throws RegistryError If the name is invalid or an active client already has it.
   */
  async add(
    name: string,
    options: { readOnly?: boolean; internal?: boolean } = {},
  ): Promise<{ client: ClientRecord; token: string }> {
    if (name.startsWith(LOCAL_PREFIX) && options.internal !== true) {
      throw new RegistryError(
        `The "${LOCAL_PREFIX}" prefix is reserved for this machine's own use.`,
      );
    }
    if (!NAME_PATTERN.test(name)) {
      throw new RegistryError(
        'A client name uses lower-case letters, digits and "-" (up to 40), e.g. claude-mobile.',
      );
    }
    const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const stored: StoredClient = {
      id: `cli_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
      name,
      scopes: options.readOnly === true ? ['read'] : ['read', 'write'],
      tokenHash: hashToken(token),
      created: this.now().toISOString(),
    };
    await this.update((clients) => {
      if (clients.some((c) => c.name === name && c.revoked === undefined)) {
        throw new RegistryError(`There is already an active client named ${name}.`);
      }
      return [...clients, stored];
    });
    return { client: publicView(stored), token };
  }

  /** Every client, revoked ones included. Never contains a token or a hash. */
  async list(): Promise<ClientRecord[]> {
    return (await this.load()).map(publicView);
  }

  /**
   * Revokes the active client with this name. Its token stops working at once.
   *
   * @returns the revoked client, or `null` when no active client has that name
   */
  async revoke(name: string): Promise<ClientRecord | null> {
    // A holder, because the change runs later and TypeScript cannot see it assign.
    const result: { revoked?: StoredClient } = {};
    const when = this.now().toISOString();
    await this.update((clients) =>
      clients.map((client) => {
        if (client.name === name && client.revoked === undefined) {
          result.revoked = { ...client, revoked: when };
          return result.revoked;
        }
        return client;
      }),
    );
    return result.revoked === undefined ? null : publicView(result.revoked);
  }

  /**
   * Finds who a token belongs to.
   *
   * @returns the client, or `null` for an unknown or revoked token (the caller must not say which)
   */
  async verify(token: string): Promise<VerifiedClient | null> {
    const presented = hashToken(token);
    let match: StoredClient | undefined;
    // Look at every entry, so the time taken does not reveal where a match was.
    for (const client of await this.load()) {
      if (sameHash(client.tokenHash, presented) && client.revoked === undefined) {
        match = client;
      }
    }
    if (match === undefined) {
      return null;
    }
    await this.touch(match);
    return { id: match.id, name: match.name, scopes: match.scopes };
  }

  /** Records the use of a client, at most once a minute. A failure here never blocks access. */
  private async touch(client: StoredClient): Promise<void> {
    const now = this.now();
    if (
      client.lastUsed !== undefined &&
      now.getTime() - Date.parse(client.lastUsed) < LAST_USED_INTERVAL_MS
    ) {
      return;
    }
    try {
      await this.update((clients) =>
        clients.map((c) => (c.id === client.id ? { ...c, lastUsed: now.toISOString() } : c)),
      );
    } catch {
      // Bookkeeping only: a read-only disk must not lock the user out.
    }
  }

  /** Reads the registry. A missing file is an empty registry; a damaged one is an error. */
  private async load(): Promise<StoredClient[]> {
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (error) {
      if (isErrno(error, 'ENOENT')) {
        return [];
      }
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new RegistryError(`${this.file} is not valid JSON. Fix or remove it by hand.`);
    }
    const clients = (parsed as Partial<RegistryFile> | null)?.clients;
    if (!Array.isArray(clients)) {
      throw new RegistryError(`${this.file} does not look like a Haversack client registry.`);
    }
    return clients as StoredClient[];
  }

  /** Reads, changes and writes the registry, one change at a time. */
  private update(change: (clients: StoredClient[]) => readonly StoredClient[]): Promise<void> {
    const run = this.queue.then(async () => {
      const next = change(await this.load());
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      await chmod(this.dir, 0o700);
      const body: RegistryFile = { version: 1, clients: next };
      await atomicWriteFile(this.file, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
    });
    // The next change waits for this one, even when this one fails.
    this.queue = run.catch(() => undefined);
    return run;
  }
}
