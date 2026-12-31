import { copyFileSync, mkdirSync } from 'node:fs';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SqliteConversationStore } from './sqlite-store.js';
import type { ConversationStore, SaveConversationInput } from './types.js';

/** What a contract run needs from an implementation. */
interface Harness {
  readonly store: ConversationStore;
  /** Opens a second store on a backup file made by `store.backupTo`. */
  restore(backupFile: string): ConversationStore;
  /** A path where a backup may be created. */
  backupPath(name: string): Promise<string>;
}

/** A save request with sensible defaults. */
function input(overrides: Partial<SaveConversationInput> = {}): SaveConversationInput {
  return {
    app: 'claude',
    sourceId: 'chat-1',
    part: 1,
    privacy: 'personal',
    originClient: 'claude-mobile',
    messages: [
      { role: 'user', text: 'Quero ir a Quioto na primavera.' },
      { role: 'assistant', text: 'Boa ideia. Vamos ver voos e hotéis.' },
    ],
    ...overrides,
  };
}

/**
 * The contract every ConversationStore implementation must pass. Today it runs against SQLite;
 * a database that replaces it must pass the same tests, unchanged.
 */
function conversationStoreContract(
  setup: () => Promise<Harness>,
  teardown: () => Promise<void>,
): void {
  let h: Harness;
  beforeEach(async () => {
    h = await setup();
  });
  afterEach(teardown);

  it('saves a part and lists it', async () => {
    const saved = await h.store.save(input({ title: 'Viagem' }));
    expect(saved.ok).toBe(true);
    const list = await h.store.list('claude');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      sourceId: 'chat-1',
      part: 1,
      title: 'Viagem',
      messages: 2,
      privacy: 'personal',
    });
    expect(list[0]?.id).toMatch(/^conversation_[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    expect(await h.store.list('chatgpt')).toEqual([]);
  });

  it('derives a title from the first thing the user said', async () => {
    const saved = await h.store.save(input());
    expect(saved.ok && saved.value.title).toBe('Quero ir a Quioto na primavera.');
  });

  it('never saves the same part twice, but accepts the next part', async () => {
    expect((await h.store.save(input())).ok).toBe(true);
    const again = await h.store.save(input());
    expect(again).toMatchObject({ ok: false, error: { code: 'already_saved' } });
    expect((await h.store.save(input({ part: 2 }))).ok).toBe(true);
    expect((await h.store.list('claude')).map((c) => c.part)).toEqual([1, 2]);
    expect((await h.store.save(input({ app: 'chatgpt' }))).ok).toBe(true);
  });

  it('refuses what is not valid, without saying the text', async () => {
    const bad: Partial<SaveConversationInput>[] = [
      { app: 'Claude App' },
      { sourceId: 'a\nb' },
      { part: 0 },
      { messages: [] },
      { highlights: 'x'.repeat(601) },
      { started: 'yesterday' },
      { messages: [{ role: 'system' as 'user', text: 'oi' }] },
    ];
    for (const overrides of bad) {
      const result = await h.store.save(input(overrides));
      expect(result).toMatchObject({ ok: false, error: { code: 'invalid_request' } });
    }
    expect(await h.store.list('claude')).toEqual([]);
  });

  it('refuses a part that is too large, and text that looks like a secret', async () => {
    const huge = await h.store.save(
      input({ messages: [{ role: 'user', text: 'a '.repeat(60_000) }] }),
    );
    expect(huge).toMatchObject({ ok: false, error: { code: 'too_large' } });

    const secret = await h.store.save(
      input({ messages: [{ role: 'user', text: 'a minha chave: AKIAIOSFODNN7EXAMPLE' }] }),
    );
    expect(secret).toMatchObject({ ok: false, error: { code: 'secret_detected' } });
    if (!secret.ok) {
      expect(secret.error.message).not.toContain('AKIAIOSFODNN7EXAMPLE');
    }
    expect(await h.store.list('claude')).toEqual([]);
  });

  it('finds text, ignoring accents and case, and returns only a short snippet', async () => {
    await h.store.save(
      input({
        title: 'Conversa',
        messages: [
          { role: 'user', text: 'Falámos da Lousã. ' + 'palavra '.repeat(100) },
          { role: 'assistant', text: 'Sim.' },
        ],
      }),
    );
    const hits = await h.store.search('lousa', { limit: 10 });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.position).toBe(0);
    expect(hits[0]?.snippet).toContain('[Lousã]');
    expect(hits[0]?.snippet.length).toBeLessThanOrEqual(200);
    expect(await h.store.search('inexistente', { limit: 10 })).toEqual([]);
    expect(await h.store.search('"* OR', { limit: 10 })).toEqual([]);
  });

  it('finds a conversation by its title', async () => {
    await h.store.save(input({ title: 'Plano de Braga 2027' }));
    const hits = await h.store.search('braga', { limit: 10 });
    expect(hits[0]).toMatchObject({ position: null, title: 'Plano de Braga 2027' });
  });

  it('hides classes the reader may not see, everywhere', async () => {
    await h.store.save(input({ sourceId: 'open', title: 'Aberta' }));
    await h.store.save(
      input({
        sourceId: 'secret',
        privacy: 'client',
        title: 'Cliente',
        highlights: 'dados do cliente',
        messages: [{ role: 'user', text: 'Quioto do cliente.' }],
      }),
    );
    const agent = { privacy: ['public', 'personal'] as const };
    const secretId = (await h.store.list('claude')).find((c) => c.sourceId === 'secret')?.id ?? '';

    expect((await h.store.list('claude', agent)).map((c) => c.sourceId)).toEqual(['open']);
    expect(
      (await h.store.search('quioto', { ...agent, limit: 10 })).map((x) => x.sourceId),
    ).toEqual(['open']);
    expect(
      (await h.store.recent({ ...agent, limit: 10, maxChars: 1_000 })).map((x) => x.title),
    ).toEqual(['Aberta']);
    expect(await h.store.get(secretId, agent)).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
    // The user's own view sees everything.
    expect(await h.store.list('claude')).toHaveLength(2);
    expect((await h.store.get(secretId)).ok).toBe(true);
  });

  it('reads a transcript in pages that respect the character budget', async () => {
    const messages = Array.from({ length: 10 }, (_, i) => ({
      role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
      text: `mensagem ${String(i)} ${'x'.repeat(40)}`,
    }));
    const saved = await h.store.save(input({ messages }));
    const id = saved.ok ? saved.value.id : '';

    const first = await h.store.get(id, { limit: 4 });
    expect(first.ok && first.value.transcript.map((m) => m.text.slice(0, 10))).toEqual([
      'mensagem 0',
      'mensagem 1',
      'mensagem 2',
      'mensagem 3',
    ]);
    expect(first.ok && first.value.nextOffset).toBe(4);

    const rest = await h.store.get(id, { offset: 8 });
    expect(rest.ok && rest.value.transcript).toHaveLength(2);
    expect(rest.ok && rest.value.nextOffset).toBeNull();

    // A tight budget cuts the text instead of returning more than asked.
    const tight = await h.store.get(id, { maxChars: 60 });
    expect(
      tight.ok && tight.value.transcript.reduce((n, m) => n + m.text.length, 0),
    ).toBeLessThanOrEqual(62);
    expect(tight.ok && tight.value.nextOffset).not.toBeNull();
  });

  it('gives a short digest of the latest parts, within its budget, with no transcript', async () => {
    await h.store.save(
      input({ sourceId: 'a', title: 'Primeira', highlights: 'Decidimos Quioto.' }),
    );
    await h.store.save(input({ sourceId: 'b', title: 'Segunda', highlights: 'Falta reservar.' }));
    const digest = await h.store.recent({ limit: 5, maxChars: 1_000 });
    expect(digest.map((entry) => entry.title)).toEqual(['Segunda', 'Primeira']);
    expect(digest[0]?.highlights).toBe('Falta reservar.');
    expect(JSON.stringify(digest)).not.toContain('Quioto na primavera');

    const small = await h.store.recent({ limit: 5, maxChars: 12 });
    const chars = small.reduce((n, e) => n + e.title.length + (e.highlights?.length ?? 0), 0);
    expect(chars).toBeLessThanOrEqual(12);
  });

  it('deletes every part of a conversation, leaving nothing behind', async () => {
    const one = await h.store.save(input({ title: 'Apagar' }));
    await h.store.save(input({ part: 2, title: 'Apagar 2' }));
    await h.store.save(input({ sourceId: 'other', title: 'Fica' }));
    const id = one.ok ? one.value.id : '';

    expect(await h.store.remove(id)).toEqual({ ok: true, value: 2 });
    expect((await h.store.list('claude')).map((c) => c.sourceId)).toEqual(['other']);
    expect(await h.store.search('apagar', { limit: 10 })).toEqual([]);
    expect(await h.store.search('quioto', { limit: 10 })).toHaveLength(1);
    expect(await h.store.get(id)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await h.store.remove(id)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    const exported: string[] = [];
    for await (const conversation of h.store.exportAll()) {
      exported.push(conversation.title);
    }
    expect(exported).toEqual(['Fica']);
  });

  it('exports every part with its whole transcript', async () => {
    await h.store.save(input({ title: 'Um', highlights: 'resumo' }));
    await h.store.save(input({ sourceId: 'x', title: 'Dois' }));
    const all = [];
    for await (const conversation of h.store.exportAll()) {
      all.push(conversation);
    }
    expect(all.map((c) => c.title)).toEqual(['Um', 'Dois']);
    expect(all[0]?.transcript).toHaveLength(2);
    expect(all[0]?.highlights).toBe('resumo');
    expect(all[0]?.originClient).toBe('claude-mobile');
  });

  it('makes a backup that restores to the same conversations, and never overwrites', async () => {
    await h.store.save(input({ title: 'Guardar' }));
    const file = await h.backupPath('copy.db');
    expect(await h.store.backupTo(file)).toEqual({ ok: true, value: undefined });
    expect(await h.store.backupTo(file)).toMatchObject({
      ok: false,
      error: { code: 'backup_failed' },
    });
    const restored = h.restore(file);
    try {
      expect(await restored.list('claude')).toEqual(await h.store.list('claude'));
      expect((await restored.search('quioto', { limit: 5 })).length).toBe(1);
    } finally {
      restored.close();
    }
  });
}

