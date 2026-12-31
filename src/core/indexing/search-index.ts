/**
 * The search index: keeps the SQLite database in step with the Markdown files, and answers
 * searches (spec §8, §10.1).
 *
 * - `reindex()` brings the index up to date. It only re-reads what changed (by file revision),
 *   drops what was deleted, and records files it cannot read instead of failing.
 * - `search()` is full-text, accent-insensitive and ranked. It **always filters by privacy**:
 *   the caller says which classes it may see, and the default is the cautious one.
 * - Nothing here writes to the Markdown files.
 */
import type Database from 'better-sqlite3';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseKnowledgeDocument, parseSkill } from '../storage/document.js';
import { computeRevision } from '../storage/fs.js';
import type { DocumentType } from '../storage/ids.js';
import type { PrivacyClass, SkillStatus } from '../storage/schema.js';
import { openIndexDatabase } from './database.js';
import { buildMatchQuery } from './match-query.js';

/** Where the knowledge lives; Skills are found at `skills/<name>/SKILL.md`. */
const DOCUMENT_ROOTS = ['knowledge', 'instructions'] as const;

/** What a `reindex` did. */
export interface ReindexResult {
  /** Files read and (re)written into the index. */
  readonly indexed: number;
  /** Files whose revision matched, left as they were. */
  readonly unchanged: number;
  /** Files in the index that no longer exist, removed. */
  readonly removed: number;
  /** Files that could not be read as documents or Skills, with the reason. */
  readonly invalid: readonly { readonly path: string; readonly message: string }[];
  /** IDs that appear in more than one file (usually a copied file). */
  readonly duplicateIds: readonly string[];
}

/** Options for {@link SearchIndex.reindex}. */
export interface ReindexOptions {
  /** Forget everything first and read every file again. */
  readonly rebuild?: boolean;
}

/** Options for {@link SearchIndex.search}. */
export interface SearchOptions {
  /**
   * Privacy classes the caller may see. Defaults to `public` and `personal`: `client` and
   * `restricted` documents are never returned unless asked for by name.
   */
  readonly allowedPrivacy?: readonly PrivacyClass[];
  /** Only these document types. */
  readonly types?: readonly DocumentType[];
  /** Only documents that have all of these tags. */
  readonly tags?: readonly string[];
  /** Include archived documents. Defaults to `false`. */
  readonly includeArchived?: boolean;
  /** Maximum number of results (1–50). Defaults to 10. */
  readonly limit?: number;
}

/** One search result. The body is not included; read the document for it. */
export interface SearchHit {
  readonly path: string;
  readonly id: string;
  readonly type: DocumentType;
  readonly title: string;
  readonly privacy: PrivacyClass;
  readonly status: string;
  readonly updated: string;
  /** The matching text, with the matched words in [brackets]. */
  readonly snippet: string;
  /** Higher is more relevant. Only meaningful within one search. */
  readonly score: number;
}

/** Options for {@link SearchIndex.searchSkills}. */
export interface SkillSearchOptions {
  /** Include `draft` Skills (spec §6.2). Defaults to `false`. */
  readonly includeDrafts?: boolean;
  /** Maximum number of results (1–50). Defaults to 10. */
  readonly limit?: number;
}

/** One Skill search result. */
export interface SkillHit {
  readonly name: string;
  readonly path: string;
  readonly description: string;
  readonly status: SkillStatus;
  readonly trust: string;
  readonly origin: string;
  readonly score: number;
}

/** What is in the index. */
export interface IndexStats {
  readonly documents: number;
  readonly skills: number;
  readonly invalidFiles: number;
}

/** A row read back from `documents`. */
interface DocumentRow {
  path: string;
  id: string;
  type: DocumentType;
  title: string;
  privacy: PrivacyClass;
  status: string;
  updated: string;
  snippet: string;
  rank: number;
}

/** A row read back from `skills`. */
interface SkillRow {
  name: string;
  path: string;
  description: string;
  status: SkillStatus;
  trust: string;
  origin: string;
  rank: number;
}

/** The files to index, read from disk. */
interface ScannedFile {
  readonly path: string;
  readonly text: string;
  readonly revision: string;
}

