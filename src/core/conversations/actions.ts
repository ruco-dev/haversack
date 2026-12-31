/**
 * What the user's own `haversack conversations …` commands do, written once.
 *
 * The same functions run in two places: inside the server (when one runs, so there is still one
 * writer) and in the command itself (when none does). They return plain data, never throw for an
 * expected problem, and never reach an agent: they are not tools.
 */
import type { Conversation, ConversationStore } from './types.js';

/** What a command shows about the store. */
export interface StatusReport {
  readonly ok: true;
  readonly conversations: number;
  readonly messages: number;
  readonly bytes: number;
  readonly location: string;
}

/** What is about to be deleted, shown before it is. */
export interface PreviewReport {
  readonly ok: true;
  readonly id: string;
  readonly title: string;
  readonly app: string;
  /** Parts that go with it (all parts of the same conversation). */
  readonly parts: number;
  readonly messages: number;
}

/** A refusal, in words for a person. */
export interface ActionFailure {
  readonly ok: false;
  readonly message: string;
}

/** The actions, all asynchronous so they can cross a process boundary unchanged. */
export interface ConversationActions {
  status(): Promise<StatusReport>;
  /** A copy of the database in `file` (an absolute path). */
  backup(file: string): Promise<{ readonly ok: true; readonly file: string } | ActionFailure>;
  /** Every saved part with its whole transcript. */
  export(): Promise<{ readonly ok: true; readonly conversations: Conversation[] }>;
  preview(id: string): Promise<PreviewReport | ActionFailure>;
  remove(id: string): Promise<{ readonly ok: true; readonly removed: number } | ActionFailure>;
}

/** Builds the actions on top of a store. */
export function conversationActions(store: ConversationStore): ConversationActions {
  return {
    async status() {
      return { ok: true, ...(await store.stats()) };
    },

    async backup(file) {
      const result = await store.backupTo(file);
      return result.ok ? { ok: true, file } : { ok: false, message: result.error.message };
    },

    async export() {
      const conversations: Conversation[] = [];
      for await (const conversation of store.exportAll()) {
        conversations.push(conversation);
      }
      return { ok: true, conversations };
    },

    async preview(id) {
      const found = await store.get(id, { limit: 1 });
      if (!found.ok) {
        return { ok: false, message: found.error.message };
      }
      const siblings = (await store.list(found.value.app)).filter(
        (part) => part.sourceId === found.value.sourceId,
      );
      return {
        ok: true,
        id,
        title: found.value.title,
        app: found.value.app,
        parts: siblings.length,
        messages: siblings.reduce((sum, part) => sum + part.messages, 0),
      };
    },

    async remove(id) {
      const result = await store.remove(id);
      return result.ok
        ? { ok: true, removed: result.value }
        : { ok: false, message: result.error.message };
    },
  };
}
