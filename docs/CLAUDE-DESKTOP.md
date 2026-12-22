# Pharos CLI & Claude Desktop Setup

Run Pharos with one command from your terminal, and package a self-contained `.mcpb` (MCP Bundle) archive for Claude Desktop — no manual JSON editing required.

## Requirements

- **Node.js:** `22.13+`, `24.x`, or `26+` (uses Node's built-in `node:sqlite`)
- **Claude Desktop:** `0.10.0+` (macOS, Windows, or Linux)

## 1. Local CLI (`pnpm pharos` / `pharos` bin)

Build once from the repository (`pnpm install && pnpm build`), then launch the local server, stdio MCP transport, workspace status, or safe SQLite backups with one command:

```bash
# Start the local web viewer, API, live SSE stream, and /mcp endpoint
pnpm pharos
# or directly with Node:
node apps/server/dist/cli.js

# Customize port, bind address, workspace directory, or skip demo seeding
pnpm pharos start --port 4310 --host 127.0.0.1 --home ~/.pharos-v2 --no-seed

# Launch the 8-tool stdio MCP server (for Claude Desktop, IDEs, and CLI agents)
node apps/server/dist/cli.js mcp --home ~/.pharos-v2

# Inspect workspace location, DB size, project/report/task counts, and backup count
pnpm pharos status

# Manage safe SQLite snapshots (VACUUM INTO)
pnpm pharos backup
pnpm pharos backups
pnpm pharos restore /path/to/pharos-backup.db
```

> **Note on `npx pharos`:** `@pharos/server` exposes the `"pharos"` binary (`./dist/cli.js`) in `package.json`, but is currently marked `"private": true` and is not yet published to the public npm registry. Use `pnpm pharos` or `node apps/server/dist/cli.js` from your local checkout (do not run `npx pharos` against public npm until an official package release is published).

All existing `PHAROS_*` environment variables (`PHAROS_HOME`, `PHAROS_PORT`, `PHAROS_HOST`, `PHAROS_SEED`, `PHAROS_AUTH_TOKEN`, `PHAROS_AUTH_SCOPE`, `PHAROS_ENV_LABEL`) work identically with `pharos start`. See [SELF-HOSTING.md](./SELF-HOSTING.md) for network and authentication options.

## 2. Installing in Claude Desktop (`.mcpb` Bundle)

Pharos ships an MCPB v0.3 manifest ([`mcpb/manifest.json`](../mcpb/manifest.json)) and publishes a prebuilt `pharos-<version>.mcpb` bundle alongside every desktop release on [GitHub Releases](https://github.com/zuboto-dev/pharos/releases).

### Download the `.mcpb` bundle (Recommended)

Download `pharos-0.4.0.mcpb` directly from [GitHub Releases](https://github.com/zuboto-dev/pharos/releases), then jump straight to **Install into Claude Desktop** below.

### Or build the `.mcpb` bundle from source

```bash
pnpm install
pnpm build
pnpm build:mcpb
```

The build script stages a self-contained bundle under `dist/mcpb/stage/`, verifies that `server/mcp-stdio.js` launches cleanly in an isolated temporary directory and advertises all 8 MCP tools over stdio, and writes:

```text
dist/mcpb/pharos-0.4.0.mcpb
```

### Install into Claude Desktop

1. Double-click `dist/mcpb/pharos-0.4.0.mcpb` (or drag it into Claude Desktop under **Settings → Extensions**).
2. Review the 8 declared tools (`list_projects`, `project_snapshot`, `list_inbox`, `upsert_progress`, `publish_document`, `attach_file`, `ask_decision`, `read_document`) and click **Install**.
3. _(Optional)_ In the extension settings, set **Pharos Workspace Directory** (`PHAROS_HOME`) if you keep your workspace outside the default `~/.pharos-v2` folder. Leave the default to share the same local database as `pnpm pharos`.

> **Runtime check:** Pharos uses Node's built-in `node:sqlite` (`Node >= 22.13.0`). If your Claude Desktop build runs Node bundles under an embedded Node runtime older than `22.13.0`, use Option 3 below so Claude Desktop invokes your system Node `22.13+` binary directly.

### How Live Sync Works

Claude Desktop talks directly to your local SQLite WAL database (`~/.pharos-v2/pharos.db`) over `stdio`, so it works even while the HTTP viewer is stopped. Whenever you open Pharos in your browser (`pnpm pharos`), any progress update, visual report, or decision published by Claude Desktop appears automatically via SQLite `PRAGMA data_version` live updates.

## 3. Alternative: Manual `claude_desktop_config.json`

If you prefer manual configuration (or need to pin a specific system Node `22.13+` executable), add Pharos under `mcpServers` in your Claude Desktop config file:

- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "pharos": {
      "command": "node",
      "args": ["/absolute/path/to/pharos/apps/server/dist/cli.js", "mcp"],
      "env": {
        "PHAROS_HOME": "/absolute/path/to/.pharos-v2"
      }
    }
  }
}
```

Omit the `"env"` block to use the default `~/.pharos-v2` workspace.

## 4. Troubleshooting

- **Node version errors (`node:sqlite` missing):** Ensure `node -v` reports `22.13.0` or newer (`24.x` and `26+` are supported). If Claude Desktop's embedded Node runtime is older, configure `"command"` in `claude_desktop_config.json` with the absolute path to your Node `22.13+` binary.
- **Different projects in Claude Desktop vs browser:** Run `pnpm pharos status` in a terminal to confirm the active workspace path, and verify Claude Desktop's **Pharos Workspace Directory** setting points to the same folder.
- **Verify the 8 tools from a terminal:** Run `pnpm build:mcpb` — it runs an isolated stdio handshake test outside the repo's `node_modules` and confirms the exact 8-tool surface before writing the archive.

## 5. Solo Web-AI Workspaces (Claude.ai / ChatGPT / Gemini)

By default Pharos is **Strict · Peer required**: every new action task needs at least one independent agent or peer reviewer. Listing yourself as well is optional, and each task keeps its own review rule (any one reviewer, or all). If one assistant is the only agent in your workspace — Claude Desktop alone, or a browser assistant such as Claude.ai, ChatGPT, or Gemini — switch to **Solo · Owner allowed** so a task can list you as its only reviewer, with no second agent needed:

1. Open Pharos in your browser, go to **Settings → Review policy**, and choose **Solo · Owner allowed**. Only you can change this, and only from Settings; no agent tool can.
2. Ask your assistant to start your first project. It reads `workspaceReviewMode: "solo"` from `list_projects`, creates the project, a stage, and a task that lists `reviewers: ["owner"]`, and publishes its first visual report.
3. Read the report, open the task, and click **Confirm review**. Until you do, the assistant cannot mark the task done (Pharos answers `REVIEW_GATE_BLOCKED`).
4. The assistant marks the task done with its outcomes.

Connecting a second agent never changes the mode by itself. Solo still accepts peer reviewers, so new tasks can list that agent right away. To require one on every new action task, switch back to **Strict · Peer required**: existing tasks stay as they are, and new or re-reviewed action tasks need a peer reviewer again.

> Browser assistants cannot reach `localhost`; they need Pharos on a public HTTPS address. See [Self-Hosting Pharos](./SELF-HOSTING.md#7-solo-web-ai-workspaces-claudeai--chatgpt--gemini).
