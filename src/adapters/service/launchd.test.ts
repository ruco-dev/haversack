import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildPlist,
  parseLaunchctlPrint,
  plistPath,
  programArguments,
  SERVICE_LABEL,
  stableNodePath,
  type ServiceSpec,
} from './launchd.js';

const spec: ServiceSpec = {
  nodePath: '/opt/homebrew/bin/node',
  scriptPath: '/Users/example/haversack/dist/adapters/cli/index.js',
  repo: '/Users/example/haversack-data',
  port: 8790,
  publicHosts: ['example-macbook.tailnet-name.ts.net'],
  home: '/Users/example',
};

describe('plist', () => {
  it('runs `serve` for the repository, at login, and keeps it alive', () => {
    expect(programArguments(spec)).toEqual([
      '/opt/homebrew/bin/node',
      '/Users/example/haversack/dist/adapters/cli/index.js',
      'serve',
      '--repo',
      '/Users/example/haversack-data',
      '--port',
      '8790',
      '--public-host',
      'example-macbook.tailnet-name.ts.net',
    ]);
    const plist = buildPlist(spec);
    expect(plist).toContain(`<string>${SERVICE_LABEL}</string>`);
    expect(plist).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<true\/>/);
    expect(plist).toContain('<key>HAVERSACK_REPO</key>');
    expect(plist).toContain('/Users/example/Library/Logs/haversack/out.log');
    expect(plist).toContain('/Users/example/Library/Logs/haversack/err.log');
    expect(plist).toContain('/opt/homebrew/bin'); // git must be found when syncing
  });

  it('leaves out --public-host when there is none', () => {
    expect(programArguments({ ...spec, publicHosts: [] })).not.toContain('--public-host');
  });

  it('escapes characters that mean something in XML', () => {
    const plist = buildPlist({ ...spec, repo: '/Users/a&b/<data>' });
    expect(plist).toContain('/Users/a&amp;b/&lt;data&gt;');
    expect(plist).not.toContain('a&b');
  });

  it('is installed in the LaunchAgents folder of the user', () => {
    expect(plistPath('/Users/example')).toBe(
      '/Users/example/Library/LaunchAgents/dev.haversack.plist',
    );
  });
});

describe('stableNodePath', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'haversack-node-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('prefers the link that leads to the same node, so upgrades do not break it', async () => {
    const real = join(dir, 'Cellar-25.1.0-node');
    await writeFile(real, '');
    const link = join(dir, 'node');
    await symlink(real, link);
    expect(await stableNodePath(real, [join(dir, 'missing'), link])).toBe(link);
  });

  it('keeps the real path when no link leads to it', async () => {
    const real = join(dir, 'node-real');
    const other = join(dir, 'other');
    await writeFile(real, '');
    await writeFile(other, '');
    expect(await stableNodePath(real, [other, join(dir, 'missing')])).toBe(real);
  });
});

describe('parseLaunchctlPrint', () => {
  it('reads state and pid', () => {
    const output = 'dev.haversack = {\n\tactive count = 1\n\tstate = running\n\tpid = 4242\n}';
    expect(parseLaunchctlPrint(output)).toEqual({ state: 'running', pid: 4242 });
  });

  it('copes with no pid, and with output it does not know', () => {
    expect(parseLaunchctlPrint('\tstate = waiting\n')).toEqual({ state: 'waiting' });
    expect(parseLaunchctlPrint('nothing useful')).toEqual({ state: 'unknown' });
  });
});
