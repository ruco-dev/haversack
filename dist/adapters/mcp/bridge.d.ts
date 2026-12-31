import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
/** Where the server is and how to prove who we are. */
export interface BridgeTarget {
    readonly port: number;
    readonly token: string;
}
/**
 * Passes messages both ways until either side closes.
 *
 * @param local The side that started us (standard input and output in production).
 */
export declare function runBridge(local: Transport, target: BridgeTarget, onError?: (error: Error) => void): Promise<void>;
