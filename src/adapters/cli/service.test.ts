import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SearchIndex } from '../../core/indexing/search-index.js';
import { startHttpServer, type RunningHttpServer } from '../mcp/http.js';
import { acquireLock, type ServerLock } from '../../core/lock.js';
import { ClientRegistry } from '../../core/security/clients.js';
import { ensureLocalClient } from '../../core/security/local-client.js';
import { plistPath } from '../service/launchd.js';
import { unitPath } from '../service/systemd.js';
import { GitRepository } from '../../core/storage/git.js';
import { DocumentStore } from '../../core/storage/store.js';
import { initCommand, type CliContext } from './commands.js';
import { serviceCommand, type LaunchctlResult, type ServiceDeps } from './service.js';

let dir: string;
let home: string;
let repo: string;
let calls: string[][];
let answers: ((args: readonly string[]) => LaunchctlResult | undefined)[];
let output: string[];

/** A `launchctl` that records what it was asked and answers from `answers`, else with success. */
function fakeDeps(overrides: Partial<ServiceDeps> = {}): ServiceDeps {
  return {
    platform: 'darwin',
    uid: 501,
    home,
    nodePath: '/opt/homebrew/bin/node',
    scriptPath: '/code/haversack/dist/adapters/cli/index.js',
    launchctl: (args) => {
      calls.push([...args]);
      for (const answer of answers) {
        const result = answer(args);
        if (result !== undefined) {
          return Promise.resolve(result);
        }
      }
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    },
    sleep: () => Promise.resolve(),
    ...overrides,
  };
}

const ctx = (): CliContext => ({
  cwd: dir,
  out: (line) => output.push(line),
  err: (line) => output.push(line),
  readStdin: () => Promise.resolve(null),
  now: () => new Date('2026-12-12T09:00:00.000Z'),
});

const fail = (stderr: string): LaunchctlResult => ({ code: 5, stdout: '', stderr });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'haversack-service-'));
  home = join(dir, 'home');
  repo = join(dir, 'repo');
  calls = [];
  answers = [];
  output = [];
  await mkdir(home, { recursive: true });
  await initCommand([repo], ctx());
  output = [];
  vi.stubEnv('HAVERSACK_CONFIG_DIR', join(dir, 'config'));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe('service install', () => {
  it('writes the agent, creates the log folder and loads it', async () => {
    const code = await serviceCommand(
      ['install', '--repo', repo, '--port', '8791'],
      ctx(),
      fakeDeps(),
    );
    expect(code).toBe(0);
    const plist = await readFile(plistPath(home), 'utf8');
    expect(plist).toContain(`<string>${repo}</string>`);
    expect(plist).toContain('<string>8791</string>');
    expect(plist).toContain('/code/haversack/dist/adapters/cli/index.js');
    expect((await stat(join(home, 'Library/Logs/haversack'))).isDirectory()).toBe(true);
    expect(calls).toEqual([
      ['bootout', 'gui/501/dev.haversack'], // any earlier installation goes first
      ['bootstrap', 'gui/501', plistPath(home)],
    ]);
    expect(output.join('\n')).toContain('Service installed and started');
    expect(output.join('\n')).toContain('must not sleep');
  });

  it('passes --public-host on to the service', async () => {
    await serviceCommand(
      ['install', '--repo', repo, '--public-host', 'mac.ts.net'],
      ctx(),
      fakeDeps(),
    );
    expect(await readFile(plistPath(home), 'utf8')).toContain('<string>mac.ts.net</string>');
  });

  it('tries again when launchd is still busy unloading, then gives up with its message', async () => {
    let busy = 2;
    answers.push((args) =>
      args[0] === 'bootstrap' && busy-- > 0 ? fail('Input/output error') : undefined,
    );
    expect(await serviceCommand(['install', '--repo', repo], ctx(), fakeDeps())).toBe(0);
    expect(calls.filter((c) => c[0] === 'bootstrap')).toHaveLength(3);

    calls = [];
    answers = [(args) => (args[0] === 'bootstrap' ? fail('Input/output error') : undefined)];
    await expect(serviceCommand(['install', '--repo', repo], ctx(), fakeDeps())).rejects.toThrow(
      /would not load the service: Input\/output error/,
    );
    expect(calls.filter((c) => c[0] === 'bootstrap')).toHaveLength(5);
  });

  it('refuses while a server started by hand holds the repository', async () => {
    const lock = await acquireLock(repo, 8790);
    await expect(serviceCommand(['install', '--repo', repo], ctx(), fakeDeps())).rejects.toThrow(
      /already running/,
    );
    await expect(stat(plistPath(home))).rejects.toThrow(); // nothing was installed
    await lock.release();
  });

  it('rejects a bad port and a system with no background service', async () => {
    await expect(
      serviceCommand(['install', '--repo', repo, '--port', '99999'], ctx(), fakeDeps()),
    ).rejects.toThrow(/--port/);
    await expect(
      serviceCommand(['install', '--repo', repo], ctx(), fakeDeps({ platform: 'win32' })),
    ).rejects.toThrow(/macOS \(launchd\) and Linux \(systemd\)/);
    expect(calls).toEqual([]);
  });

  it('shows the usage for anything else', async () => {
    await expect(serviceCommand(['frobnicate'], ctx(), fakeDeps())).rejects.toThrow(
      /Usage: haversack service/,
    );
    await expect(serviceCommand([], ctx(), fakeDeps())).rejects.toThrow(/Usage: haversack service/);
  });
});

