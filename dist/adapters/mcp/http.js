/**
 * The Haversack HTTP server (Phase 2b, Step 2): the same MCP tools as `haversack mcp`, for clients
 * that connect over the network (the phone, OpenCode, Claude Code…).
 *
 * It only ever listens on 127.0.0.1. Tailscale (`serve` / `funnel`) is what makes it reachable
 * from outside, and terminates TLS. Every request to `/mcp` needs a client token:
 *
 * - The token decides who the client is. The actor of every write (`agent:<name>`) and what it
 *   may do (read, or read and write) come from the registry, never from what the client says.
 * - A session belongs to the client that opened it. Another client sending its id gets "not
 *   found", exactly as for an id that never existed.
 * - The token is checked again on every request, so a revoke takes effect at once. Sessions of
 *   revoked clients are closed on the next sweep.
 * - Repeated failures lock the door for a while. Behind Tailscale every request comes from
 *   localhost, so there is no address to count by. What tells the two apart is the
 *   `Tailscale-Funnel-Request` header that Funnel adds to traffic from the internet: it has its
 *   own counter, so someone out there can lock the Funnel but never this Mac's own programs.
 * - `/local/*` does not exist for Funnel traffic (404), whatever token comes with it.
 *
 * Tokens are never logged or echoed, and error answers do not say why a token was refused.
 */
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { LOCAL_CLIENT_PREFIX } from '../../core/security/local-client.js';
import { loadSettings } from '../../core/settings.js';
import { createHaversackServer } from './server.js';
/** The address the server binds to. Never anything else. */
const LISTEN_HOST = '127.0.0.1';
/** Host names that are always accepted. */
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];
/**
 * Header that Tailscale Funnel adds to every request that arrives from the internet (checked on
 * Tailscale 1.104: present through the public URL, absent for a local request).
 */
