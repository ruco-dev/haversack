/**
 * The background service on Linux: a per-user systemd unit that keeps `haversack serve`
 * running, starts it at login (or at boot, with lingering) and restarts it if it stops.
 *
 * Like `launchd.ts`, this module holds only the pure parts (the unit file, paths, reading
 * `systemctl` output) so they can be tested without touching the real system.
 */
import { join } from 'node:path';
import type { ServiceSpec } from './launchd.js';

/** Name of the unit in systemd. */
export const UNIT_NAME = 'haversack.service';

/** Where the user's units live. */
export function unitPath(home: string): string {
  return join(home, '.config', 'systemd', 'user', UNIT_NAME);
}

/**
 * `systemd` gives user services a short PATH, and a sync needs `git`: the service is given the
 * usual places for user-installed tools and the system ones.
 */
export function servicePath(home: string): string {
  return `${join(home, '.local', 'bin')}:/usr/local/bin:/usr/bin:/bin`;
}

/**
 * Quotes one word of an `ExecStart=` line. systemd splits on spaces, understands `\` and `"`
 * inside quotes, and treats `%` as the start of a specifier (`%%` is a literal percent sign).
 */
export function quoteWord(word: string): string {
  const escaped = word.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%');
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? escaped : `"${escaped}"`;
}

/** The command the unit runs. */
export function execStart(spec: ServiceSpec): string {
  return [
    spec.nodePath,
    spec.scriptPath,
    'serve',
    '--repo',
    spec.repo,
    '--port',
    String(spec.port),
    ...spec.publicHosts.flatMap((host) => ['--public-host', host]),
  ]
    .map(quoteWord)
    .join(' ');
}

/** Makes a value safe on one `Environment=` line (specifiers and quotes). */
function environment(name: string, value: string): string {
  const escaped = value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%');
  return `Environment="${name}=${escaped}"`;
}

/** The unit file that describes the service. */
export function buildUnit(spec: ServiceSpec): string {
  return `[Unit]
Description=Haversack: shared knowledge and memory for your AI agents
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${execStart(spec)}
WorkingDirectory=${quoteWord(spec.repo)}
${environment('HAVERSACK_REPO', spec.repo)}
${environment('PATH', servicePath(spec.home))}
Restart=on-failure
RestartSec=30

[Install]
WantedBy=default.target
`;
}

/** What `systemctl --user show` says about the unit. */
export interface SystemdState {
  readonly state: string;
  readonly pid?: number;
}

/**
 * Reads the output of `systemctl --user show -p ActiveState -p SubState -p MainPID <unit>`.
 * The state is the sub-state when there is one (`running`, `dead`, `failed`), like launchd's.
 */
export function parseSystemctlShow(output: string): SystemdState {
  const field = (name: string): string | undefined =>
    new RegExp(`^${name}=(.*)$`, 'm').exec(output)?.[1]?.trim();
  const state = field('SubState') || field('ActiveState') || 'unknown';
  const pid = Number(field('MainPID'));
  return Number.isInteger(pid) && pid > 0 ? { state, pid } : { state };
}