describe('service uninstall', () => {
  it('unloads the agent and removes its file, and says so when there was nothing to remove', async () => {
    await serviceCommand(['install', '--repo', repo], ctx(), fakeDeps());
    calls = [];
    output = [];
    expect(await serviceCommand(['uninstall'], ctx(), fakeDeps())).toBe(0);
    expect(calls).toEqual([['bootout', 'gui/501/dev.haversack']]);
    await expect(stat(plistPath(home))).rejects.toThrow();
    expect(output.join('\n')).toContain('stopped and removed');

    output = [];
    answers = [(args) => (args[0] === 'bootout' ? fail('No such process') : undefined)];
    await serviceCommand(['uninstall'], ctx(), fakeDeps());
    expect(output.join('\n')).toContain('was not installed');
  });
});

describe('service status', () => {
  it('says when the service is not installed', async () => {
    expect(await serviceCommand(['status', '--repo', repo], ctx(), fakeDeps())).toBe(1);
    expect(output.join('\n')).toContain('not installed');
  });

  it('says when it is installed but not loaded', async () => {
    await serviceCommand(['install', '--repo', repo], ctx(), fakeDeps());
    output = [];
    answers = [(args) => (args[0] === 'print' ? fail('Could not find service') : undefined)];
    expect(await serviceCommand(['status', '--repo', repo], ctx(), fakeDeps())).toBe(1);
    expect(output.join('\n')).toContain('not loaded');
  });

  it('shows state and pid from launchd, and that the server is not answering yet', async () => {
    await serviceCommand(['install', '--repo', repo], ctx(), fakeDeps());
    output = [];
    answers = [
      (args) =>
        args[0] === 'print'
          ? { code: 0, stdout: '\tstate = running\n\tpid = 777\n', stderr: '' }
          : undefined,
    ];
    expect(await serviceCommand(['status', '--repo', repo], ctx(), fakeDeps())).toBe(0);
    expect(output.join('\n')).toContain('Service: running (pid 777)');
    expect(output.join('\n')).toContain('not answering yet');
  });

  describe('with a server answering', () => {
    let server: RunningHttpServer;
    let lock: ServerLock;
    let index: SearchIndex;

    beforeEach(async () => {
      const git = new GitRepository(repo);
      index = new SearchIndex(repo);
      const registry = new ClientRegistry();
      server = await startHttpServer({
        root: repo,
        store: new DocumentStore(repo, { journal: git }),
        index,
        registry,
        port: 0,
        local: { sync: () => Promise.resolve({}), reindex: () => Promise.resolve({}) },
      });
      lock = await acquireLock(repo, server.port);
      await ensureLocalClient(registry, repo);
    });

    afterEach(async () => {
      await lock.release();
      await server.close();
      index.close();
    });

    it('also reports the port and the open sessions, asked of the server itself', async () => {
      // Installed beforehand; a live lock would refuse an install, so the plist is written first.
      const { buildPlist } = await import('../service/launchd.js');
      const { atomicWriteFile } = await import('../../core/storage/fs.js');
      await atomicWriteFile(
        plistPath(home),
        buildPlist({
          nodePath: 'n',
          scriptPath: 's',
          repo,
          port: server.port,
          publicHosts: [],
          home,
        }),
      );
      answers = [
        (args) =>
          args[0] === 'print'
            ? { code: 0, stdout: '\tstate = running\n\tpid = 1\n', stderr: '' }
            : undefined,
      ];
      expect(await serviceCommand(['status', '--repo', repo], ctx(), fakeDeps())).toBe(0);
      const text = output.join('\n');
      expect(text).toContain(`listening on 127.0.0.1:${String(server.port)}, 0 open session(s)`);
      expect(text).toContain(`Repository: ${repo}`);
    });
  });
});

