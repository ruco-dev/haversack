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
import { DOCUMENT_TYPES, ID_PATTERN, parseId } from './ids.js';
import type { ParseIssue } from './result.js';

// ---------------------------------------------------------------------------------------------
// Vocabularies
// ---------------------------------------------------------------------------------------------

/** How sensitive a document is (spec §4.4). Decides which clients may read it. */
export const PRIVACY_CLASSES = ['public', 'personal', 'client', 'restricted'] as const;
/** One of the privacy classes. */
export type PrivacyClass = (typeof PRIVACY_CLASSES)[number];

/** Whether a document is in normal use. Archived documents live in `.trash/` (spec §11.2). */
export const DOCUMENT_STATUSES = ['active', 'archived'] as const;

/** Who wrote a document: the user, an agent through the server, or imported from elsewhere. */
export const ORIGIN_KINDS = ['user', 'agent', 'imported'] as const;

/** Typed links between documents (spec §4.5). */
export const RELATION_TYPES = ['belongs_to', 'relevant_to', 'references', 'supersedes'] as const;

/** A restriction says what must or must not happen; a preference says how to do something. */
export const INSTRUCTION_KINDS = ['restriction', 'preference'] as const;
/** From broadest to narrowest (spec §5.1). */
export const INSTRUCTION_LEVELS = ['general', 'domain', 'project', 'task'] as const;

/** Skill lifecycle (spec §6.6). */
export const SKILL_STATUSES = [
  'draft',
  'active',
  'tested',
  'mature',
  'deprecated',
  'archived',
] as const;
/** One of the Skill lifecycle states. */
export type SkillStatus = (typeof SKILL_STATUSES)[number];

/** Whether anyone has vouched for a Skill (spec §6.6). Agents never set `user` or `reviewed`. */
export const SKILL_TRUSTS = ['unreviewed', 'reviewed', 'user'] as const;
/** One of the Skill trust levels. */
export type SkillTrust = (typeof SKILL_TRUSTS)[number];

// ---------------------------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------------------------

/** A prefixed ULID such as `note_01M7G2DHM0V40J8YM54W3BFHD6`. */
const idSchema = z
  .string()
  .regex(ID_PATTERN, 'must look like note_ followed by a 26-character ULID');

/** A full timestamp such as `2026-12-02T19:30:00Z` (an offset like `+01:00` is also accepted). */
const timestampSchema = z.iso.datetime({ offset: true });

