import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog, readAudit } from '../../core/audit/index.js';
import { SearchIndex } from '../../core/indexing/search-index.js';
import { ClientRegistry } from '../../core/security/clients.js';
import { GitRepository } from '../../core/storage/git.js';
import { DocumentStore } from '../../core/storage/store.js';
import { startHttpServer, type RunningHttpServer } from './http.js';

/** A document file with the given privacy. */
function doc(id: string, title: string, body: string, privacy = 'personal'): string {
  return [
    '---',
    `id: note_${id}`,
    'type: note',
    `title: ${title}`,
    'created: 2026-01-01T00:00:00Z',
    'updated: 2026-01-01T00:00:00Z',
    `privacy: ${privacy}`,
    '---',
    '',
    body,
    '',
  ].join('\n');
}

/** The first message of an MCP session, for tests that do not use the SDK client. */
const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'raw', version: '1' },
  },
};

const MCP_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};

let dir: string;
let root: string;
let git: GitRepository;
let index: SearchIndex;
let registry: ClientRegistry;
let running: RunningHttpServer;
let nowMs: number;
let open: Client[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'haversack-http-'));
  root = join(dir, 'repo');
  await mkdir(join(root, 'knowledge'), { recursive: true });
  git = new GitRepository(root);
  await git.init();
  await writeFile(
    join(root, 'knowledge/japan.md'),
    doc('01HZZZZZZZZZZZZZZZZZZZZZZ1', 'Viagem ao Japão', 'Quero ir a Quioto na primavera.'),
  );
  await writeFile(
    join(root, 'knowledge/clients-secret.md'),
    doc('01HZZZZZZZZZZZZZZZZZZZZZZ2', 'Cliente Quioto', 'Dados do cliente.', 'client'),
  );
  await git.commitPending({ actor: 'haversack', message: 'seed' });

  index = new SearchIndex(root);
  await index.reindex();
  registry = new ClientRegistry({ dir: join(dir, 'config') });
  nowMs = 1_000_000;
  open = [];
  running = await startHttpServer({
    root,
    store: new DocumentStore(root, { journal: git }),
    index,
    registry,
    port: 0,
    publicHosts: ['mac.example.ts.net'],
    now: () => nowMs,
    failureLimit: 3,
    maxBodyBytes: 2_000,
  });
});

afterEach(async () => {
  for (const client of open) {
    await client.close().catch(() => undefined);
  }
  await running.close();
  index.close();
  await rm(dir, { recursive: true, force: true });
});

const url = (path = '/mcp'): string => `http://127.0.0.1:${String(running.port)}${path}`;

/** Connects an MCP client with the SDK, as a phone or OpenCode would. */
async function connect(token: string): Promise<{
  client: Client;
  transport: StreamableHTTPClientTransport;
  id: () => string | undefined;
}> {
  const transport = new StreamableHTTPClientTransport(new URL(url()), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'Test Client', version: '1.0.0' });
  await client.connect(transport);
  open.push(client);
  return { client, transport, id: () => transport.sessionId };
}

/** Calls a tool and returns its structured result. */
async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const result = await client.callTool({ name, arguments: args });
  return (result.structuredContent ?? {}) as Record<string, unknown>;
}

/** True when a tool call fails, whether as an error result or as a protocol error. */
async function fails(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<boolean> {
  try {
    const result = await client.callTool({ name, arguments: args });
    return result.isError === true;
  } catch {
    return true;
  }
}

/** A plain POST to /mcp. */
async function post(token: string | null, body: unknown, extra: Record<string, string> = {}) {
  return fetch(url(), {
    method: 'POST',
    headers: {
      ...MCP_HEADERS,
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      ...extra,
    },
    body: JSON.stringify(body),
  });
}

describe('who may connect', () => {
  it('refuses requests without a token, or with a wrong one', async () => {
    const none = await post(null, INITIALIZE);
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toBe('Bearer');
    expect((await post('skw_wrong', INITIALIZE)).status).toBe(401);
    expect(await none.json()).toEqual({ error: 'unauthorized' });
  });

  it('refuses a revoked token, with the same answer', async () => {
    const { token } = await registry.add('phone');
    await registry.revoke('phone');
    const refused = await post(token, INITIALIZE);
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({ error: 'unauthorized' });
  });

  it('locks the door after too many failures, even for a good token, and reopens later', async () => {
    const { token } = await registry.add('phone');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await post('skw_wrong', INITIALIZE)).status).toBe(401);
    }
    const locked = await post(token, INITIALIZE);
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);

    nowMs += 5 * 60_000 + 1000;
    expect((await post(token, INITIALIZE)).status).toBe(200);
  });

  it('counts Funnel failures apart, so the internet cannot lock out this Mac', async () => {
    const { token } = await registry.add('phone');
    const funnel = { 'tailscale-funnel-request': 'https://mac.example.ts.net' };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await post('skw_wrong', INITIALIZE, funnel)).status).toBe(401);
    }
    // The Funnel door is locked, even for a good token...
    expect((await post(token, INITIALIZE, funnel)).status).toBe(429);
    // ...but a request from this Mac still gets in.
    expect((await post(token, INITIALIZE)).status).toBe(200);
  });

  it('keeps local failures from locking the Funnel door, too', async () => {
    const { token } = await registry.add('phone');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await post('skw_wrong', INITIALIZE)).status).toBe(401);
    }
    expect((await post(token, INITIALIZE)).status).toBe(429);
    const funnel = { 'tailscale-funnel-request': 'https://mac.example.ts.net' };
    expect((await post(token, INITIALIZE, funnel)).status).toBe(200);
  });

  it('answers /healthz without a token, with nothing else', async () => {
    const health = await fetch(url('/healthz'));
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });
  });

  it('knows no other paths', async () => {
    expect((await fetch(url('/.well-known/oauth-protected-resource'))).status).toBe(404);
  });
});

