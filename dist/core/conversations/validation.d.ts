import { type Result } from '../storage/result.js';
import { type ConversationError, type SaveConversationInput } from './types.js';
/** Most characters of text in one saved part (spec §9.1). */
export declare const DEFAULT_MAX_CHARS = 100000;
/** Most messages in one saved part. */
export declare const MAX_MESSAGES = 5000;
/** Most characters of highlights. */
export declare const MAX_HIGHLIGHTS = 600;
/**
 * Validates a save request.
 *
 * @returns the title to store, or the reason it was refused. Reasons never quote the text.
 */
export declare function checkSave(input: SaveConversationInput, options: {
    maxChars: number;
    scanSecrets: boolean;
}): Result<{
    title: string;
}, ConversationError>;
