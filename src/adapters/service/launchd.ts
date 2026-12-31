/**
 * The background service on macOS (Phase 2b, Step 5): a per-user LaunchAgent that keeps
 * `haversack serve` running, starts it at login and restarts it if it stops.
 *
 * This module holds the pure parts (the property list, paths, reading `launchctl` output) so
 * they can be tested without touching the real system.
 */
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';

/** Name of the agent in launchd. */
export const SERVICE_LABEL = 'dev.haversack';

/** Where the agent's property list lives. */
export function plistPath(home: string): string {
  return join(home, 'Library', 'LaunchAgents', `${SERVICE_LABEL}.plist`);
}

/** Where the agent's output goes. */
export function logDir(home: string): string {
  return join(home, 'Library', 'Logs', 'haversack');
}

/** What the service needs to be described. */
export interface ServiceSpec {
  /** Absolute path of `node`. */
  readonly nodePath: string;
  /** Absolute path of the compiled `haversack` entry point. */
  readonly scriptPath: string;
  /** The repository to serve. */
  readonly repo: string;
  readonly port: number;
  readonly publicHosts: readonly string[];
  readonly home: string;
}

/**
 * `launchd` starts agents with an almost empty PATH, and a sync needs `git`: so the service
 * is given the usual places for Homebrew and the system tools.
 */
export const SERVICE_PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin';

/** Escapes text for an XML property list. */
function xml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** The command the agent runs, one argument per entry. */
export function programArguments(spec: ServiceSpec): string[] {
  return [
    spec.nodePath,
    spec.scriptPath,
    'serve',
    '--repo',
    spec.repo,
    '--port',
    String(spec.port),
    ...spec.publicHosts.flatMap((host) => ['--public-host', host]),
  ];
}

/** The property list that describes the agent. */
export function buildPlist(spec: ServiceSpec): string {
  const args = programArguments(spec)
    .map((argument) => `    <string>${xml(argument)}</string>`)
    .join('\n');
  const logs = logDir(spec.home);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${SERVICE_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HAVERSACK_REPO</key>
    <string>${xml(spec.repo)}</string>
    <key>PATH</key>
    <string>${SERVICE_PATH}</string>
  </dict>
  <key>WorkingDirectory</key>
  <string>${xml(spec.repo)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>StandardOutPath</key>
  <string>${xml(join(logs, 'out.log'))}</string>
  <key>StandardErrorPath</key>
  <string>${xml(join(logs, 'err.log'))}</string>
</dict>
</plist>
`;
}

/**
 * A path to `node` that survives upgrades. Homebrew's real path contains the version
 * (`Cellar/node/25.1.0/bin/node`), which disappears on `brew upgrade`; its `bin/node` link does
 * not. The link is used when it leads to the very same file.
 */
export async function stableNodePath(
  execPath: string,
  candidates: readonly string[] = ['/opt/homebrew/bin/node', '/usr/local/bin/node'],
): Promise<string> {
  const real = await realpath(execPath).catch(() => execPath);
  for (const candidate of candidates) {
    if ((await realpath(candidate).catch(() => null)) === real) {
      return candidate;
    }
  }
  return execPath;
}

/** What `launchctl print` says about the agent. */
export interface LaunchdState {
  readonly state: string;
  readonly pid?: number;
}

/** Reads the output of `launchctl print gui/<uid>/<label>`. */
export function parseLaunchctlPrint(output: string): LaunchdState {
  const state = /^\s*state = (\S+)/m.exec(output)?.[1] ?? 'unknown';
  const pid = /^\s*pid = (\d+)/m.exec(output)?.[1];
  return pid === undefined ? { state } : { state, pid: Number(pid) };
}
