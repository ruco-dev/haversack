/**
 * The audit log (Phase 2b, Step 4): one JSON line per thing a client did or tried to do.
 *
 * Lines go to `<repo>/.haversack/audit/YYYY-MM.jsonl`: local to this machine, git-ignored, never
 * synced. They say *who* did *what* to *which path* and how it ended. They never hold document
 * text, search queries or tokens: free-form fields are cut down to short, plain identifiers
 * before they are written, so a mistake elsewhere cannot leak content into the log.
 */
import { appendFile, mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isErrno } from '../storage/fs.js';
/** Folder with the monthly files. */
export function auditDir(root) {
    return join(root, '.haversack', 'audit');
}
/** Keeps a value to plain identifier characters and a sane length. */
function plain(value, max) {
    const cleaned = value.replaceAll(/[^A-Za-z0-9._:-]+/g, '_').slice(0, max);
    return cleaned === '' ? '-' : cleaned;
}
/** Keeps a repository path as a path (slashes allowed) but cuts anything odd and long. */
function plainPath(value) {
    return value.replaceAll(/[^A-Za-z0-9._/-]+/g, '_').slice(0, 200);
}
/** Cleans an entry so that only identifiers, a path and numbers reach the file. */
function sanitize(entry) {
    return {
        time: entry.time,
        event: entry.event,
        client: plain(entry.client, 60),
        ...(entry.tool === undefined ? {} : { tool: plain(entry.tool, 60) }),
        ...(entry.path === undefined ? {} : { path: plainPath(entry.path) }),
        outcome: plain(entry.outcome, 60),
        ...(entry.ms === undefined ? {} : { ms: Math.max(0, Math.round(entry.ms)) }),
    };
}
/** Appends to the audit log of one repository. */
export class AuditLog {
    root;
    now;
    constructor(root, options = {}) {
        this.root = root;
        this.now = options.now ?? (() => new Date());
    }
    /**
     * Writes one line. Never throws: an audit problem must not stop the work it describes, so a
     * failure is handed to `onError` (if any) and otherwise ignored.
     */
    async record(input, onError) {
        try {
            const time = this.now();
            const entry = sanitize({ ...input, time: time.toISOString() });
            const dir = auditDir(this.root);
            await mkdir(dir, { recursive: true, mode: 0o700 });
            // One `appendFile` of one whole line: lines from concurrent calls do not interleave.
            await appendFile(join(dir, `${entry.time.slice(0, 7)}.jsonl`), `${JSON.stringify(entry)}\n`, {
                mode: 0o600,
            });
        }
        catch (error) {
            onError?.(error);
        }
    }
}
/** The latest entries, oldest first. Lines that cannot be read are skipped. */
export async function readAudit(root, options = {}) {
    const { client, last = 50 } = options;
    let files;
    try {
        files = (await readdir(auditDir(root))).filter((name) => name.endsWith('.jsonl')).sort();
    }
    catch (error) {
        if (isErrno(error, 'ENOENT')) {
            return [];
        }
        throw error;
    }
    const found = [];
    // Newest month first, and stop as soon as there are enough.
    for (const file of files.reverse()) {
        const lines = (await readFile(join(auditDir(root), file), 'utf8')).split('\n').reverse();
        for (const line of lines) {
            if (line === '') {
                continue;
            }
            try {
                const entry = JSON.parse(line);
                if (client === undefined || entry.client === client) {
                    found.push(entry);
                }
            }
            catch {
                // A damaged line is skipped, not fatal.
            }
            if (found.length >= last) {
                return found.reverse();
            }
        }
    }
    return found.reverse();
}
//# sourceMappingURL=log.js.map