/** Keeps a limit inside 1–50. */
function clampLimit(limit: number | undefined): number {
  return Math.min(50, Math.max(1, Math.floor(limit ?? 10)));
}

/** `?, ?, ?` for a list of values. */
function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

/** The search index of one repository. */
export class SearchIndex {
  private readonly db: Database.Database;

  /**
   * @param root Absolute path of the repository folder.
   * @param databasePath Where to keep the index. Defaults to `<root>/.haversack/index.sqlite`;
   *   `':memory:'` keeps it in memory (tests).
   */
  constructor(
    private readonly root: string,
    databasePath: string = join(root, '.haversack', 'index.sqlite'),
  ) {
    this.db = openIndexDatabase(databasePath);
  }

  /** Closes the database. The index object cannot be used afterwards. */
  close(): void {
    this.db.close();
  }

  /** How much is indexed. */
  stats(): IndexStats {
    const count = (table: string): number =>
      (this.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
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
  async reindex(options: ReindexOptions = {}): Promise<ReindexResult> {
    const files = await this.scan();
    const known = new Map<string, string>(); // path → revision already in the index
    if (options.rebuild !== true) {
      for (const table of ['documents', 'skills', 'invalid_files']) {
        const rows = this.db.prepare(`SELECT path, revision FROM ${table}`).all() as {
          path: string;
          revision: string;
        }[];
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
        } else {
          this.indexText(file);
          indexed += 1;
        }
      }
    })();

    const invalid = (
      this.db.prepare('SELECT path, message FROM invalid_files ORDER BY path').all() as {
        path: string;
        message: string;
      }[]
    ).map((row) => ({ path: row.path, message: row.message }));
    const duplicateIds = (
      this.db
        .prepare('SELECT id FROM documents GROUP BY id HAVING COUNT(*) > 1 ORDER BY id')
        .all() as { id: string }[]
    ).map((row) => row.id);

    return { indexed, unchanged, removed, invalid, duplicateIds };
  }

