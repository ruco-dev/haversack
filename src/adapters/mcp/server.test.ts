import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SearchIndex } from '../../core/indexing/search-index.js';
import { GitRepository } from '../../core/storage/git.js';
import { DocumentStore } from '../../core/storage/store.js';
import { actorFor, createHaversackServer } from './server.js';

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

let root: string;
let index: SearchIndex;
let client: Client;
let git: GitRepository;

/** Calls a tool and returns its structured result and error flag. */
async function call(
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; value: Record<string, unknown> }> {
  const result = await client.callTool({ name, arguments: args });
  return {
    isError: result.isError === true,
    value: (result.structuredContent ?? {}) as Record<string, unknown>,
  };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'haversack-mcp-'));
  git = new GitRepository(root);
  await git.init();
  for (const dir of ['knowledge/travel', 'inbox', 'skills/trip-planning']) {
    await mkdir(join(root, dir), { recursive: true });
  }
  await writeFile(
    join(root, 'knowledge/travel/japan.md'),
    doc('01HZZZZZZZZZZZZZZZZZZZZZZ1', 'Viagem ao Japão', 'Quero ir a Quioto na primavera de 2027.'),
  );
  await writeFile(
    join(root, 'knowledge/clients-secret.md'),
    doc('01HZZZZZZZZZZZZZZZZZZZZZZ2', 'Cliente Quioto', 'Dados do cliente em Quioto.', 'client'),
  );
  await writeFile(join(root, 'inbox/idea.md'), 'ideia solta sobre Quioto');
  await git.commitPending({ actor: 'haversack', message: 'seed' });

  index = new SearchIndex(root);
  await index.reindex();
  const server = createHaversackServer({
    root,
    store: new DocumentStore(root, { journal: git }),
    index,
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'Claude Desktop', version: '1.0.0' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
});

afterEach(async () => {
  await client.close();
  index.close();
  await rm(root, { recursive: true, force: true });
});

describe('handshake', () => {
  it('sends instructions that tell the agent when to search', () => {
    expect(client.getInstructions()).toContain('knowledge_search');
  });

  it('offers the expected tools', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'inbox_list',
      'inbox_read',
      'knowledge_create',
      'knowledge_get',
      'knowledge_search',
      'knowledge_update',
      'persona_get',
      'persona_list',
      'skills_get',
      'skills_search',
      'tags_list',
    ]);
  });

  it('turns a client name into a valid actor', () => {
    expect(actorFor('Claude Desktop')).toBe('agent:claude-desktop');
    expect(actorFor(undefined)).toBe('agent:unknown');
    expect(actorFor('***')).toBe('agent:unknown');
  });
});

describe('reading', () => {
  it('finds documents, hiding client and restricted ones', async () => {
    const { value } = await call('knowledge_search', { query: 'quioto' });
    expect((value['results'] as { path: string }[]).map((r) => r.path)).toEqual([
      'knowledge/travel/japan.md',
    ]);
  });

  it('reads by path and by id, with the revision', async () => {
    const byPath = await call('knowledge_get', { path: 'knowledge/travel/japan.md' });
    expect(byPath.value['title']).toBe('Viagem ao Japão');
    expect(byPath.value['revision']).toMatch(/^[0-9a-f]{16}$/);
    const byId = await call('knowledge_get', { id: 'note_01HZZZZZZZZZZZZZZZZZZZZZZ1' });
    expect(byId.value['path']).toBe('knowledge/travel/japan.md');
    expect((await call('knowledge_get', {})).isError).toBe(true);
  });

  it('answers "not found" for a client document, as if it did not exist', async () => {
    const hidden = await call('knowledge_get', { path: 'knowledge/clients-secret.md' });
    const missing = await call('knowledge_get', { path: 'knowledge/nothing-here.md' });
    expect(hidden.isError).toBe(true);
    expect(hidden.value['error']).toBe('not_found');
    expect(missing.value['error']).toBe('not_found');
  });

  it('refuses paths that leave the repository', async () => {
    const result = await call('knowledge_get', { path: '../outside.md' });
    expect(result.isError).toBe(true);
    expect(result.value['error']).toBe('invalid_path');
  });
});

