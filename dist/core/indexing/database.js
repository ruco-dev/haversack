/**
 * The index database: its tables, and opening it (spec §10.1).
 *
 * The index is **derived data**. Markdown files are the truth; this file can be deleted at any
 * time and rebuilt with `haversack reindex`. That is why a version change never migrates: it
 * drops everything and starts empty.
 */
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
/** Bump when the tables below change. An index with another version is rebuilt from scratch. */
export const INDEX_SCHEMA_VERSION = 1;
/** The tables. `STRICT` makes SQLite reject values of the wrong type. */
const TABLES = `
CREATE TABLE documents (
  path          TEXT PRIMARY KEY,
  id            TEXT NOT NULL,
  type          TEXT NOT NULL,
  title         TEXT NOT NULL,
  status        TEXT NOT NULL,
  privacy       TEXT NOT NULL,
  created       TEXT NOT NULL,
  updated       TEXT NOT NULL,
  origin_kind   TEXT NOT NULL,
  origin_client TEXT,
  kind          TEXT,
  level         TEXT,
  domain        TEXT,
  project       TEXT,
  topic         TEXT,
  revision      TEXT NOT NULL,
  body          TEXT NOT NULL
) STRICT;
-- Not UNIQUE: a copied file repeats an ID, and one bad copy must not stop the whole index.
CREATE INDEX documents_id ON documents (id);

CREATE TABLE tags (
  path TEXT NOT NULL REFERENCES documents (path) ON DELETE CASCADE,
  tag  TEXT NOT NULL,
  PRIMARY KEY (path, tag)
) STRICT;
CREATE INDEX tags_tag ON tags (tag);

CREATE TABLE relations (
  path      TEXT NOT NULL REFERENCES documents (path) ON DELETE CASCADE,
  rel       TEXT NOT NULL,
  target_id TEXT NOT NULL
) STRICT;
CREATE INDEX relations_target ON relations (target_id);

CREATE TABLE skills (
  name        TEXT PRIMARY KEY,
  path        TEXT NOT NULL,
  description TEXT NOT NULL,
  status      TEXT NOT NULL,
  trust       TEXT NOT NULL,
  origin      TEXT NOT NULL,
  revision    TEXT NOT NULL
) STRICT;

-- Files that could not be read (broken YAML, missing fields). Kept so they can be listed and fixed.
CREATE TABLE invalid_files (
  path     TEXT PRIMARY KEY,
  code     TEXT NOT NULL,
  message  TEXT NOT NULL,
  revision TEXT NOT NULL
) STRICT;

-- Full-text search. unicode61 with remove_diacritics 2 makes "Lousa" find "Lousã".
CREATE VIRTUAL TABLE documents_fts USING fts5(
  title, body, tags, path UNINDEXED,
  tokenize = 'unicode61 remove_diacritics 2'
);
CREATE VIRTUAL TABLE skills_fts USING fts5(
  name, description, body, tags, path UNINDEXED,
  tokenize = 'unicode61 remove_diacritics 2'
);
`;
/** Table names, for dropping an outdated index. */
const DROP_ALL = `
DROP TABLE IF EXISTS documents_fts;
DROP TABLE IF EXISTS skills_fts;
DROP TABLE IF EXISTS invalid_files;
DROP TABLE IF EXISTS skills;
DROP TABLE IF EXISTS relations;
DROP TABLE IF EXISTS tags;
DROP TABLE IF EXISTS documents;
`;
/** Opens (creating or rebuilding as needed) the index database. */
export function openIndexDatabase(path) {
    if (path !== ':memory:') {
        mkdirSync(dirname(path), { recursive: true });
    }
    const db = new Database(path);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    const version = db.pragma('user_version', { simple: true });
    if (version !== INDEX_SCHEMA_VERSION) {
        db.transaction(() => {
            db.exec(DROP_ALL);
            db.exec(TABLES);
            db.pragma(`user_version = ${String(INDEX_SCHEMA_VERSION)}`);
        })();
    }
    return db;
}
//# sourceMappingURL=database.js.map