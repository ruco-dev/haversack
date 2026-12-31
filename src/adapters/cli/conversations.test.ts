import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteConversationStore } from '../../core/conversations/index.js';
import { run } from './index.js';

let dir: string;
let dataDir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'haversack-convcli-'));
  dataDir = join(dir, 'data');
  // Never touch the real conversations of the person running the tests.
  vi.stubEnv('HAVERSACK_DATA_DIR', dataDir);
  // And never look for a repository above the temporary folder.
  vi.stubEnv('HAVERSACK_REPO', '');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

/** Runs the CLI in the temporary folder and captures what it prints. */
async function cli(args: string[]): Promise<{ code: number; output: string; errors: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(args, {
    cwd: dir,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    readStdin: () => Promise.resolve(null),
    now: () => new Date('2026-12-12T15:00:00.000Z'),
  });
  return { code, output: out.join('\n'), errors: err.join('\n') };
}

/** Saves a conversation straight into the store and returns the id of the part. */
async function seed(sourceId = 'chat-1', part = 1): Promise<string> {
  const store = new SqliteConversationStore({ dataDir });
  try {
    const saved = await store.save({
      app: 'claude',
      sourceId,
      part,
      title: 'Viagem a Quioto',
      privacy: 'client',
      originClient: 'claude-mobile',
      messages: [
        { role: 'user', text: 'Quero ir a Quioto.' },
        { role: 'assistant', text: 'Vamos ver voos.' },
      ],
    });
    return saved.ok ? saved.value.id : '';
  } finally {
    store.close();
  }
}

describe('haversack conversations', () => {
  it('shows what is kept and where, as text and as JSON', async () => {
    await seed();
    const text = await cli(['conversations', 'status']);
    expect(text.code).toBe(0);
    expect(text.output).toContain('1 saved parts, 2 messages');
    expect(text.output).toContain(join(dataDir, 'conversations.db'));
    const json = JSON.parse((await cli(['conversations', 'status', '--json'])).output) as {
      conversations: number;
    };
    expect(json.conversations).toBe(1);
  });

  it('exports everything, even classes agents never see', async () => {
    await seed();
    const text = await cli(['conversations', 'export']);
    expect(text.output).toContain('## Viagem a Quioto (claude, part 1');
    expect(text.output).toContain('**user**: Quero ir a Quioto.');
    const json = JSON.parse((await cli(['conversations', 'export', '--json'])).output) as {
      transcript: unknown[];
    }[];
    expect(json[0]?.transcript).toHaveLength(2);
  });

  it('makes a private backup next to where it is run, and never overwrites one', async () => {
    await seed();
    const made = await cli(['conversations', 'backup', 'copy.db']);
    expect(made.code).toBe(0);
    expect(made.output).toContain(join(dir, 'copy.db'));
    expect((await stat(join(dir, 'copy.db'))).mode & 0o777).toBe(0o600);
    const again = await cli(['conversations', 'backup', 'copy.db']);
    expect(again.code).toBe(1);
    expect(again.errors).toContain('must exist and the file must not');
  });

  it('deletes only after --yes, and then for good', async () => {
    const id = await seed();
    await seed('chat-1', 2);
    const asked = await cli(['conversations', 'delete', id]);
    expect(asked.code).toBe(2);
    expect(asked.output).toContain('permanently delete "Viagem a Quioto"');
    expect(asked.output).toContain('2 parts, 4 messages');
    expect((await cli(['conversations', 'status', '--json'])).output).toContain(
      '"conversations": 2',
    );

    const done = await cli(['conversations', 'delete', id, '--yes']);
    expect(done).toMatchObject({ code: 0, output: 'Deleted 2 parts.' });
    expect((await cli(['conversations', 'export'])).output).toBe('');
    const gone = await cli(['conversations', 'delete', id, '--yes']);
    expect(gone.code).toBe(1);
    expect(gone.errors).toContain('No such conversation');
  });

  it('explains its usage', async () => {
    for (const args of [
      ['conversations'],
      ['conversations', 'nope'],
      ['conversations', 'backup'],
    ]) {
      const result = await cli(args);
      expect(result.code).toBe(1);
      expect(result.errors).toContain('Usage: haversack conversations');
    }
  });
});
