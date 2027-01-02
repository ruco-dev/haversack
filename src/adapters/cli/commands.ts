/**
 * The commands of the `haversack` program. Each one takes the parsed arguments and a
 * {@link CliContext} (where to print, what the current folder is), so tests can run them
 * without a terminal.
 */
import { access, link, mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { AuditLog, readAudit } from '../../core/audit/index.js';
import { runBridge } from '../mcp/bridge.js';
import {
  conversationActions,
  SqliteConversationStore,
  type ConversationStore,
} from '../../core/conversations/index.js';
import { startHttpServer } from '../mcp/http.js';
import { acquireLock, readLiveLock, ServerLockError } from '../../core/lock.js';
import { createHaversackServer } from '../mcp/server.js';
import {
  SearchIndex,
  type IndexStats,
  type ReindexResult,
} from '../../core/indexing/search-index.js';
import { ClientRegistry, RegistryError } from '../../core/security/clients.js';
import { ensureLocalClient, readLocalToken } from '../../core/security/local-client.js';
import { scanForSecrets } from '../../core/security/secrets.js';
import { loadSettings } from '../../core/settings.js';
import { InFlight, isErrno } from '../../core/storage/fs.js';
import { GitRepository, type GitSyncResult } from '../../core/storage/git.js';
import { DOCUMENT_TYPES, type DocumentType } from '../../core/storage/ids.js';
import { DocumentStore } from '../../core/storage/store.js';
import { PRIVACY_CLASSES, type PrivacyClass } from '../../core/storage/schema.js';
import { RepositoryWatcher, type SyncResult } from '../../core/storage/watcher.js';

/** What a command may use from its surroundings. */
export interface CliContext {
  /** The folder the program was started in. */
  readonly cwd: string;
  /** Prints a line to the normal output. */
  readonly out: (line: string) => void;
  /** Prints a line to the error output. */
  readonly err: (line: string) => void;
  /** Piped input, or `null` when the program is run from a terminal. */
  readonly readStdin: () => Promise<string | null>;
  /** The current time. */
  readonly now: () => Date;
}

/** Exit codes: 0 fine, 1 something failed, 2 needs a person's attention (conflict, secret). */
export type ExitCode = 0 | 1 | 2;

/** An error to show the user plainly, without a stack trace. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode: ExitCode = 1,
  ) {
    super(message);
    this.name = 'CliError';
  }
}

/** Folders a new repository starts with. Each holds a `.gitkeep` so Git keeps it. */
const REPOSITORY_FOLDERS = [
  'knowledge',
  'instructions/general',
  'instructions/domains',
  'instructions/projects',
  'skills',
  'personas',
  'inbox',
  'attachments',
  'config',
  'audit',
] as const;

/** Text files that go straight into the inbox; anything else becomes an attachment. */
const TEXT_EXTENSIONS: ReadonlySet<string> = new Set(['.md', '.markdown', '.txt']);

/** Options every command accepts. */
export const COMMON_OPTIONS = {
  repo: { type: 'string' },
  json: { type: 'boolean', default: false },
} as const;

/** Prints a value as JSON. */
export function printJson(ctx: CliContext, value: unknown): void {
  ctx.out(JSON.stringify(value, null, 2));
}

/** True when a path exists. */
async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Finds the repository: the `--repo` folder or `$HAVERSACK_REPO`, else the nearest folder above
 * the current one that has `.git` and a `knowledge/` folder.
 */
export async function findRepository(
  ctx: CliContext,
  explicit: string | undefined,
): Promise<string> {
  const given = explicit ?? process.env['HAVERSACK_REPO'] ?? process.env['SKWYRE_REPO'];
  if (given !== undefined && given !== '') {
    const root = resolve(ctx.cwd, given);
    if (!(await exists(join(root, 'knowledge')))) {
      throw new CliError(
        `${root} is not a Haversack repository (no knowledge/ folder). Run "haversack init".`,
      );
    }
    return root;
  }
  let dir = resolve(ctx.cwd);
  for (;;) {
    if ((await exists(join(dir, '.git'))) && (await exists(join(dir, 'knowledge')))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw new CliError(
        'No Haversack repository here. Run "haversack init <folder>", or use --repo <folder>.',
      );
    }
    dir = parent;
  }
}

/** Opens the index of a repository and brings it up to date, then runs `task`. */
async function withIndex<T>(
  root: string,
  task: (index: SearchIndex) => Promise<T> | T,
): Promise<T> {
  const index = new SearchIndex(root);
  try {
    await index.reindex();
    return await task(index);
  } finally {
    index.close();
  }
}

/** `haversack init [path]` */
export async function initCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode> {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: { json: { type: 'boolean', default: false } },
    allowPositionals: true,
  });
  if (positionals.length > 1) {
    throw new CliError('Usage: haversack init [folder]');
  }
  const root = resolve(ctx.cwd, positionals[0] ?? '.');
  await mkdir(root, { recursive: true });
  for (const folder of REPOSITORY_FOLDERS) {
    await mkdir(join(root, folder), { recursive: true });
    const keep = join(root, folder, '.gitkeep');
    if (!(await exists(keep)) && (await readdir(join(root, folder))).length === 1) {
      await writeFile(keep, '');
    } else if (!(await exists(keep)) && (await readdir(join(root, folder))).length === 0) {
      await writeFile(keep, '');
    }
  }
  const git = new GitRepository(root);
  const created = await git.init();
  if (!created) {
    await git.commitPending({ actor: 'haversack', message: 'Add Haversack folders' });
  }
  if (values.json) {
    printJson(ctx, { root, created });
  } else {
    ctx.out(
      created
        ? `Created a Haversack repository in ${root}`
        : `Updated the Haversack repository in ${root}`,
    );
    ctx.out('Next: add a private remote with "haversack remote set <url>", then "haversack sync".');
  }
  return 0;
}

