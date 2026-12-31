import { describe, expect, it } from 'vitest';
import {
  buildUnit,
  execStart,
  parseSystemctlShow,
  quoteWord,
  servicePath,
  unitPath,
  UNIT_NAME,
} from './systemd.js';

const spec = {
  nodePath: '/usr/bin/node',
  scriptPath: '/home/example/.npm-global/lib/node_modules/haversack/dist/adapters/cli/index.js',
  repo: '/home/example/haversack-data',
  port: 8790,
  publicHosts: ['example-pc.tailnet-name.ts.net'],
  home: '/home/example',
};

describe('systemd unit', () => {
  it('lives in the user unit folder', () => {
    expect(unitPath('/home/example')).toBe('/home/example/.config/systemd/user/haversack.service');
    expect(UNIT_NAME).toBe('haversack.service');
  });

  it('runs `haversack serve` with the repository, port and public host', () => {
    expect(execStart(spec)).toBe(
      `/usr/bin/node ${spec.scriptPath} serve --repo ${spec.repo} --port 8790 --public-host example-pc.tailnet-name.ts.net`,
    );
  });

  it('quotes words with spaces and escapes percent signs, quotes and backslashes', () => {
    expect(quoteWord('/home/a b/data')).toBe('"/home/a b/data"');
    expect(quoteWord('100%')).toBe('100%%');
    expect(quoteWord('say "hi"')).toBe('"say \\"hi\\""');
    expect(quoteWord('a\\b')).toBe('"a\\\\b"');
  });

  it('describes a restarting, login-started service with git on its PATH', () => {
    const unit = buildUnit(spec);
    expect(unit).toContain('[Service]');
    expect(unit).toContain('Restart=on-failure');
    expect(unit).toContain('RestartSec=30');
    expect(unit).toContain('WantedBy=default.target');
    expect(unit).toContain('Environment="HAVERSACK_REPO=/home/example/haversack-data"');
    expect(unit).toContain(`Environment="PATH=${servicePath('/home/example')}"`);
    expect(unit).toContain('WorkingDirectory=/home/example/haversack-data');
  });

  it('reads `systemctl show` output', () => {
    expect(parseSystemctlShow('ActiveState=active\nSubState=running\nMainPID=4242\n')).toEqual({
      state: 'running',
      pid: 4242,
    });
    expect(parseSystemctlShow('ActiveState=inactive\nSubState=dead\nMainPID=0\n')).toEqual({
      state: 'dead',
    });
    expect(parseSystemctlShow('')).toEqual({ state: 'unknown' });
  });
});
