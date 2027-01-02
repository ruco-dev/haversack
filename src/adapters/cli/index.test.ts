import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditLog } from '../../core/audit/index.js';
import { SearchIndex } from '../../core/indexing/search-index.js';
import { startHttpServer, type RunningHttpServer } from '../mcp/http.js';
import { acquireLock, type ServerLock } from '../../core/lock.js';
import { ClientRegistry } from '../../core/security/clients.js';
import { ensureLocalClient } from '../../core/security/local-client.js';
import { GitRepository } from '../../core/storage/git.js';
import { DocumentStore } from '../../core/storage/store.js';
import { HAVERSACK_VERSION } from '../../version.js';
import { helpText, run } from './index.js';

const exec = promisify(execFile);

/** A note with valid frontmatter, for the search and status tests. */
const NOTE = [
  '---',
  'id: note_01HZZZZZZZZZZZZZZZZZZZZZZZ',
  'type: note',
  'title: Viagem ao Japão',
  'created: 2026-01-01T00:00:00.000Z',
  'updated: 2026-01-01T00:00:00.000Z',
  'privacy: personal',
  'status: active',
  '---',
  '',
  'Planear a viagem a Quioto na primavera.',
  '',
].join('\n');

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'haversack-cli-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Runs the CLI inside `cwd` and captures what it prints. */
async function cli(
  args: string[],
  options: { cwd?: string; stdin?: string | null } = {},
): Promise<{ code: number; output: string; errors: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(args, {
    cwd: options.cwd ?? dir,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    readStdin: () => Promise.resolve(options.stdin ?? null),
    now: () => new Date('2026-12-03T05:19:00.000Z'),
  });
  return { code, output: out.join('\n'), errors: err.join('\n') };
}

/** Runs git in a folder. */
async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec('git', args, { cwd });
  return stdout.trim();
}

describe('cli basics', () => {
  it('prints the version', async () => {
    expect(await cli(['--version'])).toEqual({ code: 0, output: HAVERSACK_VERSION, errors: '' });
  });

  it('prints help with no arguments', async () => {
    const { code, output } = await cli([]);
    expect(code).toBe(0);
    expect(output).toBe(helpText());
    for (const word of ['init', 'search', 'inbox', 'sync', 'reindex', 'status']) {
      expect(output).toContain(word);
    }
  });

  it('fails on unknown commands', async () => {
    const { code, errors } = await cli(['launch-rockets']);
    expect(code).toBe(1);
    expect(errors).toContain('Unknown command');
  });

  it('explains when there is no repository', async () => {
    const { code, errors } = await cli(['status']);
    expect(code).toBe(1);
    expect(errors).toContain('haversack init');
  });
});

describe('init', () => {
  it('creates the folders and a Git repository, and is safe to repeat', async () => {
    const first = await cli(['init', 'repo']);
    expect(first.code).toBe(0);
    expect(first.output).toContain('Created');
    const root = join(dir, 'repo');
    for (const folder of ['knowledge', 'skills', 'inbox', 'attachments', 'instructions/projects']) {
      expect(await readdir(join(root, folder))).toContain('.gitkeep');
    }
    expect(await git(root, 'log', '--format=%an', '-1')).toBe('haversack');

    const second = await cli(['init', 'repo']);
    expect(second.code).toBe(0);
    expect(second.output).toContain('Updated');
  });
});