/** What `haversack reindex` reports. */
type ReindexReport = ReindexResult & { stats: IndexStats };

/** A running server for this repository, and the token that proves we are local. */
export interface LocalServer {
  readonly port: number;
  readonly token: string;
}

/**
 * The server that holds this repository, if one is running and answers.
 *
 * While one runs it is the only writer, so commands that would change the repository ask it to
 * do the work. `null` means: no server, so do it here as before.
 */
export async function findLocalServer(root: string): Promise<LocalServer | null> {
  const lock = await readLiveLock(root);
  const token = await readLocalToken(root);
  if (lock === null || token === null) {
    return null;
  }
  try {
    const health = await fetch(`http://127.0.0.1:${String(lock.port)}/healthz`, {
      signal: AbortSignal.timeout(2000),
    });
    return health.ok ? { port: lock.port, token } : null;
  } catch {
    return null; // The lock names a live process that is not our server (a reused pid).
  }
}

/** Asks the running server to do `path` and returns its answer. */
export async function askLocalServer<T>(
  server: LocalServer,
  path: string,
  body: unknown,
): Promise<T> {
  const answer = await fetch(`http://127.0.0.1:${String(server.port)}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${server.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!answer.ok) {
    const detail = (await answer.json().catch(() => ({}))) as { message?: string };
    throw new CliError(
      `The Haversack server refused or failed the request (${String(answer.status)})${
        detail.message === undefined ? '' : `: ${detail.message}`
      }.`,
    );
  }
  return (await answer.json()) as T;
}

/** Brings the index up to date (or rebuilds it) using an index this process owns. */
async function reindexHere(root: string, rebuild: boolean): Promise<ReindexReport> {
  const index = new SearchIndex(root);
  try {
    const result = await index.reindex({ rebuild });
    return { ...result, stats: index.stats() };
  } finally {
    index.close();
  }
}

/** `haversack reindex [--rebuild]` */
export async function reindexCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode> {
  const { values } = parseArgs({
    args: [...args],
    options: { ...COMMON_OPTIONS, rebuild: { type: 'boolean', default: false } },
  });
  const root = await findRepository(ctx, values.repo);
  const server = await findLocalServer(root);
  const report =
    server === null
      ? await reindexHere(root, values.rebuild)
      : await askLocalServer<ReindexReport>(server, '/local/reindex', { rebuild: values.rebuild });
  if (values.json) {
    printJson(ctx, report);
  } else {
    ctx.out(
      `Indexed ${String(report.indexed)}, unchanged ${String(report.unchanged)}, removed ${String(report.removed)}.`,
    );
    ctx.out(
      `The index holds ${String(report.stats.documents)} documents and ${String(report.stats.skills)} Skills.`,
    );
    for (const bad of report.invalid) {
      ctx.out(`Cannot read ${bad.path}: ${bad.message}`);
    }
    for (const id of report.duplicateIds) {
      ctx.out(`Duplicate ID ${id}: used by more than one file.`);
    }
  }
  return report.invalid.length > 0 || report.duplicateIds.length > 0 ? 2 : 0;
}

/** Checks values against a list of allowed words and returns them typed. */
function pick<T extends string>(
  values: readonly string[],
  allowed: readonly T[],
  what: string,
): T[] {
  return values.map((value) => {
    const found = allowed.find((candidate) => candidate === value);
    if (found === undefined) {
      throw new CliError(`Unknown ${what} "${value}". Use one of: ${allowed.join(', ')}.`);
    }
    return found;
  });
}

/** `haversack search <query…>` */
export async function searchCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode> {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: {
      ...COMMON_OPTIONS,
      type: { type: 'string', multiple: true },
      tag: { type: 'string', multiple: true },
      privacy: { type: 'string' },
      limit: { type: 'string' },
      archived: { type: 'boolean', default: false },
      skills: { type: 'boolean', default: false },
    },
    allowPositionals: true,
  });
  const query = positionals.join(' ').trim();
  if (query === '') {
    throw new CliError(
      'Usage: haversack search <words…> [--type note] [--tag travel] [--privacy public,personal]',
    );
  }
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined && !Number.isInteger(limit)) {
    throw new CliError('--limit must be a whole number.');
  }
  const types: DocumentType[] = pick(values.type ?? [], DOCUMENT_TYPES, 'type');
  const allowedPrivacy: PrivacyClass[] | undefined =
    values.privacy === undefined
      ? undefined
      : pick(
          values.privacy.split(',').map((s) => s.trim()),
          PRIVACY_CLASSES,
          'privacy class',
        );

  const root = await findRepository(ctx, values.repo);
  return withIndex(root, (index) => {
    if (values.skills) {
      const hits = index.searchSkills(query, {
        ...(limit === undefined ? {} : { limit }),
        includeDrafts: true,
      });
      if (values.json) {
        printJson(ctx, hits);
      } else if (hits.length === 0) {
        ctx.out('No Skills found.');
      }
      for (const hit of values.json ? [] : hits) {
        ctx.out(`${hit.name}  [${hit.status}, ${hit.trust}]`);
        ctx.out(`    ${hit.description}`);
      }
      return 0;
    }
    const hits = index.search(query, {
      types,
      tags: values.tag ?? [],
      includeArchived: values.archived,
      ...(allowedPrivacy === undefined ? {} : { allowedPrivacy }),
      ...(limit === undefined ? {} : { limit }),
    });
    if (values.json) {
      printJson(ctx, hits);
    } else if (hits.length === 0) {
      ctx.out('Nothing found.');
    } else {
      for (const hit of hits) {
        ctx.out(`${hit.title}  [${hit.type}, ${hit.privacy}]  ${hit.path}`);
        ctx.out(`    ${hit.snippet.replace(/\s+/g, ' ').trim()}`);
      }
    }
    return 0;
  });
}

/** What is waiting in the inbox: its files, without the hidden ones. */
async function inboxItems(root: string): Promise<{ name: string; size: number; first: string }[]> {
  let names: string[];
  try {
    names = (await readdir(join(root, 'inbox'))).filter((name) => !name.startsWith('.')).sort();
  } catch {
    return [];
  }
  const items: { name: string; size: number; first: string }[] = [];
  for (const name of names) {
    const path = join(root, 'inbox', name);
    const info = await stat(path);
    if (!info.isFile()) {
      continue;
    }
    let first = '';
    if (TEXT_EXTENSIONS.has(extname(name).toLowerCase())) {
      const text = await readFile(path, 'utf8');
      first = (text.split(/\r?\n/).find((line) => line.trim() !== '') ?? '').replace(/^#+\s*/, '');
    }
    items.push({ name, size: info.size, first: first.slice(0, 80) });
  }
  return items;
}

/** `haversack status` */
export async function statusCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode> {
  const { values } = parseArgs({ args: [...args], options: COMMON_OPTIONS });
  const root = await findRepository(ctx, values.repo);
  const git = new GitRepository(root);
  const pending = await git.pendingChanges();
  const remote = await git.remoteUrl();
  const inbox = await inboxItems(root);
  const { problems } = await loadSettings(root);
  return withIndex(root, (index) => {
    const stats = index.stats();
    const invalid = stats.invalidFiles;
    if (values.json) {
      printJson(ctx, {
        root,
        remote,
        pendingChanges: pending.length,
        inbox: inbox.length,
        settingsProblems: problems,
        ...stats,
      });
    } else {
      ctx.out(`Repository   ${root}`);
      ctx.out(`Remote       ${remote ?? 'none (add one with "haversack remote set <url>")'}`);
      ctx.out(`Index        ${String(stats.documents)} documents, ${String(stats.skills)} Skills`);
      ctx.out(`Uncommitted  ${String(pending.length)} file${pending.length === 1 ? '' : 's'}`);
      ctx.out(`Inbox        ${String(inbox.length)} item${inbox.length === 1 ? '' : 's'} waiting`);
      if (invalid > 0) {
        ctx.out(
          `Unreadable   ${String(invalid)} file${invalid === 1 ? '' : 's'} (run "haversack reindex" for details)`,
        );
      }
      for (const problem of problems) {
        ctx.out(`Settings     ${problem}`);
      }
    }
    return invalid > 0 ? 2 : 0;
  });
}

/** A short file-name-safe version of a text. */
export function slugify(text: string): string {
  const slug = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return slug === '' ? 'note' : slug;
}

/** `20261203-051900`, in UTC. */
function stamp(date: Date): string {
  return date
    .toISOString()
    .replace(/\.\d{3}Z$/, '')
    .replace(/[-:]/g, '')
    .replace('T', '-');
}

/** Writes a file without overwriting: a taken name gets `-2`, `-3`… before the extension. */
async function writeNew(
  root: string,
  folder: string,
  name: string,
  data: string | Buffer,
): Promise<string> {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 1; ; n += 1) {
    const candidate = n === 1 ? name : `${stem}-${String(n)}${ext}`;
    const target = join(root, folder, candidate);
    const temp = `${target}.${String(process.pid)}.tmp`;
    await mkdir(dirname(target), { recursive: true });
    await writeFile(temp, data);
    try {
      await link(temp, target); // fails if the name is taken, instead of replacing it
      return `${folder}/${candidate}`;
    } catch (error) {
      if (!isErrno(error, 'EEXIST')) {
        throw error;
      }
    } finally {
      await unlink(temp).catch(() => undefined);
    }
  }
}

/** `haversack inbox add|list` */
export async function inboxCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode> {
  const [sub, ...rest] = args;
  if (sub === 'list') {
    const { values } = parseArgs({ args: rest, options: COMMON_OPTIONS });
    const root = await findRepository(ctx, values.repo);
    const items = await inboxItems(root);
    if (values.json) {
      printJson(ctx, items);
    } else if (items.length === 0) {
      ctx.out('The inbox is empty.');
    } else {
      for (const item of items) {
        ctx.out(
          `${item.name}  (${String(item.size)} bytes)${item.first === '' ? '' : `  ${item.first}`}`,
        );
      }
    }
    return 0;
  }
  if (sub !== 'add') {
    throw new CliError(
      'Usage: haversack inbox add [text…] [--file <path>] [--title <t>]  |  haversack inbox list',
    );
  }

  const { values, positionals } = parseArgs({
    args: rest,
    options: {
      ...COMMON_OPTIONS,
      file: { type: 'string', multiple: true },
      title: { type: 'string' },
      'allow-secrets': { type: 'boolean', default: false },
    },
    allowPositionals: true,
  });
  const root = await findRepository(ctx, values.repo);
  const when = stamp(ctx.now());
  const files = values.file ?? [];

  let text = positionals.join(' ').trim();
  if (text === '' && files.length === 0) {
    text = ((await ctx.readStdin()) ?? '').trim();
  }
  if (text === '' && files.length === 0) {
    throw new CliError('Nothing to add. Give some text, pipe text in, or use --file <path>.');
  }

  // Everything to write is prepared first, so a secret stops the whole add before any file exists.
  const planned: { folder: string; name: string; data: string | Buffer }[] = [];
  const noteLines: string[] = [];
  if (text !== '') {
    const body = values.title === undefined ? text : `# ${values.title}\n\n${text}`;
    planned.push({
      folder: 'inbox',
      name: `${when}-${slugify(values.title ?? text)}.md`,
      data: `${body}\n`,
    });
  }
  for (const file of files) {
    const path = resolve(ctx.cwd, file);
    const name = basename(path);
    let data: Buffer;
    try {
      data = await readFile(path);
    } catch {
      throw new CliError(`Cannot read ${file}.`);
    }
    if (TEXT_EXTENSIONS.has(extname(name).toLowerCase())) {
      planned.push({
        folder: 'inbox',
        name: `${when}-${slugify(name.replace(/\.[^.]*$/, ''))}${extname(name)}`,
        data,
      });
    } else {
      planned.push({ folder: 'attachments', name: `${when}-${name}`, data });
      noteLines.push(name);
    }
  }
  if (!values['allow-secrets']) {
    for (const item of planned) {
      if (typeof item.data !== 'string' && !TEXT_EXTENSIONS.has(extname(item.name).toLowerCase())) {
        continue;
      }
      const findings = scanForSecrets(item.data.toString('utf8'));
      if (findings.length > 0) {
        const where = findings.map((f) => `${f.rule} on line ${String(f.line)}`).join(', ');
        throw new CliError(
          `That looks like it contains a secret (${where}). Nothing was added. Use --allow-secrets to add it anyway.`,
          2,
        );
      }
    }
  }

  const written: string[] = [];
  for (const item of planned) {
    written.push(await writeNew(root, item.folder, item.name, item.data));
  }
  // A note beside each attachment, so the inbox shows that it is there.
  for (const original of noteLines) {
    const attached = written.find((path) => path.endsWith(`-${original}`));
    if (attached !== undefined) {
      written.push(
        await writeNew(
          root,
          'inbox',
          `${when}-${slugify(original)}.md`,
          `Attachment: ${attached}\n`,
        ),
      );
    }
  }

  const git = new GitRepository(root);
  await git.commit({
    paths: written,
    message: `Add to inbox: ${written.join(', ')}`,
    actor: 'user',
  });
  if (values.json) {
    printJson(ctx, { added: written });
  } else {
    for (const path of written) {
      ctx.out(`Added ${path}`);
    }
  }
  return 0;
}

