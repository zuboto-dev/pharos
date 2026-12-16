# Pharos Report Style Guide

A report is one self-contained HTML page that Pharos shows below its own top bar. The owner reads it the way you read a short magazine article: the point first, then one chart per point — never a chronological "what I did" work log (see `references/WRITING-CRAFT.md` for executive writing craft and before/after rewrites). Example to copy for the look: `examples/07-swiss-base-kit-report.html`; for a project check: `examples/03-project-check-report.html`.

## 1. The first screen is a short abstract

1. **One sentence that states the point** as the headline (`<h1>`, the kit gives it 32px bold). Write the conclusion, not the topic: "One vendor sign-off blocks $14.4k a year", not "Vendor renewals". Do not repeat a count from the number strip (such as "123/123 checks pass") inside the headline — let the strip carry the count.
2. **3 to 5 big numbers**, each with its change since the last report ("+$2.1k since Dec 1", "same as last week"). Give each number the class `kpi` so the Pharos check finds it.

Nothing else goes above the fold: no list of sections, no logo, no project name, no folder, no certainty badge, no date line.

**Do not print your own list of sections.** Pharos shows a table of contents beside any report with two or more `data-section` sections (see section 2), so a list at the top would show the same thing twice.

## 2. Numbered sections, one point and one chart each

Use as many sections as the subject needs. Each section:

1. Opens with its number and **its own point in one sentence** (the section title is that sentence).
2. Shows **one chart** for that point. Two charts means two sections.
3. Keeps any extra words to a few short lines. No paragraphs.

Mark each numbered section with `data-section="Title"` (for example, `<section class="sec" data-section="Two renewals carry 80% of the savings">`) so Pharos shows a scroll-following table of contents beside the report. Keep the `data-section` title concise and plain, matching the section's point.

## 3. Every chart

- **Title states the point** ("Two renewals carry 80% of the savings"), not the measure ("Savings by vendor").
- Directly under the chart: `FIG. n · scope · date`, for example `FIG. 2 · SaaS renewals · Dec 8, 2026`.
- **Labels sit on the marks** (bar ends, line ends, dots). No legend box.
- Three small buttons above the chart: **Chart / Table / Sources**. Chart and Table switch views of the same numbers; Sources opens the files behind them (`data-file-id`).

## 4. Look: Swiss grid and calm numbers

Pharos's app and its reports share one look, chosen by the owner: Swiss grid and calm numbers (think Vercel docs or Plausible).

- **Thin rules, not boxes.** Separate sections with a 1px rule. No cards, panels, shadows or rounded boxes around content. Corners are 0–2 px.
- **One accent, orange only for what waits on the owner.** Near-black ink, greys for lines, one blue accent for the subject of a chart, orange (`--slip` / `--warn`) only for what waits on the owner or is slipping, red (`--danger`) only for errors. Done and fine states carry no colour.
- **One sans typeface, three weights.** 400 for text, 600 for headings and names, 700 for the headline and numbers. No serif headlines. Numbers use `font-variant-numeric: tabular-nums`.
- **Sentence-case headings, never spaced capitals.** A section heading carries itself; no small letter-spaced capitals above or in place of it.
- **A calm number strip.** Key numbers sit in columns with thin rules between them, under one rule; never a row of equal cards.
- **Right margin for side notes:** sources in words, caveats and draft warnings go in a narrow right column beside the text they belong to, never in the main flow.
- **Long lines wrap without splitting normal words.** Pharos sets `overflow-wrap: break-word` on prose and table cells (keeping whole words and numbers intact instead of wrapping trailing single letters onto new lines) and `overflow-wrap: anywhere` on links and `<code>` inside table cells. Wrap long file paths, URLs, or IDs inside table cells in `<code>` or `<a>` so they break cleanly rather than widening the table. Never set `white-space: nowrap` on sentences; SVG labels must fit inside the `viewBox`.
- **Background is transparent.** Do not set a page background colour; Pharos shows the report on its own page colour.
- **Light and dark:** the kit switches with `html.dark` for you. If you add colours of your own, define them as CSS variables in `:root` and `html.dark` (never `[data-theme="dark"]`).

### Swiss Base Kit (`.pharos-editorial`): the base for every new report

Pharos injects a zero-specificity (`:where(.pharos-editorial ...)`) Swiss Base Kit **before** every report's own `<style>`. Every new report puts `class="page pharos-editorial"` on `<main>` (or `class="pharos-editorial"` on `<body>`) and builds on the kit's classes below, adding little or no CSS of its own. Reports without the class render unchanged; a report's own `<style>` can override any rule.

