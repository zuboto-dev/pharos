import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MCP_TOOL_NAMES, getClaimAgeInfo, STALE_CLAIM_THRESHOLD_MS } from '@pharos/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { formatWorkspaceStatus, inspectWorkspaceStatus, runStatusCommand } from './cli.js';
import { PharosStore } from './db.js';
import {
  LocalFrictionLedger,
  inspectFrictionDbReadOnly,
  summarizeFrictionDbReadOnly,
} from './friction-ledger.js';
import { createPharosHttpServer } from './http.js';
import { createDemoSeed } from './seed.js';

const tempDirs: string[] = [];
function makeTempHome(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('Multi-agent review inbox, stale-claim release, and zero-side-file status', () => {
  it('surfaces needsReview in list_inbox({ forAgent }) and enriches ready rows without adding MCP tools', () => {
    expect(MCP_TOOL_NAMES).toHaveLength(7);

    const store = new PharosStore(makeTempHome('pharos-review-inbox-'));
    try {
      const { project } = store.upsertProgress({
        project: { id: 'prj_coord', name: 'Coordination Lab', summary: 'Multi-agent test' },
        stages: [{ id: 'stg_c1', title: 'Build', order: 0, status: 'active', summary: 'Build phase' }],
        items: [
          {
            id: 'itm_in_prog',
            stageId: 'stg_c1',
            title: 'Active PR awaiting Codex review',
            kind: 'action',
            status: 'in_progress',
            priority: 'high',
            assignee: 'gemini',
            claim: { agent: 'gemini' },
            reviewers: ['Codex', 'owner'],
            summary: 'Implemented feature',
            doneWhen: 'Codex signs off',
          },
          {
            id: 'itm_done_with_note',
            stageId: 'stg_c1',
            title: 'Completed task with open review note',
            kind: 'action',
            status: 'done',
            assignee: 'claude',
            reviewers: ['codex', 'owner'],
            summary: 'Already marked done',
            doneWhen: 'Verified',
          },
          {
            id: 'itm_done_clean',
            stageId: 'stg_c1',
            title: 'Historical completed task (no open notes)',
            kind: 'action',
            status: 'done',
            assignee: 'claude',
            reviewers: ['codex', 'owner'],
            summary: 'Finished last week',
            doneWhen: 'Verified',
          },
          {
            id: 'itm_backlog_open',
            stageId: 'stg_c1',
            title: 'Unstarted backlog task',
            kind: 'action',
            status: 'open',
            priority: 'normal',
            assignee: 'gemini',
            reviewers: ['Codex', 'owner'],
            dueDate: '2026-12-28',
            summary: 'Not started yet',
            doneWhen: 'Ship later',
          },
          {
            id: 'itm_archived_rev',
            stageId: 'stg_c1',
            title: 'Archived review task',
            kind: 'action',
            status: 'in_progress',
            assignee: 'gemini',
            reviewers: ['Codex'],
            summary: 'Should stay hidden',
            doneWhen: 'Hidden',
          },
        ],
        comments: [
          {
            itemId: 'itm_done_with_note',
            author: 'claude',
            to: 'codex',
            body: 'Please verify edge cases on commit abc123',
          },
        ],
      });

      store.setArchived('item', 'itm_archived_rev', { archived: true });

      // Codex sees in_progress + done-with-open-review-note, NOT unstarted backlog, NOT historical done, NOT archived
      const codexInbox = store.listInbox({ forAgent: 'codex' });
      expect(codexInbox.needsReviewCount).toBe(2);
      expect(codexInbox.needsReview?.map((r) => r.id)).toEqual([
        'itm_done_with_note', // open review note sorts first!
        'itm_in_prog',
      ]);
      expect(codexInbox.needsReview?.[0]).toMatchObject({
        projectId: project.id,
        projectName: 'Coordination Lab',
        openReviewNoteCount: 1,
        status: 'done',
      });
      expect(codexInbox.needsReview?.[1]).toMatchObject({
        claimedBy: 'gemini',
        status: 'in_progress',
        openReviewNoteCount: 0,
      });

      // Ready row includes enriched coordination metadata
      const readyBacklog = codexInbox.ready.find((r) => r.id === 'itm_backlog_open')!;
      expect(readyBacklog).toMatchObject({
        id: 'itm_backlog_open',
        projectId: project.id,
        projectName: 'Coordination Lab',
        kind: 'action',
        priority: 'normal',
        assignee: 'gemini',
        reviewers: ['Codex', 'owner'],
        dueDate: '2026-12-28',
        doneWhen: 'Ship later',
      });

      // Gemini (the claimant/assignee, not a reviewer) gets 0 needsReview
      const geminiInbox = store.listInbox({ forAgent: 'gemini' });
      expect(geminiInbox.needsReviewCount).toBe(0);
      expect(geminiInbox.needsReview).toEqual([]);

      // Resolving the review note removes itm_done_with_note from Codex's needsReview
      const noteId = codexInbox.notes.find((n) => n.targetId === 'itm_done_with_note')!.id;
      store.resolveComment(noteId, { resolvedBy: 'codex' });
      const codexAfterResolve = store.listInbox({ forAgent: 'codex' });
      expect(codexAfterResolve.needsReview?.map((r) => r.id)).toEqual(['itm_in_prog']);

      // includeResolved: true surfaces all non-archived items where Codex is a reviewer
      const codexAll = store.listInbox({ forAgent: 'codex', includeResolved: true });
      expect(codexAll.needsReview?.map((r) => r.id)).toEqual(
        expect.arrayContaining(['itm_in_prog', 'itm_done_with_note', 'itm_done_clean', 'itm_backlog_open']),
      );
      expect(codexAll.needsReview?.some((r) => r.id === 'itm_archived_rev')).toBe(false);

      // Self-authored note or broadcast by reviewer does NOT create review debt in targeted OR unfiltered inbox
      store.addItemComment(
        'itm_done_clean',
        {
          to: 'all',
          body: 'Review complete from my side',
        },
        'codex',
      );
      expect(
        store.listInbox({ forAgent: 'codex' }).needsReview?.some((r) => r.id === 'itm_done_clean'),
      ).toBe(false);
      expect(store.listInbox().needsReview?.some((r) => r.id === 'itm_done_clean')).toBe(false);

      // Broadcast by another agent (claude -> all) DOES surface review debt for codex
      store.addItemComment(
        'itm_done_clean',
        {
          to: 'all',
          body: 'Follow-up patch needs a second look',
        },
        'claude',
      );
      expect(
        store.listInbox({ forAgent: 'codex' }).needsReview?.some((r) => r.id === 'itm_done_clean'),
      ).toBe(true);
      expect(store.listInbox().needsReview?.some((r) => r.id === 'itm_done_clean')).toBe(true);

      // Archiving a project hides its items from unscoped needsReview
      const { project: archivedProj } = store.upsertProgress({
        project: { id: 'prj_arch_rev', name: 'Archived Lab', summary: 'Archived test' },
        items: [
          {
            id: 'itm_arch_proj_rev',
            title: 'Task inside archived project',
            kind: 'action',
            status: 'in_progress',
            assignee: 'gemini',
            reviewers: ['codex'],
            summary: 'Should not leak into active inbox',
            doneWhen: 'Hidden when project archived',
          },
        ],
      });
      expect(
        store.listInbox({ forAgent: 'codex' }).needsReview?.some((r) => r.id === 'itm_arch_proj_rev'),
      ).toBe(true);
      store.updateProject(archivedProj.id, { archived: true });
      expect(
        store.listInbox({ forAgent: 'codex' }).needsReview?.some((r) => r.id === 'itm_arch_proj_rev'),
      ).toBe(false);
    } finally {
      store.close();
    }
  });

  it('computes claim age and staleness safely and supports HTTP-only owner POST /api/items/:id/release', async () => {
    const nowMs = Date.parse('2026-12-15T18:00:00.000Z');
    expect(getClaimAgeInfo('2026-12-15T17:30:00.000Z', nowMs)).toEqual({
      ageMs: 30 * 60 * 1000,
      stale: false,
    });
    expect(getClaimAgeInfo('2026-12-15T15:00:00.000Z', nowMs)).toEqual({
      ageMs: 3 * 60 * 60 * 1000,
      stale: true,
    });
    expect(getClaimAgeInfo('2026-12-15T18:05:00.000Z', nowMs)).toEqual({
      ageMs: 0,
      stale: false,
    });
    expect(getClaimAgeInfo('not-a-timestamp', nowMs)).toBeNull();
    expect(STALE_CLAIM_THRESHOLD_MS).toBe(2 * 60 * 60 * 1000);

    const token = 'pharos_release_auth_token_99';
    const store = new PharosStore(makeTempHome('pharos-force-release-'));
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);
    const handle = createPharosHttpServer({ store, authToken: token });
    const { url } = await handle.listen(0, '127.0.0.1');
    try {
      const project = store.getWorkspace().projects[0]!;
      store.upsertProgress({
        project: { id: project.id },
        items: [
          {
            id: 'itm_stale_1',
            title: 'Stale claimed task',
            kind: 'action',
            status: 'in_progress',
            claim: { agent: 'gemini' },
            reviewers: ['codex'],
            summary: 'Abandoned session',
            doneWhen: 'Released cleanly',
          },
        ],
      });

      // Auth enforced
      const unauth = await fetch(`${url}/api/items/itm_stale_1/release`, { method: 'POST' });
      expect(unauth.status).toBe(401);

      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

      // Invalid payload rejected
      const badBody = await fetch(`${url}/api/items/itm_stale_1/release`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ unexpected: true }),
      });
      expect(badBody.status).toBe(400);

      // Force release succeeds, clears claim, and reopens in_progress -> open so ready picks it up
      const relRes = await fetch(`${url}/api/items/itm_stale_1/release`, {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      });
      expect(relRes.status).toBe(200);
      const relBody = (await relRes.json()) as {
        released: boolean;
        previousClaimedBy: string | null;
        status: string;
      };
      expect(relBody).toMatchObject({
        released: true,
        previousClaimedBy: 'gemini',
        status: 'open',
      });

      const afterItem = store.getWorkspace().items.find((i) => i.id === 'itm_stale_1')!;
      expect(afterItem.claimedBy).toBeUndefined();
      expect(afterItem.claimedAt).toBeUndefined();
      expect(afterItem.status).toBe('open');
      expect(store.listInbox().ready.some((r) => r.id === 'itm_stale_1')).toBe(true);

      // Second release is idempotent
      const second = await fetch(`${url}/api/items/itm_stale_1/release`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(second.status).toBe(200);
      expect((await second.json()) as { released: boolean }).toMatchObject({ released: false });

      // 409 Conflict when replacement agent took over (expectedClaimedBy mismatch)
      store.upsertProgress({
        project: { id: project.id },
        items: [
          {
            id: 'itm_stale_1',
            title: 'Stale claimed task',
            kind: 'action',
            status: 'in_progress',
            claim: { agent: 'claude' },
            summary: 'Claude took over',
            doneWhen: 'Released cleanly',
          },
        ],
      });
      const claudeClaimedAt = store.getWorkspace().items.find((i) => i.id === 'itm_stale_1')!.claimedAt!;
      const conflictWrongAgent = await fetch(`${url}/api/items/itm_stale_1/release`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ expectedClaimedBy: 'gemini' }),
      });
      expect(conflictWrongAgent.status).toBe(409);
      expect(store.getWorkspace().items.find((i) => i.id === 'itm_stale_1')?.claimedBy).toBe('claude');

      // 409 Conflict when same agent reacquired with a newer claimedAt (expectedClaimedAt mismatch)
      const conflictStaleTimestamp = await fetch(`${url}/api/items/itm_stale_1/release`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          expectedClaimedBy: 'claude',
          expectedClaimedAt: '2025-01-01T00:00:00.000Z',
        }),
      });
      expect(conflictStaleTimestamp.status).toBe(409);
      expect(store.getWorkspace().items.find((i) => i.id === 'itm_stale_1')?.claimedBy).toBe('claude');

      // reopenIfInProgress: false clears claim while preserving status: 'in_progress'
      const keepInProgress = await fetch(`${url}/api/items/itm_stale_1/release`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          reopenIfInProgress: false,
          expectedClaimedBy: 'claude',
          expectedClaimedAt: claudeClaimedAt,
        }),
      });
      expect(keepInProgress.status).toBe(200);
      expect(await keepInProgress.json()).toMatchObject({
        released: true,
        previousClaimedBy: 'claude',
        status: 'in_progress',
      });
      const afterKeep = store.getWorkspace().items.find((i) => i.id === 'itm_stale_1')!;
      expect(afterKeep.claimedBy).toBeUndefined();
      expect(afterKeep.status).toBe('in_progress');

      // Missing item returns 404
      const missing = await fetch(`${url}/api/items/itm_missing_999/release`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(missing.status).toBe(404);
    } finally {
      await handle.close();
      store.close();
    }
  });

  it('prints local friction summary in pharos status without creating any -wal/-shm side files', () => {
    const home = makeTempHome('pharos-status-noside-');
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);
    store.close();

    // Seed friction.db and close cleanly so zero -wal/-shm side files exist
    const frictionPath = join(home, 'friction.db');
    const ledger = new LocalFrictionLedger(frictionPath);
    const now = new Date();
    ledger.record({ kind: 'checkin_complete', routeKind: 'portfolio', durationMs: 4200 }, now);
    ledger.record({ kind: 'quick_back', routeKind: 'project', fromRouteKind: 'report' }, now);
    ledger.record({ kind: 'report_bounce', routeKind: 'report', durationMs: 1800 }, now);
    ledger.close();

    const filesBefore = readdirSync(home).sort();
    expect(filesBefore.some((f) => f.endsWith('-wal') || f.endsWith('-shm'))).toBe(false);

    const lines: string[] = [];
    const status = runStatusCommand({ homeDir: home, writeOut: (l) => lines.push(l) });

    // ZERO side files created in homeDir!
    const filesAfter = readdirSync(home).sort();
    expect(filesAfter).toEqual(filesBefore);
    expect(existsSync(`${frictionPath}-wal`)).toBe(false);
    expect(existsSync(`${frictionPath}-shm`)).toBe(false);
    expect(existsSync(join(home, 'pharos.db-wal'))).toBe(false);
    expect(existsSync(join(home, 'pharos.db-shm'))).toBe(false);

    expect(status.friction?.totalEvents).toBe(3);
    expect(status.friction?.countsByKind.checkin_complete).toBe(1);
    expect(status.friction?.medianCheckinMs).toBe(4200);
    const printed = lines.join('\n');
    expect(printed).toContain('Friction:');
    expect(printed).toContain('3 events (7d)');
    expect(printed).toContain('1 check-ins (4200ms median)');
    expect(printed).toContain('1 quick-backs');
    expect(printed).toContain('1 bounces');

    // Also works via symlink while a live writer holds friction.db open with uncheckpointed WAL frames
    const symlinkDir = makeTempHome('pharos-status-symlink-');
    const symlinkDbPath = join(symlinkDir, 'friction.db');
    symlinkSync(frictionPath, symlinkDbPath);
    const liveLedger = new LocalFrictionLedger(frictionPath);
    try {
      liveLedger.record({ kind: 'checkin_complete', routeKind: 'inbox', durationMs: 2600 }, new Date());
      const liveFilesBefore = readdirSync(home).sort();
      const summary = summarizeFrictionDbReadOnly(frictionPath, 7);
      const symlinkSummary = summarizeFrictionDbReadOnly(symlinkDbPath, 7);
      const liveFilesAfter = readdirSync(home).sort();
      expect(summary?.totalEvents).toBe(4);
      expect(symlinkSummary?.totalEvents).toBe(4);
      expect(liveFilesAfter).toEqual(liveFilesBefore);
      expect(readdirSync(symlinkDir)).toEqual(['friction.db']);
    } finally {
      liveLedger.close();
    }

    // Corrupt friction.db reports explicit Unavailable error rather than silently claiming "No local events"
    const corruptHome = makeTempHome('pharos-status-corrupt-');
    writeFileSync(join(corruptHome, 'friction.db'), 'not a valid sqlite database file', 'utf-8');
    const corruptInspect = inspectFrictionDbReadOnly(join(corruptHome, 'friction.db'), 7);
    expect(corruptInspect.state).toBe('error');
    const corruptStatus = inspectWorkspaceStatus(corruptHome);
    expect(corruptStatus.friction).toBeNull();
    expect(corruptStatus.frictionError).toBeTruthy();
    const corruptFormatted = formatWorkspaceStatus(corruptStatus);
    expect(corruptFormatted).toContain('Friction:   Unavailable');
    expect(corruptFormatted).not.toContain('No local events recorded yet');

    // Empty / missing workspace formats cleanly without creating files
    const emptyHome = makeTempHome('pharos-status-empty-');
    const emptyStatus = inspectWorkspaceStatus(emptyHome);
    expect(emptyStatus.friction).toBeNull();
    expect(emptyStatus.frictionError).toBeNull();
    expect(formatWorkspaceStatus(emptyStatus)).toContain('No local events recorded yet (7d)');
    expect(readdirSync(emptyHome)).toEqual([]);
  });

  it('persists optional stage.version across SQLite reopens, preserves on partial updates, and clears on null', async () => {
    const home = makeTempHome('pharos-stage-version-');
    const store = new PharosStore(home);
    try {
      store.upsertProgress({
        project: { id: 'prj_ver', name: 'Versioned Project', summary: 'Stage version test' },
        stages: [
          {
            id: 'stg_v1',
            title: 'M1 · Foundation',
            order: 0,
            status: 'done',
            summary: 'Initial release',
            version: 'v0.1',
          },
          {
            id: 'stg_v2',
            title: 'M2 · v0.2 Beta',
            order: 1,
            status: 'active',
            summary: 'No explicit version',
          },
        ],
      });

      expect(store.getWorkspace().stages.find((s) => s.id === 'stg_v1')?.version).toBe('v0.1');
      expect(store.getWorkspace().stages.find((s) => s.id === 'stg_v2')?.version).toBeUndefined();

      // Partial update omitting `version` preserves existing version (gap_20)
      store.upsertProgress({
        project: { id: 'prj_ver' },
        stages: [
          {
            id: 'stg_v1',
            title: 'M1 · Foundation (updated)',
            order: 0,
            status: 'done',
            summary: 'Updated summary',
          },
        ],
      });
      expect(store.getWorkspace().stages.find((s) => s.id === 'stg_v1')?.version).toBe('v0.1');

      // Setting `version: null` explicitly clears it
      store.upsertProgress({
        project: { id: 'prj_ver' },
        stages: [
          {
            id: 'stg_v1',
            title: 'M1 · Foundation (updated)',
            order: 0,
            status: 'done',
            summary: 'Cleared version',
            version: null,
          },
        ],
      });
      expect(store.getWorkspace().stages.find((s) => s.id === 'stg_v1')?.version).toBeUndefined();

      // Set version on stg_v2 and verify persistence across SQLite reopen
      store.upsertProgress({
        project: { id: 'prj_ver' },
        stages: [
          {
            id: 'stg_v2',
            title: 'M2 · v0.2 Beta',
            order: 1,
            status: 'active',
            summary: 'Tagged release',
            version: 'v0.2-beta',
          },
        ],
      });
    } finally {
      store.close();
    }

    const reopened = new PharosStore(home);
    try {
      expect(reopened.getWorkspace().stages.find((s) => s.id === 'stg_v1')?.version).toBeUndefined();
      expect(reopened.getWorkspace().stages.find((s) => s.id === 'stg_v2')?.version).toBe(
        'v0.2-beta',
      );
      // getProjectSnapshot propagates stage.version cleanly
      const snap = reopened.getProjectSnapshot('prj_ver');
      expect(snap.stages.find((s) => s.id === 'stg_v2')?.version).toBe('v0.2-beta');

      // Cross-project stage-ID collision throws 409 and rolls back the entire transaction
      reopened.upsertProgress({
        project: { id: 'prj_other', name: 'Other Project', summary: 'Isolation test' },
      });
      expect(() =>
        reopened.upsertProgress({
          project: { id: 'prj_other' },
          stages: [
            {
              id: 'stg_other_new',
              title: 'Should roll back',
              order: 0,
              status: 'active',
              summary: 'Must not persist',
              version: 'v9.9',
            },
            {
              id: 'stg_v2',
              title: 'Collision attempt',
              order: 1,
              status: 'done',
              summary: 'Belongs to prj_ver',
              version: 'v0.0-hijack',
            },
          ],
        }),
      ).toThrow(/belongs to a different project/i);

      // Original stage untouched AND sibling stage rolled back
      expect(reopened.getWorkspace().stages.find((s) => s.id === 'stg_v2')?.version).toBe(
        'v0.2-beta',
      );
      expect(reopened.getWorkspace().stages.find((s) => s.id === 'stg_other_new')).toBeUndefined();
    } finally {
      reopened.close();
    }

    // Legacy database created without `stages.version` column migrates seamlessly on open
    const legacyHome = makeTempHome('pharos-stage-ver-legacy-');
    const { DatabaseSync } = await import('node:sqlite');
    const legacyDb = new DatabaseSync(join(legacyHome, 'pharos.db'));
    legacyDb.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL, summary TEXT NOT NULL, goal TEXT NOT NULL,
        status TEXT NOT NULL, accent TEXT NOT NULL, current_stage_id TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE stages (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
        sort_order INTEGER NOT NULL, status TEXT NOT NULL, summary TEXT NOT NULL,
        target_date TEXT
      );
      INSERT INTO projects (id, name, slug, category, summary, goal, status, accent, updated_at)
      VALUES ('prj_leg', 'Legacy', 'legacy', 'Product', 'S', 'G', 'on_track', 'blue', '2026-12-01T00:00:00.000Z');
      INSERT INTO stages (id, project_id, title, sort_order, status, summary)
      VALUES ('stg_leg_1', 'prj_leg', 'M1 · v0.1', 0, 'done', 'Legacy stage');
    `);
    legacyDb.close();

    const migrated = new PharosStore(legacyHome);
    try {
      expect(migrated.getWorkspace().stages[0]?.version).toBeUndefined();
      migrated.upsertProgress({
        project: { id: 'prj_leg' },
        stages: [
          {
            id: 'stg_leg_1',
            title: 'M1 · v0.1',
            order: 0,
            status: 'done',
            summary: 'Legacy stage',
            version: 'v0.1',
          },
        ],
      });
      expect(migrated.getWorkspace().stages[0]?.version).toBe('v0.1');
    } finally {
      migrated.close();
    }
  });
});