/** `haversack remote set <url>` */
export async function remoteCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode> {
  const [sub, url, ...extra] = args.filter((arg) => !arg.startsWith('--repo'));
  if (sub !== 'set' || url === undefined || extra.length > 0) {
    throw new CliError('Usage: haversack remote set <url>');
  }
  const { values } = parseArgs({
    args: [...args],
    options: COMMON_OPTIONS,
    allowPositionals: true,
  });
  const root = await findRepository(ctx, values.repo);
  await new GitRepository(root).setRemote(url);
  ctx.out(`The remote is now ${url}`);
  return 0;
}

/** What one `haversack sync` did. */
export interface SyncOutcome {
  readonly local: SyncResult;
  readonly remote: GitSyncResult;
  readonly reindexed: ReindexResult;
}

/**
 * The three steps of a sync, on objects the caller owns (the server passes its own).
 *
 * 1. Commit edits made by hand (secrets are held back), so they travel too.
 * 2. Bring in and send.
 * 3. Whatever arrived must be searchable.
 */
export async function syncRepository(parts: {
  readonly git: GitRepository;
  readonly watcher: RepositoryWatcher;
  readonly index: SearchIndex;
}): Promise<SyncOutcome> {
  const local = await parts.watcher.syncNow();
  const remote = await parts.git.sync();
  const reindexed = await parts.index.reindex();
  return { local, remote, reindexed };
}

