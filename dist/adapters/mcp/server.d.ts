import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AuditLog } from '../../core/audit/index.js';
import type { ConversationStore } from '../../core/conversations/index.js';
import type { SearchIndex } from '../../core/indexing/search-index.js';
import type { ClientScope } from '../../core/security/clients.js';
import type { DocumentStore } from '../../core/storage/store.js';
import { type PersonaSettings } from '../../core/settings.js';
/** What the server needs: the store (writes), the index (search) and the repository folder. */
export interface HaversackServerDeps {
    readonly root: string;
    readonly store: DocumentStore;
    readonly index: SearchIndex;
    /**
     * Who writes, as `agent:<name>`. Over HTTP it comes from the authenticated client; without it
     * (stdio) it is taken from the client name in the handshake.
     */
    readonly actor?: string;
    /** What the client may do. Without `write`, the write tools are not offered at all. */
    readonly scopes?: readonly ClientScope[];
    /** Where each tool call is recorded (who, which tool, which path, how it ended). */
    readonly audit?: AuditLog;
    /** Where conversations are kept. Without it the conversation tools are not offered. */
    readonly conversations?: ConversationStore;
    /** The surname personas carry. Without it, the default. */
    readonly personas?: PersonaSettings;
}
/**
 * Whether an instruction applies. Only the user's own instructions do: an agent cannot make a
 * rule for other agents, it can only propose one (the user approves it by editing the file).
 */
export declare function isInForce(originKind: string): boolean;
/** A safe actor name from the client that connected, e.g. "Claude Desktop" → `agent:claude-desktop`. */
export declare function actorFor(clientName: string | undefined): string;
/** Creates the server with all its tools. The caller connects it to a transport. */
export declare function createHaversackServer(deps: HaversackServerDeps): McpServer;