- **CSS tokens (`:where(.pharos-editorial)` and `:where(html.dark .pharos-editorial)`):** `--ink`, `--mute`, `--faint`, `--rule`, `--rule-strong`, `--tint`, `--accent`, `--accent-soft`, `--slip` / `--warn` (orange, waits on the owner), `--slip-soft` / `--warn-soft`, `--danger`, `--danger-soft`, `--ok` (no colour), `--sans`, `--mono`. `--serif` stays defined for older reports and now gives the same sans face.
- **Page & header:** `.page` (960px reading frame), bold sans `<h1>` + `.lead`, the number strip `.kpis` / `.kpi` (`.val`, `.lab`, `.delta`, optional `.accent`/`.slip`/`.warn`/`.danger`/`.ok`).
- **Sections & side notes:** `<section class="sec" data-section="Short conclusion">` with `.sec-num`, `.sec-grid`, and right-column `<aside class="side">`.
- **Open tables & quiet marks:** hairline `<table>` (`<th>`, `<td>`, right-aligned tabular `.num`), `.st` + `.dot` (a small square: `.ok`, `.slip`/`.warn`, `.danger`, `.accent`), `<figure>` + `<figcaption>` / `.fig`, `<details>` / `<summary>`, and hairline `button[data-file-id]`.
- **Zero-CSS semantic layout helpers:**
  - `.compare` — 2-column side-by-side comparison (`<div>...</div><div>...</div>`) with a top ink rule and hairline vertical divider (stacks cleanly below 760 px).
  - `<ol class="steps">` — clean `01`, `02`, `03` tabular numbered steps separated by hairline rules (no step-circle cards).
  - `.callout` — clean 1 px hairline bordered note on `--tint` with 2 px corners (optional `.warn`/`.slip` for owner action or `.danger` for blockers — never a thick left stripe).
  - `.honesty` — explicit evidence-limits box (`1px solid var(--ink)` top rule, hairline sides, muted body copy) for stating scope boundaries, assumptions, or what was not verified.
  - `.refs` + `.refs-label` — compact, single-line-aligned flex strip for grouping 2+ clickable `button[data-file-id]` / `button[data-item-id]` references directly under a section or finding without jagged double-line wrapping.

### Small-Model Zero-CSS Fast Path

Local (Ollama), fast, and token-capped models can produce clean, zero-warning reports without writing a single line of CSS or manual SVG geometry:

1. Open with `<main class="page pharos-editorial">`, one conclusion `<h1>`, a short `.lead`, and a 3–5 item `.kpis` / `.kpi` strip.
2. Add 2+ `<section class="sec" data-section="Short conclusion">` sections.
3. Drop in declarative `<figure data-pharos-diagram="flow|sequence|schema|state|systems|tree|ideas|screens">` (Section 11a) or `<figure data-pharos-chart="waterfall|sankey|quadrant|swimlane|plan-bars|dumbbell">` (Section 11b) blocks instead of hand-coding SVG coordinates.
4. Structure comparisons with `.compare`, action sequences with `<ol class="steps">`, notes with `.callout`, evidence caveats with `.honesty`, and tabular data with plain `<table>`.
5. Cite attached files with `<button type="button" data-file-id="...">` and explain domain terms with `data-explain` (< 60 chars) + `data-tip`.

### Banned AI-slop tells (checked automatically)

Do **not** ship these generic dashboard patterns — Pharos's linter flags them on publish:

- **Card soup:** wrapping every group in rounded bordered `.card` boxes (`5+` cards) instead of hairline section rules and open tables.
- **Thick left-stripe callout boxes:** rounded boxes with `border-left: 3px+ solid ...` or `border-left-width: 3px+` — use a quiet `<aside class="side">` margin note or 1px hairline rule.
- **Eyebrow / kicker labels above `<h1>`:** ALL-CAPS `.eyebrow`/`.kicker` tags duplicate Pharos's top bar.
- **Pill walls:** 5+ capsule `.pill` badges — use quiet `.st` + `.dot` status marks and plain text.
- **Rainbow chart palettes & detached legends:** 5+ `--bar-N`/`--series-N` palette variables, 5+ saturated SVG colors paired with a `.legend`, or 6+ saturated SVG colors — stick to 1 accent + 1 slipping color and label marks directly.
- **Numbered step-circle cards:** `.step-num` circle badges inside boxes — use a clean hairline list or open action table.
- **Spaced capitals:** uppercase text with `letter-spacing` above 0.05em — write headings and labels in sentence case.
- **Rounded boxes:** `border-radius` (or SVG `rx`/`ry`) above 4 px — use 0–2 px corners and thin rules.
- **More than 2 accent colours:** counted for the light and the dark look separately; orange (waits on the owner) and red (errors) are not counted.
- **Broken Pharos hooks:** `[data-theme="dark"]` instead of `html.dark`, bare numbers in `data-section="1"`, long sentences stuffed into `data-explain` instead of `data-tip`, KPI ratios repeated inside `<h1>`, or unbroken `180+`-word `<p>` paragraphs outside `<details>`.

## 5. Drafts

- Draw draft numbers **hatched or faded**, never in the same solid colour as confirmed ones.
- When including drafts changes the picture, add a two-way switch above the chart: **Confirmed only / Include drafts**, with Confirmed only selected first.
- Put a one-line draft warning in the right margin next to the chart.

## 6. Progress

Show progress as **one row per phase**:

- phase name, a status dot (done / on track / slipping), the share of its tasks done, and an arrow for the trend since the last report: **better ↑, flat →, slipping ↓**.
- Clicking a row opens the list of its stuck tasks under it.
- A phase's progress comes from its own tasks. A phase with no tasks shows "no tasks", never a full or empty bar.