/** Runs a sync with a Git handle and index of this process. */
async function syncHere(root: string): Promise<SyncOutcome> {
  const git = new GitRepository(root);
  const index = new SearchIndex(root);
  try {
    return await syncRepository({
      git,
      index,
      watcher: new RepositoryWatcher({ root, git, index }),
    });
  } finally {
    index.close();
  }
}

/** `haversack sync` */
export async function syncCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode> {
  const { values } = parseArgs({ args: [...args], options: COMMON_OPTIONS });
  const root = await findRepository(ctx, values.repo);
  // While a server runs it is the only writer: it does the work and we report it.
  const server = await findLocalServer(root);
  const outcome =
    server === null
      ? await syncHere(root)
      : await askLocalServer<SyncOutcome>(server, '/local/sync', {});
  const { local, remote: result } = outcome;

  if (values.json) {
    printJson(ctx, outcome);
  } else {
    if (local.committed.length > 0) {
      ctx.out(
        `Saved ${String(local.committed.length)} local edit${local.committed.length === 1 ? '' : 's'}.`,
      );
    }
    for (const held of local.quarantined) {
      ctx.out(
        `Held back ${held.path}: it looks like it contains a secret (${held.findings.map((f) => f.rule).join(', ')}).`,
      );
    }
    switch (result.status) {
      case 'no_remote':
        ctx.out('No remote yet. Add one with "haversack remote set <url>".');
        break;
      case 'up_to_date':
        ctx.out('Already in step with the remote.');
        break;
      case 'pushed':
        ctx.out(`Sent ${String(result.pushed)} commit${result.pushed === 1 ? '' : 's'}.`);
        break;
      case 'pulled':
        ctx.out(
          `Received ${String(result.pulled)} commit${result.pulled === 1 ? '' : 's'}: ${result.changed.join(', ')}`,
        );
        break;
      case 'merged':
        ctx.out(
          `Received ${String(result.pulled)} and sent ${String(result.pushed)} commit(s): ${result.changed.join(', ')}`,
        );
        break;
      case 'conflict':
        ctx.out(
          'Both sides changed the same lines. Nothing was changed or sent. Files to look at:',
        );
        for (const file of result.files) {
          ctx.out(`  ${file}`);
        }
        break;
    }
  }
  if (result.status === 'conflict' || local.quarantined.length > 0) {
    return 2;
  }
  return result.status === 'no_remote' ? 1 : 0;
}

