/**
 * Checks what an assistant wants to save, before anything is written.
 *
 * The MCP layer validates its own input too; this is the store's own defence, so every
 * implementation refuses the same things.
 */
import { z } from 'zod';
import { scanForSecrets } from '../security/secrets.js';
import { err, ok, type Result } from '../storage/result.js';
import {
  CONVERSATION_PRIVACY,
  CONVERSATION_ROLES,
  type ConversationError,
  type SaveConversationInput,
} from './types.js';

/** Most characters of text in one saved part (spec §9.1). */
export const DEFAULT_MAX_CHARS = 100_000;
/** Most messages in one saved part. */
export const MAX_MESSAGES = 5_000;
/** Most characters of highlights. */
export const MAX_HIGHLIGHTS = 600;

/** Text without control characters (newlines are allowed only in message text). */
const plain = (max: number): z.ZodString =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}]+$/u, 'must not contain control characters');

const timestamp = z.iso.datetime({ offset: true });

const saveSchema = z.object({
  app: z.string().regex(/^[a-z0-9-]{1,32}$/, 'lower case letters, digits and "-", up to 32'),
  sourceId: plain(200),
  part: z.number().int().min(1).max(1_000),
  title: plain(200).optional(),
  started: timestamp.optional(),
  highlights: z.string().min(1).max(MAX_HIGHLIGHTS).optional(),
  privacy: z.enum(CONVERSATION_PRIVACY),
  originClient: plain(100),
  messages: z
    .array(
      z.object({
        role: z.enum(CONVERSATION_ROLES),
        text: z.string().min(1),
        at: timestamp.optional(),
      }),
    )
    .min(1)
    .max(MAX_MESSAGES),
});

/** The title to use when the assistant gives none: the start of the first thing the user said. */
function defaultTitle(input: SaveConversationInput): string {
  const first = input.messages.find((message) => message.role === 'user') ?? input.messages[0];
  const text = (first?.text ?? '')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .replaceAll(/\p{Cc}/gu, '');
  return text === '' ? 'Untitled' : text.slice(0, 80);
}

/**
 * Validates a save request.
 *
 * @returns the title to store, or the reason it was refused. Reasons never quote the text.
 */
export function checkSave(
  input: SaveConversationInput,
  options: { maxChars: number; scanSecrets: boolean },
): Result<{ title: string }, ConversationError> {
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) {
    const where = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.') || 'input'))];
    return err({ code: 'invalid_request', message: `Invalid: ${where.join(', ')}.` });
  }
  const chars = input.messages.reduce((sum, message) => sum + message.text.length, 0);
  if (chars > options.maxChars) {
    return err({
      code: 'too_large',
      message: `${String(chars)} characters; the limit is ${String(options.maxChars)} per part. Save it in several parts.`,
    });
  }
  if (options.scanSecrets) {
    for (const [index, message] of input.messages.entries()) {
      const findings = scanForSecrets(message.text);
      const first = findings[0];
      if (first !== undefined) {
        return err({
          code: 'secret_detected',
          message: `Message ${String(index + 1)} looks like it contains a secret (${first.rule}). Nothing was saved; remove it and try again.`,
        });
      }
    }
  }
  return ok({ title: input.title ?? defaultTitle(input) });
}
