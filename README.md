# Haversack

**One repository. Multiple agents. Shared knowledge. Evolving capabilities.**

Haversack is a persistent, agent-independent personal knowledge and Skills layer. Your knowledge lives
as Markdown files in a Git repository; AI agents (Claude first) reach it through an MCP server.

> Status: **Phase 1 done** (storage, Git, index, secret scanning, watcher, CLI, inbox and Git sync). Phase 2 started: the MCP server (stdio) works. See [Roadmap](#roadmap).
> Spec: Haversack Product & Technical Specification v0.3.

## How it will feel

Ask your agent:

> Haversack, where is the place I was planning to travel next year?

The MCP server sends short instructions to the agent at connection time
([`src/adapters/mcp/server-instructions.ts`](src/adapters/mcp/server-instructions.ts)). They tell it that a message
addressed to "Haversack" means: search the knowledge base first, then answer from the documents found
and cite them. The fixture note `knowledge/notes/travel-plans-2027.md` is the test case for exactly
this question.

Personas carry "Haversack" as their surname, so saying a full name wakes Haversack and calls that
persona in one go (`<name>` is any persona of yours):

> <name> Haversack, what did we decide about the domain?

## Requirements

- Node.js ≥ 22
- pnpm ≥ 10
- Git

## Install

Haversack runs on your own machine (macOS or Linux). Install straight from GitHub, no registry needed:

```bash
# --allow-remote=root: npm 12 refuses URL installs (EALLOWREMOTE) unless you allow the package you name
npm install -g --allow-remote=root https://github.com/ruco-dev/haversack/tarball/main   # gives you the `haversack` command
haversack init ~/haversack-data            # creates your private notes repository
haversack help
```

Your notes live in their own Git repository (`~/haversack-data`), separate from this code, so you can
keep them private and back them up wherever you like. Telemetry: there is none.

## Setup (to work on the code)

```bash
pnpm install
pnpm check     # typecheck + lint + format check + tests
pnpm build     # compile to dist/
pnpm dev help  # run the CLI from source
```

## Project layout

```
src/
├── mcp/           MCP server: tools/, resources/, prompts/, server-instructions.ts
├── storage/       Markdown I/O, atomic writes, Git revisions, ULIDs, file watcher
├── knowledge/     Documents, search, context, relations
├── instructions/  Instruction resolver (restrictions flow down, preferences by specificity)
├── skills/        Agent Skills: discovery, validation, trust lifecycle, script hashes
├── indexing/      Derived SQLite/FTS5 index (always rebuildable)
├── security/      Client tokens, permissions, privacy ceilings, secret scanning
├── audit/         Append-only operation log
└── cli/           `haversack` command
test/
├── fixtures/repo/ A small, fictional Haversack repository used by all tests
└── fixtures.test.ts  Guards the fixtures themselves
```

Unit tests sit next to the code they test (`*.test.ts`).

## The fixture repository

`test/fixtures/repo/` is a complete example of the repository format (spec §3), with fictional
data. It deliberately contains the cases later code must handle:

| Fixture                                              | Why it exists                                            |
| ---------------------------------------------------- | -------------------------------------------------------- |
| `knowledge/notes/travel-plans-2027.md`               | The "Haversack, where is the place…" acceptance question |
| `knowledge/notes/owner-contact-example.md`           | `privacy: client` document for privacy-ceiling tests     |
| `knowledge/notes/broken-frontmatter.md`              | Invalid YAML: must be indexed as invalid, not crash      |
| `knowledge/notes/haversack-architecture.md`          | Unknown field `review_note` that updates must keep       |
| `instructions/general/no-owner-phone-public.md`      | A restriction                                            |
| `instructions/domains/…` + `instructions/projects/…` | Two conflicting preferences on the same topic            |
| `skills/property-valuation/`                         | Agent-created draft Skill with a hashed script           |
| `skills/proposal-writing/`                           | User-written, active Skill                               |

## Roadmap

Phase 1 – Foundation:

- [x] **Step 1** Scaffold: TypeScript strict, pnpm, Vitest, ESLint, Prettier, module layout, fixtures
- [x] **Step 2** Zod schemas for documents and SKILL.md; ULIDs; unknown fields preserved
- [x] **Step 3** Filesystem + Markdown I/O: atomic writes, revision-checked updates, archive to `.trash/`
- [x] **Step 4** Git layer: one commit per write, restore, human edits committed as `user`
- [x] **Step 5** SQLite/FTS5 index and `haversack reindex`
- [x] **Step 6** File watcher and secret scanning
- [x] **Step 7** CLI: `init`, `search`, `inbox add|list`, `sync`, `remote set`, `reindex`, `status`; Git sync with a private remote

Phase 2 connects Claude over MCP (stdio) with a per-client token.

## Decisions

- Haversack stays separate from flowdeck.
- First agent: Claude.

## Using the CLI

```sh
pnpm build && pnpm link --global          # or: pnpm dev <command>
haversack init ~/haversack-data                 # folders + Git repository
haversack remote set git@github.com:you/haversack-data.git   # a PRIVATE repository
haversack sync                               # save local edits, exchange with the remote, reindex
haversack inbox add "ideia solta"            # or: pbpaste | haversack inbox add, or --file <path>
haversack search "viagem japao" --json
haversack status
```

- The repository is found from `--repo`, `$HAVERSACK_REPO`, or the nearest parent folder with `.git` and `knowledge/`.
- Exit codes: 0 done, 1 failed, 2 needs attention (sync conflict, a file held back for a secret, unreadable files).
- `inbox add` refuses text that looks like a secret (`--allow-secrets` overrides). Non-text files go to `attachments/` with a pointer note in `inbox/`.
- Client (RGPD) data should not be sent to GitHub by default; a `sync.exclude` by privacy class is planned.

## Connecting Claude (MCP)

`haversack mcp` serves the repository over standard input/output. Add it to Claude Desktop
(`~/Library/Application Support/Claude/claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "haversack": {
      "command": "node",
      "args": [
        "/Users/<you>/projects/haversack/dist/adapters/cli/index.js",
        "mcp",
        "--repo",
        "/Users/<you>/haversack-data"
      ]
    }
  }
}
```

or to Claude Code: `claude mcp add haversack -- node <path>/dist/adapters/cli/index.js mcp --repo <data folder>`.
Run `pnpm build` after code changes. Tools: `knowledge_search`, `knowledge_get`, `knowledge_create`,
`knowledge_update`, `inbox_list`, `inbox_read`, `skills_search`, `skills_get`, `tags_list`, `persona_list`, `persona_get`.

Personas are Markdown files in `personas/<name>.md`, written by you; agents can only read them.
Call one by its full name, "<name> Haversack", or with "Haversack, chama a <nome>". For the rest of
that chat the first name is enough, and another persona's first name switches. In a new chat a
first name alone calls nobody. Noticing the name is up to the agent, which follows the
instructions the server sends; see `docs/specs/persona-full-names.md`.

The surname can be changed in `config/settings.yaml` of your data repository (new sessions pick it
up, no restart needed):

```yaml
personas:
  surname: Haversack # 2 to 30 letters, spaces, hyphens or apostrophes
  heard_as: [] # other ways voice dictation writes your surname, at most 10
```

A value that cannot be used falls back to the default, and `haversack status` says why.

Documents live directly in `knowledge/` and are organised by tags: Portuguese, singular, lower
case, 2 to 5 per document. The server refuses subfolders and more than 5 tags, and reuses the
spelling already in use.

Server-side rules: agents only see `public` and `personal` documents; every write is committed as
`agent:<client>` and marked `origin: agent`; updates need the revision that was read; text with
secrets is refused; agents can only create under `knowledge/` and cannot widen privacy.

## Serving over HTTP (other devices)

`haversack serve` serves the same tools over HTTP, for clients that cannot start a process (the
phone, OpenCode…). It listens on `127.0.0.1` only (default port 8790); reach it from other
devices through Tailscale. Every client needs its own token:

```sh
haversack client add claude-mobile --read-only   # prints the token once; it is not stored
haversack client list
haversack client revoke claude-mobile            # takes effect on the next request
haversack serve --repo ~/haversack-data --port 8790 --public-host <name>.ts.net
```

Clients send `Authorization: Bearer <token>` to `/mcp`. A read-only client is not even offered
the write tools; writes are attributed to `agent:<client name>`. `GET /healthz` answers
`{"ok":true}` without a token. After 10 refused requests in 5 minutes the server answers 429
for 5 minutes. See `docs/specs/phase-2b-remote-access.md` for the full design.

### Conversation memory

Haversack also keeps past conversations, so an assistant can pick up where the last one stopped. They
live in their own SQLite database, **outside the repository** (`~/.local/share/haversack/conversations.db`,
or `$HAVERSACK_DATA_DIR`): never committed, never pushed to GitHub. Agents get five tools
(`conversations_list`, `conversation_save`, `conversations_search`, `conversation_get`,
`conversations_recent`); a read-only client can read but not save. Your own commands:

```sh
haversack conversations status                 # how much is kept, and where
haversack conversations backup <file>          # a private copy of the database (never overwrites)
haversack conversations export [--json]        # everything, as text or JSON
haversack conversations delete <id> [--yes]    # shows what goes; --yes deletes, for good
```

The database is the only copy (no Git history), so back it up. Design:
`docs/specs/conversation-memory.md`.

### One writer

While `haversack serve` runs it holds `<repo>/.haversack/server.lock` (pid, port, start time) and is the
only process that changes the repository. A second `serve` is refused; a lock left by a crashed
process is taken over. In the meantime:

- `haversack mcp` (Claude Desktop) becomes a bridge that forwards to the server.
- `haversack sync` and `haversack reindex` ask the server to do the work.

Both use the local client `local-<host name>`, created on first `serve`, whose token is kept in
`<repo>/.haversack/local-token` (git-ignored, mode 0600). Writes made through the bridge are therefore
attributed to `agent:local-<host name>`. Names starting with `local-` cannot be created with
`haversack client add`. Without a server, everything works in-process as before.

### Audit log

Every tool call, refused request and revocation is recorded in
`<repo>/.haversack/audit/YYYY-MM.jsonl` (local, git-ignored, mode 0600). A line holds the time, the
client, the tool, the repository path (if any), the outcome and the duration. It never holds
document text, search queries or tokens.

```sh
haversack audit                          # the last 50 entries
haversack audit --client claude-mobile --last 20
haversack audit --json
```

### Background service (macOS and Linux)

```sh
haversack service install [--repo ~/haversack-data] [--port 8790] [--public-host <name>.ts.net]
haversack service status
haversack service uninstall
```

`install` writes `~/Library/LaunchAgents/dev.haversack.plist` and loads it: the server starts at
login and is restarted if it stops (at most every 30 seconds). Logs go to
`~/Library/Logs/haversack/out.log` and `err.log`. `status` shows what launchd says (state, pid) and,
asking the server itself, its port and open sessions.

- The agent is **per user**: it runs only while that user is logged in.
- For remote access the Mac must not sleep: System Settings > Energy (prevent automatic sleeping
  when the display is off; "Wake for network access" helps).
- The plist stores the absolute paths of `node` and of `dist/adapters/cli/index.js`. If you move the code
  folder, or reinstall Node somewhere else, run `haversack service install` again.
- Stop a server you started by hand (Ctrl+C) before installing: only one server may hold the
  repository.

On **Linux** the same three commands write a systemd _user_ unit (`~/.config/systemd/user/haversack.service`)
and enable it, so the server starts at login and restarts if it stops. Logs: `journalctl --user -u haversack`.
To keep it running at boot without logging in, run once `sudo loginctl enable-linger $USER`.
The unit stores the absolute paths of `node` and of the entry point: run `haversack service install`
again if you move them.

For the phone and other devices (Tailscale Funnel, connector, checklist, in Portuguese) see
`docs/remote-access.md`.

The server prints one line per request to its output (`out.log` when run as a service): time,
method, path without query string, status and the client's program name. It never prints
tokens, headers or bodies.

## Contributing

Issues and pull requests are welcome. Run `pnpm check` before you open one. The core (`src/core`)
must stay independent of every way of reaching it (`src/adapters`): an architecture test enforces it.

## License

[MIT](LICENSE) © Alexandre Ruco
