import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ClientRegistry, RegistryError } from './clients.js';

let dir: string;
let clock: Date;
let registry: ClientRegistry;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'haversack-clients-'));
  clock = new Date('2026-12-11T12:00:00.000Z');
  registry = new ClientRegistry({ dir: join(dir, 'config'), now: () => clock });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('creating clients', () => {
  it('makes a token that verifies, and stores only its hash', async () => {
    const { client, token } = await registry.add('claude-mobile');
    expect(token).toMatch(/^skw_[A-Za-z0-9_-]{43}$/);
    expect(client.scopes).toEqual(['read', 'write']);
    expect(await registry.verify(token)).toEqual({
      id: client.id,
      name: 'claude-mobile',
      scopes: ['read', 'write'],
    });
    const file = await readFile(registry.file, 'utf8');
    expect(file).not.toContain(token);
    expect(file).toContain('tokenHash');
  });

  it('can be read-only', async () => {
    const { token } = await registry.add('phone', { readOnly: true });
    expect((await registry.verify(token))?.scopes).toEqual(['read']);
  });

  it('makes a different token every time', async () => {
    const a = await registry.add('one');
    const b = await registry.add('two');
    expect(a.token).not.toBe(b.token);
  });

  it.each(['', 'Claude Mobile', 'claude_mobile', '-x', 'a'.repeat(41)])(
    'refuses the name %j',
    async (name) => {
      await expect(registry.add(name)).rejects.toBeInstanceOf(RegistryError);
    },
  );

  it('refuses a second active client with the same name', async () => {
    await registry.add('phone');
    await expect(registry.add('phone')).rejects.toThrow('already an active client');
  });
});

describe('verifying tokens', () => {
  it('refuses a wrong, empty or truncated token', async () => {
    const { token } = await registry.add('phone');
    expect(await registry.verify('skw_wrong')).toBeNull();
    expect(await registry.verify('')).toBeNull();
    expect(await registry.verify(token.slice(0, -1))).toBeNull();
    expect(await registry.verify(`${token}x`)).toBeNull();
  });

  it('refuses everything when there is no registry yet', async () => {
    expect(await registry.verify('skw_anything')).toBeNull();
    expect(await registry.list()).toEqual([]);
  });

  it('stops accepting a revoked token at once', async () => {
    const { token } = await registry.add('phone');
    const revoked = await registry.revoke('phone');
    expect(revoked?.revoked).toBe('2026-12-11T12:00:00.000Z');
    expect(await registry.verify(token)).toBeNull();
  });

  it('allows the name to be used again after a revoke, with a new token', async () => {
    const first = await registry.add('phone');
    await registry.revoke('phone');
    const second = await registry.add('phone');
    expect(await registry.verify(first.token)).toBeNull();
    expect((await registry.verify(second.token))?.name).toBe('phone');
    expect(await registry.list()).toHaveLength(2);
  });

  it('answers null when revoking a client that does not exist or is already revoked', async () => {
    expect(await registry.revoke('nobody')).toBeNull();
    await registry.add('phone');
    await registry.revoke('phone');
    expect(await registry.revoke('phone')).toBeNull();
  });

  it('sees a revoke made through another instance (the CLI while a server runs)', async () => {
    const { token } = await registry.add('phone');
    await new ClientRegistry({ dir: join(dir, 'config') }).revoke('phone');
    expect(await registry.verify(token)).toBeNull();
  });
});

describe('listing', () => {
  it('never shows tokens or hashes', async () => {
    const { token } = await registry.add('phone');
    const listed = JSON.stringify(await registry.list());
    expect(listed).not.toContain(token);
    expect(listed).not.toContain('tokenHash');
    expect(listed).toContain('phone');
  });
});

describe('lastUsed', () => {
  it('is written at most once a minute', async () => {
    const { token } = await registry.add('phone');
    await registry.verify(token);
    const lastUsed = async (): Promise<string | undefined> => (await registry.list())[0]?.lastUsed;
    expect(await lastUsed()).toBe('2026-12-11T12:00:00.000Z');

    clock = new Date('2026-12-11T12:00:30.000Z');
    await registry.verify(token);
    expect(await lastUsed()).toBe('2026-12-11T12:00:00.000Z');

    clock = new Date('2026-12-11T12:01:01.000Z');
    await registry.verify(token);
    expect(await lastUsed()).toBe('2026-12-11T12:01:01.000Z');
  });
});

describe('the file', () => {
  it.skipIf(process.platform === 'win32')('is private to the user', async () => {
    await registry.add('phone');
    expect((await stat(registry.file)).mode & 0o777).toBe(0o600);
    expect((await stat(join(dir, 'config'))).mode & 0o777).toBe(0o700);
  });

  it('is never replaced when it is damaged', async () => {
    await registry.add('phone');
    await writeFile(registry.file, '{ not json');
    await expect(registry.add('other')).rejects.toBeInstanceOf(RegistryError);
    await expect(registry.verify('skw_x')).rejects.toBeInstanceOf(RegistryError);
    expect(await readFile(registry.file, 'utf8')).toBe('{ not json');
  });

  it('keeps every client when several are added at the same time', async () => {
    await Promise.all(['a', 'b', 'c', 'd'].map((name) => registry.add(name)));
    expect((await registry.list()).map((c) => c.name).sort()).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('the default folder', () => {
  it('follows HAVERSACK_CONFIG_DIR', () => {
    expect(ClientRegistry.defaultDir({ HAVERSACK_CONFIG_DIR: '/tmp/x' })).toBe('/tmp/x');
    expect(ClientRegistry.defaultDir({})).toMatch(/\.config[/\\]haversack$/);
  });
});