## 7. Do not repeat the top bar

Pharos already shows the project, folder, certainty and date above every report. Do not print them again in the report body. The FIG line names the _scope of the chart_, not the project.

## 8. Fonts and files

- **System fonts only:** the kit's `--sans` (`"Helvetica Neue", Helvetica, Inter, "Segoe UI", Roboto, Arial, system-ui, sans-serif`). No serif faces, no web fonts, no external loads of any kind.
- Everything is inline: CSS in `<style>`, small scripts in `<script>`, charts as inline `<svg>`.

## 9. Links back to Pharos

- **Open a source file:** `<button type="button" data-file-id="file_x">Ledger.csv</button>` or `window.pharos.openFile('file_x')`. Place single citations inline beside the claims or figures they support; when citing 2+ files together, group them in a compact `.refs` strip (`<div class="refs"><span class="refs-label">References</span><button type="button" data-file-id="file_a">Terms of Service</button><button type="button" data-file-id="file_b">Privacy Policy</button></div>`) so every chip stays single-line, baseline-aligned, and hover-titled rather than adding a redundant trailing "Sources" section at the bottom of the report.
- **Explain a term in place (Pillar 3):** add `data-tip="Plain explanation"` and a short `data-explain="term"` (under 60 characters) to any unfamiliar word or phrase (for example, `<span data-tip="Your share of shared building costs" data-explain="Pro-Rata Share">Pro-Rata Share</span>`). Pharos automatically adds keyboard focus, a subtle dotted underline, and an in-place light/dark explanation popover on click or Enter. Prefer `<span data-tip="..." data-explain="...">` over `<abbr title="...">` so native browser `title` tooltips never compete with Pharos's popover. Never stuff the full explanation sentence into `data-explain`. For a full domain-learning report, copy `examples/04-domain-primer-report.html`.
- Keep scripts small and plain (`querySelectorAll`, `dataset`). No frameworks.

## 10. Fill-in fields

Use fill-in fields when a report asks the owner for structured answers — a document checklist, an intake sheet, or a review table — that an agent will read back later. For a single yes/no or multiple-choice approval, use `ask_decision` instead.

- **Mark each saved input with `data-field="key"`.** Keys use letters, digits, dashes, or underscores (`[A-Za-z0-9_-]`), max 64 characters. Inputs without `data-field` are ignored and never saved.
- **Supported controls:** `<input type="text">`, `<input type="date">`, `<input type="checkbox">`, `<input type="radio">`, `<select>`, and `<textarea>`.
- **Radio groups:** give every radio in the group the same `data-field` key (and `name`); Pharos saves the chosen radio's `value`.
- **Automatic load and save:** Pharos fills saved values when the report opens and saves changes automatically (checkboxes, radios, and selects immediately; text and dates after a short pause). Up to 100 fields per report and 4,000 characters per text value.
- **Live counts:** a number that counts answers ("2 of 6 ready") must be worked out by the report's own script from the ticked boxes, on every `change` event and once on load; Pharos sends a `change` event for each saved value it fills in, so the count is right after reopening. Never type the count as fixed text.
- **Prefilling and reading back:** pass `fieldValues` (and optional `agent`) to `publish_document` to prefill answers; re-publishing with the same `id` keeps saved owner answers. Read answers back from `project_snapshot` (`documents[].fieldValues`).

Example (full page in `examples/05-fill-in-checklist.html`):

```html
<label>
  <input type="checkbox" data-field="site_plan_done" />
  Site plan drawing
</label>
<input type="text" data-field="site_plan_note" placeholder="Sheet number or note" />
<input type="date" data-field="target_filing_date" />
<label><input type="radio" name="filing" data-field="filing_method" value="online" /> Online</label>
<label
  ><input type="radio" name="filing" data-field="filing_method" value="counter" /> In person</label
>
```

## 11a. Declarative diagrams (`<figure data-pharos-diagram="...">`)

When a report needs a structured flowchart, sequence diagram, database schema, state machine, architecture map, decision tree, idea map, or screen flow — **prefer declarative diagrams over hand-coded SVG coordinates**. Pharos validates every block strictly on `publish_document` (returning crisp path-level 400 errors if invalid) and compiles it deterministically at serve time into a crisp, zero-overlap, responsive, `html.dark`-aware inline `<svg>` with built-in click-to-focus path highlighting (click or press Enter/Space on any node to isolate its connected path; press again or Escape to reset).

Syntax (prefer `<script type="application/json">` — especially whenever labels contain `<`, `>`, `&`, or `</figure>`; raw JSON directly inside `<figure>` is also accepted for simple text, with `&amp;`/`&lt;`/`&gt;` decoded cleanly, plus optional `<figcaption>`):

```html
<figure data-pharos-diagram="flow">
  <script type="application/json">
    {
      "nodes": [
        { "key": "intake", "label": "Order intake", "kind": "terminal" },
        { "key": "check", "label": "In stock?", "kind": "decision" },
        { "key": "pack", "label": "Pack & ship", "description": "Same-day cutoff" }
      ],
      "edges": [
        { "from": "intake", "to": "check" },
        { "from": "check", "to": "pack", "label": "Yes" }
      ],
      "direction": "right",
      "groups": [{ "key": "ops", "label": "Fulfilment", "nodes": ["check", "pack"] }]
    }
  </script>
  <figcaption>FIG. 1 · Order fulfilment path</figcaption>
</figure>
```

