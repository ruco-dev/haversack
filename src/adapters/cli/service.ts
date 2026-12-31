/**
 * `haversack service install | uninstall | status`: keeps `haversack serve` running in the
 * background, as a LaunchAgent of the current user on macOS (Phase 2b, Step 5) or as a systemd
 * user unit on Linux.
 *
 * The parts that touch the system (`launchctl`, `systemctl`, the user id, the paths) come in
 * through {@link ServiceDeps}, so tests run the real logic against a temporary home folder and
 * fakes.
 */
import { execFile } from 'node:child_process';
import { mkdir, readFile, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { realpathSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { readLiveLock } from '../../core/lock.js';
import { atomicWriteFile, isErrno } from '../../core/storage/fs.js';
import {
  askLocalServer,
  CliError,
  findLocalServer,
  findRepository,
  type CliContext,
  type ExitCode,
} from './commands.js';
import {
  buildPlist,
  logDir,
  parseLaunchctlPrint,
  plistPath,
  SERVICE_LABEL,
  stableNodePath,
} from '../service/launchd.js';
import { buildUnit, parseSystemctlShow, UNIT_NAME, unitPath } from '../service/systemd.js';

/** What a `launchctl` call returned. */
export interface LaunchctlResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Everything the service commands take from the system. */
export interface ServiceDeps {
  readonly platform: NodeJS.Platform;
  /** The numeric id of the user: launchd addresses a user's agents as `gui/<uid>`. */
  readonly uid: number;
  readonly home: string;
  readonly nodePath: string;
  /** The compiled `haversack` entry point the service will run. */
  readonly scriptPath: string;
  readonly launchctl: (args: readonly string[]) => Promise<LaunchctlResult>;
  /** `systemctl --user <args>` on Linux. Optional: tests for macOS do not need it. */
  readonly systemctl?: (args: readonly string[]) => Promise<LaunchctlResult>;
  readonly sleep: (ms: number) => Promise<void>;
}

/** Runs a real command. A failing exit code is a result, not an exception. */
function runCommand(command: string, args: readonly string[]): Promise<LaunchctlResult> {
  return new Promise((resolve) => {
    execFile(command, [...args], (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1;
      resolve({ code, stdout, stderr });
    });
  });
}

/** The dependencies for the real system. */
export async function systemServiceDeps(): Promise<ServiceDeps> {
  return {
    platform: process.platform,
    uid: process.getuid?.() ?? 0,
    home: homedir(),
    nodePath: await stableNodePath(process.execPath),
    scriptPath: realpathSync(process.argv[1] ?? ''),
    launchctl: (args) => runCommand('launchctl', args),
    systemctl: (args) => runCommand('systemctl', ['--user', ...args]),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

/** The default port, as in `haversack serve`. */
const DEFAULT_PORT = 8790;

/** Takes the agent out of launchd. `true` when it was loaded. */
async function unload(deps: ServiceDeps): Promise<boolean> {
  const result = await deps.launchctl(['bootout', `gui/${String(deps.uid)}/${SERVICE_LABEL}`]);
  return result.code === 0;
}

/** Puts the agent into launchd. Right after an unload launchd may still be busy: try again. */
async function load(deps: ServiceDeps): Promise<void> {
  let last: LaunchctlResult | undefined;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    last = await deps.launchctl(['bootstrap', `gui/${String(deps.uid)}`, plistPath(deps.home)]);
    if (last.code === 0) {
      return;
    }
    await deps.sleep(500);
  }
  throw new CliError(
    `launchd would not load the service: ${(last?.stderr ?? '').trim() || `exit code ${String(last?.code)}`}.`,
  );
}

/** `haversack service install [--repo] [--port 8790] [--public-host <name>]` */
async function install(
  args: readonly string[],
  ctx: CliContext,
  deps: ServiceDeps,
): Promise<ExitCode> {
  const { values } = parseArgs({
    args: [...args],
    options: {
      repo: { type: 'string' },
      port: { type: 'string' },
      'public-host': { type: 'string', multiple: true },
    },
  });
  const port = values.port === undefined ? DEFAULT_PORT : Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new CliError('--port must be a whole number from 1 to 65535.');
  }
  const repo = await findRepository(ctx, values.repo);

  // Replace an earlier installation: stop it first, so its own lock does not count below.
  await unload(deps);
  const running = await readLiveLock(repo);
  if (running !== null) {
    throw new CliError(
      `A Haversack server is already running for this repository (pid ${String(running.pid)}). Stop it (Ctrl+C) and install again, so the service can take over.`,
    );
  }

  await mkdir(logDir(deps.home), { recursive: true });
  await atomicWriteFile(
    plistPath(deps.home),
    buildPlist({
      nodePath: deps.nodePath,
      scriptPath: deps.scriptPath,
      repo,
      port,
      publicHosts: values['public-host'] ?? [],
      home: deps.home,
    }),
  );
  await load(deps);

  ctx.out(`Service installed and started: it serves ${repo} on 127.0.0.1:${String(port)}.`);
  ctx.out(`It starts at login and restarts if it stops. Logs: ${logDir(deps.home)}`);
  ctx.out('For remote access the Mac must not sleep (System Settings > Energy).');
  return 0;
}

/** `haversack service uninstall` */
async function uninstall(ctx: CliContext, deps: ServiceDeps): Promise<ExitCode> {
  const wasLoaded = await unload(deps);
  const hadFile = await unlink(plistPath(deps.home)).then(
    () => true,
    (error: unknown) => {
      if (!isErrno(error, 'ENOENT')) {
        throw error;
      }
      return false;
    },
  );
  ctx.out(wasLoaded || hadFile ? 'Service stopped and removed.' : 'The service was not installed.');
  return 0;
}

/** `haversack service status [--repo]` */
async function status(
  args: readonly string[],
  ctx: CliContext,
  deps: ServiceDeps,
): Promise<ExitCode> {
  const { values } = parseArgs({ args: [...args], options: { repo: { type: 'string' } } });
  const installed = await readFile(plistPath(deps.home), 'utf8').then(
    () => true,
    () => false,
  );
  if (!installed) {
    ctx.out('Service: not installed. Install it with: haversack service install');
    return 1;
  }
  const printed = await deps.launchctl(['print', `gui/${String(deps.uid)}/${SERVICE_LABEL}`]);
  if (printed.code !== 0) {
    ctx.out('Service: installed but not loaded. Run "haversack service install" again.');
    return 1;
  }
  const state = parseLaunchctlPrint(printed.stdout);
  ctx.out(`Service: ${state.state}${state.pid === undefined ? '' : ` (pid ${String(state.pid)})`}`);
  const repo = await findRepository(ctx, values.repo).catch(() => null);
  const server = repo === null ? null : await findLocalServer(repo);
  if (server === null) {
    ctx.out('Server: not answering yet. See the logs: ' + logDir(deps.home));
    return state.state === 'running' ? 0 : 1;
  }
  const live = await askLocalServer<{ pid: number; port: number; sessions: number }>(
    server,
    '/local/status',
    {},
  );
  ctx.out(
    `Server: listening on 127.0.0.1:${String(live.port)}, ${String(live.sessions)} open session(s).`,
  );
  ctx.out(`Repository: ${repo}`);
  return 0;
}

/** Runs `systemctl --user`; a missing `systemctl` is reported as a clear error. */
async function systemctl(deps: ServiceDeps, args: readonly string[]): Promise<LaunchctlResult> {
  if (deps.systemctl === undefined) {
    throw new CliError('systemctl is not available on this system.');
  }
  return await deps.systemctl(args);
}

/** `haversack service install` on Linux: writes the user unit, enables it and starts it. */
async function installLinux(
  args: readonly string[],
  ctx: CliContext,
  deps: ServiceDeps,
): Promise<ExitCode> {
  const { values } = parseArgs({
    args: [...args],
    options: {
      repo: { type: 'string' },
      port: { type: 'string' },
      'public-host': { type: 'string', multiple: true },
    },
  });
  const port = values.port === undefined ? DEFAULT_PORT : Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new CliError('--port must be a whole number from 1 to 65535.');
  }
  const repo = await findRepository(ctx, values.repo);

  // Replace an earlier installation: stop it first, so its own lock does not count below.
  await systemctl(deps, ['disable', '--now', UNIT_NAME]);
  const running = await readLiveLock(repo);
  if (running !== null) {
    throw new CliError(
      `A Haversack server is already running for this repository (pid ${String(running.pid)}). Stop it (Ctrl+C) and install again, so the service can take over.`,
    );
  }

  await atomicWriteFile(
    unitPath(deps.home),
    buildUnit({
      nodePath: deps.nodePath,
      scriptPath: deps.scriptPath,
      repo,
      port,
      publicHosts: values['public-host'] ?? [],
      home: deps.home,
    }),
  );
  const reloaded = await systemctl(deps, ['daemon-reload']);
  const enabled =
    reloaded.code === 0 ? await systemctl(deps, ['enable', '--now', UNIT_NAME]) : reloaded;
  if (enabled.code !== 0) {
    throw new CliError(
      `systemd would not start the service: ${enabled.stderr.trim() || `exit code ${String(enabled.code)}`}.`,
    );
  }

  ctx.out(`Service installed and started: it serves ${repo} on 127.0.0.1:${String(port)}.`);
  ctx.out('It starts at login and restarts if it stops. Logs: journalctl --user -u haversack');
  ctx.out('To start it at boot, without logging in, run once: sudo loginctl enable-linger $USER');
  return 0;
}

/** `haversack service uninstall` on Linux. */
async function uninstallLinux(ctx: CliContext, deps: ServiceDeps): Promise<ExitCode> {
  const stopped = await systemctl(deps, ['disable', '--now', UNIT_NAME]);
  const hadFile = await unlink(unitPath(deps.home)).then(
    () => true,
    (error: unknown) => {
      if (!isErrno(error, 'ENOENT')) {
        throw error;
      }
      return false;
    },
  );
  await systemctl(deps, ['daemon-reload']);
  ctx.out(
    stopped.code === 0 || hadFile
      ? 'Service stopped and removed.'
      : 'The service was not installed.',
  );
  return 0;
}

/** `haversack service status [--repo]` on Linux. */
async function statusLinux(
  args: readonly string[],
  ctx: CliContext,
  deps: ServiceDeps,
): Promise<ExitCode> {
  const { values } = parseArgs({ args: [...args], options: { repo: { type: 'string' } } });
  const installed = await readFile(unitPath(deps.home), 'utf8').then(
    () => true,
    () => false,
  );
  if (!installed) {
    ctx.out('Service: not installed. Install it with: haversack service install');
    return 1;
  }
  const shown = await systemctl(deps, [
    'show',
    '-p',
    'ActiveState',
    '-p',
    'SubState',
    '-p',
    'MainPID',
    UNIT_NAME,
  ]);
  const state = parseSystemctlShow(shown.stdout);
  ctx.out(`Service: ${state.state}${state.pid === undefined ? '' : ` (pid ${String(state.pid)})`}`);
  const repo = await findRepository(ctx, values.repo).catch(() => null);
  const server = repo === null ? null : await findLocalServer(repo);
  if (server === null) {
    ctx.out('Server: not answering yet. See the logs: journalctl --user -u haversack');
    return state.state === 'running' ? 0 : 1;
  }
  const live = await askLocalServer<{ pid: number; port: number; sessions: number }>(
    server,
    '/local/status',
    {},
  );
  ctx.out(
    `Server: listening on 127.0.0.1:${String(live.port)}, ${String(live.sessions)} open session(s).`,
  );
  ctx.out(`Repository: ${repo}`);
  return 0;
}

/** `haversack service install|uninstall|status` */
export async function serviceCommand(
  args: readonly string[],
  ctx: CliContext,
  deps?: ServiceDeps,
): Promise<ExitCode> {
  const [sub, ...rest] = args;
  const usage =
    'Usage: haversack service install [--repo <folder>] [--port 8790] [--public-host <name>] | uninstall | status';
  if (sub !== 'install' && sub !== 'uninstall' && sub !== 'status') {
    throw new CliError(usage);
  }
  const system = deps ?? (await systemServiceDeps());
  if (system.platform === 'linux') {
    if (sub === 'install') {
      return await installLinux(rest, ctx, system);
    }
    return sub === 'uninstall'
      ? await uninstallLinux(ctx, system)
      : await statusLinux(rest, ctx, system);
  }
  if (system.platform !== 'darwin') {
    throw new CliError(
      'The background service exists on macOS (launchd) and Linux (systemd) only.',
    );
  }
  if (sub === 'install') {
    return await install(rest, ctx, system);
  }
  return sub === 'uninstall' ? await uninstall(ctx, system) : await status(rest, ctx, system);
}