describe('where requests come from', () => {
  /** A GET with a chosen Host header (fetch does not let a script set it). */
  function getWithHost(host: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = request(url('/healthz'), { headers: { host } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end();
    });
  }

  it('rejects a Host header that is not ours', async () => {
    expect(await getWithHost('evil.example')).toBe(403);
    expect(await getWithHost('mac.example.ts.net.evil.example')).toBe(403);
  });

  it('accepts the local names and the public host, with or without a port', async () => {
    expect(await getWithHost('localhost:8790')).toBe(200);
    expect(await getWithHost('127.0.0.1')).toBe(200);
    expect(await getWithHost('MAC.example.ts.net:8443')).toBe(200);
  });
});

describe('what a client may do', () => {
  it('gives a read-and-write client every tool', async () => {
    const { token } = await registry.add('claude-mobile');
    const { client } = await connect(token);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(['knowledge_search', 'knowledge_create']));
    expect(names).toContain('knowledge_update');
  });

  it('does not even offer the write tools to a read-only client', async () => {
    const { token } = await registry.add('phone', { readOnly: true });
    const { client } = await connect(token);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain('knowledge_search');
    expect(names).not.toContain('knowledge_create');
    expect(names).not.toContain('knowledge_update');
    expect(
      await fails(client, 'knowledge_create', {
        path: 'knowledge/x.md',
        type: 'note',
        title: 'x',
      }),
    ).toBe(true);
  });

  it('finds documents, hiding client-class ones', async () => {
    const { token } = await registry.add('phone', { readOnly: true });
    const { client } = await connect(token);
    const found = await call(client, 'knowledge_search', { query: 'quioto' });
    expect((found['results'] as { path: string }[]).map((r) => r.path)).toEqual([
      'knowledge/japan.md',
    ]);
    expect(
      (await call(client, 'knowledge_get', { path: 'knowledge/clients-secret.md' }))['error'],
    ).toBe('not_found');
  });

  it('attributes a write to the authenticated client, whatever it calls itself', async () => {
    const { token } = await registry.add('claude-mobile');
    const { client } = await connect(token); // it announces itself as "Test Client"
    const created = await call(client, 'knowledge_create', {
      path: 'knowledge/from-phone.md',
      type: 'note',
      title: 'Do telemóvel',
      body: 'Escrita pelo telemóvel.',
    });
    expect(created['origin']).toEqual({ kind: 'agent', client: 'claude-mobile' });
    const [latest] = await git.history('knowledge/from-phone.md');
    expect(latest?.author).toBe('agent:claude-mobile');
    expect((await call(client, 'knowledge_search', { query: 'telemóvel' }))['count']).toBe(1);
  });
});

