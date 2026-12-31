/**
 * The index database: its tables, and opening it (spec §10.1).
 *
 * The index is **derived data**. Markdown files are the truth; this file can be deleted at any
 * time and rebuilt with `haversack reindex`. That is why a version change never migrates: it
 * drops everything and starts empty.
 */
import Database from 'better-sqlite3';
/** Bump when the tables below change. An index with another version is rebuilt from scratch. */
export declare const INDEX_SCHEMA_VERSION = 1;
/** Opens (creating or rebuilding as needed) the index database. */
export declare function openIndexDatabase(path: string): Database.Database;
