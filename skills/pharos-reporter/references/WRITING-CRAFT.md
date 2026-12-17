# Pharos Executive Writing Craft (Reader-First Reports)

A Pharos report is a **decision-ready executive brief for the owner**, not a work diary or changelog of everything an agent touched. Good visual layout (`references/VISUAL-REPORT-STYLE-GUIDE.md`) cannot rescue a report whose prose reads like a chronological commit log.

## 1. Combine Installed Writing Skills with Pharos Visual Grammar

Before drafting a substantive report, check whether your environment already has writing, editorial, communication, or domain-briefing skills installed (for example: executive memo, technical writing, copy-editing, narrative clarity, or strategy brief skills).

- **Use those writing skills for argument, clarity, and tone** — crisp active verbs, conclusion-first structure, zero filler, concrete evidence, and audience-appropriate language.
- **Use `pharos-reporter` and `VISUAL-REPORT-STYLE-GUIDE.md` for visual structure** — Swiss Base Kit (`.pharos-editorial`), `.kpis`, declarative diagrams/charts, inline `data-file-id` / `.refs` citations, and `data-explain` / `data-tip` plain-English popovers.
- **Never collapse into raw Markdown or agent-centric narration.** Even when a general writing skill uses Markdown templates, translate its clear argument into Pharos's self-contained Swiss HTML structure.

## 2. Separate Work Logs from Owner Briefs

Every piece of engineering or research output has a right home in Pharos. Putting implementation logs inside a report buries the insight the owner actually opened Pharos to read.

| What you want to record | Where it belongs in Pharos | Never put it here |
| :--- | :--- | :--- |
| Files edited, commands run, test counts, branch/commit steps | `upsert_progress` (`items[].outcomes`) or a short 1–3 sentence comment | Main sections of a report (`<h2>Files changed</h2>`) |
| What changed for the user or business, risks, trade-offs, visual proof | `publish_document` (Swiss visual report) | Buried in a long task comment or chat |
| A choice the owner needs to make (options + trade-offs + default) | `ask_decision` linked to the report | Question hidden in paragraph 4 of prose |
| Raw source files, spreadsheets, transcripts, logs, recordings | `attach_file` cited via inline `button[data-file-id]` or compact `.refs` | Pasted verbatim into report prose |
| Optional deep audit trail / verification commands | Collapsed `<details><summary>Verification details</summary>…</details>` at the bottom | Above the fold or as main report sections |

## 3. Pyramid / SCQA Blueprint (Write Top-Down, Never Chronologically)

Agents work bottom-up (inspect → edit → test → verify), so writing chronologically produces an activity log. Owners read top-down:

1. **Answer first (`<h1>` + `takeaway` + `.lead`):** State the conclusion, risk, or outcome in plain English.
   - Avoid: `"Summary of work completed"` · `"Session recap"` · `"What we built today"`
   - Prefer: `"Checkout retry fix removes 94% of duplicate billing errors"` · `"One vendor sign-off blocks $14.4k in annual savings"`
2. **Outcome metrics (`.kpis`), not activity counts:** Show what moved for the reader — error rate, latency, revenue impact, days to deadline, or remaining blockers. Avoid bragging about `"12 files changed"` or `"4 commits"`.
3. **Claim-based section headings (`data-section` + `<h2>`):** Every section title should read as a finding or implication so the owner can grasp the whole report from the sidebar outline alone.
   - Avoid: `"What I did"` · `"Files modified"` · `"Tests run"` · `"Changes made"`
   - Prefer: `"Why the old layout broke on long file names"` · `"Two open risks before billing goes live"` · `"Three options for launch timing"`