/** What a long-running command needs to serve a repository. */
interface OpenRepository {
  readonly root: string;
  readonly store: DocumentStore;
  readonly index: SearchIndex;
  readonly git: GitRepository;
  readonly watcher: RepositoryWatcher;
  readonly audit: AuditLog;
  /** Conversations: their own database, outside the repository. */
  readonly conversations: ConversationStore;
  /** Stops the watcher, closes the index and the conversations database. */
  close(): Promise<void>;
}

/**
 * Opens a repository for serving: brings the index up to date and starts watching for edits
 * the user makes by hand, which are committed as `user` and indexed.
 */
async function openRepository(root: string, ctx: CliContext): Promise<OpenRepository> {
  const git = new GitRepository(root);
  const inFlight = new InFlight();
  const store = new DocumentStore(root, { journal: git, inFlight });
  const index = new SearchIndex(root);
  await index.reindex();
  // Conversations live in their own database, not in the repository (never committed or synced).
  const conversations = new SqliteConversationStore({
    dataDir: SqliteConversationStore.defaultDataDir(),
    now: ctx.now,
  });
  const watcher = new RepositoryWatcher({
    root,
    git,
    index,
    inFlight,
    onError: (error) => {
      ctx.err(`watcher: ${error instanceof Error ? error.message : String(error)}`);
    },
  });
  await watcher.start();
  return {
    root,
    store,
    index,
    git,
    watcher,
    audit: new AuditLog(root, { now: ctx.now }),
    conversations,
    async close() {
      await watcher.stop();
      index.close();
      conversations.close();
    },
  };
}

