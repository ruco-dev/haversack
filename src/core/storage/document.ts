/**
 * Reading knowledge documents, instructions and Skills from file text.
 *
 * Each function turns text into a validated, typed value, or into a typed {@link ParseError}.
 * Nothing here throws for a bad file and nothing touches the disk (that is `filesystem.ts`, Step 3).
 *
 * Files without any frontmatter (a note typed straight into Obsidian) are reported as
 * `no_frontmatter` for now. Adopting them (giving them an ID) is a later decision, not a
 * silent rewrite of the user's file.
 */
import { frontmatterToObject, parseMarkdownFile, type MarkdownFile } from './markdown.js';
import { err, ok, type ParseError, type Result } from './result.js';
import {
  documentMetaSchema,
  skillFrontmatterSchema,
  haversackSkillMetadataSchema,
  summarizeIssues,
  toIssues,
  type DocumentMeta,
  type SkillFrontmatter,
  type HaversackSkillMetadata,
} from './schema.js';

/** A knowledge document or instruction read from a file. */
export interface KnowledgeDocument {
  /** Validated frontmatter, with defaults filled in (`privacy: personal`, `tags: []`, …). */
  readonly meta: DocumentMeta;
  /** The file as read: write this back (after edits) to keep every other byte unchanged. */
  readonly file: MarkdownFile;
}

/** A Skill read from a `SKILL.md` file. */
export interface Skill {
  /** The standard Agent Skills fields (`name`, `description`, …). */
  readonly frontmatter: SkillFrontmatter;
  /** Haversack's fields from `metadata`, with the cautious defaults filled in. */
  readonly haversack: HaversackSkillMetadata;
  /** The file as read; its body is the Skill's instructions. */
  readonly file: MarkdownFile;
}

/**
 * Reads a knowledge document (note, fact, instruction, decision, project, reference or task).
 *
 * @param text The whole file, frontmatter included.
 */
export function parseKnowledgeDocument(text: string): Result<KnowledgeDocument, ParseError> {
  const read = parseMarkdownFile(text);
  if (!read.ok) {
    return read;
  }
  const checked = documentMetaSchema.safeParse(frontmatterToObject(read.value));
  if (!checked.success) {
    const issues = toIssues(checked.error);
    return err({ code: 'invalid_schema', message: summarizeIssues(issues), issues });
  }
  return ok({ meta: checked.data, file: read.value });
}

/**
 * Reads a Skill's `SKILL.md`.
 *
 * @param text The whole file, frontmatter included.
 * @param folderName The name of the folder the Skill lives in. The Agent Skills standard
 *   requires it to equal the Skill's `name`.
 */
export function parseSkill(text: string, folderName: string): Result<Skill, ParseError> {
  const read = parseMarkdownFile(text);
  if (!read.ok) {
    return read;
  }
  const fields = frontmatterToObject(read.value);

  const frontmatter = skillFrontmatterSchema.safeParse(fields);
  if (!frontmatter.success) {
    const issues = toIssues(frontmatter.error);
    return err({ code: 'invalid_schema', message: summarizeIssues(issues), issues });
  }
  if (frontmatter.data.name !== folderName) {
    const issues = [
      {
        path: 'name',
        message: `must equal the folder name "${folderName}", but is "${frontmatter.data.name}"`,
      },
    ];
    return err({ code: 'invalid_schema', message: summarizeIssues(issues), issues });
  }

  const haversack = haversackSkillMetadataSchema.safeParse(frontmatter.data.metadata ?? {});
  if (!haversack.success) {
    const issues = toIssues(haversack.error, 'metadata');
    return err({ code: 'invalid_schema', message: summarizeIssues(issues), issues });
  }

  return ok({ frontmatter: frontmatter.data, haversack: haversack.data, file: read.value });
}