describe('haversack service on Linux', () => {
  /** Deps for Linux whose `systemctl --user` records its calls and answers from `reply`. */
  function linuxDeps(
    reply: (args: readonly string[]) => LaunchctlResult | undefined = () => undefined,
  ) {
    return fakeDeps({
      platform: 'linux',
      nodePath: '/usr/bin/node',
      systemctl: (args) => {
        calls.push([...args]);
        return Promise.resolve(reply(args) ?? { code: 0, stdout: '', stderr: '' });
      },
    });
  }

  it('writes the unit, reloads systemd and enables the service', async () => {
    const code = await serviceCommand(
      ['install', '--repo', repo, '--port', '9000', '--public-host', 'pc.example.ts.net'],
      ctx(),
      linuxDeps(),
    );
    expect(code).toBe(0);
    const unit = await readFile(unitPath(home), 'utf8');
    expect(unit).toContain(`serve --repo ${repo} --port 9000 --public-host pc.example.ts.net`);
    expect(calls).toEqual([
      ['disable', '--now', 'haversack.service'],
      ['daemon-reload'],
      ['enable', '--now', 'haversack.service'],
    ]);
    expect(output.join('\n')).toContain('journalctl --user -u haversack');
    expect(output.join('\n')).toContain('enable-linger');
  });

  it("reports systemd's own message when it cannot start the service", async () => {
    await expect(
      serviceCommand(
        ['install', '--repo', repo],
        ctx(),
        linuxDeps((args) => (args[0] === 'enable' ? fail('Failed to connect to bus') : undefined)),
      ),
    ).rejects.toThrow(/Failed to connect to bus/);
  });

  it('stops and removes the service', async () => {
    await serviceCommand(['install', '--repo', repo], ctx(), linuxDeps());
    calls = [];
    output = [];
    expect(await serviceCommand(['uninstall'], ctx(), linuxDeps())).toBe(0);
    await expect(stat(unitPath(home))).rejects.toThrow();
    expect(calls).toEqual([['disable', '--now', 'haversack.service'], ['daemon-reload']]);
    expect(output).toEqual(['Service stopped and removed.']);
  });

  it('shows the state and pid, or that nothing is installed', async () => {
    expect(await serviceCommand(['status', '--repo', repo], ctx(), linuxDeps())).toBe(1);
    expect(output.join('\n')).toContain('not installed');
    await serviceCommand(['install', '--repo', repo], ctx(), linuxDeps());
    output = [];
    const code = await serviceCommand(
      ['status', '--repo', repo],
      ctx(),
      linuxDeps((args) =>
        args[0] === 'show'
          ? { code: 0, stdout: 'ActiveState=active\nSubState=running\nMainPID=4242\n', stderr: '' }
          : undefined,
      ),
    );
    expect(code).toBe(0);
    expect(output[0]).toBe('Service: running (pid 4242)');
  });
});
