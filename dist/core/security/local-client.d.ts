import type { ClientRegistry } from './clients.js';
/** Prefix of the names that belong to the local client. */
export declare const LOCAL_CLIENT_PREFIX = "local-";
/** Path of the token file. */
export declare function localTokenPath(root: string): string;
/** The registry name of this machine's local client. */
export declare function localClientName(host?: string): string;
/** The saved token, or `null` when there is none. */
export declare function readLocalToken(root: string): Promise<string | null>;
/**
 * Makes sure this machine has a working local client and returns its token.
 *
 * A saved token that still works is reused. Otherwise (first use, a lost file, a revoked
 * client) the old client is revoked and a new one is created.
 */
export declare function ensureLocalClient(registry: ClientRegistry, root: string, host?: string): Promise<string>;
