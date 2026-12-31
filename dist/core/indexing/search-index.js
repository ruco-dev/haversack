import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseKnowledgeDocument, parseSkill } from '../storage/document.js';
import { computeRevision } from '../storage/fs.js';
import { openIndexDatabase } from './database.js';
import { buildMatchQuery } from './match-query.js';
/** Where the knowledge lives; Skills are found at `skills/<name>/SKILL.md`. */
const DOCUMENT_ROOTS = ['knowledge', 'instructions'];
/** Keeps a limit inside 1–50. */
function clampLimit(limit) {
    return Math.min(50, Math.max(1, Math.floor(limit ?? 10)));
}
/** `?, ?, ?` for a list of values. */
function placeholders(count) {
    return Array.from({ length: count }, () => '?').join(', ');
}
/** The search index of one repository. */
export class SearchIndex {
    root;
    db;
    /**
     * @param root Absolute path of the repository folder.
     * @param databasePath Where to keep the index. Defaults to `<root>/.haversack/index.sqlite`;
     *   `':memory:'` keeps it in memory (tests).
     */
    constructor(root, databasePath = join(root, '.haversack', 'index.sqlite')) {
        this.root = root;
        this.db = openIndexDatabase(databasePath);
    }
    /** Closes the database. The index object cannot be used afterwards. */
    close() {
        this.db.close();
    }
    /** How much is indexed. */
    stats() {
        const count = (table) => this.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
        return {
            documents: count('documents'),
            skills: count('skills'),
            invalidFiles: count('invalid_files'),
        };
    }
    /**
     * Brings the index in line with the files on disk.
     * A file that cannot be read never stops the run; it is listed in `invalid`.
     */
    async reindex(options = {}) {
        const files = await this.scan();
        const known = new Map(); // path → revision already in the index
        if (options.rebuild !== true) {
            for (const table of ['documents', 'skills', 'invalid_files']) {
                const rows = this.db.prepare(`SELECT path, revision FROM ${table}`).all();
                for (const row of rows) {
                    known.set(row.path, row.revision);
                }
            }
        }
        let indexed = 0;
        let unchanged = 0;
        let removed = 0;
        const onDisk = new Set(files.map((file) => file.path));
        this.db.transaction(() => {
            if (options.rebuild === true) {
                this.clear();
            }
            for (const path of known.keys()) {
                if (!onDisk.has(path)) {
                    this.removeAt(path);
                    removed += 1;
                }
            }
            for (const file of files) {
                if (known.get(file.path) === file.revision) {
                    unchanged += 1;
                }
                else {
                    this.indexText(file);
                    indexed += 1;
                }
            }
        })();
        const invalid = this.db.prepare('SELECT path, message FROM invalid_files ORDER BY path').all().map((row) => ({ path: row.path, message: row.message }));
        const duplicateIds = this.db
            .prepare('SELECT id FROM documents GROUP BY id HAVING COUNT(*) > 1 ORDER BY id')
            .all().map((row) => row.id);
        return { indexed, unchanged, removed, invalid, duplicateIds };
    }
    /** Re-reads one file (after a write or a watcher event). A missing file is removed. */
    async refreshFile(path) {
        let text;
        try {
            text = await readFile(join(this.root, path), 'utf8');
        }
        catch {
            this.db.transaction(() => {
                this.removeAt(path);
            })();
            return;
        }
        const file = { path, text, revision: computeRevision(text) };
        this.db.transaction(() => {
            this.indexText(file);
        })();
    }
    /** Removes a file from the index without reading it (for example one held back as unsafe). */
    forget(path) {
        this.db.transaction(() => {
            this.removeAt(path);
        })();
    }
    /**
     * Full-text search over documents, best matches first.
     *
     * All words must match; if nothing does, it tries again with any word, so a long
     * natural-language question still finds the closest documents.
     */
    search(text, options = {}) {
        const strict = buildMatchQuery(text, 'all');
        if (strict === null) {
            return [];
        }
        const hits = this.runSearch(strict, options);
        if (hits.length > 0) {
            return hits;
        }
        const loose = buildMatchQuery(text, 'any');
        return loose === null || loose === strict ? [] : this.runSearch(loose, options);
    }
    /** Full-text search over Skills. Drafts are left out unless asked for. */
    searchSkills(text, options = {}) {
        const statuses = options.includeDrafts === true
            ? ['draft', 'active', 'tested', 'mature']
            : ['active', 'tested', 'mature'];
        const run = (match) => this.db
            .prepare(`SELECT s.name, s.path, s.description, s.status, s.trust, s.origin,
                    bm25(skills_fts, 10.0, 5.0, 1.0, 3.0) AS rank
             FROM skills_fts JOIN skills s ON s.path = skills_fts.path
             WHERE skills_fts MATCH ? AND s.status IN (${placeholders(statuses.length)})
             ORDER BY rank LIMIT ?`)
            .all(match, ...statuses, clampLimit(options.limit)).map((row) => ({
            name: row.name,
            path: row.path,
            description: row.description,
            status: row.status,
            trust: row.trust,
            origin: row.origin,
            score: -row.rank,
        }));
        const strict = buildMatchQuery(text, 'all');
        if (strict === null) {
            return [];
        }
        const hits = run(strict);
        if (hits.length > 0) {
            return hits;
        }
        const loose = buildMatchQuery(text, 'any');
        return loose === null || loose === strict ? [] : run(loose);
    }
    /** The files that carry an ID. Normally one; more than one means a duplicated ID. */
    findById(id) {
        return this.db.prepare('SELECT path FROM documents WHERE id = ? ORDER BY path').all(id).map((row) => row.path);
    }
    /**
     * Every tag in use, with how many documents carry it, most used first.
     *
     * @param allowedPrivacy count only documents of these classes; omit to count all of them
     */
    tags(allowedPrivacy) {
        const where = allowedPrivacy === undefined
            ? ''
            : `WHERE d.privacy IN (${placeholders(allowedPrivacy.length)})`;
        return this.db
            .prepare(`SELECT t.tag, COUNT(*) AS count FROM tags t JOIN documents d ON d.path = t.path
         ${where} GROUP BY t.tag ORDER BY count DESC, t.tag`)
            .all(...(allowedPrivacy ?? []));
    }
    // -------------------------------------------------------------------------------------------
    // Internals
    // -------------------------------------------------------------------------------------------
    /** Runs one FTS query with the filters of `options`. */
    runSearch(match, options) {
        const privacy = options.allowedPrivacy ?? ['public', 'personal'];
        if (privacy.length === 0) {
            return [];
        }
        const params = [match, ...privacy];
        let sql = `
      SELECT d.path, d.id, d.type, d.title, d.privacy, d.status, d.updated,
             snippet(documents_fts, -1, '[', ']', '…', 14) AS snippet,
             bm25(documents_fts, 10.0, 1.0, 5.0) AS rank
      FROM documents_fts JOIN documents d ON d.path = documents_fts.path
      WHERE documents_fts MATCH ? AND d.privacy IN (${placeholders(privacy.length)})`;
        if (options.includeArchived !== true) {
            sql += " AND d.status = 'active'";
        }
        if (options.types !== undefined && options.types.length > 0) {
            sql += ` AND d.type IN (${placeholders(options.types.length)})`;
            params.push(...options.types);
        }
        const tags = [...new Set(options.tags ?? [])];
        if (tags.length > 0) {
            sql += ` AND (SELECT COUNT(*) FROM tags t WHERE t.path = d.path
                    AND t.tag IN (${placeholders(tags.length)})) = ?`;
            params.push(...tags, tags.length);
        }
        sql += ' ORDER BY rank LIMIT ?';
        params.push(clampLimit(options.limit));
        return this.db.prepare(sql).all(...params).map((row) => ({
            path: row.path,
            id: row.id,
            type: row.type,
            title: row.title,
            privacy: row.privacy,
            status: row.status,
            updated: row.updated,
            snippet: row.snippet,
            score: -row.rank,
        }));
    }
    /** Lists every indexable file with its text and revision. */
    async scan() {
        const paths = [];
        for (const top of DOCUMENT_ROOTS) {
            paths.push(...(await this.walk(top, (name) => name.endsWith('.md'))));
        }
        // Skills: exactly skills/<name>/SKILL.md.
        for (const path of await this.walk('skills', (name) => name === 'SKILL.md')) {
            if (path.split('/').length === 3) {
                paths.push(path);
            }
        }
        paths.sort();
        return Promise.all(paths.map(async (path) => {
            const text = await readFile(join(this.root, path), 'utf8');
            return { path, text, revision: computeRevision(text) };
        }));
    }
    /** Repository-relative paths under a folder, skipping hidden files and folders. */
    async walk(folder, wanted) {
        let entries;
        try {
            entries = await readdir(join(this.root, folder), { withFileTypes: true });
        }
        catch {
            return []; // A repository without this folder has nothing to index there.
        }
        const found = [];
        for (const entry of entries) {
            if (entry.name.startsWith('.')) {
                continue;
            }
            const path = `${folder}/${entry.name}`;
            if (entry.isDirectory()) {
                found.push(...(await this.walk(path, wanted)));
            }
            else if (entry.isFile() && wanted(entry.name)) {
                found.push(path);
            }
        }
        return found;
    }
    /** Empties every table. */
    clear() {
        for (const table of [
            'documents_fts',
            'skills_fts',
            'invalid_files',
            'skills',
            'relations',
            'tags',
            'documents',
        ]) {
            this.db.exec(`DELETE FROM ${table}`);
        }
    }
    /** Removes everything the index holds for a path. */
    removeAt(path) {
        this.db.prepare('DELETE FROM documents WHERE path = ?').run(path); // tags, relations cascade
        this.db.prepare('DELETE FROM documents_fts WHERE path = ?').run(path);
        this.db.prepare('DELETE FROM skills WHERE path = ?').run(path);
        this.db.prepare('DELETE FROM skills_fts WHERE path = ?').run(path);
        this.db.prepare('DELETE FROM invalid_files WHERE path = ?').run(path);
    }
    /** Parses a file and writes it to the index, replacing what was there. Call inside a transaction. */
    indexText(file) {
        this.removeAt(file.path);
        if (file.path.startsWith('skills/')) {
            const folder = file.path.split('/')[1] ?? '';
            const parsed = parseSkill(file.text, folder);
            if (!parsed.ok) {
                this.recordInvalid(file, parsed.error.code, parsed.error.message);
                return;
            }
            const { frontmatter, haversack } = parsed.value;
            this.db
                .prepare(`INSERT INTO skills (name, path, description, status, trust, origin, revision)
           VALUES (?, ?, ?, ?, ?, ?, ?)`)
                .run(frontmatter.name, file.path, frontmatter.description, haversack['skwyre-status'], haversack['skwyre-trust'], haversack['skwyre-origin'], file.revision);
            this.db
                .prepare('INSERT INTO skills_fts (name, description, body, tags, path) VALUES (?, ?, ?, ?, ?)')
                .run(frontmatter.name.replace(/-/g, ' '), frontmatter.description, parsed.value.file.body, haversack['skwyre-tags'].join(' '), file.path);
            return;
        }
        const parsed = parseKnowledgeDocument(file.text);
        if (!parsed.ok) {
            this.recordInvalid(file, parsed.error.code, parsed.error.message);
            return;
        }
        const { meta } = parsed.value;
        const body = parsed.value.file.body;
        this.db
            .prepare(`INSERT INTO documents (path, id, type, title, status, privacy, created, updated,
           origin_kind, origin_client, kind, level, domain, project, topic, revision, body)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(file.path, meta.id, meta.type, meta.title, meta.status, meta.privacy, meta.created, meta.updated, meta.origin.kind, meta.origin.client ?? null, meta.kind ?? null, meta.level ?? null, meta.domain ?? null, meta.project ?? null, meta.topic ?? null, file.revision, body);
        const addTag = this.db.prepare('INSERT OR IGNORE INTO tags (path, tag) VALUES (?, ?)');
        for (const tag of meta.tags) {
            addTag.run(file.path, tag);
        }
        const addRelation = this.db.prepare('INSERT INTO relations (path, rel, target_id) VALUES (?, ?, ?)');
        for (const relation of meta.relations) {
            addRelation.run(file.path, relation.rel, relation.id);
        }
        this.db
            .prepare('INSERT INTO documents_fts (title, body, tags, path) VALUES (?, ?, ?, ?)')
            .run(meta.title, body, meta.tags.join(' '), file.path);
    }
    /** Remembers a file that could not be read. */
    recordInvalid(file, code, message) {
        this.db
            .prepare('INSERT INTO invalid_files (path, code, message, revision) VALUES (?, ?, ?, ?)')
            .run(file.path, code, message, file.revision);
    }
}
//# sourceMappingURL=search-index.js.map