/** A tag as text: letters, numbers, `-` and `_`, with `/` for nesting (`plans/2027`). Accents are fine. */
const tagTextSchema = z
  .string()
  .regex(
    /^[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*$/u,
    'tags use letters, numbers, "-" and "_", with "/" for nesting (e.g. plans/2027)',
  );

/** A tag in YAML. A bare number written by hand (`tags: [2027]`) is accepted and read as text. */
const tagSchema = z.preprocess(
  (value) => (typeof value === 'number' ? String(value) : value),
  tagTextSchema,
);

/** Where a document came from. */
const originSchema = z.looseObject({
  kind: z.enum(ORIGIN_KINDS),
  /** The authenticated client that wrote it (spec §9.2), or the editor for user documents. */
  client: z.string().min(1).optional(),
});

/** A typed link to another document. */
const relationSchema = z.looseObject({
  rel: z.enum(RELATION_TYPES),
  id: idSchema,
});

// ---------------------------------------------------------------------------------------------
// Knowledge documents and instructions
// ---------------------------------------------------------------------------------------------

/**
 * Frontmatter of a knowledge document (spec §4.3). Instructions use the same schema, with extra
 * fields that are required when `type` is `instruction`.
 */
export const documentMetaSchema = z
  .looseObject({
    id: idSchema,
    title: z.string().min(1, 'must not be empty'),
    type: z.enum(DOCUMENT_TYPES),
    created: timestampSchema,
    updated: timestampSchema,
    tags: z.array(tagSchema).default([]),
    status: z.enum(DOCUMENT_STATUSES).default('active'),
    /** Missing means `personal`: never more open than the default (spec §4.4). */
    privacy: z.enum(PRIVACY_CLASSES).default('personal'),
    /** Missing means the user wrote it by hand in an editor. */
    origin: originSchema.default({ kind: 'user' }),
    scope: z.array(z.string().min(1)).default([]),
    relations: z.array(relationSchema).default([]),

    // Instruction-only fields (spec §5.1). Checked below when type is `instruction`.
    kind: z.enum(INSTRUCTION_KINDS).optional(),
    level: z.enum(INSTRUCTION_LEVELS).optional(),
    domain: z.string().min(1).optional(),
    project: z.string().min(1).optional(),
    topic: z.string().min(1).optional(),
  })
  .superRefine((meta, ctx) => {
    // The ID prefix and the type must agree, so an ID always says what it points to.
    const prefix = parseId(meta.id)?.prefix;
    if (prefix !== undefined && prefix !== meta.type) {
      ctx.addIssue({
        code: 'custom',
        path: ['id'],
        message: `starts with "${prefix}_" but type is "${meta.type}"`,
      });
    }

    if (meta.type !== 'instruction') {
      return;
    }
    const missing = (field: string, why: string): void => {
      ctx.addIssue({ code: 'custom', path: [field], message: `required ${why}` });
    };
    if (meta.kind === undefined) {
      missing('kind', 'for instructions: restriction or preference');
    }
    if (meta.level === undefined) {
      missing('level', 'for instructions: general, domain, project or task');
    }
    if (meta.level === 'domain' && meta.domain === undefined) {
      missing('domain', 'when level is domain');
    }
    if (meta.level === 'project' && meta.project === undefined) {
      missing('project', 'when level is project');
    }
  });

/** Validated frontmatter of a document, with defaults filled in. Unknown fields are kept. */
export type DocumentMeta = z.infer<typeof documentMetaSchema>;

// ---------------------------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------------------------

/**
 * Frontmatter fields of an Agent Skills `SKILL.md` (agentskills.io): only these standard fields
 * are expected at the top level. Haversack's own fields live under `metadata` (spec §6.1), so other
 * Agent Skills tools still accept the file.
 */
export const skillFrontmatterSchema = z.looseObject({
  /** Lowercase letters, numbers and single hyphens; equal to the folder name. */
  name: z
    .string()
    .max(64, 'must be at most 64 characters')
    .regex(
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      'use lowercase letters, numbers and single hyphens, not starting or ending with a hyphen',
    ),
  description: z.string().min(1, 'must not be empty').max(1024, 'must be at most 1024 characters'),
  license: z.string().optional(),
  compatibility: z.string().max(500, 'must be at most 500 characters').optional(),
  'allowed-tools': z.string().optional(),
  /**
   * The Agent Skills standard defines this as text-to-text. Skills written by others often have
   * `version: 1.0`; a number or boolean is read as text rather than rejecting a good Skill.
   */
  metadata: z
    .record(
      z.string(),
      z.preprocess(
        (value) =>
          typeof value === 'number' || typeof value === 'boolean' ? String(value) : value,
        z.string(),
      ),
    )
    .optional(),
});

/** Validated top-level frontmatter of a Skill. */
export type SkillFrontmatter = z.infer<typeof skillFrontmatterSchema>;

/** One `path=sha256:<64 hex digits>` entry of `skwyre-script-hashes`. */
const SCRIPT_HASH_ENTRY = /^([^=\s,]+)=sha256:([0-9a-f]{64})$/;

/** Splits `a, b, c` into a list, ignoring empty pieces. */
function splitList(text: string): string[] {
  return text
    .split(',')
    .map((piece) => piece.trim())
    .filter((piece) => piece !== '');
}

/** True for a path that stays inside the Skill folder. */
function isInsideSkillFolder(path: string): boolean {
  return !path.startsWith('/') && !path.split('/').includes('..');
}

/**
 * Haversack's fields inside a Skill's `metadata` (spec §6.1). Every value is text, as the Agent
 * Skills standard requires; lists use commas.
 *
 * Missing fields mean "nobody has vouched for this": a Skill dropped in without them is a draft
 * with unknown origin and `unreviewed` trust, so it needs a person's decision before agents use it.
 */
export const haversackSkillMetadataSchema = z.looseObject({
  'skwyre-id': idSchema
    .refine((id) => parseId(id)?.prefix === 'skill', 'must start with skill_')
    .optional(),
  'skwyre-status': z.enum(SKILL_STATUSES).default('draft'),
  'skwyre-trust': z.enum(SKILL_TRUSTS).default('unreviewed'),
  /** `user`, `agent:<client>` or `imported`. */
  'skwyre-origin': z
    .string()
    .regex(
      /^(?:user|imported|agent:[a-z0-9][a-z0-9_.-]*)$/,
      'must be user, imported, or agent: followed by the client name',
    )
    .default('imported'),
  'skwyre-created': timestampSchema.optional(),
  'skwyre-tags': z.string().default('').transform(splitList).pipe(z.array(tagTextSchema)),
  /**
   * `scripts/run.py=sha256:<hash>`, comma separated. A script whose current hash differs loses
   * its approval (spec §6.8).
   */
  'skwyre-script-hashes': z
    .string()
    .default('')
    .refine(
      (text) =>
        splitList(text).every((entry) => {
          const match = SCRIPT_HASH_ENTRY.exec(entry);
          return match?.[1] !== undefined && isInsideSkillFolder(match[1]);
        }),
      'each entry must be a path inside the Skill folder, then =sha256: and 64 lowercase hex digits',
    )
    .transform((text) => {
      const hashes: Record<string, string> = {};
      for (const entry of splitList(text)) {
        const match = SCRIPT_HASH_ENTRY.exec(entry);
        if (match?.[1] !== undefined && match[2] !== undefined) {
          hashes[match[1]] = match[2];
        }
      }
      return hashes;
    }),
});

/** Validated Haversack fields of a Skill, with the cautious defaults filled in. */
export type HaversackSkillMetadata = z.infer<typeof haversackSkillMetadataSchema>;

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

/**
 * Turns a Zod error into plain issues with dotted paths.
 *
 * @param prefix Put before every path, e.g. `metadata` gives `metadata.skwyre-status`.
 */
export function toIssues(error: z.ZodError, prefix?: string): ParseIssue[] {
  return error.issues.map((issue) => ({
    path: [...(prefix === undefined ? [] : [prefix]), ...issue.path.map(String)].join('.'),
    message: issue.message,
  }));
}

/** One-line summary of issues, e.g. `id: must look like …; title: must not be empty`. */
export function summarizeIssues(issues: readonly ParseIssue[]): string {
  const shown = issues
    .slice(0, 3)
    .map((i) => (i.path === '' ? i.message : `${i.path}: ${i.message}`));
  const more = issues.length > shown.length ? ` (and ${issues.length - shown.length} more)` : '';
  return `Invalid frontmatter. ${shown.join('; ')}${more}`;
}