describe('search, reindex and status', () => {
  beforeEach(async () => {
    await cli(['init', '.']);
    await writeFile(join(dir, 'knowledge', 'japao.md'), NOTE);
  });

  it('finds a document ignoring accents, and prints JSON on request', async () => {
    const found = await cli(['search', 'japao']);
    expect(found.code).toBe(0);
    expect(found.output).toContain('Viagem ao Japão');

    const json = await cli(['search', 'quioto', '--json']);
    const hits = JSON.parse(json.output) as { path: string }[];
    expect(hits.map((h) => h.path)).toEqual(['knowledge/japao.md']);
  });

  it('says so when nothing matches, and rejects bad filters', async () => {
    expect((await cli(['search', 'zzzzqq'])).output).toBe('Nothing found.');
    const bad = await cli(['search', 'japao', '--type', 'banana']);
    expect(bad.code).toBe(1);
    expect(bad.errors).toContain('Unknown type');
    expect((await cli(['search'])).code).toBe(1);
  });

  it('works from a subfolder of the repository', async () => {
    const found = await cli(['search', 'quioto'], { cwd: join(dir, 'knowledge') });
    expect(found.output).toContain('japao.md');
  });

  it('reindexes and reports unreadable files with exit code 2', async () => {
    expect((await cli(['reindex'])).code).toBe(0);
    await writeFile(join(dir, 'knowledge', 'broken.md'), '---\nid: [\n---\nx');
    const result = await cli(['reindex']);
    expect(result.code).toBe(2);
    expect(result.output).toContain('broken.md');
  });

  it('reports settings that cannot be used', async () => {
    await mkdir(join(dir, 'config'), { recursive: true });
    await writeFile(join(dir, 'config/settings.yaml'), 'personas:\n  surname: "4"\n');
    expect((await cli(['status'])).output).toContain('Settings     config/settings.yaml');
  });

  it('shows the status', async () => {
    const { code, output } = await cli(['status']);
    expect(code).toBe(0);
    expect(output).toContain('1 documents');
    expect(output).toContain('Uncommitted');
    expect(output).toContain('Inbox        0 items');
  });
});

describe('inbox', () => {
  beforeEach(async () => {
    await cli(['init', '.']);
  });

  it('adds text as a timestamped note and commits it as the user', async () => {
    const { code, output } = await cli(['inbox', 'add', 'Ideia', 'para', 'o', 'Natal']);
    expect(code).toBe(0);
    expect(output).toBe('Added inbox/20261203-051900-ideia-para-o-natal.md');
    expect(await readFile(join(dir, output.replace('Added ', '')), 'utf8')).toBe(
      'Ideia para o Natal\n',
    );
    expect(await git(dir, 'log', '--format=%an', '-1')).toBe('user');
  });

  it('reads piped text and refuses to add nothing', async () => {
    const piped = await cli(['inbox', 'add', '--title', 'Reunião'], { stdin: 'Notas coladas' });
    expect(piped.output).toContain('-reuniao.md');
    expect((await cli(['inbox', 'add'])).code).toBe(1);
  });

  it('never overwrites a note added in the same second', async () => {
    await cli(['inbox', 'add', 'igual']);
    const again = await cli(['inbox', 'add', 'igual']);
    expect(again.output).toContain('-igual-2.md');
  });

  it('puts text files in the inbox and other files in attachments, with a pointer note', async () => {
    // The source files live outside the repository, as they would on a real machine.
    const source = await mkdtemp(join(tmpdir(), 'haversack-src-'));
    await writeFile(join(source, 'ata.txt'), 'texto da ata');
    await writeFile(join(source, 'audio.m4a'), Buffer.from([1, 2, 3, 0, 255]));
    const { code } = await cli([
      'inbox',
      'add',
      '--file',
      join(source, 'ata.txt'),
      '--file',
      join(source, 'audio.m4a'),
    ]);
    await rm(source, { recursive: true, force: true });
    expect(code).toBe(0);
    expect(await readdir(join(dir, 'attachments'))).toContain('20261203-051900-audio.m4a');
    const inbox = await readdir(join(dir, 'inbox'));
    expect(inbox).toContain('20261203-051900-ata.txt');
    expect(inbox).toContain('20261203-051900-audio-m4a.md');
    expect(await git(dir, 'status', '--porcelain')).toBe('');
  });

  it('refuses a secret and adds nothing, unless told otherwise', async () => {
    const secret =
      'chave sk-ant-api03-' + 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9fG1hJ3kL5mN7pQ9rS1tU3v';
    const refused = await cli(['inbox', 'add', secret]);
    expect(refused.code).toBe(2);
    expect(await readdir(join(dir, 'inbox'))).toEqual(['.gitkeep']);
    expect((await cli(['inbox', 'add', secret, '--allow-secrets'])).code).toBe(0);
  });

  it('lists what is waiting', async () => {
    expect((await cli(['inbox', 'list'])).output).toBe('The inbox is empty.');
    await cli(['inbox', 'add', '# Titulo\n\ncorpo']);
    const list = await cli(['inbox', 'list']);
    expect(list.output).toContain('Titulo');
    expect((await cli(['status'])).output).toContain('Inbox        1 item waiting');
  });
});