describe('writing', () => {
  it('creates a document as the agent, marks its origin, and makes it searchable', async () => {
    const created = await call('knowledge_create', {
      path: 'knowledge/viagem-peru.md',
      type: 'note',
      title: 'Viagem ao Peru',
      body: 'Machu Picchu em setembro.',
      tags: ['viagens'],
    });
    expect(created.isError).toBe(false);
    expect(created.value['origin']).toEqual({ kind: 'agent', client: 'claude-desktop' });
    expect(created.value['privacy']).toBe('personal');
    expect(await git.history('knowledge/viagem-peru.md')).toHaveLength(1);

    const found = await call('knowledge_search', { query: 'machu picchu' });
    expect(found.value['count']).toBe(1);
  });

  it('only creates under knowledge/, and never lets an agent open privacy up', async () => {
    const outside = await call('knowledge_create', {
      path: 'instructions/general/x.md',
      type: 'note',
      title: 'x',
    });
    expect(outside.isError).toBe(true);
    const open = await client.callTool({
      name: 'knowledge_create',
      arguments: { path: 'knowledge/p.md', type: 'note', title: 'p', privacy: 'public' },
    });
    expect(open.isError).toBe(true); // "public" is not among the allowed values
  });

  it('refuses subfolders, standardises tags and lists them', async () => {
    const nested = await call('knowledge_create', {
      path: 'knowledge/travel/x.md',
      type: 'note',
      title: 'x',
    });
    expect(nested.value['error']).toBe('invalid_request');
    await call('knowledge_create', {
      path: 'knowledge/a.md',
      type: 'note',
      title: 'A',
      tags: ['Viagem'],
    });
    await call('knowledge_create', {
      path: 'knowledge/b.md',
      type: 'note',
      title: 'B',
      tags: ['viagens'],
    });
    expect((await call('tags_list')).value['tags']).toEqual([{ tag: 'viagem', count: 2 }]);
  });

  it('refuses text with a secret, and writes nothing', async () => {
    const result = await call('knowledge_create', {
      path: 'knowledge/leak.md',
      type: 'note',
      title: 'Leak',
      body: 'a chave é sk-ant-api03-aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9fG1hJ3kL5mN7pQ9rS1tU3v',
    });
    expect(result.value['error']).toBe('secret_detected');
    await expect(readFile(join(root, 'knowledge/leak.md'))).rejects.toThrow();
  });

  it('updates with the right revision and reports a conflict with a stale one', async () => {
    const read = await call('knowledge_get', { path: 'knowledge/travel/japan.md' });
    const revision = read.value['revision'] as string;
    const updated = await call('knowledge_update', {
      path: 'knowledge/travel/japan.md',
      expected_revision: revision,
      body: 'Agora em outubro.',
    });
    expect(updated.isError).toBe(false);
    expect(updated.value['body']).toContain('outubro');

    const stale = await call('knowledge_update', {
      path: 'knowledge/travel/japan.md',
      expected_revision: revision,
      title: 'Outro título',
    });
    expect(stale.value['error']).toBe('conflict');
    expect(stale.value['current_revision']).toBe(updated.value['revision']);
  });

  it('cannot update a client document', async () => {
    const result = await call('knowledge_update', {
      path: 'knowledge/clients-secret.md',
      expected_revision: '0000000000000000',
      title: 'x',
    });
    expect(result.value['error']).toBe('not_found');
  });

  it('records the agent as the author of the commit', async () => {
    await call('knowledge_create', { path: 'knowledge/a.md', type: 'note', title: 'A' });
    const [latest] = await git.history('knowledge/a.md');
    expect(latest?.author).toBe('agent:claude-desktop');
  });
});

