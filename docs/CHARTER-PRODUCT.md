# Pharos v2 — Product Charter & Specification (Historical v2 Design Note)

> **Historical note:** This pre-release charter records Pharos v2's original local-first design principles (including the initial pre-M4 scope freeze). Pharos now also ships optional Docker/Podman self-hosting, an Electron desktop wrapper, and declarative Diagram & Chart Kits — see [README.md](../README.md), [SELF-HOSTING.md](./SELF-HOSTING.md), and [DESKTOP-APP.md](./DESKTOP-APP.md) for current shipping capabilities.

---

## 1. Core Objective

**Give anyone pursuing complex projects with AI agents a calm, visual desktop workspace to:**

1. **Understand entire progress in 30 seconds** — across all projects and inside any single project (phases, milestones, deadlines, blockers, what needs you).
2. **Browse well-organized visual reports & documents** — grouped into clean folders inside each project, with clickable reference files (PDFs, images, notes) instead of buried chat text.
3. **Ask for new reports or follow-ups** — directly from a project or report section, so agents produce focused visual reports back into the right folder.
4. **Make clear decisions quickly** — structured options, linked evidence, and one-click answers.

---

## 2. Audience & Design Principles (Non-Technical First)

Pharos is built for **broader non-technical builders and operators** — managing company operations, compliance/document remediation, legal or regulatory filings, business strategy, _and_ software projects equally well.

- **Zero developer jargon in the UI.** No "repo", "commit", "branch", "diff", "PR", "ticket", or "kanban" baked into the chrome. Plain, universal language (_Progress, Phases, Deadlines, Documents, Reports, Ask for Report, Decisions, Files_).
- **Desktop-first only.** Clean multi-pane desktop layout; no mobile/390px layout work or phone push badges.
- **Wordless where symbols work, never hidden meaning.** Calm icons, progress indicators, status pills, and hover tooltips instead of explanatory paragraphs; details live behind a click.
- **30-second glance test.** Every report/view leads with 1 clear takeaway + 3–5 key numbers/signals. No prose walls, no 3-column full-sentence tables, no unbounded scrolling blocks. The glance is the opening abstract, not the whole report: details follow in numbered sections, each opening with its own point.
- **Reader-first, not worker-proof.** Never display agent activity logs or "what workers did." Show real status, organized documents, visual evidence, and what needs your decision.
- **Certainty & sources always visible.** Every claim or number shows its source (clickable file or link) and certainty (`confirmed`, `sourced`, `draft/hypothesis`).
- **Replace, don't stack.** One report format: **bespoke interactive HTML/SVG documents** (like `docs/overview.html`) rendered seamlessly in a sandboxed frame — never rendered Markdown or cookie-cutter JSON templates. If a layout loses, delete it rather than maintaining competing formats.

---

## 3. Core Surfaces (4 Desktop Views from Day 1)

| Surface                                                              | Purpose                                                                   | Key Visual Elements                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. All-Projects Overview** (`/`)                                   | Portfolio pulse across all active projects                                | Clean project cards/table: project category, current phase, visual progress bar, next deadline, count of open decisions ("Needs you") and pending report requests.                                                                                                                                                                                                                                                                                                            |
| **2. Project Overview & Progress** (`/projects/:id`)                 | Understand the whole project arc in 30 seconds                            | Top summary bar (goal, current phase, health, completion) → visual **Phase & Milestone Timeline** → **Upcoming Deadlines & Blockers** → **Pinned Reports** & **Open Decisions** + prominent **"Ask for Report"** button.                                                                                                                                                                                                                                                      |
| **3. Organized Documents & Reports Library** (`/projects/:id/docs`)  | Browse every report, brief, checklist, and source file cleanly            | Left folder/category tree (e.g., _Legal & Eligibility_, _Financials_, _Evidence Checklist_, _Operations_) + filter/search + document cards with 1-line takeaway, last updated date, and source count. Clicking opens the visual report or attached file (PDF/image/link) directly.                                                                                                                                                                                            |
| **4. Visual Report & Decision Reader** (`/projects/:id/docs/:docId`) | Read rich visual reports, inspect source files, ask follow-ups, or decide | Renders the agent's **bespoke interactive HTML/CSS/SVG report** (like `docs/overview.html` — custom diagrams, timelines, visual cards, interactive filters, hover tooltips, light/dark theme; **never rendered Markdown**) seamlessly inside a sandboxed frame, wrapped by Pharos's top bar (folder breadcrumb, pinned toggle, clickable attached source files, **"Ask follow-up / Request update"** button, and linked **Decision Card** with inline Choose / Defer / Note). |