/**
 * `haversack mcp`: serves the repository to an AI agent over standard input and output.
 *
 * Standard output belongs to the protocol, so nothing else may be printed there: messages go
 * to the error output. Runs until the agent closes the connection.
 */
export async function mcpCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode> {
  const { values } = parseArgs({ args: [...args], options: { repo: { type: 'string' } } });
  const root = await findRepository(ctx, values.repo);
  // A running `haversack serve` is the only writer: pass the messages on to it.
  const running = await findLocalServer(root);
  if (running !== null) {
    ctx.err(`Haversack MCP bridge to the server on port ${String(running.port)}`);
    const stdio = new StdioServerTransport();
    // The SDK does not notice when its input closes (Claude Desktop quitting): end the bridge.
    process.stdin.once('end', () => {
      void stdio.close();
    });
    await runBridge(stdio, running, (error) => {
      ctx.err(`bridge: ${error.message}`);
    });
    return 0;
  }
  const repository = await openRepository(root, ctx);
  const { personas } = await loadSettings(repository.root);
  const server = createHaversackServer({ ...repository, personas });
  const closed = new Promise<void>((resolveClosed) => {
    server.server.onclose = resolveClosed;
  });
  await server.connect(new StdioServerTransport());
  ctx.err(`Haversack MCP server ready for ${repository.root}`);
  try {
    await closed;
  } finally {
    await repository.close();
  }
  return 0;
}

