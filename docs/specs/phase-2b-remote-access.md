# Haversack Phase 2b: remote access from several devices

Status: ready for implementation · Author: Claude Opus 5.5 with Alexandre Ruco · 2026-12-11
Implementer: read this whole file first, then the README. Work step by step; one commit per step.

## 1. Goal

Use the same Haversack (same data repository, same personas, e.g. Jane) from the Mac, the phone
and other computers, with the Mac as the only server ("option B").

- The Mac keeps the only working copy of `~/haversack-data`. GitHub stays a backup (`haversack sync`).
- Every client (Claude Desktop, Claude Code, Claude mobile, OpenCode, later an Ollama front end)
  talks MCP to **one** Haversack process on the Mac.
- It must keep working with no internet for clients on the Mac itself and on the home Wi‑Fi
  (contingency: a local model through Ollama). Nothing in this phase may depend on a cloud
  service to run.

## 2. Non-goals (this phase)

- Hosting on a VPS. Multi-user. Mobile-side caching or offline copies.
- The Ollama front end itself (Phase 2c). This phase only makes it possible.
- Changing what agents may see or write. All current server-side rules stay as they are.

## 3. Decisions already taken

| Decision                              | Choice                                                                                                                                                                                                                 |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where the server runs                 | The Mac, as a background service                                                                                                                                                                                       |
| Private network                       | Tailscale (tailnet) for the user's own devices                                                                                                                                                                         |
| Public endpoint for Claude connectors | Tailscale Funnel. Claude's custom connectors are called from Anthropic's cloud, not from the phone, so a tailnet-only address is not reachable by Claude mobile                                                        |
| Persona on every device               | Already true: personas are files in the repo, served by `persona_get`                                                                                                                                                  |
| Writers                               | Exactly one process writes the repository (see Step 3)                                                                                                                                                                 |
| Port                                  | `8790` (8787 is taken by `dsh web`, 8765 by the flowdeck HTTP server)                                                                                                                                                  |
| Funnel layout                         | Funnel `:443 /` already proxies the flowdeck server (`127.0.0.1:8765`). Haversack gets its **own Funnel port, 8443**: `https://example-macbook.tailnet-name.ts.net:8443/mcp`. Do not touch the existing `:443` mapping |
| Claude connector auth                 | The user's account has "Sign-in method: API key", sent as `Authorization: Bearer` (seen 2026-12-11). **Step 7 (OAuth) is not needed**                                                                                  |
| Phone scope                           | `claude-mobile` starts **read-only**; write access later, by the user's decision                                                                                                                                       |

Facts checked on 2026-12-11 (claude.com docs): custom connectors support OAuth, or "No sign-in"
plus **Request headers** with a fixed credential (e.g. `Authorization: Bearer …`). Request
headers are in beta for a limited set of organizations. Claude Desktop config and Claude Code
can always send a header. MCP tunnels exist but are Enterprise-only: not usable here.

## 4. Architecture

```
 Claude Desktop ─stdio─► haversack mcp (bridge) ─┐
 Claude Code / OpenCode ─HTTP (localhost) ────┤
 Phone / laptop on tailnet ─HTTPS (tailscale serve) ─┤──► haversack serve  (127.0.0.1:8790, /mcp)
 Claude mobile / claude.ai ─HTTPS (tailscale funnel) ┘        │  one process, one writer
                                                               ├─ DocumentStore + Git
                                                               ├─ SearchIndex (SQLite)
                                                               └─ RepositoryWatcher
```

`haversack serve` listens on 127.0.0.1 only. Tailscale terminates TLS on the Mac and forwards to it.
Nothing ever binds to 0.0.0.0.

## 5. Steps

Each step: code + tests + README section, `pnpm check` green, one commit. Do not push without
the user's OK. Commit trailer as the session reminder says.

### Step 1: Client registry and tokens

- New module `src/security/clients.ts`.
- Registry file **outside the data repository** (it must never reach GitHub):
  `~/.config/haversack/clients.json`, created with mode `0600`, folder `0700`. Override with
  `$HAVERSACK_CONFIG_DIR` (tests use a temp dir).
- Entry: `{ id, name, scopes: ["read"] | ["read","write"], tokenHash, created, lastUsed?, revoked? }`.
  `name` is a slug (`claude-mobile`, `opencode-mac`); it becomes the actor `agent:<name>`.