describe('instructions', () => {
  it("makes an edited document the agent's, but keeps the origin when only retagging", async () => {
    const path = 'knowledge/travel/japan.md';
    const read = await call('knowledge_get', { path });
    expect(read.value['origin']).toEqual({ kind: 'user' });

    const retagged = await call('knowledge_update', {
      path,
      expected_revision: read.value['revision'] as string,
      tags: ['viagem', 'japao'],
    });
    expect(retagged.value['origin']).toEqual({ kind: 'user' });

    // Words the user never wrote must not keep the user's label.
    const edited = await call('knowledge_update', {
      path,
      expected_revision: retagged.value['revision'] as string,
      body: 'Afinal, Osaka.',
    });
    expect(edited.isError).toBe(false);
    expect(edited.value['origin']).toEqual({ kind: 'agent', client: 'claude-desktop' });
  });

  it("treats an instruction an agent wrote as a proposal, and the user's as in force", async () => {
    const proposed = await call('knowledge_create', {
      path: 'knowledge/proposta.md',
      type: 'instruction',
      title: 'Proposta',
      kind: 'restriction',
      level: 'general',
    });
    expect(proposed.value['in_force']).toBe(false);

    // The user approves by editing the file: the origin goes back to user.
    const file = join(root, 'knowledge/proposta.md');
    const text = await readFile(file, 'utf8');
    await writeFile(
      file,
      text.replace(/origin:\n {2}kind: agent\n {2}client: claude-desktop\n/, ''),
    );
    await index.refreshFile('knowledge/proposta.md');
    const approved = await call('knowledge_get', { path: 'knowledge/proposta.md' });
    expect(approved.value['origin']).toEqual({ kind: 'user' });
    expect(approved.value['in_force']).toBe(true);

    // An agent changing an approved instruction turns it back into a proposal.
    const changed = await call('knowledge_update', {
      path: 'knowledge/proposta.md',
      expected_revision: approved.value['revision'] as string,
      body: 'Outra regra.',
    });
    expect(changed.value['in_force']).toBe(false);
  });

  it('only labels instructions with in_force', async () => {
    const note = await call('knowledge_create', {
      path: 'knowledge/x.md',
      type: 'note',
      title: 'X',
    });
    expect(note.value).not.toHaveProperty('in_force');
  });

  it('creates a standing instruction with kind and level, and returns them', async () => {
    const created = await call('knowledge_create', {
      path: 'knowledge/preferencia-compromissos.md',
      type: 'instruction',
      title: 'Compromissos do dia',
      body: 'Na primeira conversa de cada dia, trazer os compromissos agendados.',
      kind: 'preference',
      level: 'general',
    });
    expect(created.isError).toBe(false);
    expect(created.value).toMatchObject({
      type: 'instruction',
      kind: 'preference',
      level: 'general',
    });
    expect(String(created.value['id'])).toMatch(/^instruction_/);
    const file = await readFile(join(root, 'knowledge/preferencia-compromissos.md'), 'utf8');
    expect(file).toContain('kind: preference');
    expect(file).toContain('level: general');
    // Agents' own writes stay labelled as theirs.
    expect(created.value['origin']).toEqual({ kind: 'agent', client: 'claude-desktop' });
  });

  it('refuses an instruction without kind and level, and writes nothing', async () => {
    const result = await call('knowledge_create', {
      path: 'knowledge/sem-nivel.md',
      type: 'instruction',
      title: 'Sem nível',
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.value)).toMatch(/kind|level/);
    await expect(readFile(join(root, 'knowledge/sem-nivel.md'))).rejects.toThrow();
  });

  it('asks for the domain or the project when the level needs one', async () => {
    const base = { type: 'instruction', kind: 'restriction' } as const;
    const noDomain = await call('knowledge_create', {
      ...base,
      path: 'knowledge/dominio.md',
      title: 'Domínio',
      level: 'domain',
    });
    expect(noDomain.isError).toBe(true);
    expect(JSON.stringify(noDomain.value)).toContain('domain');
    const ok = await call('knowledge_create', {
      ...base,
      path: 'knowledge/dominio.md',
      title: 'Domínio',
      level: 'domain',
      domain: 'imobiliario',
    });
    expect(ok.isError).toBe(false);
    expect(ok.value['domain']).toBe('imobiliario');
  });

  it('does not accept instruction fields on other kinds of document', async () => {
    const result = await call('knowledge_create', {
      path: 'knowledge/nota.md',
      type: 'note',
      title: 'Nota',
      kind: 'preference',
    });
    expect(result.value['error']).toBe('invalid_request');
    await expect(readFile(join(root, 'knowledge/nota.md'))).rejects.toThrow();
  });

  it('changes the level of an instruction, but not of a note', async () => {
    const created = await call('knowledge_create', {
      path: 'knowledge/regra.md',
      type: 'instruction',
      title: 'Regra',
      kind: 'preference',
      level: 'general',
    });
    const updated = await call('knowledge_update', {
      path: 'knowledge/regra.md',
      expected_revision: created.value['revision'] as string,
      kind: 'restriction',
      level: 'task',
    });
    expect(updated.isError).toBe(false);
    expect(updated.value).toMatchObject({ kind: 'restriction', level: 'task' });

    const note = await call('knowledge_create', {
      path: 'knowledge/n.md',
      type: 'note',
      title: 'N',
    });
    const refused = await call('knowledge_update', {
      path: 'knowledge/n.md',
      expected_revision: note.value['revision'] as string,
      level: 'general',
    });
    expect(refused.value['error']).toBe('invalid_request');
  });
});

