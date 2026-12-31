/**
 * `haversack conversations status | backup <file> | export | delete <id>`
 *
 * The user's own commands on saved conversations. They are not tools: no assistant can run them.
 * While a server runs it is the only writer, so the commands ask it to do the work; otherwise
 * they open the database themselves, which is the same code (see `conversationActions`).
 */
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { conversationActions, SqliteConversationStore, } from '../../core/conversations/index.js';
import { askLocalServer, CliError, COMMON_OPTIONS, findLocalServer, findRepository, printJson, } from './commands.js';
const USAGE = 'Usage: haversack conversations status | backup <file> | export [--json] | delete <id> [--yes]';
/**
 * The actions, run by the server when one is running for the repository, else here.
 * `close` must be called when done.
 */
async function openActions(ctx, repo) {
    // The repository is only needed to find a running server; without one, work directly.
    const root = await findRepository(ctx, repo).catch(() => null);
    const server = root === null ? null : await findLocalServer(root);
    if (server !== null) {
        const ask = (body) => askLocalServer(server, '/local/conversations', body);
        return {
            actions: {
                status: () => ask({ action: 'status' }),
                backup: (file) => ask({ action: 'backup', file }),
                export: () => ask({ action: 'export' }),
                preview: (id) => ask({ action: 'preview', id }),
                remove: (id) => ask({ action: 'remove', id }),
            },
            close: () => undefined,
        };
    }
    const store = new SqliteConversationStore({
        dataDir: SqliteConversationStore.defaultDataDir(),
        now: ctx.now,
    });
    return {
        actions: conversationActions(store),
        close: () => {
            store.close();
        },
    };
}
/** `haversack conversations …` */
export async function conversationsCommand(args, ctx) {
    const { values, positionals } = parseArgs({
        args: [...args],
        options: { ...COMMON_OPTIONS, yes: { type: 'boolean', default: false } },
        allowPositionals: true,
    });
    const [sub, argument, ...extra] = positionals;
    if (extra.length > 0 || sub === undefined) {
        throw new CliError(USAGE);
    }
    const { actions, close } = await openActions(ctx, values.repo);
    try {
        switch (sub) {
            case 'status': {
                const report = await actions.status();
                if (values.json) {
                    printJson(ctx, report);
                }
                else {
                    const kb = Math.max(1, Math.round(report.bytes / 1024));
                    ctx.out(`${String(report.conversations)} saved parts, ${String(report.messages)} messages, ${String(kb)} KB.`);
                    ctx.out(`Kept in ${report.location} (not in Git, not in the backup of the repository).`);
                }
                return 0;
            }
            case 'backup': {
                if (argument === undefined) {
                    throw new CliError(USAGE);
                }
                // The server may run in another folder: send it an absolute path.
                const result = await actions.backup(resolve(ctx.cwd, argument));
                if (!result.ok) {
                    ctx.err(result.message);
                    return 1;
                }
                ctx.out(values.json ? JSON.stringify(result) : `Backup written to ${result.file}.`);
                return 0;
            }
            case 'export': {
                const { conversations } = await actions.export();
                if (values.json) {
                    printJson(ctx, conversations);
                    return 0;
                }
                for (const conversation of conversations) {
                    ctx.out(`## ${conversation.title} (${conversation.app}, part ${String(conversation.part)}, saved ${conversation.saved})`);
                    for (const message of conversation.transcript) {
                        ctx.out(`**${message.role}**: ${message.text}`);
                    }
                    ctx.out('');
                }
                return 0;
            }
            case 'delete': {
                if (argument === undefined) {
                    throw new CliError(USAGE);
                }
                const preview = await actions.preview(argument);
                if (!preview.ok) {
                    ctx.err(preview.message);
                    return 1;
                }
                if (!values.yes) {
                    // Nothing is deleted without --yes: it cannot be undone, and there is no Git history.
                    ctx.out(`This would permanently delete "${preview.title}" (${preview.app}): ${String(preview.parts)} part${preview.parts === 1 ? '' : 's'}, ${String(preview.messages)} messages. It cannot be undone.`);
                    ctx.out(`Run again with --yes to delete it: haversack conversations delete ${argument} --yes`);
                    return 2;
                }
                const result = await actions.remove(argument);
                if (!result.ok) {
                    ctx.err(result.message);
                    return 1;
                }
                ctx.out(`Deleted ${String(result.removed)} part${result.removed === 1 ? '' : 's'}.`);
                return 0;
            }
            default:
                throw new CliError(USAGE);
        }
    }
    finally {
        close();
    }
}
//# sourceMappingURL=conversations.js.map