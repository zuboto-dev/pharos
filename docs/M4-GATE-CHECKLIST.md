# Pharos v2 — M4 Daily-Use Gate Checklist (Observational Gate + Historical Template)

> **Updated Dec 12, 2026 (Observational Gate):** Manual self-timed 30-second forms are superseded by passive local zero-PII signals (`~/.pharos-v2/friction.db` via `POST /api/friction` and `GET /api/friction/summary?days=7`) plus the read-only weekly transcript repair audit (`pnpm audit:transcripts --days 7`). Zero keystrokes, zero search text, zero report prose, and zero MCP tool expansion. The original manual template is preserved below for historical reference.

Before expanding Pharos with any background automation (agent runners, schedulers, daemons, hooks, or extra MCP tools), the local app must prove itself in real daily use for **7 consecutive days** across active projects.

This gate enforces **Charter §4**: _Prove the core loop works cleanly before adding complexity._

---

## The 30-Second Test (5 Questions per Project)

Open Pharos fresh each day and pick an active project. Start a 30-second timer and check whether you can answer all five questions **from Pharos alone** without opening terminals, raw folders, or chat logs:

|   #    | Question                                                 |  Target  | What Makes It Pass                                                          |
| :----: | :------------------------------------------------------- | :------: | :-------------------------------------------------------------------------- |
| **Q1** | **Where is this project right now?**                     | `<= 5s`  | Current stage, % progress, and status are visible at first glance.          |
| **Q2** | **What is the single biggest blocker or bottleneck?**    | `<= 10s` | Blocked item or bottleneck visual stands out without digging through prose. |
| **Q3** | **What is the next deadline or cutoff date?**            | `<= 5s`  | Upcoming due date and countdown are immediately visible.                    |
| **Q4** | **What changed since I last looked?**                    | `<= 5s`  | Newly updated reports, tasks, or decisions since your last visit are clear. |
| **Q5** | **What decision or next move needs my input right now?** | `<= 5s`  | Open decision card or prioritized next action is one click away.            |

**Combined target:** All 5 questions answered accurately in **`<= 30 seconds` total per project**.

---

## 7-Day Validation Log

Record one row per real check-in session (at least 5 days across 3–5 real projects):

| Day | Date         | Project Checked | Total Time (s) | Q1  | Q2  | Q3  | Q4  | Q5  | Friction / What Made You Leave Pharos |
| :-: | :----------- | :-------------- | :------------: | :-: | :-: | :-: | :-: | :-: | :------------------------------------ |
|  1  | `YYYY-MM-DD` |                 |                | [ ] | [ ] | [ ] | [ ] | [ ] |                                       |
|  2  | `YYYY-MM-DD` |                 |                | [ ] | [ ] | [ ] | [ ] | [ ] |                                       |
|  3  | `YYYY-MM-DD` |                 |                | [ ] | [ ] | [ ] | [ ] | [ ] |                                       |
|  4  | `YYYY-MM-DD` |                 |                | [ ] | [ ] | [ ] | [ ] | [ ] |                                       |
|  5  | `YYYY-MM-DD` |                 |                | [ ] | [ ] | [ ] | [ ] | [ ] |                                       |
|  6  | `YYYY-MM-DD` |                 |                | [ ] | [ ] | [ ] | [ ] | [ ] |                                       |
|  7  | `YYYY-MM-DD` |                 |                | [ ] | [ ] | [ ] | [ ] | [ ] |                                       |

---

## Core Loop Health Checks (End of Week)

- [ ] **Real usage:** Opened Pharos voluntarily on at least 5 of 7 days to check real projects.
- [ ] **Report readability:** Published visual reports via `publish_document` with **0 quality warnings** and zero raw Markdown walls.
- [ ] **Evidence trust:** Clicked source chips (`data-file-id`) to verify attached local PDFs/spreadsheets without leaving Pharos.
- [ ] **Decision loop:** Answered, deferred, or declined real decisions inside Pharos and saw agents read those answers via `list_inbox`.
- [ ] **Data safety:** Local SQLite DB (`~/.pharos-v2/pharos.db`) ran all week with automatic backups in `~/.pharos-v2/backups/` and zero data loss.

---

## Gate Decision Rule

- **PASS → Unlock M4:** At least **80% of timed check-ins** answer Q1–Q5 in `<= 30s`, and all 5 Core Loop Health Checks are ticked. You may now design optional M4 automation (only for repetitive friction recorded in the log above).
- **STOP / FIX FIRST:** If any single question repeatedly fails (> 30s or forced you back into terminal/chat logs), **do not add runners, schedulers, or new MCP tools**. Fix that clarity or workflow bottleneck in the existing viewer, reporter skill, or 8-tool MCP contract first, then restart the 7-day log.
