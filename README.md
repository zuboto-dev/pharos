# Pharos

**A calm, local-first progress board and visual report library for builders working with AI agents.**

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-111111?style=flat-square)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node-22.13%2B%20%7C%2024%20%7C%2026%2B-111111?style=flat-square)](./package.json)
[![Website](https://img.shields.io/badge/Website-pharos.zuboto.com-0047ff?style=flat-square)](https://pharos.zuboto.com)

[Project Site](https://pharos.zuboto.com) · [Documentation](https://pharos.zuboto.com/docs) · [Download v0.4.0](https://github.com/zuboto-dev/pharos/releases/tag/v0.4.0) · [Desktop App](./docs/DESKTOP-APP.md) · [Claude Desktop Setup](./docs/CLAUDE-DESKTOP.md) · [Self-Hosting Guide](./docs/SELF-HOSTING.md) · [Architecture Seams](./docs/ARCHITECTURE-SEAMS.md) · [Reporter Skill](./skills/pharos-reporter/SKILL.md)

<p>
  <a href="https://pharos.zuboto.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://pharos.zuboto.com/assets/readme-hero-dark.png">
      <source media="(prefers-color-scheme: light)" srcset="https://pharos.zuboto.com/assets/readme-hero-light.png">
      <img alt="Pharos — Your agents work in chaos. You decide in Pharos. Side-by-side comparison of streaming AI chat walls next to a calm Pharos workspace with live progress, proof files, and 1-click decisions." src="https://pharos.zuboto.com/assets/readme-hero-light.png">
    </picture>
  </a>
</p>

Pharos runs in one Node.js process backed by a single local SQLite database (`~/.pharos-v2/pharos.db`). AI agents publish progress, self-contained HTML/SVG visual reports, mapped source files, and structured decision cards through an exact **8-tool MCP surface** — so you can review every project in 30 seconds without walls of Markdown or chat clutter.

> **Status:** `v0.4.0` — active daily-use open-source release (Apache-2.0). Prebuilt installers for macOS, Windows, Linux, and Claude Desktop `.mcpb` are available on [GitHub Releases (`v0.4.0`)](https://github.com/zuboto-dev/pharos/releases/tag/v0.4.0).

---

## Real Work Radiates. Chat Only Scrolls.

<p>
  <a href="https://pharos.zuboto.com/#philosophy">
    <img alt="Pharos philosophy animation: one question radiates outward, findings shift plans, monolithic chat fragments across threads, and Pharos anchors progress, visual briefs, and 1-click decisions." src="https://pharos.zuboto.com/assets/readme-philosophy.gif">
  </a>
</p>

_One question never stays one. Findings shift the plan. Watch the full HD version at [pharos.zuboto.com/#philosophy](https://pharos.zuboto.com/#philosophy) ([direct MP4](https://pharos.zuboto.com/assets/pharos-philosophy.mp4))._

---

## Visual Walkthrough

### 1. Portfolio Pulse & 30-Second Scan

![Pharos Portfolio overview showing five fictional starter projects with progress bars, current phase, cutoffs, and pending decision indicators](./docs/assets/01-portfolio-overview.png)

_Captured from the built-in fictional sample workspace (`PHAROS_SEED=1`)._

### 2. Interactive Project Map

Track multi-phase projects (including 1-level subprojects), task dependencies, deadlines, ownership, and live updates over Server-Sent Events (`/api/events`). Switch between **Plan**, **Timeline**, **Dependencies**, **Evidence**, **People**, and **Workflow** map views without digging through chat transcripts.

![Interactive Project Map Timeline view for Studio Permit & Launch showing five phases, task states, open decision marker, and target cutoffs](./docs/assets/02-project-map.png)

### 3. Zero-Slop Visual Reports, Declarative Diagram Kit & Chart Kit

Agents publish self-contained HTML/CSS/SVG briefs served inside a strict Content-Security-Policy sandbox (`/reports/:docId`) with zero external network calls. Every report builds on the **Swiss Base Kit** (`.pharos-editorial`), an **8-type declarative Diagram Kit**, and a **9-type declarative Chart Kit** (with built-in **Chart / Table / Sources** switcher and local `pharos check --strict` visual gate), checked by a deterministic plain-language anti-slop linter with a 2-round self-correction signal. Reports include scroll-following section outlines (`data-section`), fill-in checklists (`data-field`), click-to-zoom images, and in-place term explanations (`data-tip` / `data-explain`).

![Swiss editorial visual report for Studio Permit & Launch in light mode showing the Connected Strip, hairline KPI metrics, compiled declarative flow diagram, and right-side section outline](./docs/assets/03-visual-report-light.png)

### 4. Structured Decisions, Dark Mode Parity & Source Map

Turn open questions into decision cards with options, trade-offs, a recommended default, and `decidedBy` provenance — right beside the report and its cited evidence. **Source Map** links tasks and reports to real files anywhere (`local`, `cloud`, `remote`, or `web`) with optional frozen local proof copies, and every workspace view and report switches cleanly between light and dark themes.

![Dark-mode Pharos Inbox alongside the open Deposit #3 Filing Timing decision side panel showing structured options, trade-offs, recommendation, linked source file, and related tasks](./docs/assets/04-decision-and-dark.png)

---

## Quick Start

### 1. Prebuilt Desktop App & Claude Desktop Extension (Zero Node.js Setup)

Download the standalone native installer for your platform from [GitHub Releases (`v0.4.0`)](https://github.com/zuboto-dev/pharos/releases/tag/v0.4.0) — macOS (`.dmg` / `.zip` for Apple Silicon and Intel), Windows (`.exe`), Linux (`.AppImage` for `x86_64` and `arm64`), and the one-click Claude Desktop `.mcpb` extension (`SHA256SUMS.txt` included). See [docs/DESKTOP-APP.md](./docs/DESKTOP-APP.md) for install and verification steps.

### 2. CLI & IDE Agents from Source (Claude Code, Codex CLI, Gemini CLI, Cursor, Windsurf, Antigravity)

**Requirements:** Node.js `22.13+`, `24.x`, or `26+` (uses built-in `node:sqlite`) and `pnpm`.

Build, configure your installed AI agents (reporting rules, `pharos-reporter` skill, and MCP endpoint), and launch the local viewer + `/mcp` server:

```bash
pnpm install
pnpm build
pnpm pharos setup
pnpm pharos
```

- **Agent setup (`pnpm pharos setup`):** Auto-detects installed clients (Antigravity, Claude Code, Codex CLI, Cursor), installs Pharos reporting rules + `pharos-reporter` skill (+ optional report reminder hook) + MCP server entries so agents publish visual briefs instead of leaving local Markdown files behind, while preserving existing MCP entries and user-edited skill folders. Supports `--dry-run`, `--agent <list>`, `--url <url>`, `--token-env <var>`, `--project <id> --dir <path>` (workspace project anchor), and `--uninstall`.
- **Local workspace & MCP endpoint:** `http://127.0.0.1:4310` (`/mcp` for Streamable HTTP)
- **Hot-reload contributor dev server:** `pnpm dev` → `http://localhost:5173` (proxies API, reports, and `/mcp` to `:4310`)
- **Build Desktop installers locally:** `pnpm desktop:build` stages the desktop bundle; `pnpm desktop:pack:mac`, `pnpm desktop:pack:win`, and `pnpm desktop:pack:linux` package platform installers (see [docs/DESKTOP-APP.md](./docs/DESKTOP-APP.md))
- _Note on npm / `npx`:_ `@pharos/server` defines the `pharos` CLI binary (`apps/server/dist/cli.js`), and is currently `"private": true` while pre-1.0 alpha releases stabilize. Run `pnpm pharos` or `node apps/server/dist/cli.js` from your local checkout (a scoped npm package such as `npx @pharos/server` will follow once published).

**Connect over Streamable HTTP** (recommended while Pharos is running):

```json
{
  "mcpServers": {
    "pharos": {
      "type": "http",
      "url": "http://127.0.0.1:4310/mcp"
    }
  }
}
```

**Or connect over local `stdio`** (direct SQLite WAL access; works even while the HTTP server is stopped, and open browser tabs auto-refresh via `PRAGMA data_version`):

```json
{
  "mcpServers": {
    "pharos": {
      "command": "node",
      "args": ["/absolute/path/to/pharos/apps/server/dist/cli.js", "mcp"]
    }
  }
}
```

### 3. Claude Desktop (`.mcpb` Bundle from Source)

Package a self-contained MCP Bundle archive and install it in Claude Desktop without manual JSON editing:

```bash
pnpm install
pnpm build
pnpm build:mcpb
```

Double-click `dist/mcpb/pharos-0.4.0.mcpb` (or drag it into **Settings → Extensions**). See [docs/CLAUDE-DESKTOP.md](./docs/CLAUDE-DESKTOP.md) for workspace directory configuration, Node runtime checks, and manual `claude_desktop_config.json` setup.

### 4. Self-Hosted Docker

Run Pharos as a single ~40–60 MB RAM container (`node` UID `1000`, `/data` volume, built-in `/api/health` check):

```bash
export PHAROS_AUTH_TOKEN="$(openssl rand -hex 32)"
export PHAROS_BIND_IP="127.0.0.1"
docker compose up -d --build
```

See [docs/SELF-HOSTING.md](./docs/SELF-HOSTING.md) for `PHAROS_AUTH_TOKEN`, `PHAROS_AUTH_SCOPE=mcp` behind SSO reverse proxies (Authentik, Authelia, Cloudflare Access, Tailscale Serve), side-by-side staging instances, and scheduled `VACUUM INTO` backups.

> **Browser-based AI platforms (`claude.ai`, `chatgpt.com`, `gemini.google.com`):** Web AI sites block `localhost` MCP connections and require public HTTPS with OAuth 2.1. An optional hosted service (**Pharos Cloud**, tracked separately from the Apache-2.0 local core, with round-trip SQLite export) is planned for browser-based AI users — follow updates at [pharos.zuboto.com](https://pharos.zuboto.com).

---

## The 8-Tool MCP Surface

Pharos enforces a hard **8-tool MCP cap** so agents stay predictable and context-efficient:

| Tool               | Purpose                                                                                                                               |
| :----------------- | :------------------------------------------------------------------------------------------------------------------------------------ |
| `list_projects`    | Portfolio pulse: phase, progress %, open decisions, open report requests, nearest deadline, and optional 1-level subproject roll-ups. |
| `project_snapshot` | Compact read of one project: phases, tasks (claims, reviewers, comments), topics, report metadata, mapped source files, and inbox.    |
| `list_inbox`       | Cross-project open report requests, open/answered decisions, ready unclaimed tasks, and addressed hand-off notes (`forAgent`).        |
| `upsert_progress`  | Create/update projects, phases, tasks (`doneWhen`, `outcomes`, dependencies, atomic `claim`/`release`), and addressed comments.       |
| `publish_document` | Publish a self-contained CSP-safe HTML/SVG visual report (or map board) with automated anti-slop checks and auto-linked citations.    |
| `attach_file`      | Map a source file location (`local`, `cloud`, `remote`, or `web`) under a topic and optionally store a frozen local proof copy.       |
| `ask_decision`     | Post a structured decision card (2+ options, trade-offs, recommendation, `decidedBy` provenance, and linked report/evidence).         |
| `read_document`    | Read one report or stored text file back as compact text, by section or page, including saved checklist answers.                      |

For agent authoring instructions, see the [Pharos Reporter Skill](./skills/pharos-reporter/SKILL.md), the [Visual Report Style Guide](./skills/pharos-reporter/references/VISUAL-REPORT-STYLE-GUIDE.md), and [gold-standard HTML/SVG examples](./skills/pharos-reporter/examples/).

---

## Report Diagram Kit (8 Types) & Chart Kit (6 Types)

Agents — including smaller or local models — can embed structured diagrams and data charts with **zero custom CSS and zero hand-coded SVG coordinates**. `publish_document` validates every spec strictly on save and compiles it at serve time into a responsive, `html.dark`-aware, click-to-focus inline `<svg>`.

- **Diagram Kit (`data-pharos-diagram`):** `flow`, `sequence`, `schema`, `state`, `systems`, `tree`, `ideas`, `screens`
- **Chart Kit (`data-pharos-chart`):** `waterfall`, `sankey`, `quadrant`, `swimlane`, `plan-bars`, `dumbbell`

```html
<figure data-pharos-diagram="flow">
  <script type="application/json">
    {
      "nodes": [
        { "key": "build", "label": "Build & Test", "kind": "terminal" },
        { "key": "gate", "label": "Owner sign-off?", "kind": "decision" },
        { "key": "ship", "label": "Deploy", "kind": "terminal" }
      ],
      "edges": [
        { "from": "build", "to": "gate", "label": "6 min" },
        { "from": "gate", "to": "ship", "label": "Approved" }
      ]
    }
  </script>
  <figcaption>FIG. 1 · Release pipeline · click any box to trace its path</figcaption>
</figure>
```

```html
<figure data-pharos-chart="waterfall">
  <script type="application/json">
    {
      "unit": "$",
      "start": { "label": "Q1 Base", "value": 120 },
      "steps": [
        { "label": "New seats", "value": 42 },
        { "label": "Expansion", "value": 18 },
        { "label": "Churn", "value": -24 }
      ],
      "totalLabel": "Q2 Ending"
    }
  </script>
  <figcaption>FIG. 2 · Quarterly ARR bridge ($k) · click any bar to focus</figcaption>
</figure>
```

---

## Architecture & Extension Seams

Pharos is a pnpm monorepo with four workspace packages:

- `packages/schema` — Shared Zod entity & input schemas, CSP HTML validator, Swiss Base Kit, 8-type declarative Diagram Kit & 6-type declarative Chart Kit compilers, plain-language anti-slop linter, and sandboxed report bridge script
- `apps/server` — Local SQLite WAL store (`node:sqlite`), local file store, strict CSP `/reports/:docId` route, live SSE hub, CLI (`pharos`), and 8-tool MCP server (Streamable HTTP + `stdio`)
- `apps/web` — Desktop React + Tailwind viewer (`Portfolio`, `Roadmap`, `Library`, `Report Reader`, `Inbox`)
- `apps/desktop` — Open-source Electron desktop wrapper (`.dmg`, `.exe`, `.AppImage`) with hardened `BrowserWindow` sandboxing and shared `~/.pharos-v2/` SQLite WAL sync

Custom deployments can embed `@pharos/server` without duplicating protocol logic or importing `node:sqlite` via three documented seams:

1. **Storage Port (`PharosStorePort`)** — Sync or async (`MaybePromise<T>`) adapter boundary for swapping SQLite with remote databases and object storage.
2. **Authentication (`PharosAuthHook` & `PHAROS_AUTH_TOKEN`)** — Built-in constant-time Bearer/Basic auth (`all` or `mcp` scope) or a custom `authenticate(req, ctx)` hook.
3. **Report Sandbox CSP (`buildReportCspHeader` & `PHAROS_REPORT_FRAME_ANCESTORS`)** — Strict origin allow-list for serving visual reports on a dedicated frame origin.

See [docs/ARCHITECTURE-SEAMS.md](./docs/ARCHITECTURE-SEAMS.md) for the full contract and embedding example.

---

## Local Storage, CLI & Backups

All local data lives in `~/.pharos-v2/` (`pharos.db`, `files/`, and `backups/`). Override the directory with `PHAROS_HOME=/custom/path` or `--home <dir>`, and start with an empty workspace using `PHAROS_SEED=0` or `--no-seed`.

```bash
pnpm pharos status                    # Show workspace path, DB size, counts, and backups
pnpm pharos backup                    # Create a WAL-safe SQLite snapshot via VACUUM INTO (also: pnpm db:backup)
pnpm pharos backups                   # List available local backups (also: pnpm db:backups)
pnpm pharos restore <path-to-backup>  # Restore from a snapshot after saving a safety copy (also: pnpm db:restore)
pnpm db:reset                         # Reset local database (creates a safety backup first)
```

### Verification

```bash
pnpm build
pnpm typecheck
pnpm test
```

---

## Contributing, Security & License

Contributions are welcome — see [CONTRIBUTING.md](./CONTRIBUTING.md) for local setup, the 8-tool MCP cap guardrail, and isolated test rules, [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) for community expectations, and [SECURITY.md](./SECURITY.md) for private vulnerability reporting.

Licensed under the [Apache License, Version 2.0](./LICENSE).
