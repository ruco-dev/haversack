#!/usr/bin/env node
/**
 * Haversack command-line entry point (Phase 1, Step 7).
 *
 * Commands: init, reindex, search, status, inbox, remote, sync.
 * Everything a command needs from its surroundings goes through {@link CliContext}, so
 * `run()` can be tested without a terminal and never calls `process.exit`.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { HAVERSACK_VERSION } from '../../version.js';
import { auditCommand, CliError, clientCommand, inboxCommand, mcpCommand, initCommand, reindexCommand, remoteCommand, searchCommand, serveCommand, statusCommand, syncCommand, } from './commands.js';
import { conversationsCommand } from './conversations.js';
import { serviceCommand } from './service.js';
/** Commands, as `[usage, description]`, shown by `help`. */
const COMMANDS = [
    ['init [folder]', 'Create a Haversack repository (or add the missing folders to one)'],
    ['search <words…>', 'Full-text search (--type, --tag, --privacy, --limit, --skills, --json)'],
    ['inbox add [text…]', 'Drop text or files (--file <path>) into the inbox; reads stdin if piped'],
    ['inbox list', 'Show what is waiting in the inbox'],
    ['sync', 'Save local edits, then exchange changes with the Git remote'],
    ['remote set <url>', 'Set the private Git remote used by sync'],
    [
        'audit [--client <name>] [--last 50]',
        'Show what clients did (tool calls, refused requests, revocations)',
    ],
    [
        'service install|uninstall|status',
        'Keep the server running in the background on macOS (launchd)',
    ],
    ['client add|list|revoke', 'Manage the devices and apps allowed to connect over the network'],
    [
        'serve [--port 8790] [--public-host <name>]',
        'Serve this repository over HTTP to clients with a token',
    ],
    [
        'conversations status|backup|export|delete',
        'Look after saved conversations (kept outside the repository)',
    ],
    ['mcp', 'Serve this repository to an AI agent over MCP (standard input/output)'],
    ['reindex [--rebuild]', 'Bring the search index up to date with the Markdown files'],
    ['status', 'Repository, remote, index and inbox at a glance'],
];
/** Builds the help text. Exported for testing. */
export function helpText() {
    const width = Math.max(...COMMANDS.map(([usage]) => usage.length));
    const lines = COMMANDS.map(([usage, description]) => `  ${usage.padEnd(width)}  ${description}`);
    return [
        `haversack ${HAVERSACK_VERSION}`,
        '',
        'Usage: haversack <command> [options]',
        '',
        ...lines,
        '',
        'Every command accepts --repo <folder> (or set HAVERSACK_REPO) and, where it prints data, --json.',
        'Exit codes: 0 done, 1 failed, 2 needs your attention (conflict, secret, unreadable file).',
    ].join('\n');
}
/** Reads all of standard input, or `null` when the program is run from a terminal. */
async function readProcessStdin() {
    if (process.stdin.isTTY) {
        return null;
    }
    const chunks = [];
    for await (const chunk of process.stdin) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    return Buffer.concat(chunks).toString('utf8');
}
/**
 * Runs the CLI and returns the process exit code.
 *
 * @param args The arguments after `haversack`.
 * @param context Overrides for the surroundings; the defaults are the real process.
 */
export async function run(args, context = {}) {
    const ctx = {
        cwd: process.cwd(),
        out: (line) => {
            console.log(line);
        },
        err: (line) => {
            console.error(line);
        },
        readStdin: readProcessStdin,
        now: () => new Date(),
        ...context,
    };
    const [command, ...rest] = args;
    try {
        switch (command) {
            case '--version':
            case '-v':
                ctx.out(HAVERSACK_VERSION);
                return 0;
            case undefined:
            case 'help':
            case '--help':
            case '-h':
                ctx.out(helpText());
                return 0;
            case 'init':
                return await initCommand(rest, ctx);
            case 'reindex':
                return await reindexCommand(rest, ctx);
            case 'search':
                return await searchCommand(rest, ctx);
            case 'status':
                return await statusCommand(rest, ctx);
            case 'inbox':
                return await inboxCommand(rest, ctx);
            case 'remote':
                return await remoteCommand(rest, ctx);
            case 'service':
                return await serviceCommand(rest, ctx);
            case 'audit':
                return await auditCommand(rest, ctx);
            case 'client':
                return await clientCommand(rest, ctx);
            case 'conversations':
                return await conversationsCommand(rest, ctx);
            case 'serve':
                return await serveCommand(rest, ctx);
            case 'mcp':
                return await mcpCommand(rest, ctx);
            case 'sync':
                return await syncCommand(rest, ctx);
            default:
                ctx.err(`Unknown command: ${command}\n\n${helpText()}`);
                return 1;
        }
    }
    catch (error) {
        if (error instanceof CliError) {
            ctx.err(error.message);
            return error.exitCode;
        }
        // Bad options from parseArgs, and Git or file-system failures, are shown plainly.
        ctx.err(error instanceof Error ? error.message : String(error));
        return 1;
    }
}
/**
 * True when this file is the program being run (also via the `haversack` bin symlink),
 * false when it is imported by tests.
 */
function isMainModule() {
    const entry = process.argv[1];
    return entry !== undefined && realpathSync(entry) === fileURLToPath(import.meta.url);
}
if (isMainModule()) {
    process.exitCode = await run(process.argv.slice(2));
}
//# sourceMappingURL=index.js.map