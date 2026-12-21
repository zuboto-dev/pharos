import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MCP_TOOL_NAMES,
  hashNormalizedBlockText,
  type DocumentDiffResponse,
  type DocumentRevisionsResponse,
  type WorkspaceData,
} from '@pharos/schema';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';

const tempDirs: string[] = [];

function makeTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pharos-rev-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeReportHtml(opts: { lead: string; kpiVal: string; bodyPara: string; extraSection?: string }): string {
  return `<main class="page pharos-editorial">
    <h1>Release Health Brief</h1>
    <p class="lead">${opts.lead}</p>
    <div class="kpis">
      <div class="kpi"><div class="val">${opts.kpiVal}</div><div class="lab">Pass rate</div></div>
    </div>
    <section class="sec" data-section="Overview">
      <h2>Overview</h2>
      <p>Stable baseline context.</p>
      <p>${opts.bodyPara}</p>
    </section>
    ${opts.extraSection ?? ''}
  </main>`;
}

describe('Report revision history, bounded pruning & structural diff', () => {
  it('snapshots revisions on content change, dedups identical publishes, and ignores fieldValues writes', () => {
    const home = makeTempHome();
    const store = new PharosStore(home);
    try {
      const project = store.createProject({
        name: 'Product Core',
        category: 'Product',
        summary: 'Core build',
        goal: 'Ship v0.4',
      });

      const v1Html = makeReportHtml({
        lead: 'Initial baseline.',
        kpiVal: '78%',
        bodyPara: 'First run captured 3 warnings.',
      });
      const first = store.publishDocument({
        projectId: project.id,
        id: 'doc_rev_demo',
        topic: 'Architecture',
        title: 'Release Health Brief',
        summary: 'Weekly health summary',
        takeaway: 'Baseline at 78% pass rate.',
        html: v1Html,
      });
      expect(first.document.revisionNumber).toBe(1);
      expect(first.document.lastViewedRevision).toBeUndefined();

      // Re-publishing identical content (e.g. pinning) does NOT bump revisionNumber
      const pinRepublish = store.publishDocument({
        projectId: project.id,
        id: 'doc_rev_demo',
        topic: 'Architecture',
        title: 'Release Health Brief',
        summary: 'Weekly health summary',
        takeaway: 'Baseline at 78% pass rate.',
        html: v1Html,
        pinned: true,
      });
      expect(pinRepublish.document.revisionNumber).toBe(1);
      expect(store.listDocumentRevisions('doc_rev_demo').revisions).toHaveLength(1);

      // Saving owner form fields updates updatedAt without creating a revision
      const contentTsBeforeFields = pinRepublish.document.lastContentUpdatedAt;
      store.updateDocumentFields('doc_rev_demo', { values: { reviewer_note: 'Looks good' } }, 'owner');
      const afterFields = store.getDocument('doc_rev_demo');
      expect(afterFields.revisionNumber).toBe(1);
      expect(afterFields.lastContentUpdatedAt).toBe(contentTsBeforeFields);
      expect(store.listDocumentRevisions('doc_rev_demo').revisions).toHaveLength(1);

      // Mark viewed at revision 1
      const viewed = store.markDocumentViewed('doc_rev_demo');
      expect(viewed.previousLastViewedRevision).toBeNull();
      expect(viewed.lastViewedRevision).toBe(1);

      // Update content -> revision 2
      const v2Html = makeReportHtml({
        lead: 'All tests green.',
        kpiVal: '100%',
        bodyPara: 'All 3 warnings are resolved.',
        extraSection: `<section class="sec" data-section="Next Steps"><h2>Next Steps</h2><p>Deploy to staging.</p></section>`,
      });
      const second = store.publishDocument({
        projectId: project.id,
        id: 'doc_rev_demo',
        topic: 'Architecture',
        title: 'Release Health Brief',
        summary: 'Weekly health summary',
        takeaway: '100% pass rate — ready for staging.',
        html: v2Html,
      });
      expect(second.document.revisionNumber).toBe(2);
      expect(second.document.lastViewedRevision).toBe(1);

      // Default diff compares lastViewedRevision (1) -> currentRevision (2)
      const diffRes = store.getDocumentRevisionDiff('doc_rev_demo');
      expect(diffRes.currentRevision).toBe(2);
      expect(diffRes.lastViewedRevision).toBe(1);
      expect(diffRes.diff.fromRevision).toBe(1);
      expect(diffRes.diff.toRevision).toBe(2);
      expect(diffRes.diff.hasChanges).toBe(true);
      expect(diffRes.diff.takeawayChanged).toBe(true);
      expect(diffRes.diff.introChanged).toBe(true);
      expect(diffRes.diff.modifiedSections).toBe(1);
      expect(diffRes.diff.addedSections).toBe(1);
      expect(diffRes.diff.sections[0]!.changedBlockFingerprints).toContain(
        `${hashNormalizedBlockText('All 3 warnings are resolved.')}#0`,
      );
      expect(diffRes.diff.sections[1]!.title).toBe('Next Steps');
      expect(diffRes.diff.sections[1]!.kind).toBe('added');
    } finally {
      store.close();
    }
  });

  it('bounds retained snapshots to 10 while preserving last_viewed_revision until owner catches up', () => {
    const home = makeTempHome();
    const store = new PharosStore(home);
    try {
      const project = store.createProject({
        name: 'Prune Test',
        category: 'Product',
        summary: 'Prune test',
        goal: 'Keep storage bounded',
      });

      for (let rev = 1; rev <= 13; rev++) {
        store.publishDocument({
          projectId: project.id,
          id: 'doc_prune',
          topic: 'Logs',
          title: 'Daily Metrics',
          summary: `Revision ${rev}`,
          takeaway: `Takeaway for rev ${rev}`,
          html: makeReportHtml({
            lead: `Lead v${rev}`,
            kpiVal: `${rev * 5}%`,
            bodyPara: `Body paragraph for revision ${rev}.`,
          }),
        });
        if (rev === 2) {
          store.markDocumentViewed('doc_prune');
        }
      }

      // Newest 10 (4..13) PLUS preserved last_viewed_revision (2) = 11 rows
      const listBeforeCatchup = store.listDocumentRevisions('doc_prune');
      expect(listBeforeCatchup.currentRevision).toBe(13);
      expect(listBeforeCatchup.lastViewedRevision).toBe(2);
      const revNumsBefore = listBeforeCatchup.revisions.map((r) => r.revisionNumber);
      expect(revNumsBefore).toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 2]);

      // Default diff uses preserved last_viewed_revision (2 -> 13)
      const diff = store.getDocumentRevisionDiff('doc_prune');
      expect(diff.diff.fromRevision).toBe(2);
      expect(diff.diff.toRevision).toBe(13);
      expect(diff.diff.hasChanges).toBe(true);

      // Once owner marks viewed at rev 13, pinned rev 2 is tidied down to 10 rows
      store.markDocumentViewed('doc_prune');
      const listAfterCatchup = store.listDocumentRevisions('doc_prune');
      expect(listAfterCatchup.lastViewedRevision).toBe(13);
      expect(listAfterCatchup.revisions.map((r) => r.revisionNumber)).toEqual([
        13, 12, 11, 10, 9, 8, 7, 6, 5, 4,
      ]);
    } finally {
      store.close();
    }
  });

  it('migrates legacy databases cleanly and backfills v1 baseline on first post-upgrade update', () => {
    const home = makeTempHome();
    const dbPath = join(home, 'pharos.db');
    // Create a minimal pre-upgrade schema without revision columns or document_revisions table
    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL, summary TEXT NOT NULL, goal TEXT NOT NULL,
        status TEXT NOT NULL, accent TEXT NOT NULL, current_stage_id TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE documents (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, folder TEXT NOT NULL,
        title TEXT NOT NULL, kind TEXT NOT NULL, summary TEXT NOT NULL,
        takeaway TEXT NOT NULL, certainty TEXT NOT NULL DEFAULT 'sourced',
        html TEXT NOT NULL, sources_json TEXT NOT NULL DEFAULT '[]',
        pinned INTEGER NOT NULL DEFAULT 0, last_viewed_at TEXT, updated_at TEXT NOT NULL
      );
      INSERT INTO projects VALUES ('prj_leg', 'Legacy', 'legacy', 'Product', 's', 'g', 'on_track', 'blue', NULL, '2026-01-01T00:00:00.000Z');
      INSERT INTO documents VALUES (
        'doc_leg', 'prj_leg', 'Briefs', 'Legacy Brief', 'report', 'Legacy summary',
        'Old takeaway', 'sourced',
        '<main class="page pharos-editorial"><section data-section="Status"><h2>Status</h2><p>Legacy v1 copy.</p></section></main>',
        '[]', 0, '2026-01-02T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
      );
    `);
    legacyDb.close();

    const store = new PharosStore(home);
    try {
      const migrated = store.getDocument('doc_leg');
      expect(migrated).toMatchObject({ parentDocumentId: null, sortOrder: 0, supersededBy: null });
      expect(migrated.revisionNumber).toBe(1);
      // Because last_viewed_at >= updated_at, owner is recorded as having viewed v1
      expect(migrated.lastViewedRevision).toBe(1);

      // First update after upgrade backfills v1 and creates v2
      store.publishDocument({
        projectId: 'prj_leg',
        id: 'doc_leg',
        topic: 'Briefs',
        title: 'Legacy Brief',
        summary: 'Legacy summary',
        takeaway: 'New takeaway',
        html: '<main class="page pharos-editorial"><section data-section="Status"><h2>Status</h2><p>Fresh v2 copy.</p></section></main>',
      });

      const diffRes = store.getDocumentRevisionDiff('doc_leg');
      expect(diffRes.diff.fromRevision).toBe(1);
      expect(diffRes.diff.toRevision).toBe(2);
      expect(diffRes.diff.hasChanges).toBe(true);
      expect(diffRes.diff.sections).toHaveLength(1);
      expect(diffRes.diff.sections[0]!.changedBlockFingerprints).toContain(
        `${hashNormalizedBlockText('Fresh v2 copy.')}#0`,
      );

      // The additive migration must install real self-references on a populated table.
      const child = store.publishDocument({
        projectId: migrated.projectId,
        topic: migrated.folder,
        title: 'Legacy appendix',
        summary: migrated.summary,
        takeaway: migrated.takeaway,
        html: migrated.html,
        parentDocumentId: migrated.id,
        sortOrder: 3,
        supersededBy: migrated.id,
      }).document;
      expect(child).toMatchObject({ parentDocumentId: migrated.id, supersededBy: migrated.id });
      store.deleteDocument(migrated.id);
      expect(store.getDocument(child.id)).toMatchObject({
        parentDocumentId: null,
        sortOrder: 3,
        supersededBy: null,
      });
    } finally {
      store.close();
    }
  });

  it('acknowledges only the displayed revision on /seen, prevents read-state regression, syncs owner rename titles, and binds /reports/:docId?rev=<n>', async () => {
    const home = makeTempHome();
    const store = new PharosStore(home);
    const handle = createPharosHttpServer({ store });
    try {
      const { url } = await handle.listen(0, '127.0.0.1');
      const project = store.createProject({
        name: 'Consistency Checks',
        category: 'Product',
        summary: 'Consistency',
        goal: 'Prevent unseen revision loss',
      });

      // Publish v1 -> v2 -> v3
      store.publishDocument({
        projectId: project.id,
        id: 'doc_race',
        topic: 'Specs',
        title: 'Title A',
        summary: 'v1',
        takeaway: 'v1',
        html: makeReportHtml({ lead: 'v1', kpiVal: '1', bodyPara: 'Version one.' }),
      });
      store.publishDocument({
        projectId: project.id,
        id: 'doc_race',
        topic: 'Specs',
        title: 'Title A',
        summary: 'v2',
        takeaway: 'v2',
        html: makeReportHtml({ lead: 'v2', kpiVal: '2', bodyPara: 'Version two.' }),
      });
      // Agent publishes v3 while owner is still looking at v2
      store.publishDocument({
        projectId: project.id,
        id: 'doc_race',
        topic: 'Specs',
        title: 'Title A',
        summary: 'v3',
        takeaway: 'v3',
        html: makeReportHtml({ lead: 'v3', kpiVal: '3', bodyPara: 'Version three.' }),
      });

      // Owner leaves v2 and sends { revisionNumber: 2 } -> v3 remains unseen AND lastViewedAt stays < v3.updatedAt!
      const v3Doc = store.getDocument('doc_race');
      const seenV2 = await fetch(`${url}/api/documents/doc_race/seen`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revisionNumber: 2 }),
      });
      expect(seenV2.status).toBe(200);
      const seenV2Json = (await seenV2.json()) as { lastViewedRevision: number; lastViewedAt: string };
      expect(seenV2Json.lastViewedRevision).toBe(2);
      expect(seenV2Json.lastViewedAt < v3Doc.updatedAt).toBe(true);

      // Explicit missing revision on /reports/:docId?rev=99 returns 404 (never silently substitutes latest)
      expect((await fetch(`${url}/reports/doc_race?rev=99&h=any`)).status).toBe(404);

      // An older tab reporting revisionNumber: 1 NEVER regresses last_viewed_revision below 2
      const staleSeen = await fetch(`${url}/api/documents/doc_race/seen`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revisionNumber: 1 }),
      });
      expect(staleSeen.status).toBe(200);
      expect(((await staleSeen.json()) as { lastViewedRevision: number }).lastViewedRevision).toBe(2);

      // Invalid /seen payload rejected
      expect(
        (
          await fetch(`${url}/api/documents/doc_race/seen`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ revisionNumber: 0 }),
          })
        ).status,
      ).toBe(400);

      // Next visit diffs v2 -> v3 cleanly
      const diffV2V3 = store.getDocumentRevisionDiff('doc_race');
      expect(diffV2V3.diff.fromRevision).toBe(2);
      expect(diffV2V3.diff.toRevision).toBe(3);

      // Version-bound live iframe route `/reports/:docId?rev=2` serves exact v2 HTML even though v3 is latest
      const rev2LiveRes = await fetch(`${url}/reports/doc_race?rev=2&h=any`);
      expect(rev2LiveRes.status).toBe(200);
      const rev2LiveHtml = await rev2LiveRes.text();
      expect(rev2LiveHtml).toContain('Version two.');
      expect(rev2LiveHtml).not.toContain('Version three.');

      // Owner renames Title A -> Title B; agent republishing Title A produces accurate Title B -> Title A diff (P2 #8)
      store.renameDocument('doc_race', { title: 'Title B' });
      store.publishDocument({
        projectId: project.id,
        id: 'doc_race',
        topic: 'Specs',
        title: 'Title A',
        summary: 'v4',
        takeaway: 'v3',
        html: makeReportHtml({ lead: 'v3', kpiVal: '3', bodyPara: 'Version three.' }),
      });
      const renameDiff = store.getDocumentRevisionDiff('doc_race', { fromRevision: 3, toRevision: 4 });
      expect(renameDiff.diff.titleChanged).toBe(true);
      expect(renameDiff.diff.previousTitle).toBe('Title B');
      expect(renameDiff.diff.currentTitle).toBe('Title A');

      // Pruned baseline fallback: if lastViewedRevision points to a pruned rev (e.g. rev 1 after 13 publishes),
      // automatic diff resolves to the oldest retained snapshot (rev 4 -> rev 13) rather than 404.
      for (let r = 1; r <= 13; r++) {
        store.publishDocument({
          projectId: project.id,
          id: 'doc_pruned_ack',
          topic: 'Specs',
          title: 'Long Doc',
          summary: `r${r}`,
          takeaway: `t${r}`,
          html: makeReportHtml({ lead: `l${r}`, kpiVal: `${r}`, bodyPara: `Body ${r}.` }),
        });
      }
      store.markDocumentViewed('doc_pruned_ack', 1);
      const prunedFallbackDiff = store.getDocumentRevisionDiff('doc_pruned_ack');
      expect(prunedFallbackDiff.diff.fromRevision).toBe(4);
      expect(prunedFallbackDiff.diff.toRevision).toBe(13);

      // Board report revisions carry revision-specific boardJson & detect board-only edits
      store.publishDocument({
        projectId: project.id,
        id: 'doc_board_rev',
        topic: 'Maps',
        kind: 'board',
        title: 'Release Board',
        summary: 'Board v1',
        takeaway: 'Board takeaway',
        html: `<main class="page pharos-editorial"><h1>Release Board</h1><script type="application/pharos-board+json">{"title":"Map","nodes":[{"id":"n1","label":"V1 Node"}],"edges":[]}</script></main>`,
      });
      store.publishDocument({
        projectId: project.id,
        id: 'doc_board_rev',
        topic: 'Maps',
        kind: 'board',
        title: 'Release Board',
        summary: 'Board v2',
        takeaway: 'Board takeaway',
        html: `<main class="page pharos-editorial"><h1>Release Board</h1><script type="application/pharos-board+json">{"title":"Map","nodes":[{"id":"n1","label":"V2 Node"}],"edges":[]}</script></main>`,
      });
      const boardRevs = store.listDocumentRevisions('doc_board_rev');
      expect(boardRevs.revisions).toHaveLength(2);
      expect(boardRevs.revisions.find((r) => r.revisionNumber === 1)?.boardJson).toContain('V1 Node');
      expect(boardRevs.revisions.find((r) => r.revisionNumber === 2)?.boardJson).toContain('V2 Node');
      const boardDiff = store.getDocumentRevisionDiff('doc_board_rev', { fromRevision: 1, toRevision: 2 });
      expect(boardDiff.diff.hasChanges).toBe(true);
      expect(boardDiff.diff.boardChanged).toBe(true);

      // Removing the board in v3 still preserves v1/v2 historical boardJson in listDocumentRevisions
      store.publishDocument({
        projectId: project.id,
        id: 'doc_board_rev',
        topic: 'Maps',
        kind: 'report',
        title: 'Release Board',
        summary: 'Plain v3',
        takeaway: 'Board removed',
        html: `<main class="page pharos-editorial"><h1>Release Board</h1><p>Board removed.</p></main>`,
      });
      const afterBoardRemoved = store.listDocumentRevisions('doc_board_rev');
      expect(afterBoardRemoved.revisions.find((r) => r.revisionNumber === 1)?.boardJson).toContain('V1 Node');
      expect(afterBoardRemoved.revisions.find((r) => r.revisionNumber === 3)?.boardJson).toBeUndefined();

      // fallback=1 allows pruned explicit fromRevision to resolve to oldest retained snapshot
      const fbRes = await fetch(`${url}/api/documents/doc_pruned_ack/diff?from=1&to=13&fallback=1`);
      expect(fbRes.status).toBe(200);
      const fbJson = (await fbRes.json()) as DocumentDiffResponse;
      expect(fbJson.diff.fromRevision).toBe(4);
      expect(fbJson.diff.toRevision).toBe(13);
    } finally {
      await handle.close();
      store.close();
    }
  });

  it('serves HTTP revisions, diff, strict-CSP historical report HTML, slim workspace scalars, and hides read state from MCP', async () => {
    const home = makeTempHome();
    const store = new PharosStore(home);
    const handle = createPharosHttpServer({ store });
    try {
      const { url } = await handle.listen(0, '127.0.0.1');
      const project = store.createProject({
        name: 'HTTP Revisions',
        category: 'Product',
        summary: 'HTTP check',
        goal: 'Verify routes and security',
      });
      store.publishDocument({
        projectId: project.id,
        id: 'doc_http',
        topic: 'Reports',
        title: 'Audit Brief',
        summary: 'Audit v1',
        takeaway: 'Takeaway v1',
        html: makeReportHtml({ lead: 'v1 lead', kpiVal: '1', bodyPara: 'v1 finding.' }),
      });
      store.markDocumentViewed('doc_http');
      store.publishDocument({
        projectId: project.id,
        id: 'doc_http',
        topic: 'Reports',
        title: 'Audit Brief',
        summary: 'Audit v2',
        takeaway: 'Takeaway v2',
        html: makeReportHtml({ lead: 'v2 lead', kpiVal: '2', bodyPara: 'v2 finding.' }),
      });

      // 1. Slim /api/workspace omits HTML but carries tiny revision scalars
      const wsRes = await fetch(`${url}/api/workspace`);
      expect(wsRes.status).toBe(200);
      const ws = (await wsRes.json()) as WorkspaceData;
      const wsDoc = ws.documents.find((d) => d.id === 'doc_http')!;
      expect(wsDoc.html).toBe('');
      expect(wsDoc.htmlOmitted).toBe(true);
      expect(wsDoc.revisionNumber).toBe(2);
      expect(wsDoc.lastViewedRevision).toBe(1);

      // 2. GET /api/documents/:id/revisions (metadata only, no html field)
      const revRes = await fetch(`${url}/api/documents/doc_http/revisions`);
      expect(revRes.status).toBe(200);
      const revJson = (await revRes.json()) as DocumentRevisionsResponse;
      expect(revJson.currentRevision).toBe(2);
      expect(revJson.lastViewedRevision).toBe(1);
      expect(revJson.revisions).toHaveLength(2);
      expect('html' in (revJson.revisions[0] as unknown as Record<string, unknown>)).toBe(false);

      // 3. GET /api/documents/:id/diff
      const diffRes = await fetch(`${url}/api/documents/doc_http/diff`);
      expect(diffRes.status).toBe(200);
      const diffJson = (await diffRes.json()) as DocumentDiffResponse;
      expect(diffJson.diff.fromRevision).toBe(1);
      expect(diffJson.diff.toRevision).toBe(2);
      expect(diffJson.diff.hasChanges).toBe(true);

      // Validation errors on invalid params
      expect((await fetch(`${url}/api/documents/doc_http/diff?from=abc`)).status).toBe(400);
      expect((await fetch(`${url}/api/documents/doc_http/diff?from=2&to=1`)).status).toBe(400);
      expect((await fetch(`${url}/api/documents/doc_http/diff?from=99`)).status).toBe(400);
      expect((await fetch(`${url}/api/documents/doc_http/diff?to=99`)).status).toBe(404);

      // 4. GET /reports/:docId/revisions/:revNum serves strict-CSP HTML for v1
      const v1HtmlRes = await fetch(`${url}/reports/doc_http/revisions/1`);
      expect(v1HtmlRes.status).toBe(200);
      expect(v1HtmlRes.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(v1HtmlRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(v1HtmlRes.headers.get('referrer-policy')).toBe('no-referrer');
      expect(v1HtmlRes.headers.get('cache-control')).toBe('no-store');
      const v1Body = await v1HtmlRes.text();
      expect(v1Body).toContain('v1 finding.');
      expect(v1Body).not.toContain('v2 finding.');
      expect(v1Body).toContain('data-pharos-frame="1"');

      expect((await fetch(`${url}/reports/doc_http/revisions/abc`)).status).toBe(400);
      expect((await fetch(`${url}/reports/doc_http/revisions/99`)).status).toBe(404);

      // 5. MCP tool count stays strictly 7 and never exposes lastViewedRevision
      const mcpHeaders = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      };
      const toolsRes = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: mcpHeaders,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      });
      const toolsText = await toolsRes.text();
      const toolsPayload = toolsText.includes('data: ')
        ? JSON.parse(toolsText.split('data: ').pop()!.trim())
        : JSON.parse(toolsText);
      expect(toolsPayload.result.tools).toHaveLength(MCP_TOOL_NAMES.length);

      const snapRes = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: mcpHeaders,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'project_snapshot', arguments: { projectId: project.id } },
        }),
      });
      const snapText = await snapRes.text();
      expect(snapText).not.toContain('lastViewedRevision');
      expect(snapText).not.toContain('lastViewedAt');
    } finally {
      await handle.close();
      store.close();
    }
  });
});