- Token: `skw_` + 32 random bytes, base64url. Store only `sha256(token)`. Show the token once.
  Compare hashes with `crypto.timingSafeEqual`.
- CLI: `haversack client add <name> [--read-only]`, `haversack client list` (never prints tokens),
  `haversack client revoke <name>`. Exit codes as the existing CLI.
- Tests: create/verify/revoke, wrong token, revoked token, file permissions, `lastUsed` updated
  at most once a minute (avoid a write per request).

### Step 2: `haversack serve` (Streamable HTTP)

- Command `haversack serve [--repo] [--port 8790] [--public-host <name>]`. Host is always
  `127.0.0.1`.
- Use the SDK's `StreamableHTTPServerTransport` (SDK 1.32.x is installed; `express` 5 is already
  a dependency of the SDK, add it as a direct dependency if used). Endpoint `POST/GET/DELETE /mcp`.
- **Stateful sessions**: one `McpServer` per session, built by `createHaversackServer`, all sharing
  the single store, index and watcher of the process. Idle sessions closed after 30 minutes.
- Refactor `createHaversackServer(deps)` to take `actor: string` and `scopes` instead of reading the
  client name from the handshake. stdio keeps today's behaviour by passing
  `actorFor(clientName)` (keep `actorFor` and its tests).
- `read` scope: write tools (`knowledge_create`, `knowledge_update`) are **not registered**.
- Auth middleware before the transport:
  - `Authorization: Bearer <token>` → registry lookup. Missing/invalid →
    `401` with `WWW-Authenticate: Bearer` and a JSON error. No hint whether the client exists.
  - After 10 failed attempts in 5 minutes, answer `429` for 5 minutes (global counter is fine:
    behind Funnel all requests come from localhost).
- Hardening: DNS‑rebinding/host validation (SDK host header validation) allowing `127.0.0.1`,
  `localhost` and `--public-host`; JSON body limit 1 MB; no CORS headers; `GET /healthz`
  without auth returning only `{ "ok": true }`.
- Tests: use the SDK `StreamableHTTPClientTransport` against an ephemeral port: list tools with
  a write token and with a read-only token; 401 without token; 401 with revoked token; actor in
  the Git commit is `agent:<name>`; client-class documents stay invisible over HTTP (same cases
  as `server.test.ts`); wrong Host header rejected.

### Step 3: One writer per repository

- Lock file `<repo>/.haversack/server.lock` with `{ pid, port, started }` (`.haversack/` is already
  git-ignored). `serve` refuses to start if the lock belongs to a live process; stale locks
  (dead pid) are replaced.
- `haversack mcp` (stdio, used by Claude Desktop) becomes a **bridge** when a server holds the lock:
  it forwards stdio ⇄ `http://127.0.0.1:<port>/mcp` using a local client `local-<hostname>`
  whose token lives in `<repo>/.haversack/local-token` (mode `0600`, created on first use, registered
  in the registry). With no server running it keeps working in-process exactly as today.
- `haversack sync` and `haversack reindex` while a server runs: send the request to the server through
  `POST /local/sync` and `POST /local/reindex`, accepted only from `127.0.0.1` **and** with the
  local token. Without a server, run as today. `haversack inbox add` needs nothing (the watcher picks
  the file up).
- Tests: second `serve` refused; stale lock taken over; bridge round-trip; `sync` routed to the
  server.

### Step 4: Audit log

- Append-only JSON Lines in `<repo>/.haversack/audit/YYYY-MM.jsonl` (local, not synced).
- One line per tool call: `time, client, tool, path?, outcome (ok|error code), ms`. **No document
  text, no queries, no tokens.**
- Also log `auth_failed` (no token value) and `client_revoked`.
- CLI `haversack audit [--client <name>] [--last 50]`.

### Step 5: Background service (macOS)

- `haversack service install|uninstall|status` writes/removes
  `~/Library/LaunchAgents/pt.ruco.haversack.plist`: absolute node path (resolve `process.execPath`),
  `RunAtLoad`, `KeepAlive`, logs to `~/Library/Logs/haversack/{out,err}.log`, env `HAVERSACK_REPO`.
- `status` shows: running?, pid, port, repo, number of active sessions (from `/healthz`? no: from
  a local-only `/local/status` with the local token).
- Document in the README that the Mac must not sleep for remote access (Energy settings), and
  that the service is per user (works only while the user is logged in).

### Step 6: Exposure (documentation only, the user runs it)

Write `docs/remote-access.md`, a checklist in Portuguese for the user:

1. Install Tailscale on the Mac and the phone; same account.
2. Private access: `tailscale serve` HTTPS → `http://127.0.0.1:8790`. Gives
   `https://<mac>.<tailnet>.ts.net`.
3. Public access for Claude connectors: `tailscale funnel` on HTTPS port **8443** → the same
   local port, leaving the existing `:443` (flowdeck) as it is. **Verify the exact
   commands against `tailscale serve --help` / `tailscale funnel --help` on the installed
   version; do not copy flags from memory.**
4. `haversack client add claude-mobile` → token.
5. In Claude → Customize → Connectors → Add custom connector: URL
   `https://example-macbook.tailnet-name.ts.net:8443/mcp`, name `Haversack`, Sign-in method
   **API key**, paste the token, Send as **Authorization: Bearer**.
6. Claude Desktop: no change (bridge). Claude Code:
   `claude mcp add --transport http haversack http://127.0.0.1:8790/mcp --header "Authorization: Bearer <token>"`.
7. Test: on the phone, "Haversack, chama a Jane" and "Haversack, onde é que eu planeava viajar?".

### Step 7 (only if Request headers are unavailable): OAuth

Do not start without the user's go-ahead; it is the largest step.

- Single-user OAuth 2.1 authorization server in the same process, using the SDK's auth router
  (`@modelcontextprotocol/sdk/server/auth`). Support what Claude needs: protected resource
  metadata, authorization server metadata, PKCE, and either Client ID Metadata Documents or
  Dynamic Client Registration (check claude.com/docs/connectors/building/authentication at
  implementation time).
- Consent page served by Haversack: the user approves with a one-time code that `haversack` prints in
  the Mac terminal or via `haversack client approve`. No passwords stored.
- Issued access tokens map to a registry entry (`claude-mobile`), so scopes, actor, audit and
  revocation stay identical to Step 1.
- Fallback the user may choose instead (weaker, opt-in flag `--allow-path-token`): token in the
  URL path `/mcp/k/<token>`. TLS ends on the Mac, so Tailscale does not see it, but the URL is
  stored in Claude's connector settings and may show in logs. Never log paths under `/mcp/k/`.

## 6. Security rules (all steps)

1. Agents see only `public` and `personal` documents. Unchanged. `client` and `restricted`
   never leave the Mac through any transport.
2. Agents write only under `knowledge/`; personas, instructions and Skills are read-only.
3. The actor always comes from the authenticated client, never from what the client says.
4. Tokens: never in the repo, never in logs, never printed after creation.
5. Bind to 127.0.0.1 only. Remote reach exists only through Tailscale.
6. Every new endpoint requires a token, except `/healthz`.

## 7. Acceptance scenarios

| #   | Scenario                                                               | Expected                                                                      |
| --- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| R1  | Phone (Claude mobile) asks "Haversack, onde é que eu planeava viajar?" | Finds `viagem-braga-2027.md`                                                  |
| R2  | Phone: "Haversack, chama a Jane"                                       | Jane's style, same file as on the Mac                                         |
| R3  | Note created from the phone                                            | Commit by `agent:claude-mobile`, visible on the Mac at once                   |
| R4  | Revoke `claude-mobile`                                                 | Next request 401, audit line written                                          |
| R5  | Read-only client                                                       | Write tools absent from `tools/list`                                          |
| R6  | Claude Desktop while `serve` runs                                      | Works through the bridge, one writer                                          |
| R7  | Request without token / wrong Host                                     | 401 / rejected, no data                                                       |
| R8  | Internet down                                                          | Mac clients keep working; home Wi‑Fi clients reach the Mac by its LAN address |
| R9  | A `client`-class note exists                                           | Never returned over HTTP or stdio                                             |

## 8. Notes for the implementer

- The test suite is slow on the Mac when run in parallel with other work; sync tests timed out at
  the 5 s default under load. Use `--no-file-parallelism` or a longer `testTimeout` when needed,
  but do not raise timeouts in the config to hide real slowness.
- Keep comments and docstrings in the existing style (English in code, user docs in Portuguese).
- Run commands on the Mac with `/opt/homebrew/bin` in `PATH`.

## 9. Answers from the user (2026-12-11)

1. The connector dialog offers "API key" sent as `Authorization: Bearer`: use it, skip Step 7.
2. Port: not decided by the user; 8790 chosen because it is free.
3. The phone starts read-only.