/** The port `haversack serve` uses unless told otherwise. */
const DEFAULT_PORT = 8790;

/**
 * `haversack serve [--port 8790] [--public-host <name>]`: serves the repository over HTTP to the
 * clients created with `haversack client add`. It listens on 127.0.0.1 only; use Tailscale to
 * reach it from other devices. Runs until stopped (Ctrl+C).
 */
export async function serveCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode> {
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
  const registry = new ClientRegistry({ now: ctx.now });
  const root = await findRepository(ctx, values.repo);
  // Fail early, before indexing anything, when another server already has this repository.
  const holder = await readLiveLock(root);
  if (holder !== null) {
    throw new CliError(new ServerLockError(holder).message);
  }
  // The local client lets this Mac's own programs (the bridge, sync) reach the server.
  await ensureLocalClient(registry, root);
  const active = (await registry.list()).filter(
    (client) => client.revoked === undefined && !client.name.startsWith('local-'),
  );

  const repository = await openRepository(root, ctx);
  let server;
  let lock;
  try {
    server = await startHttpServer({
      ...repository,
      registry,
      port,
      publicHosts: values['public-host'] ?? [],
      accessLog: (line) => {
        ctx.out(`${ctx.now().toISOString()} ${line}`);
      },
      local: {
        sync: () => syncRepository(repository),
        reindex: async (rebuild) => ({
          ...(await repository.index.reindex({ rebuild })),
          stats: repository.index.stats(),
        }),
        conversations: conversationActions(repository.conversations),
      },
      onError: (error) => {
        ctx.err(`server: ${error instanceof Error ? error.message : String(error)}`);
      },
    });
    // The authoritative claim, now that the real port is known.
    lock = await acquireLock(root, server.port, ctx.now);
  } catch (error) {
    await server?.close();
    await repository.close();
    if (error instanceof ServerLockError) {
      throw new CliError(error.message);
    }
    throw new CliError(
      error instanceof Error && 'code' in error && error.code === 'EADDRINUSE'
        ? `Port ${String(port)} is already in use. Choose another with --port.`
        : `Could not start the server: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  ctx.out(`Haversack serving ${repository.root} at http://127.0.0.1:${String(server.port)}/mcp`);
  if (active.length === 0) {
    ctx.out('No clients yet: nobody can connect. Create one with: haversack client add <name>');
  }
  try {
    await new Promise<void>((resolve) => {
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    });
  } finally {
    await lock.release();
    await server.close();
    await repository.close();
  }
  return 0;
}

/**
 * `haversack client add <name> [--read-only] | list | revoke <name>`
 *
 * Clients are the devices and apps allowed to use a Haversack server over the network. They are
 * kept in the user's configuration folder, not in the data repository. The token is printed
 * once, when the client is created.
 */
export async function clientCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode> {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: {
      'read-only': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      repo: { type: 'string' },
    },
    allowPositionals: true,
  });
  const [sub, name, ...extra] = positionals;
  const registry = new ClientRegistry({ now: ctx.now });
  const usage = 'Usage: haversack client add <name> [--read-only] | list | revoke <name>';

  try {
    if (sub === 'add' && name !== undefined && extra.length === 0) {
      const { client, token } = await registry.add(name, { readOnly: values['read-only'] });
      if (values.json) {
        printJson(ctx, { ...client, token });
      } else {
        ctx.out(
          `Client ${client.name} created (${client.scopes.includes('write') ? 'read and write' : 'read-only'}).`,
        );
        ctx.out(
          'This token is shown only once. Store it now (a password manager is a good place):',
        );
        ctx.out(token);
      }
      return 0;
    }
    if (sub === 'list' && name === undefined) {
      const clients = await registry.list();
      if (values.json) {
        printJson(ctx, clients);
      } else if (clients.length === 0) {
        ctx.out('No clients yet. Create one with: haversack client add <name>');
      } else {
        for (const c of clients) {
          const state = c.revoked === undefined ? 'active' : `revoked ${c.revoked}`;
          const used = c.lastUsed === undefined ? 'never used' : `last used ${c.lastUsed}`;
          ctx.out(`${c.name}  ${c.scopes.join('+')}  ${state}  ${used}`);
        }
      }
      return 0;
    }
    if (sub === 'revoke' && name !== undefined && extra.length === 0) {
      const revoked = await registry.revoke(name);
      if (revoked === null) {
        throw new CliError(`There is no active client named ${name}.`);
      }
      ctx.out(`Client ${name} revoked. Its token no longer works.`);
      // Leave a trace in this repository's audit log, when there is a repository to put it in.
      const root = await findRepository(ctx, values.repo).catch(() => null);
      if (root !== null) {
        await new AuditLog(root, { now: ctx.now }).record({
          event: 'client_revoked',
          client: name,
          outcome: 'revoked',
        });
      }
      return 0;
    }
  } catch (error) {
    if (error instanceof RegistryError) {
      throw new CliError(error.message);
    }
    throw error;
  }
  throw new CliError(usage);
}

/** `haversack audit [--client <name>] [--last 50]`: what the clients did, newest last. */
export async function auditCommand(args: readonly string[], ctx: CliContext): Promise<ExitCode> {
  const { values } = parseArgs({
    args: [...args],
    options: { ...COMMON_OPTIONS, client: { type: 'string' }, last: { type: 'string' } },
  });
  const last = values.last === undefined ? 50 : Number(values.last);
  if (!Number.isInteger(last) || last < 1) {
    throw new CliError('--last must be a whole number of 1 or more.');
  }
  const root = await findRepository(ctx, values.repo);
  const entries = await readAudit(root, {
    last,
    ...(values.client === undefined ? {} : { client: values.client }),
  });
  if (values.json) {
    printJson(ctx, entries);
  } else if (entries.length === 0) {
    ctx.out('Nothing in the audit log yet.');
  } else {
    for (const entry of entries) {
      const what = entry.event === 'tool' ? (entry.tool ?? '-') : entry.event;
      const parts = [entry.time, entry.client, what, entry.path, entry.outcome];
      ctx.out(
        `${parts.filter((part) => part !== undefined).join('  ')}${entry.ms === undefined ? '' : `  ${String(entry.ms)} ms`}`,
      );
    }
  }
  return 0;
}