### How "Ask for a Report" Works Without Re-Creating the v1 Automation Trap

- Clicking **"Ask for Report"** (on a project or any report) opens a lightweight request box: what you want explained/compared/updated, target folder, and optional linked files.
- **Sprint 1 (Zero-daemon, fast & reliable):** The request saves immediately in SQLite (`requests`) and appears in a clean **Requested Reports** strip + MCP `list_inbox` / `project_snapshot`, with a **1-click Copy Brief** button. Any connected agent (Claude Code, Codex, Antigravity) reads the open request and calls `publish_document(requestId)` — the finished visual report appears live in the browser via SSE.
- **Post-Gate Option (Only after daily-use gate passes):** If you miss triggering an agent automatically from the browser, we can evaluate a _single, tiny, opt-in_ local command hook — never a background worker pool, queue daemon, or multi-machine runner.

---

## 4. Minimal Technical Architecture (Option B)

- **Stack:** Lightweight TypeScript monorepo:
  - `packages/schema` — Zod schemas for core structured entities + report metadata (no 50k-LOC custom widget DSL)
  - `apps/server` — Thin local HTTP + SSE + Streamable HTTP/stdio MCP server backed by **one local SQLite DB** (`~/.pharos-v2/pharos.db`), local file attachment store (`~/.pharos-v2/files/`), and a **sandboxed CSP route** serving each HTML report safely
  - `apps/web` — Vite + React + Tailwind desktop app (live updates via SSE + seamless auto-sizing sandboxed iframe bridge for HTML reports)
- **Codebase target:** **< 8–12k LOC** total for v1 (dramatically smaller without a rigid block-widget DSL).
- **Data Model (6 fixed core tables — domain-agnostic, no custom-option engine, no bespoke git-revision store):**
  1. `projects` (`id`, `name`, `slug`, `category`, `summary`, `status`, `current_stage_id`, `updated_at`)
  2. `stages` (`id`, `project_id`, `title`, `order`, `status`, `summary`, `target_date?`)
  3. `items` (`id`, `project_id`, `stage_id?`, `title`, `kind: milestone|action|blocker|deadline`, `status`, `due_date?`, `summary`, `evidence_json`, `updated_at`)
  4. `documents` (`id`, `project_id`, `folder`, `title`, `kind: report|brief|checklist|reference`, `summary`, `html`, `sources_json`, `pinned`, `updated_at`)
  5. `requests` (`id`, `project_id`, `document_id?`, `target_folder?`, `prompt`, `kind: new_report|update_report|question`, `status: open|fulfilled|dismissed`, `result_document_id?`, `created_at`, `updated_at`)
  6. `decisions` (`id`, `project_id`, `document_id?`, `title`, `context`, `options_json`, `recommendation?`, `status: open|decided|deferred`, `chosen_option?`, `owner_note?`, `updated_at`)
     _(Plus a lightweight `files` table mapping project attachments/PDFs/images stored under `~/.pharos-v2/files/` so sources open in one click, and a tiny `pharos.openFile(id)` bridge so HTML reports can link directly to attached local files.)_
- **Minimal MCP Surface (8 tools hard cap):**
  1. `list_projects` — all projects with phase, progress, open decisions, open report requests, and document counts
  2. `project_snapshot` — compact read of one project (phases, active items/deadlines, folder structure of documents, open owner report requests, open/recently-answered decisions)
  3. `list_inbox` — cross-project view of (a) open report requests from the owner for agents to fulfill and (b) open/answered decisions
  4. `upsert_progress` — create/update a project, phases, and milestones/deadlines/blockers
  5. `publish_document` — create/update an organized **interactive HTML/SVG visual report** in a folder (validated for basic HTML safety/limits, never rendered Markdown; can mark an open `request_id` as fulfilled)
  6. `attach_file` — attach/link a local reference document (PDF, image, doc) to a project or report so the owner can open it on click
  7. `ask_decision` — post a structured decision card with options, evidence, and recommendation
  8. `read_document` — read one report or stored text file back as compact plain text, by section or page

