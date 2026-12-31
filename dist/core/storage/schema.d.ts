/**
 * Schemas for the frontmatter of knowledge documents, instructions and Skills (spec §4, §5, §6).
 *
 * Two rules apply to every schema here:
 *
 * 1. **Unknown fields are allowed and kept** (`looseObject`). Users and other tools add their own
 *    fields; spec §4.2 says they must survive updates. A schema that rejected them would make
 *    every hand-edited file "invalid".
 * 2. **Missing safety fields default to the cautious value**, never the trusting one: no
 *    `privacy` means `personal`, no Skill `trust` means `unreviewed`, no Skill `status` means
 *    `draft`.
 *
 * What a file *claims* about itself (its `origin`, its `trust`) is only a claim. The server decides
 * what to believe, using Git history and its own audit log (spec §11.4); files edited on disk are,
 * by definition, edited by someone with access to the repository.
 */
import { z } from 'zod';
import type { ParseIssue } from './result.js';
/** How sensitive a document is (spec §4.4). Decides which clients may read it. */
export declare const PRIVACY_CLASSES: readonly ["public", "personal", "client", "restricted"];
/** One of the privacy classes. */
export type PrivacyClass = (typeof PRIVACY_CLASSES)[number];
/** Whether a document is in normal use. Archived documents live in `.trash/` (spec §11.2). */
export declare const DOCUMENT_STATUSES: readonly ["active", "archived"];
/** Who wrote a document: the user, an agent through the server, or imported from elsewhere. */
export declare const ORIGIN_KINDS: readonly ["user", "agent", "imported"];
/** Typed links between documents (spec §4.5). */
export declare const RELATION_TYPES: readonly ["belongs_to", "relevant_to", "references", "supersedes"];
/** A restriction says what must or must not happen; a preference says how to do something. */
export declare const INSTRUCTION_KINDS: readonly ["restriction", "preference"];
/** From broadest to narrowest (spec §5.1). */
export declare const INSTRUCTION_LEVELS: readonly ["general", "domain", "project", "task"];
/** Skill lifecycle (spec §6.6). */
export declare const SKILL_STATUSES: readonly ["draft", "active", "tested", "mature", "deprecated", "archived"];
/** One of the Skill lifecycle states. */
export type SkillStatus = (typeof SKILL_STATUSES)[number];
/** Whether anyone has vouched for a Skill (spec §6.6). Agents never set `user` or `reviewed`. */
export declare const SKILL_TRUSTS: readonly ["unreviewed", "reviewed", "user"];
/** One of the Skill trust levels. */
export type SkillTrust = (typeof SKILL_TRUSTS)[number];
/**
 * Frontmatter of a knowledge document (spec §4.3). Instructions use the same schema, with extra
 * fields that are required when `type` is `instruction`.
 */
export declare const documentMetaSchema: z.ZodObject<{
    id: z.ZodString;
    title: z.ZodString;
    type: z.ZodEnum<{
        note: "note";
        fact: "fact";
        instruction: "instruction";
        decision: "decision";
        project: "project";
        reference: "reference";
        task: "task";
    }>;
    created: z.ZodISODateTime;
    updated: z.ZodISODateTime;
    tags: z.ZodDefault<z.ZodArray<z.ZodPreprocess<z.ZodString, unknown>>>;
    status: z.ZodDefault<z.ZodEnum<{
        active: "active";
        archived: "archived";
    }>>;
    privacy: z.ZodDefault<z.ZodEnum<{
        client: "client";
        public: "public";
        personal: "personal";
        restricted: "restricted";
    }>>;
    origin: z.ZodDefault<z.ZodObject<{
        kind: z.ZodEnum<{
            user: "user";
            agent: "agent";
            imported: "imported";
        }>;
        client: z.ZodOptional<z.ZodString>;
    }, z.core.$loose>>;
    scope: z.ZodDefault<z.ZodArray<z.ZodString>>;
    relations: z.ZodDefault<z.ZodArray<z.ZodObject<{
        rel: z.ZodEnum<{
            belongs_to: "belongs_to";
            relevant_to: "relevant_to";
            references: "references";
            supersedes: "supersedes";
        }>;
        id: z.ZodString;
    }, z.core.$loose>>>;
    kind: z.ZodOptional<z.ZodEnum<{
        restriction: "restriction";
        preference: "preference";
    }>>;
    level: z.ZodOptional<z.ZodEnum<{
        project: "project";
        task: "task";
        general: "general";
        domain: "domain";
    }>>;
    domain: z.ZodOptional<z.ZodString>;
    project: z.ZodOptional<z.ZodString>;
    topic: z.ZodOptional<z.ZodString>;
}, z.core.$loose>;
/** Validated frontmatter of a document, with defaults filled in. Unknown fields are kept. */
export type DocumentMeta = z.infer<typeof documentMetaSchema>;
/**
 * Frontmatter fields of an Agent Skills `SKILL.md` (agentskills.io): only these standard fields
 * are expected at the top level. Haversack's own fields live under `metadata` (spec §6.1), so other
 * Agent Skills tools still accept the file.
 */
export declare const skillFrontmatterSchema: z.ZodObject<{
    name: z.ZodString;
    description: z.ZodString;
    license: z.ZodOptional<z.ZodString>;
    compatibility: z.ZodOptional<z.ZodString>;
    'allowed-tools': z.ZodOptional<z.ZodString>;
    metadata: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodPreprocess<z.ZodString, unknown>>>;
}, z.core.$loose>;
/** Validated top-level frontmatter of a Skill. */
export type SkillFrontmatter = z.infer<typeof skillFrontmatterSchema>;
/**
 * Haversack's fields inside a Skill's `metadata` (spec §6.1). Every value is text, as the Agent
 * Skills standard requires; lists use commas.
 *
 * Missing fields mean "nobody has vouched for this": a Skill dropped in without them is a draft
 * with unknown origin and `unreviewed` trust, so it needs a person's decision before agents use it.
 */
export declare const haversackSkillMetadataSchema: z.ZodObject<{
    'skwyre-id': z.ZodOptional<z.ZodString>;
    'skwyre-status': z.ZodDefault<z.ZodEnum<{
        active: "active";
        archived: "archived";
        draft: "draft";
        tested: "tested";
        mature: "mature";
        deprecated: "deprecated";
    }>>;
    'skwyre-trust': z.ZodDefault<z.ZodEnum<{
        user: "user";
        unreviewed: "unreviewed";
        reviewed: "reviewed";
    }>>;
    'skwyre-origin': z.ZodDefault<z.ZodString>;
    'skwyre-created': z.ZodOptional<z.ZodISODateTime>;
    'skwyre-tags': z.ZodPipe<z.ZodPipe<z.ZodDefault<z.ZodString>, z.ZodTransform<string[], string>>, z.ZodArray<z.ZodString>>;
    'skwyre-script-hashes': z.ZodPipe<z.ZodDefault<z.ZodString>, z.ZodTransform<Record<string, string>, string>>;
}, z.core.$loose>;
/** Validated Haversack fields of a Skill, with the cautious defaults filled in. */
export type HaversackSkillMetadata = z.infer<typeof haversackSkillMetadataSchema>;
/**
 * Turns a Zod error into plain issues with dotted paths.
 *
 * @param prefix Put before every path, e.g. `metadata` gives `metadata.skwyre-status`.
 */
export declare function toIssues(error: z.ZodError, prefix?: string): ParseIssue[];
/** One-line summary of issues, e.g. `id: must look like …; title: must not be empty`. */
export declare function summarizeIssues(issues: readonly ParseIssue[]): string;
