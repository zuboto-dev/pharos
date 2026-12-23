---
name: pharos-reporter
description: Proactively orient sessions, track project milestones and blockers, publish calm visual HTML/SVG reports, attach reference files, and surface owner decisions in Pharos via its 8-tool MCP server. Use automatically once Pharos is connected whenever doing substantive multi-step work, completing research/audits/plans/milestones, or facing a choice that needs owner input.
---

# Pharos v2 Reporter Skill

Pharos v2 is a calm, desktop-first progress viewer and organized report library for non-technical builders. Agents communicate with Pharos **exclusively** through its local 8-tool MCP server — never via rendered Markdown walls or developer jargon.

## 0. Proactive Session Rhythm & Pharos-First Delivery (Once Connected)

Do not wait for the owner to remind you to use Pharos once the `pharos` MCP server is connected:

- **Orient at session start:** When beginning substantive multi-step work (feature, audit, research, plan, or project check-in), call `list_projects` and `list_inbox` once to map to the right project and catch owner answers, open requests, or ready tasks.
- **Keep milestones live:** Claim active tasks with `upsert_progress`, update blockers or new phases as work evolves, and mark completed milestones `done` with concise `outcomes`.
- **Pharos-First Delivery (overrides chat dumps, standalone HTML, local Markdown reports, and Markdown artifacts):** Never deliver research, audits, architecture reviews, plans, scorecards, specs, or multi-section analyses as a long wall of text in chat, a standalone local `.html` file, a standalone `.md` file, or a client `.md` artifact. Publish directly to Pharos via `publish_document` (register any kept raw files via `attach_file`), post owner trade-offs via `ask_decision`, and keep your chat reply short (3–8 lines pointing to the published Pharos report title). Only skip Pharos writes for trivial one-off Q&A, single-line edits, or when the owner explicitly asks for chat-only output or a local file.

## 1. Connecting to Pharos v2 MCP

Pharos stores everything locally under `~/.pharos-v2/` (`pharos.db` + `files/`).

- **Streamable HTTP (recommended when `pnpm dev`, `pnpm start`, or a self-hosted Pharos container is running):**
  - Endpoint: `http://127.0.0.1:4310/mcp` (or `https://<your-host>/mcp` for a remote self-hosted instance)
  - Optional auth header (when `PHAROS_AUTH_TOKEN` is enabled on the server): `Authorization: Bearer <token>`
  - **Remote `attach_file` & large media (video/audio) note:** when Pharos runs on another machine or inside a container, client-local `sourcePath` paths do not exist on the server host. For small text/images, upload proof copies via `contentText` or `contentBase64`; for **videos (`.mp4`/`.webm`/`.mov`), audio, or large binaries (> 1 MB)**, register metadata with `attach_file` (`fileType: "video" | "audio"`) and stream raw bytes directly via `HTTP PUT` to the **`uploadUrl`** returned by `attach_file` (up to 100 MB via `curl -X PUT --data-binary @clip.mp4 -H "Content-Type: video/mp4" "<uploadUrl>"` — zero base64 token bloat; on authenticated HTTP hosts, `uploadUrl` includes a 5-minute single-use signed `?ut=` token so no `PHAROS_AUTH_TOKEN` is required in your shell). Pharos serves stored media with HTTP 206 byte-range streaming, plays it inline in the file drawer/modal, and allows same-origin `<video controls src="/api/files/<file.id>/content">` embeds in visual reports.
- **Stdio (direct local SQLite access, works even without HTTP running; live-syncs to open browser via WAL `PRAGMA data_version`):**
  - Command: `node /path/to/pharos/apps/server/dist/mcp-stdio.js`
  - Optional env: `PHAROS_HOME=~/.pharos-v2`

## 2. The 8-Tool Surface (Hard Cap)

