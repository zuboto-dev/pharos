# Pharos — Workspace Agent Instructions

## Pharos Anchor
- **Pharos Project:** **Pharos Product** (`projectId: "prj_prod"`, slug: `pharos-product`)
- **Partner Projects:** **Pharos Cloud** (`projectId: "prj_cloud"`, sibling `../pharos-cloud`), **Pharos Business** (`projectId: "prj_biz"`, sibling `../pharos-business`), **Pharos Site** (`../pharos-site`), and **Impulse** (`projectId: "prj_edu_video"`, sibling `../impulse`).
- **Git Remote:** `git@github.com:zuboto-dev/pharos.git` (Apache-2.0 open-source core)
- **Live Surface:** `https://pharos.int.zuboto.com` (Axion self-hosted) · local default `http://127.0.0.1:4310`

## Scope & Hard Boundaries
1. This repository owns the open-source Pharos core: Node.js + SQLite (`node:sqlite`) server, 8-tool MCP server (`apps/server`), React/Vite web viewer (`apps/web`), Electron desktop shell (`apps/desktop`), CLI (`pharos`), Swiss Base Kit & declarative diagram/chart compilers, and the `pharos-reporter` skill (`skills/pharos-reporter/SKILL.md`).
2. Keep the MCP surface strictly at **8 tools** (`list_projects`, `project_snapshot`, `read_document`, `list_inbox`, `upsert_progress`, `publish_document`, `attach_file`, `ask_decision`).
3. Keep all SaaS/multi-tenant cloud code in `../pharos-cloud` and public marketing/waitlist pages in `../pharos-site` so core stays fork-free and Apache-2.0 clean.

## Quick Verification Commands
```bash
pnpm typecheck
pnpm test
pnpm build
pnpm desktop:check
```

## Pharos Reporting Discipline
- Call `project_snapshot("prj_prod")` and `list_inbox` before starting multi-step work so stages, tasks, and open decisions (such as Auth v2 or M9 items) stay aligned.
- Claim active tasks with `upsert_progress` (`claim: { agent }`), record independent peer reviews (`confirmReview`), and mark finished tasks `done` with crisp `outcomes`.
- Publish substantive audits, specs, and visual proofs via `publish_document` (Swiss Base Kit, `0` warnings) and post trade-offs via `ask_decision`. Never print bare internal Pharos IDs in user-facing prose or chat.