describe('sessions', () => {
  it('answers "not found" when another client uses a session id', async () => {
    const owner = await registry.add('owner');
    const other = await registry.add('other');
    const { id } = await connect(owner.token);
    const sessionId = id();
    expect(sessionId).toBeDefined();
    const stolen = await post(
      other.token,
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { 'mcp-session-id': sessionId ?? '' },
    );
    expect(stolen.status).toBe(404);
  });

  it('needs an initialize request to start, and a session id after', async () => {
    const { token } = await registry.add('phone');
    expect((await post(token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(400);
    const get = await fetch(url(), {
      headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' },
    });
    expect(get.status).toBe(400);
  });

  it('rejects bad JSON and bodies that are too big', async () => {
    const { token } = await registry.add('phone');
    const broken = await fetch(url(), {
      method: 'POST',
      headers: { ...MCP_HEADERS, authorization: `Bearer ${token}` },
      body: '{ not json',
    });
    expect(broken.status).toBe(400);
    const big = await post(token, { ...INITIALIZE, padding: 'x'.repeat(5_000) });
    expect(big.status).toBe(413);
  });

  it('refuses methods it does not serve', async () => {
    const { token } = await registry.add('phone');
    const put = await fetch(url(), {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(put.status).toBe(405);
  });

  it('stops serving a revoked client at once, and closes its session on the next sweep', async () => {
    const { token } = await registry.add('phone');
    const { client } = await connect(token);
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    expect(running.sessionCount()).toBe(1);

    await registry.revoke('phone');
    await expect(client.listTools()).rejects.toThrow();
    await running.sweep();
    expect(running.sessionCount()).toBe(0);
  });

  it('closes sessions that stay idle', async () => {
    const { token } = await registry.add('phone');
    await connect(token);
    // The SDK client opens its event stream (a GET) just after connecting, and that request
    // counts as activity: let it land before moving the clock.
    await new Promise((resolve) => setTimeout(resolve, 300));
    await running.sweep();
    expect(running.sessionCount()).toBe(1);
    nowMs += 31 * 60_000;
    await running.sweep();
    expect(running.sessionCount()).toBe(0);
  });

  it('closes a session when the client ends it', async () => {
    const { token } = await registry.add('phone');
    const { transport } = await connect(token);
    expect(running.sessionCount()).toBe(1);
    await transport.terminateSession(); // sends DELETE
    expect(running.sessionCount()).toBe(0);
  });
});

describe('local actions (/local/*)', () => {
  let local: RunningHttpServer;
  const calls: string[] = [];

  beforeEach(async () => {
    calls.length = 0;
    local = await startHttpServer({
      root,
      store: new DocumentStore(root, { journal: git }),
      index,
      registry,
      port: 0,
      failureLimit: 3,
      local: {
        sync: () => {
          calls.push('sync');
          return Promise.resolve({ done: 'sync' });
        },
        reindex: (rebuild) => {
          calls.push(`reindex:${String(rebuild)}`);
          return Promise.resolve({ done: 'reindex' });
        },
      },
    });
  });

  afterEach(async () => {
    await local.close();
  });

  /** A POST to a local path of the second server. */
  const askLocal = (path: string, token: string | null, body: unknown = {}): Promise<Response> =>
    fetch(`http://127.0.0.1:${String(local.port)}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    });

  it('runs the action for the local client and returns its answer', async () => {
    const { token } = await registry.add('local-mac', { internal: true });
    const sync = await askLocal('/local/sync', token);
    expect(sync.status).toBe(200);
    expect(await sync.json()).toEqual({ done: 'sync' });
    expect((await askLocal('/local/reindex', token, { rebuild: true })).status).toBe(200);
    expect((await askLocal('/local/reindex', token)).status).toBe(200);
    expect(calls).toEqual(['sync', 'reindex:true', 'reindex:false']);
  });

  it('does not exist for traffic that came in through the Funnel, even with the local token', async () => {
    const { token } = await registry.add('local-mac', { internal: true });
    const viaFunnel = await fetch(`http://127.0.0.1:${String(local.port)}/local/sync`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'tailscale-funnel-request': 'https://mac.example.ts.net',
      },
      body: '{}',
    });
    expect(viaFunnel.status).toBe(404);
    expect(await viaFunnel.json()).toEqual({ error: 'not_found' });
    expect(calls).toEqual([]);
    // Not a failed login: a probe through the Funnel must not count towards any lock-out.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await fetch(`http://127.0.0.1:${String(local.port)}/local/sync`, {
        method: 'POST',
        headers: { 'tailscale-funnel-request': 'x' },
        body: '{}',
      });
    }
    expect((await askLocal('/local/sync', token)).status).toBe(200);
  });

  it('serves the conversation commands to the local client only, and never through the Funnel', async () => {
    const asked: string[] = [];
    const withActions = await startHttpServer({
      root,
      store: new DocumentStore(root, { journal: git }),
      index,
      registry,
      port: 0,
      local: {
        sync: () => Promise.resolve({}),
        reindex: () => Promise.resolve({}),
        conversations: {
          status: () => {
            asked.push('status');
            return Promise.resolve({
              ok: true,
              conversations: 1,
              messages: 2,
              bytes: 3,
              location: '/x',
            });
          },
          backup: (file) => Promise.resolve({ ok: true, file }),
          export: () => Promise.resolve({ ok: true, conversations: [] }),
          preview: (id) => Promise.resolve({ ok: false, message: `no ${id}` }),
          remove: () => Promise.resolve({ ok: true, removed: 1 }),
        },
      },
    });
    try {
      const ask = (token: string, body: unknown, extra: Record<string, string> = {}) =>
        fetch(`http://127.0.0.1:${String(withActions.port)}/local/conversations`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, ...extra },
          body: JSON.stringify(body),
        });
      const { token: local } = await registry.add('local-mac', { internal: true });
      const { token: phone } = await registry.add('claude-mobile');

      const ok = await ask(local, { action: 'status' });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toMatchObject({ ok: true, conversations: 1 });
      expect(await (await ask(local, { action: 'preview', id: 'x' })).json()).toEqual({
        ok: false,
        message: 'no x',
      });
      expect((await ask(local, { action: 'dance' })).status).toBe(400);

      expect((await ask(phone, { action: 'status' })).status).toBe(401);
      const viaFunnel = await ask(local, { action: 'status' }, { 'tailscale-funnel-request': 'x' });
      expect(viaFunnel.status).toBe(404);
      expect(asked).toEqual(['status']);
    } finally {
      await withActions.close();
    }
  });

  it('does not offer the conversation commands when the server has no actions for them', async () => {
    const { token } = await registry.add('local-mac', { internal: true });
    const missing = await askLocal('/local/conversations', token, { action: 'status' });
    expect(missing.status).toBe(404);
  });

  it('refuses everyone else, even with a valid read-and-write token', async () => {
    const { token } = await registry.add('claude-mobile');
    expect((await askLocal('/local/sync', token)).status).toBe(401);
    expect((await askLocal('/local/sync', null)).status).toBe(401);
    expect((await askLocal('/local/sync', 'skw_wrong')).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it('counts refusals towards the lock-out', async () => {
    const { token } = await registry.add('claude-mobile');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await askLocal('/local/sync', token);
    }
    expect((await askLocal('/local/sync', token)).status).toBe(429);
  });

  it('reports a failing action without leaking more than its message', async () => {
    const failing = await startHttpServer({
      root,
      store: new DocumentStore(root, { journal: git }),
      index,
      registry,
      port: 0,
      local: {
        sync: () => Promise.reject(new Error('remote unreachable')),
        reindex: () => Promise.resolve({}),
      },
    });
    const { token } = await registry.add('local-mac', { internal: true });
    const answer = await fetch(`http://127.0.0.1:${String(failing.port)}/local/sync`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(answer.status).toBe(500);
    expect(await answer.json()).toEqual({ error: 'failed', message: 'remote unreachable' });
    await failing.close();
  });

  it('only accepts POST', async () => {
    const { token } = await registry.add('local-mac', { internal: true });
    const get = await fetch(`http://127.0.0.1:${String(local.port)}/local/sync`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(get.status).toBe(405);
  });

  it('does not exist on a server started without local actions', async () => {
    const { token } = await registry.add('local-mac', { internal: true });
    const answer = await fetch(url('/local/sync'), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(answer.status).toBe(404);
  });
});

describe('audit trail', () => {
  let audited: RunningHttpServer;

  beforeEach(async () => {
    audited = await startHttpServer({
      root,
      store: new DocumentStore(root, { journal: git }),
      index,
      registry,
      port: 0,
      audit: new AuditLog(root),
    });
  });

  afterEach(async () => {
    await audited.close();
  });

  /** An MCP client for the audited server. */
  async function connectAudited(token: string): Promise<Client> {
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(audited.port)}/mcp`),
      { requestInit: { headers: { authorization: `Bearer ${token}` } } },
    );
    const client = new Client({ name: 'whatever', version: '1' });
    await client.connect(transport);
    open.push(client);
    return client;
  }

  it('records who called which tool, on which path, and how it ended — never the query', async () => {
    const { token } = await registry.add('claude-mobile');
    const client = await connectAudited(token);
    await call(client, 'knowledge_search', { query: 'palavra secreta de teste' });
    await call(client, 'knowledge_get', { path: 'knowledge/japan.md' });
    await call(client, 'knowledge_get', { path: 'knowledge/nao-existe.md' });
    await call(client, 'knowledge_get', { path: 'knowledge/clients-secret.md' });

    const entries = await readAudit(root);
    expect(entries.map((e) => [e.client, e.tool, e.path, e.outcome])).toEqual([
      ['claude-mobile', 'knowledge_search', undefined, 'ok'],
      ['claude-mobile', 'knowledge_get', 'knowledge/japan.md', 'ok'],
      ['claude-mobile', 'knowledge_get', 'knowledge/nao-existe.md', 'not_found'],
      ['claude-mobile', 'knowledge_get', 'knowledge/clients-secret.md', 'not_found'],
    ]);
    const raw = JSON.stringify(entries);
    expect(raw).not.toContain('palavra');
    expect(raw).not.toContain(token);
    expect(entries.every((e) => typeof e.ms === 'number')).toBe(true);
  });

  it('records refused requests without the token that was tried', async () => {
    const wrong = 'skw_this-token-must-never-be-written';
    await fetch(`http://127.0.0.1:${String(audited.port)}/mcp`, {
      method: 'POST',
      headers: { ...MCP_HEADERS, authorization: `Bearer ${wrong}` },
      body: JSON.stringify(INITIALIZE),
    });
    const entries = await readAudit(root);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      event: 'auth_failed',
      client: '-',
      outcome: 'unauthorized',
    });
    expect(JSON.stringify(entries)).not.toContain(wrong);
  });

  it('records the sessions closed because their client was revoked', async () => {
    const { token } = await registry.add('phone');
    await connectAudited(token);
    await registry.revoke('phone');
    await audited.sweep();
    const entries = await readAudit(root, { client: 'phone' });
    expect(entries.map((e) => [e.event, e.outcome])).toContainEqual([
      'client_revoked',
      'session_closed',
    ]);
  });
});