4. **Proof over narration:** Cut first-person process narration (*"First I inspected…, then I refactored…, next I ran…"*). Show one concrete visual per claim — a `dumbbell` before/after chart, a `flow`/`sequence` diagram, a `.compare` before/after plate, or an open table — and link supporting files in a compact `.refs` strip.
5. **Explicit limits (`.honesty`) and crisp next decision (`ask_decision`):** Name what was *not* tested or remains uncertain in `.honesty`, and surface any owner trade-off as a 1-click decision card.
6. **Narrated Impulse walkthrough on long briefs (`>= 700` words, or `>= 4` sections and `>= 450` words):** When a report grows long enough that skimming takes more than 2 minutes (excluding map boards and short interactive fill-in checklists), proactively load the `impulse-pharos-video` skill and embed a 45–90s narrated Impulse explainer video right beneath the KPI strip so the owner can grasp the whole argument in one minute before diving into sections (never substitute a declarative `<figure data-pharos-motion>` slideshow — slideshows are disabled and rejected on publish).

## 4. Concrete Before / After Rewrites

### Example A · Milestone Delivery
- **Before (Activity Log — avoid):**
  > `<h1>Summary of work completed on player UI</h1>`
  > `<h2>What I did</h2>` — "I edited `render.ts` and `html-safety.ts`. I added CSS rules for the player drawer. I updated 3 test files and ran `pnpm test`."
  > `<h2>Files changed</h2>` — list of 6 file paths.
- **After (Executive Brief — do this):**
  > `<h1>Embedded videos now match Pharos's Swiss editorial frame</h1>`
  > `<p class="lead">Developer viewport toggles and QA badges now tuck cleanly into an Options drawer, leaving a calm transport bar and scannable chapter index.</p>`
  > **KPIs:** `3` player types unified · `0` dark-mode contrast breaks · `6 → 2` visible controls on load
  > **Sections:** `1. Before and after player chrome` (`.compare` plate) · `2. How existing and future videos adapt automatically` (`flow` diagram) · `<details>` for technical implementation notes.

### Example B · Security or Code Audit
- **Before (Activity Log — avoid):**
  > `<h1>Audit changes made</h1>`
  > `<h2>Actions taken</h2>` — "We checked all routes, fixed 2 token bugs, added unit tests, and verified the build."
- **After (Executive Brief — do this):**
  > `<h1>Two session-boundary gaps closed before public launch</h1>`
  > `<p class="lead">Cross-project file downloads and unauthenticated preview links are now blocked; one key-rotation cadence decision remains.</p>`
  > **KPIs:** `2` high risks closed · `0` open P0/P1 findings · `1` policy choice waiting on owner
  > **Sections:** `1. How the cross-project bypass worked and how it is blocked` (`sequence` diagram) · `2. Verified risk closure across all endpoints` (open table + `.refs`) · `3. Remaining scope limits` (`.honesty`).

### Example C · Research or Strategy Brief
- **Before (Activity Log — avoid):**
  > `<h1>Research session notes</h1>`
  > `<h2>What we reviewed</h2>` — "I read the Terms of Service, Privacy Policy, and subprocessor draft and listed their clauses below."
- **After (Executive Brief — do this):**
  > `<h1>Three legal disclosures must publish before taking paid sign-ups</h1>`
  > `<p class="lead">Privacy notice and MCP subprocessor disclosures are ready to ship; billing refund terms need one owner choice.</p>`
  > **Sections:** `1. Mandatory pre-launch sequence before billing opens` (`plan-bars` or `<ol class="steps">` + compact `.refs` strip of draft documents) · `2. Trade-off on annual refund terms` (`.compare`) · linked `ask_decision` card.

## 4b. Decision Audit Executive Craft (When a Choice Awaits the Owner)

Whenever a report supports an owner choice (architecture cutline, vendor selection, pricing tier, launch gate, or build-vs-buy), structure it as a **5-part Decision Audit** (copy-ready template: `examples/09-decision-audit-report.html`):

