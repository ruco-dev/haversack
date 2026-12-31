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
import { frontmatterToObject, parseMarkdownFile } from './markdown.js';
import { err, ok } from './result.js';
import { documentMetaSchema, skillFrontmatterSchema, haversackSkillMetadataSchema, summarizeIssues, toIssues, } from './schema.js';
/**
 * Reads a knowledge document (note, fact, instruction, decision, project, reference or task).
 *
 * @param text The whole file, frontmatter included.
 */
export function parseKnowledgeDocument(text) {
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
export function parseSkill(text, folderName) {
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
//# sourceMappingURL=document.js.map