import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog } from '../../core/audit/index.js';
import { SqliteConversationStore } from '../../core/conversations/index.js';
import { SearchIndex } from '../../core/indexing/search-index.js';
import type { ClientScope } from '../../core/security/clients.js';
import { DocumentStore } from '../../core/storage/store.js';
import { CONVERSATION_NOTICE } from './conversations-tools.js';
import { createHaversackServer } from './server.js';

let dir: string;
let root: string;
let index: SearchIndex;
let conversations: SqliteConversationStore;
const clients: Client[] = [];

/** Connects a client to a new server. Without `store`, the server has no conversation tools. */
async function connect(
  options: { scopes?: readonly ClientScope[]; store?: boolean; audit?: AuditLog } = {},
): Promise<Client> {
  const server = createHaversackServer({
    root,
    store: new DocumentStore(root),
    index,
    actor: 'agent:claude-mobile',
    ...(options.scopes === undefined ? {} : { scopes: options.scopes }),
    ...(options.audit === undefined ? {} : { audit: options.audit }),
    ...(options.store === false ? {} : { conversations }),
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'Any Assistant', version: '1.0.0' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  clients.push(client);
  return client;
}

/** Calls a tool and returns its structured result and error flag. */
async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; value: Record<string, unknown> }> {
  const result = await client.callTool({ name, arguments: args });
  return {
    isError: result.isError === true,
    value: (result.structuredContent ?? {}) as Record<string, unknown>,
  };
}

/** Arguments for `conversation_save`. */
function save(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    app: 'claude',
    source_id: 'chat-1',
    title: 'Viagem',
    highlights: 'Decidimos Quioto. Falta reservar.',
    messages: [
      { role: 'user', text: 'Quero ir a Quioto na primavera.' },
      { role: 'assistant', text: 'Boa ideia, vamos ver voos.' },
    ],
    ...overrides,
  };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'haversack-convtools-'));
  root = join(dir, 'repo');
  await mkdir(join(root, 'knowledge'), { recursive: true });
  index = new SearchIndex(root);
  conversations = new SqliteConversationStore({ dataDir: join(dir, 'data') });
});

afterEach(async () => {
  for (const client of clients.splice(0)) {
    await client.close().catch(() => undefined);
  }
  index.close();
  conversations.close();
  await rm(dir, { recursive: true, force: true });
});