1. **Recommendation & cutline first (`<h1>` + `.lead` + `.kpis`):** State the recommended option, the decisive reason in plain English, and the 3–4 numbers that settle the choice (e.g., cost delta, latency gap, weeks to ship, blast radius).
2. **Weighted scorecard (`data-pharos-chart="bar-table"`):** Rank all 2–4 candidate options by composite score or primary metric alongside 1–3 concrete columns (`Effort`, `Risk`, `Reversibility`) and link the underlying source files in `sources`.
3. **Option trade-offs & failure modes (`.compare` or open table):** State explicitly what breaks or gets deferred under *each* option—including the recommended one—so the owner sees honest trade-offs rather than a sales pitch.
4. **Assumptions & reversal trigger (`.honesty`):** Name what was not measured, what assumption would flip the recommendation, and how costly it is to reverse later.
5. **1-click owner action (`ask_decision`):** Pair the report with a structured `ask_decision` card referencing `documentId` and matching option labels so the owner decides in one click without re-reading chat.

## 4c. Visual Completion Proof (Show How It Works, Not Just Numbers Done)

When reporting a finished feature, milestone, or release, never treat a "100% done" progress bar chart or a test-count bar chart as sufficient visual proof. Completion numbers confirm checks passed; they do not show the owner *what* changed or *how* it works. Put test and commit counts in `.kpis` or task `outcomes`, and spend your primary visual real estate showing the live deliverable:

| What was completed | Required visual proof inside the brief | Anti-pattern to avoid |
| :--- | :--- | :--- |
| **UI, onboarding, modal, or layout change** | Capture live screenshots from the running app (attach via `attach_file`, embed `<img src="/api/files/<id>/content">` for click-to-zoom) and/or embed a playable `<figure class="video-brief">` clip | Text-only feature list or a `100%` track-completion chart |
| **New chart, diagram, or interactive control** | Render a **live working instance** right inside the brief (with real clickable `Table` / `Sources` or controls) paired with screenshots showing toggled/interactive states | Static table listing "Chart type added: Done" |
| **Backend, pipeline, security, or refactor** | Draw a concrete **how-it-works diagram** (`flow`, `sequence`, `state`, or `schema`) tracing the actual mechanism plus a before/after `.compare` showing what changed structurally | Bar chart of test counts or files modified |

### Concrete Completion Rewrite
- **Before (Completion Scorecard — avoid):** `bar-table` with 6 tracks all at `100%` + `bar` chart of passing test counts.
- **After (Visual Proof Showcase — do this):** Playable walkthrough `<video>`, side-by-side live screenshots of the updated screens/modals, screenshots of a live `bar-table` toggling from **Chart** to **Table**, an interactive `bar-table` with real clickable `Sources`, and a `flow` diagram showing how the pipeline works end-to-end.
- **When live capture isn't possible (honest fallback):** If a screenshot or clip cannot be captured (e.g. a headless backend/CLI change or an unavailable browser), use a concrete mechanism diagram (`flow`/`sequence`/`state`/`schema`) plus a before/after `.compare` showing real behavior, note plainly what could not be captured, and never fabricate screenshots or placeholder visuals.

## 5. The 10-Second Pre-Publish Reader Check

Before calling `publish_document`, read only your `<h1>`, `takeaway`, `.kpis`, and `data-section` outline:

1. **Could a busy owner understand the outcome in 15 seconds** without opening any file or reading chat?
2. **Does every heading state a conclusion or decision**, rather than a step you took (`What I did`, `Files changed`, `Tests run`)?
3. **Do the KPIs measure impact or risk**, rather than agent effort (files touched, lines edited, commands run)?
4. **Is technical detail tucked neatly** into `upsert_progress` `outcomes`, linked source files (`.refs`), or a collapsed `<details>` block?
5. **Zero first-person work-diary prose** (*"I updated… I ran… I verified…"*) in the main body?
6. **If the report is long (`>= 700` words, or `>= 4` sections and `>= 450` words):** Did you open with a narrated `impulse-pharos-video` walkthrough (never a `<figure data-pharos-motion>` slideshow, which is rejected on publish) so the owner can grasp the brief in under 90 seconds?
7. **If reporting something completed/shipped:** Does the brief *show* how the deliverable looks or works (live screenshots, playable media, live working examples, or mechanism diagrams) rather than relying only on 100%-done progress bars or test-count charts?

> Pharos's non-blocking report linter automatically flags unmistakable activity-log headlines, diary section pairs, and first-person narration walls so you can rewrite before leaving the report for the owner.
