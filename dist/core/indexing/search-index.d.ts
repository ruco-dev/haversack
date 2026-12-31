import type { DocumentType } from '../storage/ids.js';
import type { PrivacyClass, SkillStatus } from '../storage/schema.js';
/** What a `reindex` did. */
export interface ReindexResult {
    /** Files read and (re)written into the index. */
    readonly indexed: number;
    /** Files whose revision matched, left as they were. */
    readonly unchanged: number;
    /** Files in the index that no longer exist, removed. */
    readonly removed: number;
    /** Files that could not be read as documents or Skills, with the reason. */
    readonly invalid: readonly {
        readonly path: string;
        readonly message: string;
    }[];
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
/** The search index of one repository. */
export declare class SearchIndex {
    private readonly root;
    private readonly db;
    /**
     * @param root Absolute path of the repository folder.
     * @param databasePath Where to keep the index. Defaults to `<root>/.haversack/index.sqlite`;
     *   `':memory:'` keeps it in memory (tests).
     */
    constructor(root: string, databasePath?: string);
    /** Closes the database. The index object cannot be used afterwards. */
    close(): void;
    /** How much is indexed. */
    stats(): IndexStats;
    /**
     * Brings the index in line with the files on disk.
     * A file that cannot be read never stops the run; it is listed in `invalid`.
     */
    reindex(options?: ReindexOptions): Promise<ReindexResult>;
    /** Re-reads one file (after a write or a watcher event). A missing file is removed. */
    refreshFile(path: string): Promise<void>;
    /** Removes a file from the index without reading it (for example one held back as unsafe). */
    forget(path: string): void;
    /**
     * Full-text search over documents, best matches first.
     *
     * All words must match; if nothing does, it tries again with any word, so a long
     * natural-language question still finds the closest documents.
     */
    search(text: string, options?: SearchOptions): SearchHit[];
    /** Full-text search over Skills. Drafts are left out unless asked for. */
    searchSkills(text: string, options?: SkillSearchOptions): SkillHit[];
    /** The files that carry an ID. Normally one; more than one means a duplicated ID. */
    findById(id: string): string[];
    /**
     * Every tag in use, with how many documents carry it, most used first.
     *
     * @param allowedPrivacy count only documents of these classes; omit to count all of them
     */
    tags(allowedPrivacy?: readonly string[]): {
        tag: string;
        count: number;
    }[];
    /** Runs one FTS query with the filters of `options`. */
    private runSearch;
    /** Lists every indexable file with its text and revision. */
    private scan;
    /** Repository-relative paths under a folder, skipping hidden files and folders. */
    private walk;
    /** Empties every table. */
    private clear;
    /** Removes everything the index holds for a path. */
    private removeAt;
    /** Parses a file and writes it to the index, replacing what was there. Call inside a transaction. */
    private indexText;
    /** Remembers a file that could not be read. */
    private recordInvalid;
}