describe('local status', () => {
  it('tells a local client how many sessions are open, and nobody else', async () => {
    const local = await startHttpServer({
      root,
      store: new DocumentStore(root, { journal: git }),
      index,
      registry,
      port: 0,
      local: { sync: () => Promise.resolve({}), reindex: () => Promise.resolve({}) },
    });
    const mine = await registry.add('local-mac', { internal: true });
    const phone = await registry.add('phone');
    const ask = (token: string, method: string): Promise<Response> =>
      fetch(`http://127.0.0.1:${String(local.port)}/local/status`, {
        method,
        headers: { authorization: `Bearer ${token}` },
      });

    for (const method of ['GET', 'POST']) {
      const answer = await ask(mine.token, method);
      expect(answer.status).toBe(200);
      expect(await answer.json()).toEqual({ pid: process.pid, port: local.port, sessions: 0 });
    }
    expect((await ask(phone.token, 'GET')).status).toBe(401);
    expect((await ask(mine.token, 'DELETE')).status).toBe(405);
    await local.close();
  });
});

describe('access log', () => {
  it('writes method, path, status and program name — never the query string or the token', async () => {
    const lines: string[] = [];
    const logged = await startHttpServer({
      root,
      store: new DocumentStore(root, { journal: git }),
      index,
      registry,
      port: 0,
      accessLog: (line) => lines.push(line),
    });
    const token = 'skw_must-never-be-logged';
    await fetch(`http://127.0.0.1:${String(logged.port)}/mcp?secret=abc`, {
      method: 'POST',
      headers: { ...MCP_HEADERS, authorization: `Bearer ${token}`, 'user-agent': 'Claude-User' },
      body: JSON.stringify(INITIALIZE),
    });
    await fetch(`http://127.0.0.1:${String(logged.port)}/healthz`);
    await logged.close();

    expect(lines).toEqual([
      'POST /mcp 401 ua=Claude-User',
      expect.stringMatching(/^GET \/healthz 200 ua=/),
    ]);
    expect(lines.join('\n')).not.toContain('secret');
    expect(lines.join('\n')).not.toContain(token);
  });
});

describe('persona surname', () => {
  it('is read for each new session, so a change needs no restart', async () => {
    const { token } = await registry.add('phone');
    const before = await connect(token);
    expect(before.client.getInstructions()).toContain('"<name> Haversack"');

    await mkdir(join(root, 'personas'));
    await mkdir(join(root, 'config'));
    await writeFile(join(root, 'personas/jane.md'), 'Franca.\n');
    await writeFile(join(root, 'config/settings.yaml'), 'personas:\n  surname: Silva\n');

    const after = await connect(token);
    expect(after.client.getInstructions()).toContain('"<name> Silva"');
    expect(await call(after.client, 'persona_get', { name: 'Jane Silva' })).toMatchObject({
      full_name: 'Jane Silva',
    });
    // The surname of a session does not change under it.
    expect(await call(before.client, 'persona_get', { name: 'Jane Silva' })).toMatchObject({
      error: 'not_found',
    });
  });
});