describe('SqliteConversationStore', () => {
  let dir: string;
  const open: ConversationStore[] = [];

  conversationStoreContract(
    async () => {
      dir = await mkdtemp(join(tmpdir(), 'haversack-conv-'));
      const store = new SqliteConversationStore({ dataDir: join(dir, 'data') });
      open.push(store);
      return {
        store,
        restore: (file) => {
          // A backup is a database file: put it where a store looks for it, and open that.
          const folder = join(dir, 'restored');
          mkdirSync(folder, { recursive: true });
          copyFileSync(file, join(folder, 'conversations.db'));
          const restored = new SqliteConversationStore({ dataDir: folder });
          open.push(restored);
          return restored;
        },
        backupPath: async (name) => {
          await mkdir(join(dir, 'backups'), { recursive: true });
          return join(dir, 'backups', name);
        },
      };
    },
    async () => {
      for (const store of open.splice(0)) {
        store.close();
      }
      await rm(dir, { recursive: true, force: true });
    },
  );
});

describe('SqliteConversationStore on disk', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'haversack-conv-disk-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('keeps its folder private (0700) and the database and its backup private (0600)', async () => {
    const dataDir = join(dir, 'data');
    const store = new SqliteConversationStore({ dataDir });
    try {
      await store.save(input());
      expect((await stat(dataDir)).mode & 0o777).toBe(0o700);
      expect((await stat(store.file)).mode & 0o777).toBe(0o600);
      const copy = join(dir, 'copy.db');
      await store.backupTo(copy);
      expect((await stat(copy)).mode & 0o777).toBe(0o600);
    } finally {
      store.close();
    }
  });

  it('keeps what was saved when it is opened again, and counts it', async () => {
    const dataDir = join(dir, 'data');
    const first = new SqliteConversationStore({ dataDir });
    await first.save(input());
    first.close();
    const second = new SqliteConversationStore({ dataDir });
    try {
      expect(await second.list('claude')).toHaveLength(1);
      expect(await second.stats()).toMatchObject({ conversations: 1, messages: 2 });
    } finally {
      second.close();
    }
  });

  it('uses $HAVERSACK_DATA_DIR when given', () => {
    expect(SqliteConversationStore.defaultDataDir({ HAVERSACK_DATA_DIR: '/tmp/x' })).toBe('/tmp/x');
    expect(SqliteConversationStore.defaultDataDir({})).toMatch(/\.local\/share\/haversack$/);
  });

  it('treats a hostile source id and title as plain data', async () => {
    const store = new SqliteConversationStore({ dataDir: join(dir, 'data') });
    try {
      const nasty = "x'; DROP TABLE conversations; --";
      expect((await store.save(input({ sourceId: nasty, title: nasty }))).ok).toBe(true);
      expect((await store.list('claude'))[0]?.sourceId).toBe(nasty);
      expect(await store.search("'; DROP", { limit: 5 })).toBeDefined();
      expect(await store.stats()).toMatchObject({ conversations: 1 });
    } finally {
      store.close();
    }
  });
});