All 8 declarative diagram types:

| `data-pharos-diagram` | Required keys                                                      | Optional keys & notes                                                                                                                                                                                                                                                    | Limits                          |
| :-------------------- | :----------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------ |
| `flow`                | `nodes: [{ key, label }]`, `edges: [{ from, to }]`                 | `node.kind`: `process` \| `decision` \| `terminal` \| `data`; `node.description`; `edge.label`, `edge.style` (`solid` \| `dashed`); `direction` (`right` \| `down`); `groups: [{ key, label, nodes }]`                                                                   | ≤ 30 nodes, ≤ 120 edges         |
| `sequence`            | `actors: [{ key, label }]`, `steps: [{ from, to, label }]`         | `step.style`: `call` \| `return` \| `async`; `step.note`; `from === to` draws a self-call loop                                                                                                                                                                           | ≤ 12 actors, ≤ 40 steps         |
| `schema`              | `tables: [{ key, label, fields: [{ name }] }]`                     | `field.type`, `field.key` (`primary` \| `foreign`), `field.references` (target table `key`)                                                                                                                                                                              | ≤ 30 tables, ≤ 40 fields/table  |
| `state`               | `states: [{ key, label }]`, `moves: [{ from, to }]`                | `state.kind`: `start` \| `normal` \| `end`; `state.current: true` (max 1); `state.description`; `move.label`, `move.style`; `direction`; self-loop (`from === to`) allowed once per state; no moves leave an `end` state                                                 | ≤ 30 states, ≤ 120 moves        |
| `systems`             | `systems: [{ key, label, kind }]`, `connections: [{ from, to }]`   | `system.kind`: `laptop` \| `desktop` \| `server` \| `cloud` \| `database` \| `queue` \| `browser` \| `phone` \| `person`; `connection.direction`: `one-way` \| `both` \| `none`; `connection.label`, `connection.style`; `zones: [{ key, label, systems }]`; `direction` | ≤ 30 systems, ≤ 120 connections |
| `tree`                | `nodes: [{ key, label, kind }]`, `branches: [{ from, to, label }]` | `node.kind`: `question` \| `outcome`; `node.tone` (outcomes only): `good` \| `bad` \| `neutral`; single root, no cycles, each node has at most one incoming branch; `direction`                                                                                          | ≤ 30 nodes                      |
| `ideas`               | `centre: { label }`, `ideas: [{ key, label }]`                     | `idea.parent` (omit to branch from centre; US alias `center` also accepted); `layout`: `radial` \| `tree`                                                                                                                                                                | ≤ 30 ideas, ≤ 3 levels deep     |
| `screens`             | `screens: [{ key, label }]`, `arrows: [{ from, to }]`              | `screen.frame`: `phone` \| `desktop`; `screen.description`; `screen.figure`: `{ src, alt }` (inline raster `data:image/(png\|jpeg\|webp\|gif);base64,...` only — no external URLs or SVG data URIs); `arrow.label`, `arrow.style`; `direction`                           | ≤ 12 screens, ≤ 120 arrows      |

All 8 types accept an optional top-level `title` (used as SVG `aria-label`; otherwise `<figcaption>` text is used). Declarative diagrams count as visual elements in Pharos's quality linter just like inline `<svg>`.

## 11b. Declarative charts (`<figure data-pharos-chart="...">`)

When a report needs a financial/metric bridge, flow allocation, 2×2 matrix, cross-team handoff swimlane, Gantt schedule with gates/dependencies, or before-vs-after range comparison — **prefer declarative charts over hand-coded SVG geometry**. Pharos validates every block strictly on `publish_document` (returning crisp path-level 400 errors on invalid specs) and compiles it deterministically at serve time into a responsive, `html.dark`-aware, click-to-focus inline `<svg>` using tabular numerals and the restrained Swiss palette (zero rainbow AI-slop, zero label collisions).

Syntax (prefer `<script type="application/json">`; raw JSON inside `<figure>` is also accepted, plus optional `<figcaption>`):

```html
<figure data-pharos-chart="waterfall">
  <script type="application/json">
    {
      "unit": "$",
      "start": { "label": "Q1 Base", "value": 120 },
      "steps": [
        { "label": "New seats", "value": 42 },
        { "label": "Expansion", "value": 18 },
        { "label": "Gross ARR", "kind": "subtotal" },
        { "label": "Churn", "value": -24 }
      ],
      "totalLabel": "Q2 Ending"
    }
  </script>
  <figcaption>FIG. 2 · Quarterly ARR bridge ($k) · click any bar to focus</figcaption>
</figure>
```

All 9 declarative chart types (every compiled chart automatically includes a built-in `Chart / Table / Sources` switcher derived from the same canonical spec):