const FUNNEL_HEADER = 'tailscale-funnel-request';
/** Addresses a connection from this machine can have. */
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
/** Sends a JSON answer. */
function sendJson(res, status, body, headers = {}) {
    const text = JSON.stringify(body);
    res.writeHead(status, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(text),
        'cache-control': 'no-store',
        ...headers,
    });
    res.end(text);
}
/** A JSON-RPC style error, for answers on `/mcp`. */
function rpcError(res, status, code, message) {
    sendJson(res, status, { jsonrpc: '2.0', error: { code, message }, id: null });
}
/** The first value of a header. */
function headerValue(value) {
    return Array.isArray(value) ? value[0] : value;
}
/** True when the request came in through the public Funnel and not from this machine. */
function viaFunnel(req) {
    return req.headers[FUNNEL_HEADER] !== undefined;
}
/** The token in `Authorization: Bearer <token>`, or `null`. */
function bearerToken(req) {
    const match = /^Bearer\s+(\S+)$/i.exec(headerValue(req.headers.authorization) ?? '');
    return match?.[1] ?? null;
}
/** The host name in a `Host` header, without the port, in lower case. */
function hostName(header) {
    const match = /^(\[[^\]]+\]|[^:]+)(?::\d+)?$/.exec((header ?? '').trim().toLowerCase());
    return match?.[1] ?? null;
}
/** Reads a body, or `null` when it is bigger than `max` bytes. */
async function readBody(req, max) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
        size += piece.length;
        if (size > max) {
            return null;
        }
        chunks.push(piece);
    }
    return Buffer.concat(chunks);
}
/** Starts the server. It is ready to accept connections when this resolves. */
export async function startHttpServer(options) {
    const { root, store, index, registry } = options;
    const now = options.now ?? Date.now;
    const idleMs = options.idleMs ?? 30 * 60_000;
    const maxBody = options.maxBodyBytes ?? 1024 * 1024;
    const failureLimit = options.failureLimit ?? 10;
    const failureWindowMs = options.failureWindowMs ?? 5 * 60_000;
    const reportError = options.onError ?? (() => undefined);
    const allowedHosts = new Set([
        ...LOCAL_HOSTS,
        ...(options.publicHosts ?? []).map((host) => host.toLowerCase()),
    ]);
    const sessions = new Map();
    // One door per source, so failures from the internet never lock out this Mac.
    const doors = {
        funnel: { failures: [], lockedUntil: 0 },
        local: { failures: [], lockedUntil: 0 },
    };
    const doorFor = (req) => viaFunnel(req) ? doors.funnel : doors.local;
    /** Counts a refused request, and locks that source's door after too many. */
    async function recordFailure(req) {
        const door = doorFor(req);
        const at = now();
        door.failures = [...door.failures.filter((time) => at - time < failureWindowMs), at];
        if (door.failures.length >= failureLimit) {
            door.lockedUntil = at + failureWindowMs;
            door.failures = [];
        }
        // Who is unknown, and the token is never written: only the fact that a request was refused.
        // Awaited, so the line exists by the time the client sees the 401.
        await options.audit?.record({ event: 'auth_failed', client: '-', outcome: 'unauthorized' }, reportError);
    }
    /** Closes a session and forgets it. */
    async function closeSession(id) {
        const session = sessions.get(id);
        if (session === undefined) {
            return;
        }
        sessions.delete(id);
        await session.server.close().catch(reportError);
    }
    async function sweep() {
        let active = null;
        try {
            active = new Set((await registry.list()).filter((c) => c.revoked === undefined).map((c) => c.id));
        }
        catch (error) {
            reportError(error); // Idle sessions are still closed below.
        }
        for (const [id, session] of [...sessions]) {
            const revoked = active !== null && !active.has(session.clientId);
            if (revoked || now() - session.lastSeen > idleMs) {
                if (revoked) {
                    await options.audit?.record({ event: 'client_revoked', client: session.clientName, outcome: 'session_closed' }, reportError);
                }
                await closeSession(id);
            }
        }
    }
    /** Opens a session for an authenticated client and answers its `initialize` request. */
    async function openSession(req, res, body, client) {
        // Read per session, so a changed surname applies to new sessions without a restart.
        const { personas } = await loadSettings(root);
        const server = createHaversackServer({
            personas,
            root,
            store,
            index,
            actor: `agent:${client.name}`,
            scopes: client.scopes,
            ...(options.audit === undefined ? {} : { audit: options.audit }),
            ...(options.conversations === undefined ? {} : { conversations: options.conversations }),
        });
        const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (id) => {
                sessions.set(id, {
                    server,
                    transport,
                    clientId: client.id,
                    clientName: client.name,
                    lastSeen: now(),
                });
            },
        });
        // Set before `connect`, which keeps it and adds its own.
        transport.onclose = () => {
            if (transport.sessionId !== undefined) {
                sessions.delete(transport.sessionId);
            }
        };
        await server.connect(transport);
        await transport.handleRequest(req, res, body);
        if (transport.sessionId === undefined) {
            await server.close().catch(reportError); // The handshake failed: nothing to keep.
        }
    }
    /**
     * Checks the door lock and the token. Answers 429 or 401 itself and returns `null` when the
     * request must not go on.
     */
    async function authenticate(req, res) {
        const door = doorFor(req);
        if (now() < door.lockedUntil) {
            const seconds = Math.ceil((door.lockedUntil - now()) / 1000);
            sendJson(res, 429, { error: 'too_many_attempts' }, { 'retry-after': String(seconds) });
            return null;
        }
        const token = bearerToken(req);
        const client = token === null ? null : await registry.verify(token);
        if (client === null) {
            await recordFailure(req);
            sendJson(res, 401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer' });
            return null;
        }
        return client;
    }
    /** `/local/sync` and `/local/reindex`: only from this machine, only with the local token. */
    async function handleLocal(action, path, req, res) {
        // Funnel traffic looks local (it arrives from 127.0.0.1), so the header is what keeps these
        // routes off the internet. Answered as if they did not exist, before any token check.
        if (viaFunnel(req)) {
            sendJson(res, 404, { error: 'not_found' });
            return;
        }
        const isStatus = path === '/local/status';
        if (req.method !== 'POST' && !(isStatus && req.method === 'GET')) {
            sendJson(res, 405, { error: 'method_not_allowed' }, { allow: isStatus ? 'GET, POST' : 'POST' });
            return;
        }
        const client = await authenticate(req, res);
        if (client === null) {
            return;
        }
        // Both conditions are needed: a phone's token is not enough, and neither is a local request
        // without the local token. (Through Tailscale every request looks local, so the token
        // is the real proof.)
        if (!client.name.startsWith(LOCAL_CLIENT_PREFIX) ||
            !LOOPBACK.has(req.socket.remoteAddress ?? '')) {
            await recordFailure(req);
            sendJson(res, 401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer' });
            return;
        }
        if (path === '/local/conversations') {
            await handleConversations(action, req, res);
            return;
        }
        if (isStatus) {
            sendJson(res, 200, {
                pid: process.pid,
                port: http.address().port,
                sessions: sessions.size,
            });
            return;
        }
        try {
            if (path === '/local/sync') {
                sendJson(res, 200, await action.sync());
                return;
            }
            let rebuild = false;
            const raw = await readBody(req, maxBody);
            if (raw !== null && raw.length > 0) {
                try {
                    rebuild = JSON.parse(raw.toString('utf8')).rebuild === true;
                }
                catch {
                    sendJson(res, 400, { error: 'bad_json' });
                    return;
                }
            }
            sendJson(res, 200, await action.reindex(rebuild));
        }
        catch (error) {
            reportError(error);
            sendJson(res, 500, {
                error: 'failed',
                message: error instanceof Error ? error.message : String(error),
            });
        }
    }
    /** `/local/conversations`: the user's own commands on saved conversations. */
    async function handleConversations(action, req, res) {
        const actions = action.conversations;
        const raw = await readBody(req, maxBody);
        let request;
        try {
            request = JSON.parse(raw?.toString('utf8') ?? '');
        }
        catch {
            sendJson(res, 400, { error: 'bad_json' });
            return;
        }
        if (actions === undefined) {
            sendJson(res, 404, { error: 'not_found' });
            return;
        }
        const text = (value) => (typeof value === 'string' ? value : '');
        try {
            switch (request.action) {
                case 'status':
                    sendJson(res, 200, await actions.status());
                    return;
                case 'export':
                    sendJson(res, 200, await actions.export());
                    return;
                case 'backup':
                    sendJson(res, 200, await actions.backup(text(request.file)));
                    return;
                case 'preview':
                    sendJson(res, 200, await actions.preview(text(request.id)));
                    return;
                case 'remove':
                    sendJson(res, 200, await actions.remove(text(request.id)));
                    return;
                default:
                    sendJson(res, 400, { error: 'unknown_action' });
            }
        }
        catch (error) {
            reportError(error);
            sendJson(res, 500, {
                error: 'failed',
                message: error instanceof Error ? error.message : String(error),
            });
        }
    }
    /** `/mcp`: the MCP endpoint. */
    async function handleMcp(req, res) {
        if (req.method !== 'POST' && req.method !== 'GET' && req.method !== 'DELETE') {
            sendJson(res, 405, { error: 'method_not_allowed' }, { allow: 'POST, GET, DELETE' });
            return;
        }
        const client = await authenticate(req, res);
        if (client === null) {
            return;
        }
        let body;
        if (req.method === 'POST') {
            const declared = Number(headerValue(req.headers['content-length']) ?? 0);
            const raw = declared > maxBody ? null : await readBody(req, maxBody);
            if (raw === null) {
                res.setHeader('connection', 'close');
                res.once('finish', () => {
                    req.destroy();
                });
                sendJson(res, 413, { error: 'body_too_large' });
                return;
            }
            try {
                body = JSON.parse(raw.toString('utf8'));
            }
            catch {
                rpcError(res, 400, -32700, 'The body is not valid JSON.');
                return;
            }
        }
        const sessionId = headerValue(req.headers['mcp-session-id']);
        if (sessionId !== undefined) {
            const session = sessions.get(sessionId);
            // Someone else's session answers like one that does not exist.
            if (session?.clientId !== client.id) {
                rpcError(res, 404, -32001, 'Session not found.');
                return;
            }
            session.lastSeen = now();
            await session.transport.handleRequest(req, res, body);
            return;
        }
        if (req.method !== 'POST') {
            rpcError(res, 400, -32000, 'Missing Mcp-Session-Id header.');
            return;
        }
        if (!isInitializeRequest(body)) {
            rpcError(res, 400, -32000, 'Start with an initialize request.');
            return;
        }
        await openSession(req, res, body, client);
    }
    const http = createServer((req, res) => {
        if (options.accessLog !== undefined) {
            const log = options.accessLog;
            res.once('finish', () => {
                const path = (req.url ?? '').split('?')[0] ?? '';
                const agent = headerValue(req.headers['user-agent'])
                    ?.replaceAll(/[^\x20-\x7e]/g, '')
                    .slice(0, 60);
                log(`${req.method ?? '-'} ${path.slice(0, 100)} ${String(res.statusCode)} ua=${agent ?? '-'}`);
            });
        }
        void (async () => {
            try {
                // Only names that point at this server are served: a page on another site cannot
                // reach it through a rebinding trick.
                const host = hostName(headerValue(req.headers.host));
                if (host === null || !allowedHosts.has(host)) {
                    sendJson(res, 403, { error: 'forbidden_host' });
                    return;
                }
                const path = new URL(req.url ?? '/', 'http://localhost').pathname;
                if (path === '/healthz' && req.method === 'GET') {
                    sendJson(res, 200, { ok: true });
                }
                else if (path === '/mcp') {
                    await handleMcp(req, res);
                }
                else if (options.local !== undefined &&
                    (path === '/local/sync' ||
                        path === '/local/reindex' ||
                        path === '/local/status' ||
                        path === '/local/conversations')) {
                    await handleLocal(options.local, path, req, res);
                }
                else {
                    sendJson(res, 404, { error: 'not_found' });
                }
            }
            catch (error) {
                reportError(error);
                if (!res.headersSent) {
                    sendJson(res, 500, { error: 'server_error' });
                }
                else {
                    res.end();
                }
            }
        })();
    });
    const timer = setInterval(() => {
        void sweep();
    }, options.sweepMs ?? 60_000);
    timer.unref();
    await new Promise((resolve, reject) => {
        http.once('error', reject);
        http.listen(options.port, LISTEN_HOST, () => {
            http.off('error', reject);
            resolve();
        });
    });
    return {
        port: http.address().port,
        sessionCount: () => sessions.size,
        sweep,
        async close() {
            clearInterval(timer);
            for (const id of [...sessions.keys()]) {
                await closeSession(id);
            }
            await new Promise((resolve) => {
                http.close(() => {
                    resolve();
                });
                http.closeAllConnections();
            });
        },
    };
}
//# sourceMappingURL=http.js.map