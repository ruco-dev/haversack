import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SearchIndex } from '../../core/indexing/search-index.js';
import { ClientRegistry } from '../../core/security/clients.js';
import { GitRepository } from '../../core/storage/git.js';
import { DocumentStore } from '../../core/storage/store.js';
import { runBridge } from './bridge.js';
import { startHttpServer, type RunningHttpServer } from './http.js';

const NOTE = [
  '---',
  'id: note_01HZZZZZZZZZZZZZZZZZZZZZZ1',
  'type: note',
  'title: Viagem ao Japão',
  'created: 2026-01-01T00:00:00Z',
  'updated: 2026-01-01T00:00:00Z',
  'privacy: personal',
  '---',
  '',
  'Quero ir a Quioto na primavera.',
  '',
].join('\n');

let dir: string;
let git: GitRepository;
let index: SearchIndex;
let registry: ClientRegistry;
let running: RunningHttpServer;
let token: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'haversack-bridge-'));
  const root = join(dir, 'repo');
  await mkdir(join(root, 'knowledge'), { recursive: true });
  git = new GitRepository(root);
  await git.init();
  await writeFile(join(root, 'knowledge/japan.md'), NOTE);
  await git.commitPending({ actor: 'haversack', message: 'seed' });
  index = new SearchIndex(root);
  await index.reindex();
  registry = new ClientRegistry({ dir: join(dir, 'config') });
  token = (await registry.add('local-mac', { internal: true })).token;
  running = await startHttpServer({
    root,
    store: new DocumentStore(root, { journal: git }),
    index,
    registry,
    port: 0,
  });
});

afterEach(async () => {
  await running.close();
  index.close();
  await rm(dir, { recursive: true, force: true });
});

/** A client talking to the bridge through an in-memory pipe, as Claude Desktop would. */
function through(port: number, bridgeToken: string) {
  const [clientSide, bridgeSide] = InMemoryTransport.createLinkedPair();
  const errors: Error[] = [];
  const bridge = runBridge(bridgeSide, { port, token: bridgeToken }, (error) => errors.push(error));
  const client = new Client({ name: 'claude-desktop', version: '1' });
  return { client, clientSide, bridge, errors };
}

describe('stdio bridge', () => {
  it('carries a whole conversation to the server and back', async () => {
    const { client, clientSide, bridge } = through(running.port, token);
    await client.connect(clientSide);

    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain('knowledge_search');
    const found = await client.callTool({
      name: 'knowledge_search',
      arguments: { query: 'quioto' },
    });
    expect(JSON.stringify(found.structuredContent)).toContain('knowledge/japan.md');
    expect(running.sessionCount()).toBe(1);

    await client.close();
    await bridge; // It stops when the local side closes.
    expect(running.sessionCount()).toBe(0); // …and ends its session politely.
  });

  it('writes as the local client, not as what the program says it is', async () => {
    const { client, clientSide, bridge } = through(running.port, token);
    await client.connect(clientSide);
    await client.callTool({
      name: 'knowledge_create',
      arguments: { path: 'knowledge/via-bridge.md', type: 'note', title: 'Via ponte', body: 'x' },
    });
    const [latest] = await git.history('knowledge/via-bridge.md');
    expect(latest?.author).toBe('agent:local-mac');
    await client.close();
    await bridge;
  });

  it('answers the program instead of hanging when the server refuses it', async () => {
    const { client, clientSide, bridge, errors } = through(running.port, 'skw_wrong');
    await expect(client.connect(clientSide)).rejects.toThrow();
    expect(errors.length).toBeGreaterThan(0);
    await client.close().catch(() => undefined);
    await bridge;
  });
});