| `data-pharos-chart` | Required keys                                                                                         | Optional keys & notes                                                                                                                                                                                                 | Limits                                    |
| :------------------ | :---------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------- |
| `waterfall`         | `steps: [{ label, value }]`                                                                           | `start: { label, value }`; `step.kind`: `delta` \| `subtotal` \| `total` (omit `value` on `subtotal`/`total` to auto-sum); `totalLabel`, `showTotal`; `better`: `up` \| `down`; `unit` / `prefix` / `suffix`         | ≤ 24 steps                                |
| `sankey`            | `nodes: [{ key, label }]`, `flows: [{ from, to, value }]`                                             | `node.column` (0–5, auto-layered DAG if omitted); `node.tone` / `flow.tone`: `neutral` \| `accent` \| `warn` \| `danger`; `columns: [...]` (stage headings); `unit` / `prefix` / `suffix`; strictly acyclic, value > 0 | ≤ 36 nodes, ≤ 80 flows, ≤ 6 stages        |
| `quadrant`          | `xAxis: { label }`, `yAxis: { label }`, `quadrants: { topLeft, topRight, bottomLeft, bottomRight }`, `items: [{ label, x, y }]` | `axis.low` / `high` / `min` / `max` / `mid` (defaults 0–100, mid 50); `highlight` (or alias `tint`: quadrant key or name); `item.emphasis: true`, `item.tone`, `item.note`; auto-switches to numbered key if crowded  | ≤ 24 items                                |
| `swimlane`          | `lanes: [{ key, label }]`, `steps: [{ key, lane, label }]`                                            | `step.kind`: `step` \| `milestone`; `step.status`: `done` \| `active` \| `waiting` \| `blocked`; `step.wait` (e.g. `"9 h"`); `handoffs` (or alias `arrows`): `[{ from, to, label?, style? }]` (chains in order if omitted) | ≤ 8 lanes, ≤ 30 steps, ≤ 60 handoffs      |
| `plan-bars`         | `items: [{ key, label, start+end \| date }]`                                                          | Calendar dates `YYYY-MM-DD`; `lanes: [...]`; `today: "YYYY-MM-DD"`; `gates: [{ date, label }]`; `item.status`: `todo` \| `doing` \| `blocked` \| `done` \| `late`; `item.dependsOn: [keys]`; `item.note`              | ≤ 40 items, ≤ 12 lanes, ≤ 6 gates         |
| `dumbbell`          | `items: [{ label, first, second }]` (aliases `before` / `after` accepted)                             | `firstLabel` / `secondLabel` (or `beforeLabel` / `afterLabel`, defaults `"Before"` / `"After"`); `better`: `up` \| `down`; `sort`: `gap` (default, biggest shift first) \| `input`; `unit` / `prefix` / `suffix`      | ≤ 30 items                                |
| `bar`               | `items: [{ label, value }]` **or** `categories: [...]` + `series: [{ label, values }]`                | `orientation`: `vertical` (default) \| `horizontal`; `mode`: `grouped` (default) \| `stacked`; `target: { value, label?, tone? }`; direct value labels at bar ends; `unit` / `prefix` / `suffix`                      | ≤ 24 items, ≤ 16 categories, ≤ 4 series   |
| `line`              | `xLabels: [...]` (alias `labels`), `series: [{ label, values }]` (`null` creates gaps)                | Direct end-of-line series labels (zero detached legend box); `series.style`: `solid` \| `dashed`; `area: true` (single-series tint); `yMin` / `yMax`; `target: { value, label?, tone? }`; `unit` / `prefix` / `suffix` | ≤ 36 X points, ≤ 4 series                 |
| `bar-table`         | `rows: [{ label, value }]` (alias `items` accepted)                                                   | Ranked Swiss table with proportional inline bars; `labelHeading`, `valueHeading`, `extraColumns: [...]` (≤ 3), `row.extra: [...]`, `sort`: `desc` \| `asc` \| `input`, `max` (> 0); `unit` / `prefix` / `suffix`      | ≤ 24 rows, ≤ 3 extra columns              |

All 9 types accept an optional top-level `title` (rendered above the chart and used as SVG `aria-label`; otherwise `<figcaption>` text is used) and optional `sources: [{ fileId?, label, note? }]` (≤ 12 entries; `fileId` auto-links into `sourceFileIds` and opens in the Pharos file viewer from the `Sources` tab). Clicking or pressing `Enter`/`Space` on any bar, line series, bar-table row, node, flow ribbon, scatter point, swimlane step, schedule bar, or dumbbell row focuses it (and its connected upstream/downstream path); clicking again or pressing `Escape` resets. Declarative charts count as visual elements in Pharos's quality linter just like inline `<svg>`.

## 11c. Impulse narrated explainers & rendered video briefs (`.video-brief`)

Use an **Impulse narrated explainer** or a **Rendered Video Brief** when timed sequencing, before/after contrast, or a recorded demo communicates faster than static charts. **Do NOT use declarative `<figure data-pharos-motion="...">` slideshows:** static declarative slide decks are disabled and rejected by `publish_document` (legacy already-published reports still render cleanly).

### Rendered video brief (`.video-brief`) & WebVTT subtitles

Attach `.mp4`/`.webm` (`fileType: "video"`), poster `.webp`/`.png` (`fileType: "image"`), and optional `.vtt` captions (`mimeType: "text/vtt"`), stream bytes via `HTTP PUT` directly to each returned `uploadUrl` (signed on authenticated hosts), and embed:

```html
<figure class="video-brief">
  <video controls playsinline preload="metadata" poster="/api/files/<posterId>/content">
    <source src="/api/files/<videoId>/content" type="video/mp4" />
    <track kind="subtitles" srclang="en" label="English" src="/api/files/<vttId>/content" default />
  </video>
  <div class="video-chapters">
    <button type="button" data-seek="0">1. Kickoff · 0:00</button>
    <button type="button" data-seek="7">2. Brief · 0:07</button>
  </div>
  <figcaption>FIG. 4 · Recorded walkthrough · click any chapter to jump</figcaption>
</figure>
```

- Add `ratio-4x3` or `ratio-9x16` to `.video-brief` for non-16:9 recordings.
- Pharos automatically signs same-project `/api/files/<id>/content` URLs inside sandboxed reports (including Impulse `pharos_embed.json` narration audio/images), injects `crossorigin="anonymous"` when `<track>` is present, auto-links embedded files into `sourceFileIds`, and displays the video poster in Library cards.

### Impulse narrated explainer embed (version-following, auto-triggered on long reports)

Pharos integrates with the companion **Impulse** engine dynamically without pinning an Impulse version:

- **When to invoke automatically:** Whenever a narrative report reaches **`>= 700` words** or **`>= 4` substantive sections with `>= 450` words** (excluding `board` kinds and short interactive `data-field` checklists under 700 words), load `impulse-pharos-video` or run `pharos impulse status` and verify it resolves a **local installation** (`source` is `flag`, `env`, `workspace`, `node_modules`, or `path` — **not** `npx`). Build and embed a 45–90s narrated walkthrough of the report's core conclusions right at the top; if no local install or Chrome/TTS is available, attach a rendered `<video>` clip or keep crisp static diagrams/charts — **never** emit `<figure data-pharos-motion>` slideshows (rejected on publish). (`publish_document` also surfaces a non-blocking `videoSuggestion` payload when a long report is published without a real video or Impulse walkthrough.)
- Run `pharos impulse status` first; once a local installation is confirmed, inspect available native formats with `pharos impulse formats`.
- Run `pharos impulse sync-skill` once to live-link Impulse's `impulse-pharos-video` skill into local agent skill directories so every Impulse upgrade is picked up automatically.
- Build via `pharos impulse build --input topic.json --out ./dist/video ...` (all flags pass through verbatim to the active Impulse version).
- Upload `narration.mp3` (and a crisp 16:9 poster plus any `media-spotlight` images) via `attach_file` + `HTTP PUT` directly to each returned `uploadUrl` (signed on authenticated hosts — no shell token required). When **embedding inside an existing multi-section report**, write your report HTML template to disk (optionally placing `<!-- pharos:impulse-styles -->`, `<!-- pharos:impulse walkthrough -->`, and `<!-- pharos:impulse-scripts -->` markers, or letting Pharos insert cleanly below `.kpis`), run `pharos impulse embed --dir ./dist/video --into ./report.template.html --out ./report.html --audio-file-id <audioId> --poster-file-id <posterId> --asset-file-id hero_ui=<imgId>` (prints only compact `{ outPath, byteLength, sha256, impulseHash, valid: true }` without dumping ~250 KB of JS into context), and on HTTP MCP servers publish via **staged HTML upload**: call `publish_document` with `{ projectId, id?, prepareHtmlUpload: { byteLength, sha256 } }`, stream `./report.html` via `HTTP PUT` (`Content-Type: text/html; charset=utf-8`) to `htmlUploadUrl`, and finalize with `publish_document` using `htmlUploadId` instead of inline `html` (over stdio MCP, pass inline `html` directly). Pass `--title "..."` only when generating a standalone video-only report.
- Pharos auto-links `DATA.audioSrc`, `DATA.assets`, and `data-pharos-poster` into `sourceFileIds`, signs all same-project media URLs inside the opaque report sandbox, tracks `data-pharos-impulse-hash` in structural revision diffs, passes `lintVisualReportHtml` with `0` warnings, and renders the poster + `Video` badge in Library.
- **Unified Swiss player chrome (automatic):** Pharos automatically skins Impulse embeds (and optional semantic `data-pharos-player="impulse"` / `data-pharos-player-slot="stage|controls|play|rate|scrub|time|chapters|toolbar|meta|hud"` hooks) to match Motion Brief and Video Brief — a fixed `42px` icon-first transport rail beneath the stage (geometric Play/Pause symbol, 2px scrubber, tabular time, and a sliders settings icon), an overlaid floating Settings & Speed dropdown (`0.75×`–`1.5×`, viewport device icons, SFX speaker toggle, DOM X-Ray, and QA metadata) opening upward with zero layout shift, and a crisp hairline numbered chapter index (`01 Title`, switching to 2 columns at 6+ scenes and collapsing cleanly down to narrow columns) with layout bracket tags stripped from visible labels.

## 11d. Bespoke hand-coded interactive diagrams