describe('remote and sync', () => {
  let remote: string;
  let other: string;

  beforeEach(async () => {
    remote = join(dir, 'remote.git');
    other = join(dir, 'other');
    await mkdir(join(dir, 'main'));
    await exec('git', ['init', '--bare', '-b', 'main', remote]);
    await cli(['init', 'main']);
  });

  const mainCwd = (): string => join(dir, 'main');

  it('says there is no remote yet', async () => {
    const { code, output } = await cli(['sync'], { cwd: mainCwd() });
    expect(code).toBe(1);
    expect(output).toContain('haversack remote set');
  });

  it('sends, receives, and indexes what arrived', async () => {
    await cli(['remote', 'set', remote], { cwd: mainCwd() });
    expect((await cli(['sync'], { cwd: mainCwd() })).output).toContain('Sent');

    // A second copy (a phone, say) drops a note into the inbox and pushes it.
    await exec('git', ['clone', remote, other]);
    await cli(['inbox', 'add', 'vindo do telemóvel'], { cwd: other });
    await git(other, 'push');

    // Meanwhile a document is saved by hand in the first copy.
    await writeFile(join(mainCwd(), 'knowledge', 'japao.md'), NOTE);
    const synced = await cli(['sync'], { cwd: mainCwd() });
    expect(synced.code).toBe(0);
    expect(synced.output).toContain('Saved 1 local edit');
    expect(synced.output).toContain('inbox/');
    expect((await cli(['inbox', 'list'], { cwd: mainCwd() })).output).toContain('telemovel');
    expect((await cli(['search', 'quioto'], { cwd: mainCwd() })).output).toContain('japao.md');
    expect(await git(mainCwd(), 'rev-parse', 'HEAD')).toBe(await git(remote, 'rev-parse', 'main'));
  });

  it('holds back a file with a secret and asks for attention', async () => {
    await cli(['remote', 'set', remote], { cwd: mainCwd() });
    await cli(['sync'], { cwd: mainCwd() });
    const leaky =
      NOTE +
      '\nchave sk-ant-api03-' +
      'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9fG1hJ3kL5mN7pQ9rS1tU3v\n';
    await writeFile(join(mainCwd(), 'knowledge', 'leaky.md'), leaky);
    const { code, output } = await cli(['sync'], { cwd: mainCwd() });
    expect(code).toBe(2);
    expect(output).toContain('Held back knowledge/leaky.md');
    expect(await git(remote, 'ls-tree', '-r', '--name-only', 'main')).not.toContain('leaky');
  });

  it('reports a conflict with exit code 2 and changes nothing', async () => {
    await writeFile(join(mainCwd(), 'knowledge', 'japao.md'), NOTE);
    await cli(['remote', 'set', remote], { cwd: mainCwd() });
    await cli(['sync'], { cwd: mainCwd() });
    await exec('git', ['clone', remote, other]);
    await writeFile(join(other, 'knowledge', 'japao.md'), NOTE.replace('primavera', 'outono'));
    await git(other, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-am', 'other');
    await git(other, 'push');
    await writeFile(join(mainCwd(), 'knowledge', 'japao.md'), NOTE.replace('primavera', 'verão'));

    const { code, output } = await cli(['sync'], { cwd: mainCwd() });
    expect(code).toBe(2);
    expect(output).toContain('knowledge/japao.md');
    expect(await readFile(join(mainCwd(), 'knowledge', 'japao.md'), 'utf8')).toContain('verão');
  });
});

describe('client', () => {
  beforeEach(() => {
    // Never touch the real registry of the person running the tests.
    vi.stubEnv('HAVERSACK_CONFIG_DIR', join(dir, 'config'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('creates a client and shows its token once', async () => {
    const added = await cli(['client', 'add', 'claude-mobile', '--read-only']);
    expect(added.code).toBe(0);
    expect(added.output).toContain('read-only');
    const token = /skw_[A-Za-z0-9_-]{43}/.exec(added.output)?.[0];
    expect(token).toBeDefined();

    const listed = await cli(['client', 'list']);
    expect(listed.output).toContain('claude-mobile');
    expect(listed.output).toContain('never used');
    expect(listed.output).not.toContain(token ?? 'x');
  });

  it('prints the token as JSON when asked, and the list without it', async () => {
    const added = JSON.parse((await cli(['client', 'add', 'opencode', '--json'])).output) as {
      token: string;
      scopes: string[];
    };
    expect(added.scopes).toEqual(['read', 'write']);
    const listed = (await cli(['client', 'list', '--json'])).output;
    expect(listed).not.toContain(added.token);
    expect(listed).not.toContain('tokenHash');
  });

  it('revokes a client, and says so when there is none', async () => {
    await cli(['client', 'add', 'phone']);
    expect((await cli(['client', 'revoke', 'phone'])).code).toBe(0);
    expect((await cli(['client', 'list'])).output).toContain('revoked');
    const again = await cli(['client', 'revoke', 'phone']);
    expect(again.code).toBe(1);
    expect(again.errors).toContain('no active client');
  });

  it('refuses a bad name and a missing sub-command', async () => {
    expect((await cli(['client', 'add', 'Bad Name'])).code).toBe(1);
    const usage = await cli(['client']);
    expect(usage.code).toBe(1);
    expect(usage.errors).toContain('Usage: haversack client');
  });
});

describe('while a server runs', () => {
  let repoDir: string;
  let server: RunningHttpServer;
  let lock: ServerLock;
  let index: SearchIndex;
  const asked: string[] = [];

  beforeEach(async () => {
    vi.stubEnv('HAVERSACK_CONFIG_DIR', join(dir, 'config'));
    asked.length = 0;
    await cli(['init', 'repo']);
    repoDir = join(dir, 'repo');
    const repoGit = new GitRepository(repoDir);
    index = new SearchIndex(repoDir);
    const registry = new ClientRegistry({ dir: join(dir, 'config') });
    server = await startHttpServer({
      root: repoDir,
      store: new DocumentStore(repoDir, { journal: repoGit }),
      index,
      registry,
      port: 0,
      local: {
        sync: () => {
          asked.push('sync');
          return Promise.resolve({
            local: { committed: [], commit: null, indexed: [], quarantined: [], deferred: [] },
            remote: { status: 'up_to_date' },
            reindexed: { indexed: 0, unchanged: 0, removed: 0, invalid: [], duplicateIds: [] },
          });
        },
        reindex: (rebuild) => {
          asked.push(`reindex:${String(rebuild)}`);
          return Promise.resolve({
            indexed: 3,
            unchanged: 0,
            removed: 0,
            invalid: [],
            duplicateIds: [],
            stats: { documents: 3, skills: 0 },
          });
        },
        conversations: {
          status: () => {
            asked.push('conversations:status');
            return Promise.resolve({
              ok: true,
              conversations: 7,
              messages: 99,
              bytes: 2048,
              location: '/somewhere/conversations.db',
            });
          },
          backup: (file) => {
            asked.push(`conversations:backup:${file}`);
            return Promise.resolve({ ok: true, file });
          },
          export: () => Promise.resolve({ ok: true, conversations: [] }),
          preview: () => Promise.resolve({ ok: false, message: 'No such conversation.' }),
          remove: () => Promise.resolve({ ok: false, message: 'No such conversation.' }),
        },
      },
    });
    lock = await acquireLock(repoDir, server.port);
    await ensureLocalClient(registry, repoDir);
  });

  afterEach(async () => {
    await lock.release();
    await server.close();
    index.close();
    vi.unstubAllEnvs();
  });

  it('sends sync to the server instead of touching the repository itself', async () => {
    const result = await cli(['sync', '--repo', repoDir]);
    expect(result.code).toBe(0);
    expect(result.output).toContain('Already in step with the remote.');
    expect(asked).toEqual(['sync']);
  });

  it('sends reindex to the server, with --rebuild passed on', async () => {
    const result = await cli(['reindex', '--rebuild', '--repo', repoDir]);
    expect(result.code).toBe(0);
    expect(result.output).toContain('Indexed 3');
    expect(asked).toEqual(['reindex:true']);
  });

  it('sends the conversation commands to the server too, with an absolute backup path', async () => {
    const status = await cli(['conversations', 'status', '--repo', repoDir]);
    expect(status.code).toBe(0);
    expect(status.output).toContain('7 saved parts, 99 messages');
    expect(status.output).toContain('/somewhere/conversations.db');
    const backup = await cli(['conversations', 'backup', 'copy.db', '--repo', repoDir]);
    expect(backup.code).toBe(0);
    expect(asked).toEqual(['conversations:status', `conversations:backup:${join(dir, 'copy.db')}`]);
    const refused = await cli(['conversations', 'delete', 'conversation_x', '--repo', repoDir]);
    expect(refused).toMatchObject({ code: 1 });
    expect(refused.errors).toContain('No such conversation.');
  });

  it('refuses to start a second server', async () => {
    const result = await cli(['serve', '--repo', repoDir, '--port', '8799']);
    expect(result.code).toBe(1);
    expect(result.errors).toContain('already running');
  });

  it('works on its own again once the server is gone', async () => {
    await lock.release();
    const result = await cli(['sync', '--repo', repoDir]);
    expect(result.output).toContain('No remote yet');
    expect(asked).toEqual([]);
  });
});

describe('audit', () => {
  beforeEach(() => {
    vi.stubEnv('HAVERSACK_CONFIG_DIR', join(dir, 'config'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('says so when nothing has been logged', async () => {
    await cli(['init', 'repo']);
    expect((await cli(['audit', '--repo', join(dir, 'repo')])).output).toContain(
      'Nothing in the audit log',
    );
  });

  it('lists what happened, can filter by client and limit, and rejects a bad --last', async () => {
    await cli(['init', 'repo']);
    const repo = join(dir, 'repo');
    const log = new AuditLog(repo, { now: () => new Date('2026-12-12T08:00:00.000Z') });
    await log.record({
      event: 'tool',
      client: 'phone',
      tool: 'knowledge_get',
      path: 'knowledge/a.md',
      outcome: 'ok',
      ms: 5,
    });
    await log.record({
      event: 'tool',
      client: 'opencode',
      tool: 'knowledge_search',
      outcome: 'ok',
      ms: 7,
    });
    await log.record({ event: 'auth_failed', client: '-', outcome: 'unauthorized' });

    const all = await cli(['audit', '--repo', repo]);
    expect(all.output).toContain('phone  knowledge_get  knowledge/a.md  ok  5 ms');
    expect(all.output).toContain('-  auth_failed  unauthorized');

    const phone = await cli(['audit', '--client', 'phone', '--repo', repo]);
    expect(phone.output).toContain('knowledge_get');
    expect(phone.output).not.toContain('opencode');

    const json = JSON.parse(
      (await cli(['audit', '--last', '1', '--json', '--repo', repo])).output,
    ) as unknown[];
    expect(json).toHaveLength(1);

    const bad = await cli(['audit', '--last', '0', '--repo', repo]);
    expect(bad.code).toBe(1);
  });

  it('notes a revocation in the audit log of the repository it is run in', async () => {
    await cli(['init', 'repo']);
    const repo = join(dir, 'repo');
    await cli(['client', 'add', 'claude-mobile']);
    expect((await cli(['client', 'revoke', 'claude-mobile', '--repo', repo])).code).toBe(0);
    const entries = (await cli(['audit', '--json', '--repo', repo])).output;
    expect(JSON.parse(entries)).toMatchObject([
      { event: 'client_revoked', client: 'claude-mobile', outcome: 'revoked' },
    ]);
  });
});