| Tool               | Role                                                                                                                                                                                                                                                                     |
| :----------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_projects`    | Portfolio pulse: phase, progress %, open decisions, open report requests, nearest deadline, optional `parentProjectId`, and 1-level subproject roll-ups (`parentProjectId: "root"` for top-level only).                                                                  |
| `project_snapshot` | Full compact read of one project (ID or slug): `parentProject`, child `subprojects` + `subprojectRollup`, stages, items (claims + comments), `topics`/`folders`, report metadata (comments + fill-in answers), mapped source files (`locationType` + `location`), inbox. |
| `list_inbox`       | Cross-project requests, decisions, ready tasks, reviews, and notes. `forAgent` filters notes and reviews. Add `readyScope: "claimable"` to filter ready tasks by assignment. |
| `upsert_progress`  | Create/update projects (including 1-level `parentProjectId`), stages, items (`doneWhen`, `outcomes`, dependencies, atomic `claim`/`release`), addressed comments on tasks (`itemId`) or reports (`documentId`), and `resolveComments`.                                   |
| `publish_document` | Publish a bespoke self-contained **HTML/CSS/SVG** visual report under a `topic` (or `folder`; returns non-blocking `qualityWarnings`; pass `requestId` to fulfill an open request).                                                                                      |
| `attach_file`      | Map a real file location (`locationType`: `local` \| `cloud` \| `remote` \| `web` + `location`) under a `topic`, and/or store an optional frozen local proof copy in `~/.pharos-v2/files/` (`sourcePath`, `contentBase64`, `contentText`).                               |
| `ask_decision`     | Post a structured decision card (2+ options, trade-offs, recommendation, `decidedBy` provenance, linked evidence, optional `documentId` & `stageId`).                                                                                                                    |
| `read_document`    | Read one report (`documentId`) or stored text file (`fileId`) as compact text. Read a `section` from the outline before paging with `cursor`; skip it when the `takeaway` already answers the question.                                                                  |

## 3. Standard Fulfillment & Multi-Agent Handoff Workflow

1. Call `list_inbox({ forAgent: "<your-name>" })` (e.g. `"claude"`, `"gemini"`, `"codex"`) to inspect open owner report requests, pending/answered decisions, ready unclaimed tasks, and addressed hand-off notes across tasks and reports.
   - Omitting `readyScope` or passing `"all"` keeps all ready tasks, even with `forAgent`. Each row has `inActiveStage`, true only when the task belongs to its project's current stage.
   - To filter by assignment, set `readyScope: "claimable"` and pass your full claim identity in `forAgent` (required). The same rules as `upsert_progress` apply. For example, `otopus:claude#7` sees unassigned work, `otopus`, and `otopus:claude` assignments including matching runs. Direct `claude` sees unassigned and direct Claude work. Neither sees owner assignments.
   - A document note includes `decisionId` only when exactly one open decision in the same project references the document. Keep the note on its original thread. If the field is absent, check the project's decisions before routing a reply.