Use an interactive diagram when a report explains a connected flow — a process with hand-offs, a dependency chain, a multi-team workflow, or a system map with roughly 5 to 12 boxes — where inspecting one box and its links makes the picture clearer than static labels. For simple counts, trends, or 2–3 linear steps, stick to a plain static `<svg>` chart instead. Full example to copy: `examples/06-interactive-diagram.html`.

Rules for interactive diagrams:

- **No outside resources:** draw the diagram as inline `<svg>` with inline `<style>` and a small plain inline `<script>`. Never load external JS libraries, web fonts, images, or `http://`/`https://` URLs (omit `xmlns="http://..."` on HTML5 inline `<svg>`).
- **Keyboard reachable:** give the diagram viewport `tabindex="0"` with a visible focus ring so keyboard users can zoom and pan (`+`/`=`, `-`, `0`, `F`, and arrow keys), and give every diagram box `tabindex="0"`, `role="button"`, and `Enter`/`Space` selection.
- **Works without hover on touch:** hovering may highlight connected arrows, but clicking or tapping a box must select it, keep its links highlighted, and show its details in a side card inside the report. Never hide essential information behind hover-only tooltips. Plain wheel scrolling must keep scrolling the page; zoom only on `Ctrl`/`Cmd` + wheel, buttons, or keys.
- **Light and dark mode:** drive all SVG box fills, borders, arrow strokes, and detail card colours from CSS variables in `:root` and `html.dark` so Pharos's theme switch updates the diagram live. In a kit report use the kit tokens (`var(--ink)`, `var(--mute)`, `var(--rule-strong)`, `var(--tint)`, `var(--accent)`) or `currentColor`; never a fixed white or near-white box fill or background.
- **Keep under the report size limit:** reports must stay under 1.5 MB; keep interactive diagrams compact (aim for well under 100 KB) by storing node details in a small inline object instead of duplicating markup or embedding large images.

Short checklist before publishing an interactive diagram:

- [ ] Opens with a one-sentence headline, 3–5 `.kpi` numbers, and `data-section` sections.
- [ ] Zero external URLs, scripts, fonts, or network calls (`validateVisualReportHtml` passes with zero errors).
- [ ] Every box can be reached with `Tab` and selected with `Enter`, `Space`, click, or tap.
- [ ] Selecting a box updates an in-report side card with details and connected steps (no hover required).
- [ ] Filter chips dim unrelated boxes cleanly, and pan/zoom works with buttons, `Ctrl`+wheel, and keys while plain wheel scrolls the page.
- [ ] Readable in both light and dark themes and well below the 1.5 MB size limit.

## 11e. Visual Routing Matrix (Pick the right visual for the question)

Pick **one** chart or diagram per section that directly answers the reader's core question—never stack decorative visuals that repeat the same numbers:

| Question the reader is asking | Best Pharos visual | Why it wins |
| :---------------------------- | :----------------- | :---------- |
| "Which option scores highest across criteria?" | `data-pharos-chart="bar-table"` | Proportional inline bars + exact score + 1–3 extra columns (effort, risk, status) in one scannable scorecard |
| "How did metric X trend over time (1–4 series)?" | `data-pharos-chart="line"` | Direct end-of-line series labels + optional target cap + clean null-gap breaks |
| "How do categories compare or stack to a total?" | `data-pharos-chart="bar"` | Vertical/horizontal grouped or stacked bars with direct end value labels |
| "How did we get from Start to Total?" | `data-pharos-chart="waterfall"` | Explicit positive/negative deltas + subtotals + running bridge |
| "What shifted before vs. after?" | `data-pharos-chart="dumbbell"` | Sorted biggest-gap-first range comparison with exact signed shifts |
| "Where does budget, traffic, or volume flow?" | `data-pharos-chart="sankey"` | Multi-stage proportional allocation with click-to-trace paths |
| "Which bets are high-impact vs. low-effort?" | `data-pharos-chart="quadrant"` | 2×2 strategic cutline matrix with highlighted winning quadrant |
| "Where do handoffs wait across teams?" | `data-pharos-chart="swimlane"` | Cross-team lanes with explicit wait-time callouts |
| "What ships when, and what blocks what?" | `data-pharos-chart="plan-bars"` | Calendar Gantt bars with dependency arrows, today marker, and release gates |
| "How does the system, protocol, or policy branch?" | `data-pharos-diagram="flow\|sequence\|systems\|tree\|state\|schema\|screens"` | Deterministic zero-overlap architecture/logic diagrams |

## 12. Embedded illustrations and images

Reports may embed generated illustrations (for example from Nano Banana or another image model) or cropped screenshots as inline data URIs (`<img src="data:image/webp;base64,..." alt="..." />` or JPEG/PNG). Pharos automatically makes every `data:image/` picture **click-to-zoom full screen** (zoom, pan, step through, Escape to close).

