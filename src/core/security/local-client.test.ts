import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ClientRegistry, RegistryError } from './clients.js';
import {
  ensureLocalClient,
  localClientName,
  localTokenPath,
  readLocalToken,
} from './local-client.js';

let dir: string;
let root: string;
let registry: ClientRegistry;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'haversack-local-'));
  root = join(dir, 'repo');
  registry = new ClientRegistry({ dir: join(dir, 'config') });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('local client name', () => {
  it('is local- plus a clean version of the host name', () => {
    expect(localClientName('Example-MacBook.local')).toBe('local-example-macbook-local');
    expect(localClientName('Mac_mini 2')).toBe('local-mac-mini-2');
    expect(localClientName('---')).toBe('local-host');
  });

  it('always fits the registry name rules', async () => {
    const { client } = await registry.add(localClientName('x'.repeat(100)), { internal: true });
    expect(client.name.length).toBeLessThanOrEqual(40);
  });
});

describe('ensureLocalClient', () => {
  it('creates a read-and-write client and keeps its token in a private file', async () => {
    const token = await ensureLocalClient(registry, root, 'mac');
    expect(await readLocalToken(root)).toBe(token);
    expect((await stat(localTokenPath(root))).mode & 0o777).toBe(0o600);
    expect(await registry.verify(token)).toMatchObject({
      name: 'local-mac',
      scopes: ['read', 'write'],
    });
  });

  it('reuses a token that still works', async () => {
    const first = await ensureLocalClient(registry, root, 'mac');
    expect(await ensureLocalClient(registry, root, 'mac')).toBe(first);
    expect((await registry.list()).filter((c) => c.name === 'local-mac')).toHaveLength(1);
  });

  it('replaces the client when the token is lost or revoked', async () => {
    const first = await ensureLocalClient(registry, root, 'mac');
    await registry.revoke('local-mac');
    const second = await ensureLocalClient(registry, root, 'mac');
    expect(second).not.toBe(first);
    expect(await registry.verify(first)).toBeNull();
    expect(await registry.verify(second)).not.toBeNull();
  });

  it('does not accept a token that belongs to another client', async () => {
    const { token: phone } = await registry.add('phone');
    await ensureLocalClient(registry, root, 'mac');
    // Overwrite the file with the phone's token: it must not be taken as the local one.
    const { atomicWriteFile } = await import('../storage/fs.js');
    await atomicWriteFile(localTokenPath(root), `${phone}\n`, { mode: 0o600 });
    const repaired = await ensureLocalClient(registry, root, 'mac');
    expect(repaired).not.toBe(phone);
    expect((await registry.verify(repaired))?.name).toBe('local-mac');
  });
});

describe('the local- prefix', () => {
  it('is reserved: people cannot create such clients', async () => {
    await expect(registry.add('local-evil')).rejects.toBeInstanceOf(RegistryError);
  });
});
