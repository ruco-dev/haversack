/**
 * The stdio bridge (Phase 2b, Step 3): when a Haversack server is running, `haversack mcp` does not
 * open the repository itself. It passes the messages between the program that started it
 * (Claude Desktop) and the server, so there is still exactly one writer.
 */
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

/** Where the server is and how to prove who we are. */
export interface BridgeTarget {
  readonly port: number;
  readonly token: string;
}

/** A request has an `id` and a `method`; a notification has no `id`. */
function requestId(message: JSONRPCMessage): string | number | null {
  return 'method' in message && 'id' in message ? message.id : null;
}

/**
 * Passes messages both ways until either side closes.
 *
 * @param local The side that started us (standard input and output in production).
 */
export async function runBridge(
  local: Transport,
  target: BridgeTarget,
  onError: (error: Error) => void = () => undefined,
): Promise<void> {
  const remote = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${String(target.port)}/mcp`),
    {
      requestInit: { headers: { authorization: `Bearer ${target.token}` } },
    },
  );

  const finished = new Promise<void>((resolve) => {
    let done = false;
    const finish = (): void => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    local.onclose = finish;
    remote.onclose = finish;
  });

  local.onmessage = (message) => {
    remote.send(message).catch((error: unknown) => {
      const failure = error instanceof Error ? error : new Error(String(error));
      onError(failure);
      // The caller is waiting for an answer: give it one instead of leaving it hanging.
      const id = requestId(message);
      if (id !== null) {
        local
          .send({
            jsonrpc: '2.0',
            id,
            error: { code: -32000, message: `Haversack server unreachable: ${failure.message}` },
          })
          .catch(onError);
      }
    });
  };
  remote.onmessage = (message) => {
    local.send(message).catch(onError);
  };
  local.onerror = onError;
  remote.onerror = onError;

  await remote.start();
  await local.start();
  await finished;

  // Politely end the session on the server, then stop.
  await remote.terminateSession().catch(() => undefined);
  await remote.close().catch(() => undefined);
  await local.close().catch(() => undefined);
}