describe('conversation tools', () => {
  it('offers the five tools to a client that may write, and no save to one that may not', async () => {
    const writer = await connect();
    const names = (await writer.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'conversations_list',
        'conversation_save',
        'conversations_search',
        'conversation_get',
        'conversations_recent',
      ]),
    );
    const reader = await connect({ scopes: ['read'] });
    const readerNames = (await reader.listTools()).tools.map((tool) => tool.name);
    expect(readerNames).toContain('conversations_list');
    expect(readerNames).not.toContain('conversation_save');
  });

  it('offers none of them when the server has no conversation store', async () => {
    const client = await connect({ store: false });
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names.filter((name) => name.startsWith('conversation'))).toEqual([]);
  });

  it('saves, lists, refuses a repeat and accepts the next part', async () => {
    const client = await connect();
    const saved = await call(client, 'conversation_save', save());
    expect(saved.isError).toBe(false);
    expect(saved.value['saved']).toMatchObject({ source_id: 'chat-1', part: 1, messages: 2 });

    const listed = await call(client, 'conversations_list', { app: 'claude' });
    expect(listed.value['notice']).toBe(CONVERSATION_NOTICE);
    expect(listed.value['conversations']).toHaveLength(1);

    const again = await call(client, 'conversation_save', save());
    expect(again).toMatchObject({ isError: true, value: { error: 'already_saved' } });
    expect((await call(client, 'conversation_save', save({ part: 2 }))).isError).toBe(false);
    expect((await call(client, 'conversations_list', { app: 'claude' })).value['count']).toBe(2);
  });

  it('records the authenticated client as the origin, whatever the input says', async () => {
    const client = await connect();
    await call(
      client,
      'conversation_save',
      save({ originClient: 'someone-else', origin_client: 'x' }),
    );
    const [entry] = await conversations.list('claude');
    const full = await conversations.get(entry?.id ?? '');
    expect(full.ok && full.value.originClient).toBe('claude-mobile');
  });

  it('searches, reads in pages and gives the digest, each with the notice', async () => {
    const client = await connect();
    const messages = Array.from({ length: 6 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: i === 0 ? 'Falámos da Lousã e do preço.' : `mensagem ${String(i)}`,
    }));
    await call(client, 'conversation_save', save({ messages }));

    const found = await call(client, 'conversations_search', { query: 'lousa' });
    expect(found.value['notice']).toBe(CONVERSATION_NOTICE);
    const results = found.value['results'] as { id: string; snippet: string }[];
    expect(results).toHaveLength(1);
    expect(results[0]?.snippet).toContain('[Lousã]');

    const page = await call(client, 'conversation_get', { id: results[0]?.id, limit: 4 });
    expect(page.value['notice']).toBe(CONVERSATION_NOTICE);
    expect(page.value['transcript']).toHaveLength(4);
    expect(page.value['next_offset']).toBe(4);
    const rest = await call(client, 'conversation_get', { id: results[0]?.id, offset: 4 });
    expect(rest.value['transcript']).toHaveLength(2);
    expect(rest.value['next_offset']).toBeNull();

    const recent = await call(client, 'conversations_recent', {});
    expect(recent.value['notice']).toBe(CONVERSATION_NOTICE);
    const entries = recent.value['conversations'] as Record<string, unknown>[];
    expect(entries[0]).toMatchObject({
      title: 'Viagem',
      highlights: 'Decidimos Quioto. Falta reservar.',
    });
    expect(JSON.stringify(recent.value)).not.toContain('Falámos da Lousã');

    const small = await call(client, 'conversations_recent', { max_chars: 100 });
    const chars = (small.value['conversations'] as { title: string; highlights?: string }[]).reduce(
      (n, e) => n + e.title.length + (e.highlights?.length ?? 0),
      0,
    );
    expect(chars).toBeLessThanOrEqual(100);
  });

  it('keeps client and restricted conversations from every agent tool, even the one that saved it', async () => {
    const client = await connect();
    const saved = await call(
      client,
      'conversation_save',
      save({ privacy: 'client', title: 'Cliente X' }),
    );
    const id = (saved.value['saved'] as { id: string }).id;

    expect((await call(client, 'conversations_list', { app: 'claude' })).value['count']).toBe(0);
    expect((await call(client, 'conversations_search', { query: 'quioto' })).value['count']).toBe(
      0,
    );
    expect((await call(client, 'conversations_recent', {})).value['count']).toBe(0);
    expect(await call(client, 'conversation_get', { id })).toMatchObject({
      isError: true,
      value: { error: 'not_found' },
    });
    // The user's own view (the store, not a tool) still has it.
    expect((await conversations.get(id)).ok).toBe(true);
  });

  it('refuses text that is too large or looks like a secret, without echoing the text', async () => {
    const client = await connect();
    const huge = await call(
      client,
      'conversation_save',
      save({ messages: [{ role: 'user', text: 'palavra '.repeat(20_000) }] }),
    );
    expect(huge).toMatchObject({ isError: true, value: { error: 'too_large' } });

    const secret = await call(
      client,
      'conversation_save',
      save({ messages: [{ role: 'user', text: 'chave AKIAIOSFODNN7EXAMPLE' }] }),
    );
    expect(secret).toMatchObject({ isError: true, value: { error: 'secret_detected' } });
    expect(JSON.stringify(secret.value)).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(await conversations.list('claude')).toEqual([]);
  });

  it('never lets a conversation show up in the knowledge search', async () => {
    const client = await connect();
    await call(
      client,
      'conversation_save',
      save({ messages: [{ role: 'user', text: 'zebraxpto único' }] }),
    );
    const found = await call(client, 'knowledge_search', { query: 'zebraxpto' });
    expect(found.value['count']).toBe(0);
    expect(
      (await call(client, 'conversations_search', { query: 'zebraxpto' })).value['count'],
    ).toBe(1);
  });

  it('audits the call by tool and outcome, never the text', async () => {
    const audit = new AuditLog(root);
    const client = await connect({ audit });
    await call(
      client,
      'conversation_save',
      save({ messages: [{ role: 'user', text: 'segredo-do-texto' }] }),
    );
    const folder = join(root, '.haversack', 'audit');
    const lines = (
      await Promise.all((await readdir(folder)).map((name) => readFile(join(folder, name), 'utf8')))
    ).join('');
    expect(lines).toContain('conversation_save');
    expect(lines).not.toContain('segredo-do-texto');
    expect(lines).not.toContain('Viagem');
  });
});