---

## 5. Explicit Non-Goals (Frozen Until Daily-Use Gate Passes)

Zero code written for any of the following in v2:

- Built-in agent runner, worker pool, night runs, scheduler, or automatic answering daemon
- Merge queue, automated AI code reviewer, worktree manager, or git mirror
- Global agent hooks policing tools/files
- OS-user isolation, remote auth/cloud connector, or multi-machine sync
- Mobile/phone responsive layouts or push notifications
- Side apps: Bookmarks, Calendar feeds, Browser clip extension, Routines, Crew, Terminal panel

---

## 6. Fine-Grained Sprint 1 Milestones (Viewer-First Build Order)

| Step   | Target                                                              | Deliverable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Exit Check (Verified by Your Eyes)                                                                                                                                                                             |
| ------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M1** | **Static Desktop Viewer Prototype** _(Days 1–2)_                    | React UI for all 4 surfaces (**All-Projects**, **Project Progress**, **Documents & Reports Library**, **Sandboxed Interactive HTML/SVG Report + Ask-for-Report + Decision Reader**) using purely fictional **example fixtures** (including bespoke HTML/SVG sample reports modeled after `overview.html`) across 5 representative domains (_Legal Filing_, _Compliance Audit_, _Company Operations_, _Launch Strategy_, _Software Product_). Zero backend; zero real user data in the repo. | You open it in your browser and confirm: _"This doesn't look like a dev tool — the reports look rich and visual like `overview.html`, documents are cleanly organized, and asking for reports feels natural."_ |
| **M2** | **Schema + SQLite + Sandboxed HTML & File Store** _(Day 3)_         | `packages/schema` + SQLite store + CSP-sandboxed HTML report route + local file attachment store + REST/SSE API wired to the M1 viewer, including folder organization, file opening, Ask-for-Report saving, and inline decision answers.                                                                                                                                                                                                                                                    | Creating a report request, browsing folders, viewing a rich HTML report, opening a linked PDF, and answering a decision persist and live-update cleanly.                                                       |
| **M3** | **Minimal 8-Tool MCP Server + Visual Report Style Guide** _(Day 4)_ | Local MCP server exposing the 8 tools + 1 concise agent skill (`SKILL.md`) with a **Visual Report Style Guide** (modeling `overview.html`: self-contained HTML/CSS/SVG, design tokens, hover tooltips, source links, zero prose walls) and 2 gold-standard HTML report examples.                                                                                                                                                                                                            | An agent picks up an open report request over MCP, publishes a bespoke interactive HTML/SVG report into the requested folder, and it renders live in your browser.                                             |
| **M4** | **1-Week Real-Use Gate** _(Days 5–11)_                              | Live local daily use across real multi-domain projects stored strictly locally in `~/.pharos-v2/` (never committed to git).                                                                                                                                                                                                                                                                                                                                                                 | You naturally open Pharos daily to check progress, read organized reports, and request new reports. Only real friction enters the next backlog.                                                                |

---

## 7. Owner Decisions & Open Gaps (Review 2026-12-08)

**Decided by the owner (2026-12-08):**

- **Reports:** stay agent-written HTML/SVG pages for now; judge in real use whether this format works better than v1's report pages.
- **Hosting:** v2 runs locally on one computer, the default setup for an open-source local-first app. No remote access, sync, or server deployment before the M4 gate.

**Open gaps (tracked in local Pharos workspace):**

1. **Finish line:** M1–M4 exit checks are all "you confirm". Add a measured check for the 30-second promise (for example: answer 5 questions about a project from its page in 30 seconds) and a stop rule if M4 fails.
2. **What changed since last visit:** one of the four core jobs in the first draft, with no screen or data for it yet.
3. **Backups:** `~/.pharos-v2/` is one database file and one folder — keep automatic dated backups on server start plus a restore command.
4. **Repository boundary:** keep the open-source repository strictly Pharos program code and purely fictional examples; all real user projects live strictly outside git in `~/.pharos-v2/`.
5. **One-click reset:** remove unguarded database reset from the live UI so real data cannot be wiped accidentally.
6. **Size:** stay disciplined within the 8–12k LOC ceiling for core code.
