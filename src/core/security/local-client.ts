/**
 * The local client: how programs on this Mac (the stdio bridge, `haversack sync`…) prove to a
 * running server that they are on this Mac.
 *
 * It is an ordinary registry client named `local-<hostname>`, with read and write access. Its
 * token is kept in `<repo>/.haversack/local-token` (mode 0600, git-ignored) because the registry
 * only stores a hash. The `local-` prefix is reserved: `haversack client add` refuses it, so a
 * token for a phone can never be mistaken for one of these.
 */
import { readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { atomicWriteFile, isErrno } from '../storage/fs.js';
import type { ClientRegistry } from './clients.js';

/** Prefix of the names that belong to the local client. */
export const LOCAL_CLIENT_PREFIX = 'local-';

/** Path of the token file. */
export function localTokenPath(root: string): string {
  return join(root, '.haversack', 'local-token');
}

/** The registry name of this machine's local client. */
export function localClientName(host: string = hostname()): string {
  const slug =
    host
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, '-')
      .replaceAll(/^-+|-+$/g, '')
      .slice(0, 30)
      .replaceAll(/-+$/g, '') || 'host';
  return `${LOCAL_CLIENT_PREFIX}${slug}`;
}

/** The saved token, or `null` when there is none. */
export async function readLocalToken(root: string): Promise<string | null> {
  try {
    const text = (await readFile(localTokenPath(root), 'utf8')).trim();
    return text === '' ? null : text;
  } catch (error) {
    if (isErrno(error, 'ENOENT')) {
      return null;
    }
    throw error;
  }
}

/**
 * Makes sure this machine has a working local client and returns its token.
 *
 * A saved token that still works is reused. Otherwise (first use, a lost file, a revoked
 * client) the old client is revoked and a new one is created.
 */
export async function ensureLocalClient(
  registry: ClientRegistry,
  root: string,
  host?: string,
): Promise<string> {
  const name = localClientName(host);
  const saved = await readLocalToken(root);
  if (saved !== null) {
    const verified = await registry.verify(saved);
    if (verified?.name === name) {
      return saved;
    }
  }
  await registry.revoke(name);
  const { token } = await registry.add(name, { internal: true });
  await atomicWriteFile(localTokenPath(root), `${token}\n`, { mode: 0o600 });
  return token;
}