describe('personas', () => {
  it('lists and calls a persona, ignoring case', async () => {
    await mkdir(join(root, 'personas'));
    await writeFile(join(root, 'personas/jane.md'), 'Espirituosa e franca.\n');
    expect((await call('persona_list')).value['personas']).toEqual(['jane']);
    expect((await call('persona_get', { name: 'Jane' })).value['text']).toContain('franca');
    expect((await call('persona_get', { name: '../inbox/idea' })).value['error']).toBe('not_found');
  });

  it('calls a persona by full name and lists the others when there is none', async () => {
    await mkdir(join(root, 'personas'));
    await writeFile(join(root, 'personas/jane.md'), 'Espirituosa e franca.\n');
    const found = await call('persona_get', { name: 'Jane have a sack' });
    expect(found.value).toMatchObject({ name: 'jane', full_name: 'Jane Haversack' });

    const missing = await call('persona_get', { name: 'Alfred Haversack' });
    expect(missing.value).toMatchObject({ error: 'not_found', available: ['jane'] });
  });

  it('does not let an agent change anything outside knowledge/', async () => {
    const result = await call('knowledge_update', {
      path: 'personas/jane.md',
      expected_revision: '0000000000000000',
      body: 'x',
    });
    expect(result.value['error']).toBe('invalid_request');
  });
});

describe('inbox and skills', () => {
  it('lists and reads inbox items, only plain names', async () => {
    expect((await call('inbox_list')).value['items']).toEqual([{ name: 'idea.md', bytes: 24 }]);
    expect((await call('inbox_read', { name: 'idea.md' })).value['text']).toContain('Quioto');
    expect((await call('inbox_read', { name: '../knowledge/travel/japan.md' })).isError).toBe(true);
    expect((await call('inbox_read', { name: 'nope.md' })).value['error']).toBe('not_found');
  });

  it('finds and reads a Skill, hiding drafts unless asked', async () => {
    await writeFile(
      join(root, 'skills/trip-planning/SKILL.md'),
      '---\nname: trip-planning\ndescription: Planear viagens passo a passo\n---\n\nPassos.\n',
    );
    await index.reindex();
    expect((await call('skills_search', { query: 'viagens' })).value['count']).toBe(0);
    const withDrafts = await call('skills_search', { query: 'viagens', include_drafts: true });
    expect(withDrafts.value['count']).toBe(1);
    expect((await call('skills_get', { name: 'trip-planning' })).value['text']).toContain('Passos');
    expect((await call('skills_get', { name: '../x' })).isError).toBe(true);
  });
});