  /** Re-reads one file (after a write or a watcher event). A missing file is removed. */
  async refreshFile(path: string): Promise<void> {
    let text: string;
    try {
      text = await readFile(join(this.root, path), 'utf8');
    } catch {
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
  forget(path: string): void {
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
  search(text: string, options: SearchOptions = {}): SearchHit[] {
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
  searchSkills(text: string, options: SkillSearchOptions = {}): SkillHit[] {
    const statuses =
      options.includeDrafts === true
        ? ['draft', 'active', 'tested', 'mature']
        : ['active', 'tested', 'mature'];
    const run = (match: string): SkillHit[] =>
      (
        this.db
          .prepare(
            `SELECT s.name, s.path, s.description, s.status, s.trust, s.origin,
                    bm25(skills_fts, 10.0, 5.0, 1.0, 3.0) AS rank
             FROM skills_fts JOIN skills s ON s.path = skills_fts.path
             WHERE skills_fts MATCH ? AND s.status IN (${placeholders(statuses.length)})
             ORDER BY rank LIMIT ?`,
          )
          .all(match, ...statuses, clampLimit(options.limit)) as SkillRow[]
      ).map((row) => ({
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
  findById(id: string): string[] {
    return (
      this.db.prepare('SELECT path FROM documents WHERE id = ? ORDER BY path').all(id) as {
        path: string;
      }[]
    ).map((row) => row.path);
  }

  /**
   * Every tag in use, with how many documents carry it, most used first.
   *
   * @param allowedPrivacy count only documents of these classes; omit to count all of them
   */
  tags(allowedPrivacy?: readonly string[]): { tag: string; count: number }[] {
    const where =
      allowedPrivacy === undefined
        ? ''
        : `WHERE d.privacy IN (${placeholders(allowedPrivacy.length)})`;
    return this.db
      .prepare(
        `SELECT t.tag, COUNT(*) AS count FROM tags t JOIN documents d ON d.path = t.path
         ${where} GROUP BY t.tag ORDER BY count DESC, t.tag`,
      )
      .all(...(allowedPrivacy ?? [])) as { tag: string; count: number }[];
  }

  // -------------------------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------------------------

  /** Runs one FTS query with the filters of `options`. */
  private runSearch(match: string, options: SearchOptions): SearchHit[] {
    const privacy = options.allowedPrivacy ?? ['public', 'personal'];
    if (privacy.length === 0) {
      return [];
    }
    const params: (string | number)[] = [match, ...privacy];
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

    return (this.db.prepare(sql).all(...params) as DocumentRow[]).map((row) => ({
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
  private async scan(): Promise<ScannedFile[]> {
    const paths: string[] = [];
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
    return Promise.all(
      paths.map(async (path) => {
        const text = await readFile(join(this.root, path), 'utf8');
        return { path, text, revision: computeRevision(text) };
      }),
    );
  }

  /** Repository-relative paths under a folder, skipping hidden files and folders. */
  private async walk(folder: string, wanted: (fileName: string) => boolean): Promise<string[]> {
    let entries;
    try {
      entries = await readdir(join(this.root, folder), { withFileTypes: true });
    } catch {
      return []; // A repository without this folder has nothing to index there.
    }
    const found: string[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith('.')) {
        continue;
      }
      const path = `${folder}/${entry.name}`;
      if (entry.isDirectory()) {
        found.push(...(await this.walk(path, wanted)));
      } else if (entry.isFile() && wanted(entry.name)) {
        found.push(path);
      }
    }
    return found;
  }

  /** Empties every table. */
  private clear(): void {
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
  private removeAt(path: string): void {
    this.db.prepare('DELETE FROM documents WHERE path = ?').run(path); // tags, relations cascade
    this.db.prepare('DELETE FROM documents_fts WHERE path = ?').run(path);
    this.db.prepare('DELETE FROM skills WHERE path = ?').run(path);
    this.db.prepare('DELETE FROM skills_fts WHERE path = ?').run(path);
    this.db.prepare('DELETE FROM invalid_files WHERE path = ?').run(path);
  }

  /** Parses a file and writes it to the index, replacing what was there. Call inside a transaction. */
  private indexText(file: ScannedFile): void {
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
        .prepare(
          `INSERT INTO skills (name, path, description, status, trust, origin, revision)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          frontmatter.name,
          file.path,
          frontmatter.description,
          haversack['skwyre-status'],
          haversack['skwyre-trust'],
          haversack['skwyre-origin'],
          file.revision,
        );
      this.db
        .prepare(
          'INSERT INTO skills_fts (name, description, body, tags, path) VALUES (?, ?, ?, ?, ?)',
        )
        .run(
          frontmatter.name.replace(/-/g, ' '),
          frontmatter.description,
          parsed.value.file.body,
          haversack['skwyre-tags'].join(' '),
          file.path,
        );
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
      .prepare(
        `INSERT INTO documents (path, id, type, title, status, privacy, created, updated,
           origin_kind, origin_client, kind, level, domain, project, topic, revision, body)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        file.path,
        meta.id,
        meta.type,
        meta.title,
        meta.status,
        meta.privacy,
        meta.created,
        meta.updated,
        meta.origin.kind,
        meta.origin.client ?? null,
        meta.kind ?? null,
        meta.level ?? null,
        meta.domain ?? null,
        meta.project ?? null,
        meta.topic ?? null,
        file.revision,
        body,
      );
    const addTag = this.db.prepare('INSERT OR IGNORE INTO tags (path, tag) VALUES (?, ?)');
    for (const tag of meta.tags) {
      addTag.run(file.path, tag);
    }
    const addRelation = this.db.prepare(
      'INSERT INTO relations (path, rel, target_id) VALUES (?, ?, ?)',
    );
    for (const relation of meta.relations) {
      addRelation.run(file.path, relation.rel, relation.id);
    }
    this.db
      .prepare('INSERT INTO documents_fts (title, body, tags, path) VALUES (?, ?, ?, ?)')
      .run(meta.title, body, meta.tags.join(' '), file.path);
  }

  /** Remembers a file that could not be read. */
  private recordInvalid(file: ScannedFile, code: string, message: string): void {
    this.db
      .prepare('INSERT INTO invalid_files (path, code, message, revision) VALUES (?, ?, ?, ?)')
      .run(file.path, code, message, file.revision);
  }
}