- **Use generated art for scenes and concepts, not data charts:** great for architectural cutaways, product mockups, physical workflows, and visual metaphors in Domain Primers. Keep inline `<svg>` for charts with exact numbers, crisp labels, interactive diagrams, and visuals that adapt to light and dark mode.
- **No tiny text baked into generated images:** generate clean, text-free illustrations and keep all labels, callouts, and `FIG. n` captions in crisp HTML text beside or below the image.
- **Compress to fit the 1.5 MB report limit:** base64 adds ~33% overhead. Resize wide visuals to ~1100–1300 px and compress to WebP or JPEG (~80–200 KB per image) so the whole HTML report stays well below 1.5 MB.
- **Always include meaningful `alt` text and a `FIG. n` caption.** Give the image a soft `1px solid var(--rule)` border and sharp `0–2px` corners (never above `4px`) so light-toned art sits cleanly on both light and dark pages.
- **Reading existing images:** when a project has photos, scans, or screenshots, inspect them and summarize or annotate the key findings visually rather than dumping huge raw scans into a report (attach the full original via `attach_file` and link it with `data-file-id`).
- **Show concrete before/after proof in audits and reviews:** do not stop at a plain summary table when reporting bugs, reviews, or architectural fixes. Pair every catch and resolution with concrete visual evidence:
  - `data-pharos-chart="dumbbell"` for measured before-and-after metrics (latency, contrast ratios, error rates, payload size);
  - `data-pharos-diagram="sequence"` for race conditions, auth handshakes, or release pipelines;
  - `data-pharos-diagram="tree"` for routing, policy, or decision branches;
  - `.compare` side-by-side plates showing the exact broken output vs. verified fixed output (or cropped before/after screenshots).

## 13. Checks Pharos runs

Before calling `publish_document`, you can run `pharos check <report.html> --takeaway "..." --strict` locally (SQLite-free; add `--json` for structured output) to execute the exact same validation, declarative compilation, quality lint, and Impulse video-threshold checks.

`publish_document` **rejects** a report that has:

- external `<script src>`, `<link href="http…">` or CSS `@import url(http…)`;
- network calls (`fetch(`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`);
- `<iframe>`, `<object>`, `<embed>`, `<base>`, `<meta http-equiv="refresh">`, or declarative `<figure data-pharos-motion>` / `data-pharos-mo` slideshows;
- `document.cookie`, `window.top` or `parent.document`;
- more than 1.5 MB, or plain Markdown instead of HTML;
- malformed `<figure data-pharos-diagram="...">` or `<figure data-pharos-chart="...">` JSON, unknown types, broken node/actor/table/lane/item references, invalid calendar dates, invalid screen image URLs, or diagram/chart limit violations.

It **warns** (still publishes, and returns `revisionNeeded: true` + `revisionGuidance` over MCP so the agent fixes and re-publishes with the same `id` — capped at 2 revision rounds before reporting any remaining notes) when:

- there is no chart, table or `kpi` number;
- more than 90 words come before the first chart or number;
- the takeaway is shorter than 10 or longer than 240 characters;
- source files are attached but no `data-file-id` button points at them;
- dark mode uses `[data-theme="dark"]` without `html.dark`;
- `data-section` uses bare numbers (`"1"`, `"2"`) instead of readable titles;
- `data-explain` holds a long sentence (> 60 chars) instead of putting the explanation in `data-tip`;
- the layout has card soup (`5+` `.card` boxes), thick left-stripe rounded boxes, an `.eyebrow`/`.kicker` above `<h1>`, `5+` `.pill` badges, a rainbow chart palette (`5+` series vars, `5+` saturated colors with a legend, or `6+` saturated colors), numbered `.step-num` circle cards, a KPI ratio repeated inside `<h1>`, or an unbroken `<p>` paragraph over 180 words outside `<details>`;
- the report reads like a chronological activity log (`"Summary of work completed"` / `"What I did"` headline, `2+` diary sections like `"Files changed"` / `"Actions taken"`, or `4+` first-person `"I updated…"` / `"We edited…"` work-log bullets outside `<details>`) instead of a reader-first executive brief (see `references/WRITING-CRAFT.md`).

## 14. Boards on the map

A board is a report of kind `"board"` (topic `"Boards"`) whose HTML holds one data block, `<script type="application/pharos-board+json">…</script>`. Pharos lists it in the project map's view dropdown and draws it with the map's own cards; the report page shows the same drawing above the report with an "Open on the map" link. The block is data, not code: the checks above do not count it.

```json
{"title": "Path to a public release",
 "nodes": [{"id": "a", "ref": "task:itm_1", "group": "Ship"},
           {"id": "g", "label": "Public repository goes live", "kind": "goal", "x": 600, "y": 120}],
 "edges": [{"from": "a", "to": "g", "label": "must finish first", "style": "strong"}]}
```

- **nodes:** `id` (unique on the board), then either `ref` (`task:<id>`, `decision:<id>`, `report:<id>` or `file:<id>`, in the same project) or `label`. Optional: `kind` (`"goal"`), `group` (keeps boxes together in a column), `x`/`y` in pixels.
- **edges:** `from`, `to`, optional `label` (a few words) and `style` (`"strong"` or `"dashed"`).
- **Live state:** titles and states come from Pharos when the board is drawn, never from your words; a deleted task leaves a dashed box until you redraw.
- **Limits:** 60 nodes, 150 edges, 100 KB of JSON. Extra nodes and lines to unknown ids are left out, and the board says so.
- **Draw what no view shows:** do not repeat the Plan or the Dependencies view.