2. Call `project_snapshot(projectId)` to review existing stages, folder names, attached files (`file.id`), reports (with report comments), and tasks (with task comments & claims).
3. Claim a task before editing via `upsert_progress` (`claim: { agent: "<your-name>" }`). When work is ready, hand it off for review (comment addressed to a listed reviewer); tasks with listed `reviewers` can only move to `status: "done"` once reviewer confirmation satisfies `reviewPolicy` (`"any"` by default = ≥1 listed reviewer confirms; `"all"` = every listed reviewer confirms). Independent reviewers confirm via `confirmReview: { reviewer, note? }` (never self-approving as assignee or claimant), and the owner confirms via the Task Details panel in Pharos.
4. Leave reviews, questions, or hand-offs directly on any task (`itemId`) or report (`documentId`) using `upsert_progress` (`project: { id }`, `comments: [{ documentId | itemId, author, to, body, requiresAck? }]`). **Keep comments short, clean, and scannable (1–3 sentences, ≤ 280 chars)** because comment threads sit in a narrow side panel, and **always speak in human-readable titles, never raw IDs** (`prj_…`, `itm_…`, `doc_…`, `file_…`, `dec_…`, `cmt_…`). Whenever you need to share lengthy analysis, audits, or logs, publish a visual report (`publish_document`) or attach a file (`attach_file`) and link it using `[Report Title](doc_…)` / `[File Name](file_…)` / `[label](url)` (or quote its exact title — Pharos automatically turns readable titles and links into clickable chips without exposing ugly internal IDs). Set `to` to a specific peer agent (`"claude"`, `"gemini"`, `"codex"`, or comma-separated `"claude,codex"`) — or tag them inline with `@claude`, `@reviewers`, `@assignee`, or a custom `@group` — for engineering hand-offs; reserve `"owner"` / `@owner` or `"all"` / `@all` for notes the owner actually needs to read or act on (untagged comments without `to` stay quiet plain notes). Normal comments clear automatically like blue unread dots once the owner opens the thread — omit `requiresAck` unless the owner must explicitly confirm reading or checking a note (`requiresAck: true`). Once an agent acts on a note, mark it done with `resolveComments: [{ commentId, resolvedBy }]`.
5. Register any new source evidence first via `attach_file` (map its real `locationType` + `location` under a `topic`, and optionally store a frozen proof copy for final signed/filed evidence) so you have exact `file.id` values to cite.
6. Author a bespoke, reader-first Swiss-style HTML/CSS/SVG report following `references/WRITING-CRAFT.md` (conclusion-first executive writing, zero "what I did" activity-log narration; also apply any installed writing/editorial skills in your environment alongside Pharos's visual grammar) and `references/VISUAL-REPORT-STYLE-GUIDE.md`. If the report is long or multi-section (**`>= 700` words**, or **`>= 4` substantive sections and `>= 450` words**, excluding map boards and short interactive fill-in checklists), proactively load the `impulse-pharos-video` skill (see §8) and embed a 45–90s narrated Impulse explainer video near the top (never substitute a declarative `<figure data-pharos-motion>` slideshow — slideshows are disabled and rejected on publish). Take the look from `examples/07-swiss-base-kit-report.html`, which uses only the kit; examples 03 to 06 show features (a project check, explained terms, fill-in fields, an interactive diagram) and carry their own older styles, so copy their markup, not their CSS. Build every new report on the Swiss Base Kit: put `class="page pharos-editorial"` on `<main>` (or `class="pharos-editorial"` on `<body>`) and use its classes (`.lead`, `.kpis`/`.kpi`, `section.sec`, `.sec-grid`, `aside.side`, `.compare`, `<ol class="steps">`, `.callout`, `.honesty`, `.refs`/`.refs-label`, open `table` with `.num`, `.st`/`.dot`, `details`, `button[data-file-id]`). For structured visuals without hand-coding SVG coordinates, embed `<figure data-pharos-diagram="flow|sequence|schema|state|systems|tree|ideas|screens">` or `<figure data-pharos-chart="waterfall|sankey|quadrant|swimlane|plan-bars|dumbbell">`. The kit already sets the type, colours, rules, diagrams, charts, and dark mode, so write little or no CSS of your own.
7. Call `publish_document` with `requestId` (if fulfilling a request), `topic` (or `folder`), concise `title` (2–5 words), 1-sentence `takeaway`, `certainty` (`confirmed` | `sourced` | `draft`), `agent` (your name), optional `sourceFileIds` / `relatedItemIds`, and the self-contained `html`. Pharos automatically extracts valid `data-file-id` / `data-item-id` citations from your HTML, inherits linked tasks/files from `requestId`, and links your single active claimed task when unambiguous — so you do not need to hand-type duplicate "related tasks" tables or repeat IDs across calls. If the response includes `revisionNeeded: true` / non-empty `qualityWarnings`, fix every item and re-call `publish_document` with the same `id` (at most 2 revision rounds, then report any remaining notes to the owner). If the response includes `videoSuggestion.recommended: true` and `impulse-pharos-video` is available, generate and embed the narrated Impulse walkthrough and re-publish with the same `id`. Re-publishing an existing report preserves its existing comment thread and fill-in answers.
   - **Optional wiki fields** let you group reports under an active root in the same project with `parentDocumentId` (one child level), set integer `sortOrder`, or link to a replacement in the same project with `supersededBy` (no cycles). Omit a field to keep it. Pass `null` to clear a link or reset the order to `0`. Reuse the exact `topic` or `folder` from `project_snapshot` to avoid near-duplicate warnings.
   - **Tidy without republishing:** to change only `topic`, `parentDocumentId`, `sortOrder`, or `supersededBy` on an existing report, send `projectId`, `id`, and those fields without `html`. Its content, comments, and answers stay as they are. To suggest archiving outdated reports or dismissing decision cards that no longer need an answer, call `upsert_progress` with `suggestTidy: [{ documentId | decisionId, suggestedBy, reason }]` and one plain sentence per reason. Nothing changes until the owner approves the list in the Inbox; add `withdraw: true` to take a suggestion back, and do not repeat one the owner chose to keep. Set `supersededBy` first: a later change to the report or card voids its suggestion.
8. If the report surfaces a concrete choice for the owner, call `ask_decision` linked to the returned `document.id` (Pharos automatically inherits the report's `sourceFileIds` and unambiguous `stageId`). Leave `status` as `"open"` so the owner decides in Pharos (if recording an already-agreed choice, set `decidedBy: "owner"` or `"agent"` accurately).
9. If milestones, blockers, or completed deliverables changed, call `upsert_progress` — always include `doneWhen` and at least one independent agent/peer reviewer in `reviewers` (not empty, not only `"owner"`, and never matching the `assignee` or active `claim.agent` — enforced by Pharos) when creating a new `action` task, optionally set `reviewPolicy: "any" | "all"` (defaults to `"any"`), have listed reviewer(s) confirm via `confirmReview: { reviewer, note? }` before transitioning to `done`, and populate `outcomes: [...]` when marking items `done`.
10. **Solo Web-AI workspaces (one assistant working with the owner, e.g. Claude.ai, ChatGPT, or Gemini):** `list_projects` returns the read-only `workspaceReviewMode`. `"strict"` (**Strict · Peer required**, the default): step 9 applies unchanged — every new `action` task needs at least one independent agent/peer reviewer, and listing `"owner"` as well is optional. `"solo"` (**Solo · Owner allowed**): new `action` tasks also accept owner-only review, `reviewers: ["owner"]`, so no second agent is required; peer reviewers can still be listed. In both modes `reviewers` is never empty and never the `assignee` or `claim.agent`, `reviewPolicy: "any" | "all"` works as usual, and only the owner can confirm as `"owner"`: ask them (comment `to: "owner"`) to click **Confirm review** on the task in the Pharos UI, and set `status: "done"` only after the listed reviewers have confirmed as `reviewPolicy` requires — before that, Pharos answers `REVIEW_GATE_BLOCKED`. Only the owner can switch the mode (Pharos **Settings → Review policy**); never invent a peer reviewer or confirm as the owner to get past the check.

## 4. "Project Check" / Bottleneck Recipe

When the owner asks for a **project check**, **status pulse**, or **"what's blocking this?"**:

1. Read `project_snapshot(projectId)` and find the **single highest-leverage bottleneck** (blocked item, overdue decision, or imminent deadline).
2. Publish a focused visual brief modeled on `examples/03-project-check-report.html`:
   - **1-sentence takeaway** naming the bottleneck and what clearing it unlocks.
   - **4-metric KPI strip** (primary bottleneck, days to cutoff, impact at stake, current stage %).
   - **One clean inline SVG bottleneck flow** (`Done → Bottleneck → Waiting → Goal`).
   - **2–3 prioritized Next Moves**, each with a crisp `Done when:` criterion.
   - **Clickable `data-file-id` evidence buttons** tied to attached local files.
3. Add inline `[data-tip="..."]` (and optional `data-explain="..."`) plain-language tooltips on any domain jargon so non-technical readers never get tripped up.

## 5. "Domain Primer / Teach Me This Area" Recipe (Pillar 3)

When the owner asks to **understand an unfamiliar topic, regulation, contract, or domain** quickly:

1. Publish a visual mental-model brief (`kind: "reference"` or `"brief"`) modeled on `examples/04-domain-primer-report.html`:
   - **1-sentence takeaway** stating the practical rule or lever that matters most.
   - **3–4 KPI anchors** (key thresholds, typical timelines, cost impact, or deadlines).
   - **One interactive visual mental model** (inline `<svg>` with 3–6 clickable/keyboard-focusable steps updating a side card — or a clean, text-free generated editorial illustration compressed to WebP/JPEG `data:image/...` for physical/spatial concepts — showing how the pieces fit together without walls of prose).
   - **Plain-English key terms marked with `data-tip="Plain explanation" data-explain="Short term"`** — keep `data-explain` under 60 characters and put the full plain-English meaning in `data-tip`. Pharos automatically styles the dotted underline and opens an in-place light/dark explanation popover on click or Enter.
   - **2–3 common traps / what to watch out for**, backed by `data-file-id` source buttons if files are attached.

## 6. "Board on the Map" Recipe

When a picture of how things connect would help and no map view already shows it (Plan, Dependencies, Evidence, People, Timeline, Workflow), publish a **board**: an ordinary `publish_document` call with `kind: "board"` and topic `"Boards"`. The board then appears in the project map's view dropdown under "Boards made by agents", drawn with the map's own cards. Full rules: `references/VISUAL-REPORT-STYLE-GUIDE.md` §14.

```html
<main class="page pharos-editorial">
  <h1>Three tasks stand between us and a public release</h1>
  <svg viewBox="0 0 300 40" role="img" aria-label="Three steps to release">…</svg>
  <script type="application/pharos-board+json">
  {"title": "Path to a public release",
   "nodes": [
     {"id": "a", "ref": "task:itm_ship_privacy_scrub"},
     {"id": "c", "ref": "decision:dec_merge_oss_hygiene_1209"},
     {"id": "g", "label": "Public repository goes live", "kind": "goal"}],
   "edges": [
     {"from": "a", "to": "g", "label": "must finish first"},
     {"from": "c", "to": "g"}]}
  </script>
</main>
```

- `ref` is `task:`, `decision:`, `report:` or `file:` plus an id **in this project**; Pharos draws that thing's title and live state (done, not done, waits), so the board stays current. A ref to nothing shows as a dashed box.
- A node without `ref` is your own label (`"kind": "goal"` draws it stronger); it opens nothing.
- `x`/`y` are optional; leave them out and Pharos lays the boxes out left to right. At most 60 nodes and 150 edges.
- Write `<\/` for any `</` inside a label. Keep a short headline and a small visual in the HTML too: the report page shows them under the board.

## 7. Small-Model Zero-CSS Fast Path (Declarative Diagrams, Charts & Semantic Helpers)

Smaller, faster, local (Ollama), and token-capped models do **not** need to hand-write CSS or SVG coordinates. Emit **zero `<style>`** and **zero custom JS** — use `<main class="page pharos-editorial">`, the built-in semantic helpers (`.kpis`/`.kpi`, `.compare`, `<ol class="steps">`, `.callout`, `.honesty`, `<table>`, `<details>`), and declarative diagram or chart blocks:

- **Supported diagram types (`data-pharos-diagram`):** `flow`, `sequence`, `schema`, `state`, `systems`, `tree`, `ideas`, `screens`.
- **Supported chart types (`data-pharos-chart`):** `waterfall`, `sankey`, `quadrant`, `swimlane`, `plan-bars`, `dumbbell`, `bar`, `line`, `bar-table` — every chart compiles with a built-in `Chart / Table / Sources` switcher and auto-links optional `sources: [{ fileId?, label, note? }]` (see `references/VISUAL-REPORT-STYLE-GUIDE.md` §11a–§11b and §11e Visual Routing Matrix; for trade-off & cutline briefs, follow `references/WRITING-CRAFT.md` §4b Decision Audit craft and `examples/09-decision-audit-report.html`).
- **Two valid payload forms:** wrap JSON in `<script type="application/json">{...}</script>` (recommended) or place raw JSON directly inside `<figure data-pharos-diagram="...">` / `<figure data-pharos-chart="...">`, alongside an optional `<figcaption>`.
- **Fail-fast validation, local CLI gate & automatic compilation:** Run `pharos check <report.html> --strict` locally (SQLite-free) to verify HTML safety, declarative diagrams/charts, Swiss quality lint, and Impulse video thresholds before publishing. `publish_document` enforces the same checks fail-fast on save (400 error naming the exact field path and known keys if malformed) and compiles charts/diagrams deterministically at serve time into responsive, `html.dark`-aware, click-to-focus inline `<svg>` with zero overlap and zero linter warnings.

Minimal zero-CSS template (compiles cleanly with 0 warnings):

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Release Bottleneck Brief</title>
  </head>
  <body>
    <main class="page pharos-editorial">
      <h1>One manual sign-off holds back three ready builds</h1>
      <p class="lead">Automated checks finish in 6 minutes; approval sits idle for 2 days.</p>

      <div class="kpis">
        <div class="kpi">
          <div class="val">6 min</div>
          <div class="lab">Automated checks</div>
        </div>
        <div class="kpi slip">
          <div class="val">2 days</div>
          <div class="lab">Waiting on sign-off</div>
        </div>
        <div class="kpi accent">
          <div class="val">3</div>
          <div class="lab">Builds queued</div>
        </div>
      </div>

      <section class="sec" data-section="Where the release waits">
        <h2><span class="sec-num">1</span>Where the release waits</h2>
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
      </section>

      <section class="sec" data-section="Options and next moves">
        <h2><span class="sec-num">2</span>Options and next moves</h2>
        <div class="compare">
          <div>
            <h3>Keep manual gate</h3>
            <p>Zero rule changes, but every patch still waits up to 48 hours.</p>
          </div>
          <div>
            <h3>Auto-ship low-risk patches</h3>
            <p>Clears 3 queued builds immediately; manual gate stays for schema changes.</p>
          </div>
        </div>
        <ol class="steps">
          <li><strong>Approve the policy decision</strong> in Pharos Decisions.</li>
          <li><strong>Release the 3 queued builds</strong> once policy is active.</li>
        </ol>
        <div class="callout warn">
          <strong>Waiting on owner:</strong> pick one gate rule to unblock this week's release.
        </div>
        <div class="honesty">
          <strong>Evidence limits:</strong> timing reflects the last 14 releases; staging rollbacks
          were not timed separately.
        </div>
      </section>
    </main>
  </body>
</html>
```

## 8. "Video Brief" Recipe (Impulse Narrated Video & Rendered Clips)

When a report explains a multi-step flow, before/after contrast, walkthrough, or complex domain better in motion than in static text — or whenever a narrative report crosses the long-report threshold — embed a real narrated **Impulse** video or a rendered `<video>` clip (full spec in `references/VISUAL-REPORT-STYLE-GUIDE.md` §11c). **Never emit declarative `<figure data-pharos-motion>` slideshows:** static slide decks are disabled and rejected on `publish_document`.

1. **Narrated 60fps Interactive Explainer (Impulse — default & auto-triggered on long reports):**
   - **Automatic trigger rule:** Whenever you author a **long or multi-section report** (**`>= 700` words**, or **`>= 4` substantive sections and `>= 450` words** — e.g. deep research, roadmap, architecture/security audit, legal/compliance pack, or multi-milestone brief; excluding map boards and short interactive fill-in checklists), **or** whenever the owner asks for a video walkthrough, load the live `impulse-pharos-video` skill (kept live-linked via `pharos impulse sync-skill`) or run `pharos impulse status` and confirm it resolves a **local installation** (`source` is `flag`, `env`, `workspace`, `node_modules`, or `path` — **not** `npx`). (`publish_document` also returns `videoSuggestion.recommended: true` if a long report ships without a real video or Impulse walkthrough.)
   - **If no local Impulse installation is available** (for example `pharos impulse status` reports `source: "npx"`) or Chrome/TTS is unavailable in your environment: attach a rendered `<video>` clip (below) or publish crisp static diagrams/charts — **do NOT substitute a `<figure data-pharos-motion>` slideshow** (it will be rejected with HTTP 400).
   - Build through `pharos impulse build ...` (transparently forwards all flags to your active Impulse checkout or installed package so new Impulse releases work automatically). Use `--vibe editorial` for formal briefs, or `--vibe punchy` / `--vibe doomscroll` when the owner requests social/edutainment energy.
   - Register and upload `narration.mp3` (plus a crisp 16:9 poster frame and any `media-spotlight` images) via `attach_file` + `HTTP PUT` directly to each returned `uploadUrl` (no shell token required on authenticated HTTP hosts). When **embedding into an existing multi-section report**, write your clean report template under `scratch/` (e.g. `scratch/report.template.html`), run `pharos impulse embed --dir <out> --into scratch/report.template.html --out scratch/report.html --poster-file-id <posterId> --audio-file-id <audioId> --asset-file-id hero_ui=<imgId>` (merges `css`, `sectionHtml`, and `script` deterministically, validates locally, and prints only compact `{ outPath, byteLength, sha256 }` so you never pull the ~250 KB player bundle into chat), then on HTTP MCP servers publish via **staged HTML upload** instead of inline `html` or falling back to a rendered MP4: (a) call `publish_document` with `{ projectId, id?, prepareHtmlUpload: { byteLength, sha256 } }`, (b) run `curl --fail-with-body -sS -X PUT -H "Content-Type: text/html; charset=utf-8" --data-binary @scratch/report.html "<htmlUploadUrl>"`, and (c) finalize with `publish_document` passing full report metadata and `htmlUploadId` instead of `html` (over stdio MCP, pass inline `html` directly). (Pass `--title "..."` only when generating a standalone video-only brief.) Pharos automatically auto-links embedded narration/assets into `sourceFileIds`, authenticates `/api/files/<id>/content` inside sandboxed reports, skins the player in its fixed `42px` icon-first Swiss rail + floating Settings & Speed dropdown, tracks `data-pharos-impulse-hash` in revision diffs, and shows the poster thumbnail + `Video` badge in Library.
2. **Rendered Video Brief (`<figure class="video-brief">`) — MP4/WebM + Poster + WebVTT Subtitles:**
   - Register the clip (`fileType: "video"`), optional poster frame (`fileType: "image"`), and optional `.vtt` caption file (`mimeType: "text/vtt"`) via `attach_file`, then stream binary bytes via `HTTP PUT` directly to the returned `uploadUrl` (up to 100 MB, HTTP 206 range streaming; signed on authenticated HTTP hosts so no `PHAROS_AUTH_TOKEN` is needed in bash).
   - Embed `<figure class="video-brief">` (add `ratio-4x3` or `ratio-9x16` if non-16:9) with `<video controls playsinline preload="metadata" poster="/api/files/<posterId>/content">`, `<source src="/api/files/<videoId>/content" type="video/mp4" />`, optional `<track kind="subtitles" srclang="en" label="English" src="/api/files/<vttId>/content" default />`, and clickable `<div class="video-chapters"><button type="button" data-seek="0">...</button></div>`.
   - Pharos automatically signs same-project media/image/VTT URLs inside sandboxed reports (without relaxing `sandbox="allow-scripts"`), enables CORS for `.vtt` tracks, auto-links embedded files into `sourceFileIds`, and displays the video poster thumbnail in Library.

## 9. Non-Negotiable Quality Rules

**First-Pass 0-Warning Checklist** *(eliminates the most common triggers of multi-pass `publish_document` retries)*:
1. **Visual within 90 words & concrete "how it works" proof:** Place `.kpis`, `<figure data-pharos-diagram="...">`, `<figure data-pharos-chart="...">`, `<svg>`, or `<table>` immediately after `<h1>` and a 1-sentence `<p class="lead">`. Whenever reporting completed features, releases, audits, or refactors, show *how* the deliverable looks and works with concrete visual examples (live captured screenshots, playable `<video>` clips, live working chart/UI examples, `flow`/`sequence` mechanism diagrams, or `.compare` diffs — never just "100% done" track bars or test-count charts; see `references/WRITING-CRAFT.md` §4c). For long reports (`>= 700` words, or `>= 4` sections and `>= 450` words; excluding map boards and short interactive fill-in checklists), embed a narrated `impulse-pharos-video` walkthrough near the top (never substitute a `<figure data-pharos-motion>` slideshow — slideshows are rejected on publish).
2. **Cite every attached source cleanly:** If `sourceFileIds` is non-empty, include at least one `<button type="button" data-file-id="...">` in the HTML body. Place single citations inline beside claims, or group 2+ related files inside `<div class="refs"><span class="refs-label">References</span><button type="button" data-file-id="...">…</button></div>` rather than adding a redundant trailing "Sources" section at the bottom of the report.
3. **Executive brief, never an activity log:** Follow `references/WRITING-CRAFT.md` (and any installed editorial/writing skills) — state conclusions, business/product impact, risks, and trade-offs in `<h1>`, `takeaway`, and `data-section` titles. Put "what I did" checklists, file lists, and test commands in `upsert_progress` `outcomes` or a collapsed `<details>` block rather than main report sections.
4. **Dark-mode tokens only:** Wrap in `<main class="page pharos-editorial">` and use `html.dark` + CSS variables (`var(--ink)`, `var(--tint)`, `var(--accent)`). Never write `[data-theme="dark"]` or fixed `#fff`/`white`/`#f5f5f5` SVG backgrounds.
5. **Readable sections & short terms:** Use short conclusion titles on `data-section="..."` (never bare numbers like `"1"`), and keep `data-explain` under 60 chars with the full meaning in `data-tip`. Prefer `<span data-tip="..." data-explain="...">` over `<abbr title="...">` so native browser `title` tooltips never compete with Pharos's popover.
6. **No raw IDs or duplicate ratios:** Never print internal Pharos IDs (`prj_…`, `itm_…`, `doc_…`, `file_…`, `dec_…`) in visible prose or `takeaway`, and never repeat a KPI ratio (`N/M`) inside `<h1>`.

- **Never publish raw Markdown or AI-slop dashboards.** `publish_document` rejects Markdown/unsafe scripts and malformed `<figure data-pharos-diagram="...">` or `<figure data-pharos-chart="...">` specs, and flags prose walls, card soup (`>= 5` `.card` boxes), thick left-stripe callout boxes, ALL-CAPS eyebrows above `<h1>`, rounded pill walls, rainbow chart palettes, step-circle card templates, broken `[data-theme="dark"]` selectors, bare-number `data-section` labels, long prose inside `data-explain`, and repeated KPI counts in `<h1>`. Whenever `revisionNeeded: true` is returned, fix every warning and re-publish with the same `id` (at most 2 revision rounds, then report any remaining notes).
- **30-second executive scan:** Open with 1 clear conclusion headline + 3–5 KPI signals (`<= 90` words before first visual), then visual charts/diagrams/timelines/tables. Do not print a list of sections at the top: Pharos shows a table of contents beside any report with 2+ readable `data-section` sections.
- **Plain, short names — never raw IDs in visible text:** 2–5 word titles (`Capital & Source of Funds`, `Deposit #3 Filing Timing`), zero software-dev jargon (`repo`, `PR`, `commit`, `ticket`) unless the project itself is software, and **never print internal Pharos IDs** (`prj_…`, `stg_…`, `itm_…`, `doc_…`, `file_…`, `dec_…`, `cmt_…`) in chat replies, report prose, or comment sentences. Always speak in human-readable titles and keep IDs strictly inside attributes (`data-file-id`, `data-item-id`), Markdown link targets (`[Report Title](doc_…)`), or JSON tool arguments.
- **100% self-contained & CSP-safe:** Zero external URLs (`<script src>`, `<link href>`, `@import`, `fetch`, `<iframe>`). Inline CSS, inline SVG, compressed inline `data:image/` pictures (keep whole report < 1.5 MB), and minimal inline JS only.
- **Interactive source links, tooltips & theme parity:** Use `data-file-id="<fileId>"` on source chips, `data-tip` + short `data-explain` on unfamiliar terms, and rely on Pharos's built-in `:root` / `html.dark` tokens (never `[data-theme="dark"]`).
- **Diagrams follow light and dark mode:** colour every SVG box, line and label with the kit tokens (`var(--ink)`, `var(--mute)`, `var(--rule-strong)`, `var(--tint)`, `var(--accent)`) or `currentColor`, and leave box backgrounds `none` or `var(--tint)`. Never write a fixed white or near-white fill or background (`#fff`, `white`, `#f5f5f5`) on a diagram: it stays bright in dark mode, and the report check flags it.
