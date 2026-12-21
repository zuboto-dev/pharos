import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  MCP_TOOL_NAMES,
  computeChangesSince,
  lintVisualReportHtml,
  validateVisualReportHtml,
  withPharosFrameStyle,
} from '@pharos/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';
import { PHAROS_MCP_INSTRUCTIONS } from './mcp.js';
import { resolveSafeStoragePath } from './paths.js';
import { createDemoSeed } from './seed.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../../..');
const example1Path = join(
  repoRoot,
  'skills/pharos-reporter/examples/01-capital-readiness-report.html',
);
const example2Path = join(
  repoRoot,
  'skills/pharos-reporter/examples/02-compliance-audit-matrix.html',
);
const example3Path = join(repoRoot, 'skills/pharos-reporter/examples/03-project-check-report.html');
const example4Path = join(repoRoot, 'skills/pharos-reporter/examples/04-domain-primer-report.html');
const example5Path = join(repoRoot, 'skills/pharos-reporter/examples/05-fill-in-checklist.html');
const example7Path = join(
  repoRoot,
  'skills/pharos-reporter/examples/07-swiss-base-kit-report.html',
);

const tempDirs: string[] = [];

function makeTempHome(prefix = 'pharos-v2-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

async function openSseCollector(url: string) {
  const controller = new AbortController();
  const res = await fetch(url, {
    headers: { Accept: 'text/event-stream' },
    signal: controller.signal,
  });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('text/event-stream');

  const events: Array<{ event: string; data: string }> = [];
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const pump = (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx = buffer.indexOf('\n\n');
        while (idx !== -1) {
          const chunk = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          let evName = 'message';
          let dataLine = '';
          for (const line of chunk.split('\n')) {
            if (line.startsWith('event:')) evName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
          }
          if (dataLine) events.push({ event: evName, data: dataLine });
          idx = buffer.indexOf('\n\n');
        }
      }
    } catch {
      // Closed cleanly on abort
    }
  })();

  const waitForEvent = async (
    predicate: (ev: { event: string; data: string }) => boolean,
    timeoutMs = 4000,
  ) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const found = events.find(predicate);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error(`Timed out waiting for SSE event. Seen: ${JSON.stringify(events)}`);
  };

  return {
    events,
    waitForEvent,
    close: async () => {
      controller.abort();
      await pump;
    },
  };
}

describe('Pharos v2 M2 (SQLite, File Store, CSP Reports, SSE) & M3 (7-Tool MCP)', () => {
  it('persists workspace data, outcomes, stage decisions, and local files across SQLite reopen', () => {
    const home = makeTempHome();
    const seed = createDemoSeed();

    const store1 = new PharosStore(home);
    expect(store1.seedIfEmpty(seed.workspace, seed.starterFiles)).toBe(true);
    expect(store1.seedIfEmpty(seed.workspace, seed.starterFiles)).toBe(false);

    const req = store1.createRequest({
      projectId: 'prj_permit',
      targetFolder: 'Evidence',
      prompt: 'Verify all 3 escrow deposit receipts against ledger statements.',
      kind: 'new_report',
      referenceFileIds: ['file_prm_escrow'],
    });
    const answered = store1.answerDecision('dec_prm_1', {
      chosenOptionId: 'opt_wait',
      ownerNote: 'Hold until Dec 18.',
    });
    expect(answered.status).toBe('decided');
    expect(answered.chosenOptionId).toBe('opt_wait');

    store1.close();

    // Reopen fresh DB handle and verify full persistence
    const store2 = new PharosStore(home);
    const ws = store2.getWorkspace();
    expect(ws.projects).toHaveLength(5);
    expect(ws.requests.some((r) => r.id === req.id && r.status === 'open')).toBe(true);
    const reloadedDec = ws.decisions.find((d) => d.id === 'dec_prm_1');
    expect(reloadedDec?.status).toBe('decided');
    expect(reloadedDec?.ownerNote).toBe('Hold until Dec 18.');
    expect(reloadedDec?.stageId).toBe('stg_prm_3');

    const storedPdf = store2.getStoredFileContent('file_prm_escrow');
    expect(storedPdf.mimeType).toBe('application/pdf');
    expect(storedPdf.buffer.subarray(0, 5).toString('utf-8')).toBe('%PDF-');
    store2.close();
  });

  it('preserves omitted fields on partial upsert_progress updates (gap_20) and supports backups/restore (gap_03)', () => {
    const home = makeTempHome('pharos-patch-');
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);

    // Partial project update sending ONLY id, name, summary must keep category='Product', status='on_track', accent='blue'
    store.upsertProgress({
      project: {
        id: 'prj_prod',
        name: 'Pharos Product',
        summary: 'Updated concise summary.',
      },
      items: [
        {
          id: 'itm_prod_3',
          title: 'SQLite, File Store & CSP Server',
          kind: 'milestone',
          status: 'done',
          summary: 'Verified SQLite and CSP server.',
        },
      ],
    });

    const afterPatch = store.getProjectSnapshot('prj_prod');
    expect(afterPatch.project.category).toBe('Product');
    expect(afterPatch.project.accent).toBe('blue');
    expect(afterPatch.project.currentStageId).toBe('stg_prod_2');
    const patchedItem = afterPatch.items.find((i) => i.id === 'itm_prod_3');
    expect(patchedItem?.stageId).toBe('stg_prod_2');
    expect(patchedItem?.dependsOnItemIds).toEqual(['itm_prod_1']);
    expect(patchedItem?.outcomes.length).toBeGreaterThan(0);

    // Save 3 backups with maxKeep = 2 -> only 2 retained
    const b1 = store.backupDatabase(2);
    store.backupDatabase(2);
    const b3 = store.backupDatabase(2);
    expect(store.listBackups()).toHaveLength(2);
    expect(b1).not.toBe(b3);

    // Mutate DB (wipe projects via replaceWorkspace), then restore from b3
    store.replaceWorkspace({
      projects: [],
      stages: [],
      items: [],
      documents: [],
      requests: [],
      decisions: [],
      files: [],
    });
    expect(store.countProjects()).toBe(0);
    store.close();

    const restored = PharosStore.restoreDatabase(b3, home);
    expect(restored.restoredFrom).toBe(b3);
    const reopened = new PharosStore(home);
    expect(reopened.countProjects()).toBe(5);
    expect(reopened.resolveProject('prj_prod').category).toBe('Product');
    reopened.close();
  });

  it('prevents path traversal escapes and downgrades active HTML file attachments to text/plain', () => {
    const home = makeTempHome();
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);

    expect(() => resolveSafeStoragePath(store.paths.filesDir, '../pharos.db')).toThrow(
      /escapes Pharos files directory/i,
    );

    const htmlAttachment = store.attachFile({
      projectId: 'prj_prod',
      name: 'raw-snippet.html',
      folder: 'Notes',
      certainty: 'draft',
      summary: 'Uploaded raw HTML note',
      contentText: '<script>alert(1)</script>',
      previewSections: [],
    });
    const content = store.getStoredFileContent(htmlAttachment.id);
    expect(content.mimeType).toBe('text/plain; charset=utf-8');
    store.close();
  });

  it('validates all 4 M3/Pillar-3 gold-standard HTML/SVG report examples with zero quality warnings', () => {
    const html1 = readFileSync(example1Path, 'utf-8');
    const html2 = readFileSync(example2Path, 'utf-8');
    const html3 = readFileSync(example3Path, 'utf-8');
    const html4 = readFileSync(example4Path, 'utf-8');
    expect(validateVisualReportHtml(html1)).toEqual({ ok: true });
    expect(validateVisualReportHtml(html2)).toEqual({ ok: true });
    expect(validateVisualReportHtml(html3)).toEqual({ ok: true });
    expect(validateVisualReportHtml(html4)).toEqual({ ok: true });
    expect(
      lintVisualReportHtml(html1, {
        takeaway: '$118.4k (82%) verified; Deposit #3 receipt unlocks filing lock.',
        sourceFileIds: ['file_prm_escrow'],
      }).warnings,
    ).toEqual([]);
    expect(
      lintVisualReportHtml(html2, {
        takeaway: '142/160 files pass (88.8%); 6 critical issues remain.',
        sourceFileIds: ['file_rem_audit'],
      }).warnings,
    ).toEqual([]);
    expect(
      lintVisualReportHtml(html3, {
        takeaway: 'One vendor sign-off blocks $14.4k/yr savings before Dec 16.',
        sourceFileIds: ['file_ops_ledger', 'file_ops_saas'],
      }).warnings,
    ).toEqual([]);
    expect(
      lintVisualReportHtml(html4, {
        takeaway:
          'A 5% controllable OpEx cap saves $21.4k over 5 years on a commercial studio lease.',
        sourceFileIds: ['file_prm_escrow'],
      }).warnings,
    ).toEqual([]);
    expect(html3.match(/data-section="/g)?.length).toBe(3);
    expect(html4.match(/data-section="/g)?.length).toBe(4);
    expect(html4.match(/data-tip="/g)?.length).toBeGreaterThanOrEqual(6);
    expect(html4.match(/data-explain="/g)?.length).toBeGreaterThanOrEqual(6);
    expect(html4.match(/data-node="/g)?.length).toBe(4);
  });

  it('ships a Swiss Base Kit example that uses only the kit and lints clean', () => {
    const html7 = readFileSync(example7Path, 'utf-8');
    expect(validateVisualReportHtml(html7)).toEqual({ ok: true });
    expect(html7).toContain('<main class="page pharos-editorial">');
    // Only the kit: no stylesheet and no inline styles of its own
    expect(html7).not.toMatch(/<style\b|\bstyle\s*=/i);
    expect(
      lintVisualReportHtml(withPharosFrameStyle(html7), {
        takeaway: 'Reports now share the app look, and three new checks keep agents to it.',
      }).warnings,
    ).toEqual([]);
  });

  it('auto-migrates a pre-migration SQLite DB and supports doneWhen, provenance, decline, qualityWarnings, and seen tracking', async () => {
    const home = makeTempHome('pharos-migrate-');
    const dbPath = join(home, 'pharos.db');

    // Create a legacy DB missing is_sample, last_viewed_at, done_when, warnings_json, decided_by
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL, summary TEXT NOT NULL, goal TEXT NOT NULL,
        status TEXT NOT NULL, accent TEXT NOT NULL DEFAULT 'blue',
        current_stage_id TEXT, updated_at TEXT NOT NULL
      );
      CREATE TABLE stages (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
        sort_order INTEGER NOT NULL, status TEXT NOT NULL, summary TEXT NOT NULL, target_date TEXT
      );
      CREATE TABLE items (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, stage_id TEXT,
        title TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
        due_date TEXT, summary TEXT NOT NULL, outcomes_json TEXT NOT NULL DEFAULT '[]',
        depends_on_json TEXT NOT NULL DEFAULT '[]', related_docs_json TEXT NOT NULL DEFAULT '[]',
        evidence_json TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL
      );
      CREATE TABLE documents (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, folder TEXT NOT NULL,
        title TEXT NOT NULL, kind TEXT NOT NULL, summary TEXT NOT NULL,
        takeaway TEXT NOT NULL, certainty TEXT NOT NULL DEFAULT 'sourced',
        html TEXT NOT NULL, sources_json TEXT NOT NULL DEFAULT '[]',
        pinned INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL
      );
      CREATE TABLE requests (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, document_id TEXT,
        target_folder TEXT NOT NULL, prompt TEXT NOT NULL, kind TEXT NOT NULL,
        status TEXT NOT NULL, reference_files_json TEXT NOT NULL DEFAULT '[]',
        result_document_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE decisions (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, document_id TEXT, stage_id TEXT,
        title TEXT NOT NULL, context TEXT NOT NULL, options_json TEXT NOT NULL,
        recommendation TEXT, status TEXT NOT NULL, chosen_option TEXT, owner_note TEXT,
        sources_json TEXT NOT NULL DEFAULT '[]', due_date TEXT, updated_at TEXT NOT NULL
      );
      CREATE TABLE files (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL,
        folder TEXT NOT NULL, file_type TEXT NOT NULL, mime_type TEXT,
        size_bytes INTEGER, size_label TEXT NOT NULL, storage_key TEXT,
        certainty TEXT NOT NULL DEFAULT 'confirmed', summary TEXT NOT NULL,
        preview_sections_json TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL
      );
      INSERT INTO projects VALUES (
        'prj_legacy', 'Legacy Project', 'legacy-project', 'Ops',
        'Migrated project', 'Keep existing rows intact', 'on_track', 'teal', NULL, '2026-01-01T00:00:00.000Z'
      );
    `);
    legacy.close();

    // Open with PharosStore -> migrateSchema() adds missing columns cleanly
    const store = new PharosStore(home);
    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');

    try {
      const proj = store.resolveProject('prj_legacy');
      expect(proj.isSample).toBe(false);
      expect(proj.lastViewedAt).toBeUndefined();

      // gap_15: doneWhen saved and preserved on partial update
      store.upsertProgress({
        project: { id: 'prj_legacy', name: 'Legacy Project', summary: 'Migrated project' },
        items: [
          {
            id: 'itm_legacy_1',
            title: 'Verify migration',
            kind: 'action',
            status: 'in_progress',
            summary: 'Check SQLite columns',
            doneWhen: 'All 6 new columns exist and tests pass',
            reviewers: ['Claude'],
          },
        ],
      });
      store.upsertProgress({
        project: { id: 'prj_legacy', name: 'Legacy Project', summary: 'Migrated project' },
        items: [
          {
            id: 'itm_legacy_1',
            title: 'Verify migration',
            kind: 'action',
            status: 'done',
            summary: 'Check SQLite columns',
            confirmReview: { reviewer: 'Claude' },
          },
        ],
      });
      const snap = store.getProjectSnapshot('prj_legacy');
      expect(snap.items[0]?.doneWhen).toBe('All 6 new columns exist and tests pass');

      // gap_14: non-blocking publish quality warnings returned & stored
      const prosePub = store.publishDocument({
        projectId: 'prj_legacy',
        folder: 'General',
        title: 'Prose Only Draft',
        kind: 'report',
        summary: 'Draft summary without visuals',
        takeaway: 'Plain text report without diagrams or KPI strip.',
        certainty: 'draft',
        html: '<article><h1>Status Update</h1><p>This is only prose with no visual elements.</p></article>',
        sourceFileIds: ['file_missing_link'],
      });
      expect(prosePub.qualityWarnings.length).toBeGreaterThanOrEqual(2);
      expect(prosePub.document.qualityWarnings).toEqual(prosePub.qualityWarnings);

      // gap_07: mark seen updates lastViewedAt without changing updatedAt
      const beforeUpdatedAt = store.resolveProject('prj_legacy').updatedAt;
      const seenProjRes = await fetch(`${url}/api/projects/prj_legacy/seen`, { method: 'POST' });
      expect(seenProjRes.status).toBe(200);
      const seenProj = (await seenProjRes.json()) as {
        previousLastViewedAt: string | null;
        lastViewedAt: string;
      };
      expect(seenProj.previousLastViewedAt).toBeNull();
      expect(store.resolveProject('prj_legacy').lastViewedAt).toBe(seenProj.lastViewedAt);
      expect(store.resolveProject('prj_legacy').updatedAt).toBe(beforeUpdatedAt);

      const seenDocRes = await fetch(`${url}/api/documents/${prosePub.document.id}/seen`, {
        method: 'POST',
      });
      expect(seenDocRes.status).toBe(200);
      const wsAfterSeen = store.getWorkspace();
      expect(
        computeChangesSince({
          lastViewedAt: store.resolveProject('prj_legacy').lastViewedAt,
          items: wsAfterSeen.items,
          documents: wsAfterSeen.documents,
          decisions: wsAfterSeen.decisions,
        }).totalChanges,
      ).toBe(0);

      // gap_10 & gap_06: agent vs owner provenance + decline endpoint
      const agentDec = store.askDecision({
        projectId: 'prj_legacy',
        title: 'Pre-decided by agent',
        context: 'Agent recorded a decision',
        options: [
          { id: 'a', label: 'Option A', summary: 'First option', recommended: true },
          { id: 'b', label: 'Option B', summary: 'Second option' },
        ],
        status: 'decided',
        chosenOptionId: 'a',
        sourceFileIds: [],
      });
      expect(agentDec.decidedBy).toBe('agent');

      const openDec = store.askDecision({
        projectId: 'prj_legacy',
        title: 'Owner decline test',
        context: 'Owner can decline without picking an option',
        options: [
          { id: 'x', label: 'Option X', summary: 'Choice X' },
          { id: 'y', label: 'Option Y', summary: 'Choice Y' },
        ],
        sourceFileIds: [],
      });
      expect(openDec.decidedBy).toBeUndefined();

      const declineRes = await fetch(`${url}/api/decisions/${openDec.id}/decline`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ownerNote: 'Neither option fits right now.' }),
      });
      expect(declineRes.status).toBe(200);
      const { decision: declined } = (await declineRes.json()) as {
        decision: { status: string; decidedBy?: string; ownerNote?: string };
      };
      expect(declined.status).toBe('declined');
      expect(declined.decidedBy).toBe('owner');
      expect(declined.ownerNote).toBe('Neither option fits right now.');

      // Claiming and comments on the migrated legacy DB (claimed_by, claimed_at, item_comments)
      store.upsertProgress({
        project: { id: 'prj_legacy', name: 'Legacy Project', summary: 'Migrated project' },
        items: [
          {
            id: 'itm_legacy_2',
            title: 'Migrated claimable task',
            kind: 'action',
            status: 'open',
            summary: 'Verify new claim columns and item_comments table',
            doneWhen: 'Claim fields and item_comments row persist after migration',
            reviewers: ['gemini'],
            claim: { agent: 'claude' },
          },
        ],
        comments: [
          {
            itemId: 'itm_legacy_2',
            author: 'claude',
            body: 'Claimed right after migration.',
          },
        ],
      });
      const migratedCommentRes = await fetch(`${url}/api/items/itm_legacy_2/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'Looks good from owner.' }),
      });
      expect(migratedCommentRes.status).toBe(201);

      const migratedSnap = store.getProjectSnapshot('prj_legacy');
      const migratedTask = migratedSnap.items.find((i) => i.id === 'itm_legacy_2');
      expect(migratedTask?.claimedBy).toBe('claude');
      expect(migratedTask?.claimedAt).toBeTruthy();
      expect(migratedTask?.status).toBe('in_progress');
      expect(migratedTask?.comments?.map((c) => [c.author, c.body])).toEqual([
        ['claude', 'Claimed right after migration.'],
        ['owner', 'Looks good from owner.'],
      ]);
    } finally {
      await handle.close();
      store.close();
    }
  });

  it('serves REST API, strict CSP /reports/:docId, local files, live SSE, and exact 7-tool Streamable HTTP MCP', async () => {
    const home = makeTempHome();
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);

    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');

    const sse = await openSseCollector(`${url}/api/events`);
    await sse.waitForEvent((e) => e.event === 'connected');

    try {
      // 1. Health & workspace API
      const health = (await (await fetch(`${url}/api/health`)).json()) as {
        ok: boolean;
        toolCount: number;
        tools: string[];
      };
      expect(health.ok).toBe(true);
      expect(health.toolCount).toBe(7);
      expect(health.tools).toEqual([...MCP_TOOL_NAMES]);
      // Settings reads where the workspace lives and its saved copies from here
      const where = health as unknown as Record<string, unknown>;
      expect(where['homeDir']).toBe(home);
      expect(where['backupsDir']).toBe(join(home, 'backups'));
      expect(typeof where['backupCount']).toBe('number');
      expect(where['latestBackupAt'] === null || typeof where['latestBackupAt'] === 'string').toBe(true);

      // Verify unguarded UI reset endpoint is disabled (gap_02)
      const resetRes = await fetch(`${url}/api/workspace/reset`, { method: 'POST' });
      expect(resetRes.status).toBe(404);

      // 2. Owner creates a report request via REST API
      const createReqRes = await fetch(`${url}/api/requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: 'prj_permit',
          targetFolder: 'Financials',
          prompt: 'Build the Escrow & Permit Readiness Brief from deposit receipts.',
          kind: 'new_report',
          referenceFileIds: ['file_prm_escrow'],
        }),
      });
      expect(createReqRes.status).toBe(201);
      const { request: createdReq } = (await createReqRes.json()) as {
        request: { id: string };
      };
      await sse.waitForEvent(
        (e) => e.event === 'workspace_updated' && e.data.includes(createdReq.id),
      );

      // 3. Connect official MCP Client over Streamable HTTP (/mcp)
      const client = new Client({ name: 'pharos-test-agent', version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp`));
      await client.connect(transport);

      // Hard cap assertion: EXACTLY 7 MCP tools
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);
      expect(tools).toHaveLength(7);

      // The report kit is no longer paused: publish_document names the Swiss Base Kit as the base
      const publishDescription = tools.find((t) => t.name === 'publish_document')!.description!;
      expect(publishDescription).not.toMatch(/paused/i);
      expect(publishDescription).not.toMatch(/do not add that class/i);
      expect(publishDescription).toContain('Swiss Base Kit');
      expect(publishDescription).toContain('class="page pharos-editorial"');
      expect(publishDescription).toMatch(/spaced capitals, rounded boxes above 4 px/);

      // Tool 1: list_projects
      const listProjRes = await client.callTool({ name: 'list_projects', arguments: {} });
      const listProjJson = JSON.parse(
        (listProjRes.content as Array<{ text: string }>)[0]!.text,
      ) as { count: number };
      expect(listProjJson.count).toBe(5);

      // Tool 2: project_snapshot (by slug!)
      const snapRes = await client.callTool({
        name: 'project_snapshot',
        arguments: { projectId: 'studio-permit-launch' },
      });
      const snapJson = JSON.parse((snapRes.content as Array<{ text: string }>)[0]!.text) as {
        project: { id: string };
        openRequests: Array<{ id: string }>;
      };
      expect(snapJson.project.id).toBe('prj_permit');
      expect(snapJson.openRequests.some((r) => r.id === createdReq.id)).toBe(true);

      // Tool 3: list_inbox
      const inboxRes = await client.callTool({ name: 'list_inbox', arguments: {} });
      const inboxJson = JSON.parse((inboxRes.content as Array<{ text: string }>)[0]!.text) as {
        openRequestCount: number;
      };
      expect(inboxJson.openRequestCount).toBeGreaterThanOrEqual(3);

      // Tool 4: upsert_progress (add completed item with outcomes)
      const upsertRes = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: {
            id: 'prj_permit',
            name: 'Studio Permit & Launch',
            summary: 'Escrow verification, exhibit compilation, and municipal permit filing.',
          },
          items: [
            {
              id: 'itm_prm_escrow_audit',
              stageId: 'stg_prm_3',
              title: 'Escrow Audit Trail',
              kind: 'milestone',
              status: 'done',
              summary: 'Cross-checked deposit dates and balances against source PDFs.',
              outcomes: ['Verified $118,400 across Deposit #1, Deposit #2, and lease'],
              dependsOnItemIds: ['itm_prm_2'],
            },
          ],
        },
      });
      expect(upsertRes.isError).toBeFalsy();

      // Tool 6: attach_file blocks server-local sourcePath over network HTTP MCP by default (H1),
      // while contentText uploads cleanly
      const localNotePath = join(home, 'temp-source.txt');
      writeFileSync(localNotePath, 'Escrow deposit confirmation reference #88421', 'utf-8');
      const blockedSourcePathRes = await client.callTool({
        name: 'attach_file',
        arguments: {
          projectId: 'prj_permit',
          name: 'Escrow-Ref-88421.txt',
          folder: 'Financials',
          certainty: 'confirmed',
          summary: 'Should be blocked over network MCP without PHAROS_IMPORT_ROOTS.',
          sourcePath: localNotePath,
        },
      });
      expect(blockedSourcePathRes.isError).toBe(true);
      expect((blockedSourcePathRes.content as Array<{ text: string }>)[0]!.text).toContain(
        'PHAROS_IMPORT_ROOTS',
      );

      const attachRes = await client.callTool({
        name: 'attach_file',
        arguments: {
          projectId: 'prj_permit',
          name: 'Escrow-Ref-88421.txt',
          folder: 'Financials',
          certainty: 'confirmed',
          summary: 'Escrow reference note uploaded into Pharos local store.',
          contentText: 'Escrow deposit confirmation reference #88421',
          linkItemId: 'itm_prm_escrow_audit',
        },
      });
      expect(attachRes.isError).toBeFalsy();
      const attached = JSON.parse((attachRes.content as Array<{ text: string }>)[0]!.text) as {
        file: { id: string; hasContent: boolean };
        contentUrl: string;
      };
      expect(attached.file.hasContent).toBe(true);

      // Verify local file serves cleanly via HTTP
      const fileHttp = await fetch(`${url}${attached.contentUrl}`);
      expect(fileHttp.status).toBe(200);
      expect(fileHttp.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await fileHttp.text()).toContain('88421');

      // Tool 5 (negative test): reject raw Markdown and unsafe script URLs
      const badMdRes = await client.callTool({
        name: 'publish_document',
        arguments: {
          projectId: 'prj_permit',
          folder: 'Financials',
          title: 'Markdown Attempt',
          kind: 'report',
          summary: 'Should fail',
          takeaway: 'Should fail',
          certainty: 'draft',
          html: '# Heading\n\nJust markdown text.',
        },
      });
      expect(badMdRes.isError).toBe(true);

      // Tool 5 (positive test): publish gold-standard HTML/SVG report fulfilling createdReq!
      const goldHtml = readFileSync(example1Path, 'utf-8');
      const pubRes = await client.callTool({
        name: 'publish_document',
        arguments: {
          projectId: 'prj_permit',
          folder: 'Financials',
          title: 'Escrow & Permit Readiness',
          kind: 'report',
          summary: 'Verified escrow waterfall and filterable exhibit readiness matrix.',
          takeaway: '$118.4k (82%) verified; Deposit #3 receipt unlocks Dec 21 lock.',
          certainty: 'confirmed',
          html: goldHtml,
          sourceFileIds: ['file_prm_escrow', attached.file.id],
          pinned: true,
          requestId: createdReq.id,
        },
      });
      expect(pubRes.isError).toBeFalsy();
      const pubJson = JSON.parse((pubRes.content as Array<{ text: string }>)[0]!.text) as {
        document: { id: string; reportUrl: string };
        fulfilledRequestId: string;
      };
      expect(pubJson.fulfilledRequestId).toBe(createdReq.id);

      // Live SSE notification arrived for publish_document!
      await sse.waitForEvent(
        (e) =>
          e.event === 'workspace_updated' &&
          e.data.includes('mcp:publish_document') &&
          e.data.includes(pubJson.document.id),
      );

      // Sandboxed CSP report route serves HTML with strict headers + Pharos bridge
      const reportRes = await fetch(`${url}${pubJson.document.reportUrl}`);
      expect(reportRes.status).toBe(200);
      expect(reportRes.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(reportRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(reportRes.headers.get('referrer-policy')).toBe('no-referrer');
      const servedHtml = await reportRes.text();
      expect(servedHtml).toContain('Capital &amp; Exhibit Readiness Brief');
      expect(servedHtml).toContain('pharos:open-file');

      // Tool 7: ask_decision linked to the newly published report & stage
      const decRes = await client.callTool({
        name: 'ask_decision',
        arguments: {
          projectId: 'prj_permit',
          documentId: pubJson.document.id,
          stageId: 'stg_prm_3',
          title: 'Permit Packet Courier',
          context: 'Select filing packet courier to municipal review office.',
          options: [
            {
              id: 'opt_fedex',
              label: 'Priority Overnight',
              summary: 'Next morning delivery',
              recommended: true,
            },
            { id: 'opt_local', label: 'Local Hand Delivery', summary: 'Same-day local drop-off' },
          ],
          sourceFileIds: [attached.file.id],
        },
      });
      expect(decRes.isError).toBeFalsy();

      // Verify request is now fulfilled in SQLite
      const wsAfter = store.getWorkspace();
      const reqAfter = wsAfter.requests.find((r) => r.id === createdReq.id);
      expect(reqAfter?.status).toBe('fulfilled');
      expect(reqAfter?.resultDocumentId).toBe(pubJson.document.id);

      await client.close();
    } finally {
      await sse.close();
      await handle.close();
      store.close();
    }
  });

  it('supports stdio MCP in a separate process and triggers cross-process HTTP SSE live updates', async () => {
    const home = makeTempHome('pharos-stdio-');
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);

    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');
    const sse = await openSseCollector(`${url}/api/events`);
    await sse.waitForEvent((e) => e.event === 'connected');

    const stdioScript = resolve(__dirname, '../dist/mcp-stdio.js');
    const useBuiltDist = existsSync(stdioScript);
    const transport = new StdioClientTransport(
      useBuiltDist
        ? {
            command: process.execPath,
            args: [stdioScript],
            env: { ...process.env, PHAROS_HOME: home },
          }
        : {
            command: process.execPath,
            args: [
              '--conditions=development',
              '--import',
              'tsx',
              resolve(__dirname, 'mcp-stdio.ts'),
            ],
            env: { ...process.env, PHAROS_HOME: home },
          },
    );
    const client = new Client({ name: 'pharos-stdio-agent', version: '1.0.0' });

    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);

      // Publish report over separate stdio OS process
      const html2 = readFileSync(example2Path, 'utf-8');
      const res = await client.callTool({
        name: 'publish_document',
        arguments: {
          projectId: 'prj_rem',
          folder: 'Audits',
          title: 'Compliance Audit Matrix',
          kind: 'report',
          summary: 'Batch readiness bars and severity-filtered remediation table.',
          takeaway: '142/160 files pass (88.8%); 6 critical issues remain.',
          certainty: 'confirmed',
          html: html2,
          sourceFileIds: ['file_rem_audit'],
          requestId: 'req_rem_1',
        },
      });
      expect(res.isError).toBeFalsy();

      // Verify HTTP server detects cross-process SQLite WAL commit via PRAGMA data_version!
      const liveEv = await sse.waitForEvent(
        (e) => e.event === 'workspace_updated' && e.data.includes('external_db_commit'),
        4000,
      );
      expect(liveEv.event).toBe('workspace_updated');
    } finally {
      await client.close();
      await sse.close();
      await handle.close();
      store.close();
    }
  });

  it('enforces atomic task claiming sequentially and under concurrent Promise.all calls', async () => {
    const home = makeTempHome('pharos-claim-');
    const store1 = new PharosStore(home);
    const store2 = new PharosStore(home);

    try {
      store1.upsertProgress({
        project: { id: 'prj_coop', name: 'Coop Test', summary: 'Multi-agent test project' },
        items: [
          {
            id: 'itm_seq',
            title: 'Sequential Task',
            kind: 'action',
            status: 'open',
            summary: 'Original summary',
            doneWhen: 'Sequential claim verified',
            reviewers: ['reviewer-agent'],
          },
          {
            id: 'itm_race',
            title: 'Concurrent Task',
            kind: 'action',
            status: 'open',
            summary: 'Race target',
            doneWhen: 'Exactly one agent wins the claim',
            reviewers: ['reviewer-agent'],
          },
        ],
      });

      // Sequential: Claude claims first -> succeeds
      store1.upsertProgress({
        project: { id: 'prj_coop', name: 'Coop Test', summary: 'Multi-agent test project' },
        items: [
          {
            id: 'itm_seq',
            title: 'Sequential Task',
            kind: 'action',
            status: 'open',
            summary: 'Claude started working',
            claim: { agent: 'claude' },
          },
        ],
      });

      const afterFirst = store1
        .getProjectSnapshot('prj_coop')
        .items.find((i) => i.id === 'itm_seq')!;
      expect(afterFirst.claimedBy).toBe('claude');
      expect(afterFirst.claimedAt).toBeTruthy();
      expect(afterFirst.status).toBe('in_progress');
      expect(afterFirst.summary).toBe('Claude started working');

      // Same agent re-claim succeeds idempotently
      store1.upsertProgress({
        project: { id: 'prj_coop', name: 'Coop Test', summary: 'Multi-agent test project' },
        items: [
          {
            id: 'itm_seq',
            title: 'Sequential Task',
            kind: 'action',
            status: 'in_progress',
            summary: 'Claude refreshed claim',
            claim: { agent: 'claude' },
          },
        ],
      });

      // Second agent fails naming holder & claim time, and nothing in that call is written
      expect(() =>
        store2.upsertProgress({
          project: { id: 'prj_coop', name: 'Coop Test', summary: 'Should NOT overwrite project' },
          items: [
            {
              id: 'itm_seq',
              title: 'Hijacked Title',
              kind: 'action',
              status: 'in_progress',
              summary: 'Should NOT overwrite item',
              claim: { agent: 'codex' },
            },
          ],
          comments: [{ itemId: 'itm_seq', author: 'codex', body: 'Should NOT persist comment' }],
        }),
      ).toThrow(
        new RegExp(`claude.*${afterFirst.claimedAt!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
      );

      const afterFailed = store1.getProjectSnapshot('prj_coop');
      expect(afterFailed.project.summary).toBe('Multi-agent test project');
      const seqItem = afterFailed.items.find((i) => i.id === 'itm_seq')!;
      expect(seqItem.title).toBe('Sequential Task');
      expect(seqItem.summary).toBe('Claude refreshed claim');
      expect(seqItem.claimedBy).toBe('claude');
      expect(seqItem.comments).toEqual([]);

      // Concurrent Promise.all over two separate MCP clients against the same server
      const handle = createPharosHttpServer({ store: store1 });
      const { url } = await handle.listen(0, '127.0.0.1');
      const clientA = new Client({ name: 'agent-claude', version: '1.0.0' });
      const clientB = new Client({ name: 'agent-gemini', version: '1.0.0' });
      try {
        await clientA.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));
        await clientB.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));

        const [resA, resB] = await Promise.all([
          clientA.callTool({
            name: 'upsert_progress',
            arguments: {
              project: { id: 'prj_coop', name: 'Coop Test', summary: 'Multi-agent test project' },
              items: [
                {
                  id: 'itm_race',
                  title: 'Concurrent Task',
                  kind: 'action',
                  status: 'open',
                  summary: 'Claimed by claude',
                  claim: { agent: 'claude' },
                },
              ],
            },
          }),
          clientB.callTool({
            name: 'upsert_progress',
            arguments: {
              project: { id: 'prj_coop', name: 'Coop Test', summary: 'Multi-agent test project' },
              items: [
                {
                  id: 'itm_race',
                  title: 'Concurrent Task',
                  kind: 'action',
                  status: 'open',
                  summary: 'Claimed by gemini',
                  claim: { agent: 'gemini' },
                },
              ],
            },
          }),
        ]);

        const wins = [resA, resB].filter((r) => !r.isError);
        const losses = [resA, resB].filter((r) => Boolean(r.isError));
        expect(wins).toHaveLength(1);
        expect(losses).toHaveLength(1);

        const raceItem = store1
          .getProjectSnapshot('prj_coop')
          .items.find((i) => i.id === 'itm_race')!;
        expect(['claude', 'gemini']).toContain(raceItem.claimedBy);
        expect(raceItem.status).toBe('in_progress');
        const lossText = (losses[0]!.content as Array<{ text: string }>)[0]!.text;
        expect(lossText).toContain(raceItem.claimedBy!);
        expect(lossText).toContain(raceItem.claimedAt!);
      } finally {
        await clientA.close();
        await clientB.close();
        await handle.close();
      }
    } finally {
      store1.close();
      store2.close();
    }
  });

  it('supports holder release, rejects non-holder release, clears claim on done, and preserves claim on partial upsert', () => {
    const home = makeTempHome('pharos-release-');
    const store = new PharosStore(home);

    try {
      store.upsertProgress({
        project: { id: 'prj_rel', name: 'Release Test', summary: 'Claim lifecycle checks' },
        items: [
          {
            id: 'itm_rel_1',
            title: 'Task One',
            kind: 'action',
            status: 'open',
            summary: 'Work item 1',
            doneWhen: 'Released cleanly by owner agent',
            reviewers: ['gemini'],
            claim: { agent: 'claude' },
          },
          {
            id: 'itm_rel_2',
            title: 'Task Two',
            kind: 'action',
            status: 'open',
            summary: 'Work item 2',
            doneWhen: 'Completed directly and claim cleared',
            reviewers: ['gemini'],
            claim: { agent: 'codex' },
          },
        ],
      });

      const initial1 = store.getProjectSnapshot('prj_rel').items.find((i) => i.id === 'itm_rel_1')!;
      expect(initial1.claimedBy).toBe('claude');
      expect(initial1.claimedAt).toBeTruthy();

      // Partial upsert without claim/release keeps the claim intact
      store.upsertProgress({
        project: { id: 'prj_rel', name: 'Release Test', summary: 'Claim lifecycle checks' },
        items: [
          {
            id: 'itm_rel_1',
            title: 'Task One',
            kind: 'action',
            status: 'in_progress',
            summary: 'Updated progress note',
          },
        ],
      });
      const afterPartial = store
        .getProjectSnapshot('prj_rel')
        .items.find((i) => i.id === 'itm_rel_1')!;
      expect(afterPartial.claimedBy).toBe('claude');
      expect(afterPartial.claimedAt).toBe(initial1.claimedAt);
      expect(afterPartial.summary).toBe('Updated progress note');

      // Non-holder release fails naming holder and time, leaving item unchanged
      expect(() =>
        store.upsertProgress({
          project: { id: 'prj_rel', name: 'Release Test', summary: 'Claim lifecycle checks' },
          items: [
            {
              id: 'itm_rel_1',
              title: 'Task One',
              kind: 'action',
              status: 'done',
              summary: 'Unauthorized release',
              release: { agent: 'codex' },
            },
          ],
        }),
      ).toThrow(/claude/);
      const afterBadRelease = store
        .getProjectSnapshot('prj_rel')
        .items.find((i) => i.id === 'itm_rel_1')!;
      expect(afterBadRelease.claimedBy).toBe('claude');
      expect(afterBadRelease.status).toBe('in_progress');

      // Reviewer confirms both tasks before holder releases/completes them
      store.upsertProgress({
        project: { id: 'prj_rel', name: 'Release Test', summary: 'Claim lifecycle checks' },
        items: [
          {
            id: 'itm_rel_1',
            title: 'Task One',
            kind: 'action',
            status: 'in_progress',
            summary: 'Updated progress note',
            confirmReview: { reviewer: 'gemini' },
          },
          {
            id: 'itm_rel_2',
            title: 'Task Two',
            kind: 'action',
            status: 'in_progress',
            summary: 'Second task',
            confirmReview: { reviewer: 'gemini' },
          },
        ],
      });

      // Holder releases and marks done -> claim cleared, status done
      store.upsertProgress({
        project: { id: 'prj_rel', name: 'Release Test', summary: 'Claim lifecycle checks' },
        items: [
          {
            id: 'itm_rel_1',
            title: 'Task One',
            kind: 'action',
            status: 'done',
            summary: 'Finished cleanly',
            release: { agent: 'claude' },
          },
        ],
      });
      const afterRelease = store
        .getProjectSnapshot('prj_rel')
        .items.find((i) => i.id === 'itm_rel_1')!;
      expect(afterRelease.claimedBy).toBeUndefined();
      expect(afterRelease.claimedAt).toBeUndefined();
      expect(afterRelease.status).toBe('done');

      // Marking done without release also clears the claim
      store.upsertProgress({
        project: { id: 'prj_rel', name: 'Release Test', summary: 'Claim lifecycle checks' },
        items: [
          {
            id: 'itm_rel_2',
            title: 'Task Two',
            kind: 'action',
            status: 'done',
            summary: 'Marked done directly',
          },
        ],
      });
      const afterDone = store
        .getProjectSnapshot('prj_rel')
        .items.find((i) => i.id === 'itm_rel_2')!;
      expect(afterDone.claimedBy).toBeUndefined();
      expect(afterDone.claimedAt).toBeUndefined();
      expect(afterDone.status).toBe('done');
    } finally {
      store.close();
    }
  });

  it('computes list_inbox ready list with dependency/status/claim filtering, ordering, and projectId filter', () => {
    const home = makeTempHome('pharos-ready-');
    const store = new PharosStore(home);

    try {
      store.upsertProgress({
        project: { id: 'prj_b', slug: 'beta', name: 'Beta', summary: 'Project B' },
        stages: [
          { id: 'stg_b1', title: 'Later', order: 2, status: 'upcoming', summary: 'Stage 2' },
          { id: 'stg_b0', title: 'First', order: 0, status: 'active', summary: 'Stage 0' },
        ],
        items: [
          {
            id: 'itm_b_done',
            stageId: 'stg_b0',
            title: 'Done Dependency',
            kind: 'milestone',
            status: 'done',
            summary: 'Completed dep',
          },
          {
            id: 'itm_b_ready_late',
            stageId: 'stg_b1',
            title: 'Ready In Later Stage',
            kind: 'action',
            status: 'open',
            summary: 'Depends on done item',
            doneWhen: 'Late stage work verified',
            reviewers: ['gemini'],
            dependsOnItemIds: ['itm_b_done'],
          },
          {
            id: 'itm_b_ready_2',
            stageId: 'stg_b0',
            title: 'Ready Early B',
            kind: 'action',
            status: 'open',
            summary: 'No deps',
            doneWhen: 'Early B completed',
            reviewers: ['gemini'],
          },
          {
            id: 'itm_b_ready_1',
            stageId: 'stg_b0',
            title: 'Ready Early A',
            kind: 'action',
            status: 'open',
            summary: 'No deps',
            doneWhen: 'Early A completed',
            reviewers: ['gemini'],
          },
          {
            id: 'itm_b_blocked_dep',
            stageId: 'stg_b0',
            title: 'Waiting On Open Dep',
            kind: 'action',
            status: 'open',
            summary: 'Has unfinished dep',
            doneWhen: 'Dependency cleared and verified',
            reviewers: ['gemini'],
            dependsOnItemIds: ['itm_b_ready_1'],
          },
          {
            id: 'itm_b_claimed',
            stageId: 'stg_b0',
            title: 'Claimed Task',
            kind: 'action',
            status: 'open',
            summary: 'Held by agent',
            doneWhen: 'Claimed work merged',
            reviewers: ['gemini'],
            claim: { agent: 'claude' },
          },
          {
            id: 'itm_b_open_claimed',
            stageId: 'stg_b0',
            title: 'Claimed Then Reopened Task',
            kind: 'action',
            status: 'open',
            summary: 'Held by agent even when status is open',
            doneWhen: 'Reopened work finished',
            reviewers: ['gemini'],
            claim: { agent: 'codex' },
          },
          {
            id: 'itm_b_blocked_status',
            stageId: 'stg_b0',
            title: 'Blocked Task',
            kind: 'blocker',
            status: 'blocked',
            summary: 'Not open',
          },
        ],
      });

      // Set itm_b_open_claimed back to 'open' without releasing -> still held by codex, so excluded from ready
      store.upsertProgress({
        project: { id: 'prj_b', slug: 'beta', name: 'Beta', summary: 'Project B' },
        items: [
          {
            id: 'itm_b_open_claimed',
            stageId: 'stg_b0',
            title: 'Claimed Then Reopened Task',
            kind: 'action',
            status: 'open',
            summary: 'Still held by codex',
          },
        ],
      });

      store.upsertProgress({
        project: { id: 'prj_a', slug: 'alpha', name: 'Alpha', summary: 'Project A' },
        stages: [{ id: 'stg_a0', title: 'Start', order: 0, status: 'active', summary: 'Stage 0' }],
        items: [
          {
            id: 'itm_a_ready',
            stageId: 'stg_a0',
            title: 'Alpha Ready Task',
            kind: 'action',
            status: 'open',
            summary: 'Ready in project A',
            doneWhen: 'Alpha task verified',
            reviewers: ['gemini'],
          },
        ],
      });

      const allInbox = store.listInbox();
      expect(allInbox.ready).toHaveLength(4);
      expect(allInbox.ready.map((row) => row.inActiveStage)).toEqual([true, true, true, false]);
      expect(store.listInbox({ readyScope: 'claimable', forAgent: 'codex' }).ready).toEqual(
        allInbox.ready,
      );
      expect(allInbox.ready).toMatchObject([
        { id: 'itm_a_ready', projectId: 'prj_a', title: 'Alpha Ready Task', stageId: 'stg_a0' },
        { id: 'itm_b_ready_1', projectId: 'prj_b', title: 'Ready Early A', stageId: 'stg_b0' },
        { id: 'itm_b_ready_2', projectId: 'prj_b', title: 'Ready Early B', stageId: 'stg_b0' },
        {
          id: 'itm_b_ready_late',
          projectId: 'prj_b',
          title: 'Ready In Later Stage',
          stageId: 'stg_b1',
        },
      ]);

      // Filter by projectId (and slug)
      const prjAReady = store.listInbox({ projectId: 'prj_a' }).ready;
      expect(prjAReady).toHaveLength(1);
      expect(prjAReady).toMatchObject([
        { id: 'itm_a_ready', projectId: 'prj_a', title: 'Alpha Ready Task', stageId: 'stg_a0' },
      ]);
      expect(store.listInbox({ projectId: 'beta' }).ready.map((r) => r.id)).toEqual([
        'itm_b_ready_1',
        'itm_b_ready_2',
        'itm_b_ready_late',
      ]);
      // The project's explicit selection wins even when the stage statuses haven't changed.
      store.upsertProgress({ project: { id: 'prj_b', currentStageId: 'stg_b1' } });
      const beta = store.listInbox({
        projectId: 'beta',
        readyScope: 'claimable',
        forAgent: 'claude',
      });
      expect(beta.ready.map((row) => row.inActiveStage)).toEqual([false, false, true]);
    } finally {
      store.close();
    }
  });

  it('shares MCP upsert_progress comments and HTTP owner comments across sessions with live SSE and 404 on unknown task', async () => {
    const home = makeTempHome('pharos-comments-');
    const store = new PharosStore(home);
    store.upsertProgress({
      project: { id: 'prj_cmt', name: 'Comments Project', summary: 'Comment flow test' },
      items: [
        {
          id: 'itm_cmt_1',
          title: 'Coordinate Handoff',
          kind: 'action',
          status: 'open',
          summary: 'Agents and owner leave notes here',
          doneWhen: 'Handoff notes confirmed by both agents',
          reviewers: ['Gemini'],
        },
      ],
    });

    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');
    const sse = await openSseCollector(`${url}/api/events`);
    await sse.waitForEvent((e) => e.event === 'connected');

    const session1 = new Client({ name: 'agent-1', version: '1.0.0' });
    const session2 = new Client({ name: 'agent-2', version: '1.0.0' });

    try {
      await session1.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));
      await session2.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));

      // Agent 1 writes a comment via upsert_progress
      const upsertRes = await session1.callTool({
        name: 'upsert_progress',
        arguments: {
          project: { id: 'prj_cmt', name: 'Comments Project', summary: 'Comment flow test' },
          items: [
            {
              id: 'itm_cmt_1',
              title: 'Coordinate Handoff',
              kind: 'action',
              status: 'open',
              summary: 'Agents and owner leave notes here',
              claim: { agent: 'claude' },
            },
          ],
          comments: [
            {
              itemId: 'itm_cmt_1',
              author: 'claude',
              body: '  Initial analysis complete; awaiting owner confirmation.  ',
            },
          ],
        },
      });
      expect(upsertRes.isError).toBeFalsy();

      // Agent 2 (separate MCP session) reads project_snapshot and sees comment + claim
      const snap1Res = await session2.callTool({
        name: 'project_snapshot',
        arguments: { projectId: 'prj_cmt' },
      });
      const snap1 = JSON.parse((snap1Res.content as Array<{ text: string }>)[0]!.text) as {
        items: Array<{
          id: string;
          claimedBy?: string;
          claimedAt?: string;
          comments: Array<{ author: string; body: string; createdAt: string }>;
        }>;
      };
      const task1 = snap1.items.find((i) => i.id === 'itm_cmt_1')!;
      expect(task1.claimedBy).toBe('claude');
      expect(task1.claimedAt).toBeTruthy();
      expect(task1.comments).toHaveLength(1);
      expect(task1.comments[0]?.author).toBe('claude');
      expect(task1.comments[0]?.body).toBe(
        'Initial analysis complete; awaiting owner confirmation.',
      );

      // Owner posts a comment over HTTP -> 201, author 'owner', live SSE update
      const httpRes = await fetch(`${url}/api/items/itm_cmt_1/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: '  Approved — proceed with step 2.  ' }),
      });
      expect(httpRes.status).toBe(201);
      const { comment: ownerComment } = (await httpRes.json()) as {
        comment: { id: string; itemId: string; author: string; body: string; createdAt: string };
      };
      expect(ownerComment.author).toBe('owner');
      expect(ownerComment.body).toBe('Approved — proceed with step 2.');

      await sse.waitForEvent(
        (e) =>
          e.event === 'workspace_updated' &&
          e.data.includes('item_comment_created') &&
          e.data.includes(ownerComment.id),
      );

      // Agent 2 sees both comments newest last
      const snap2Res = await session2.callTool({
        name: 'project_snapshot',
        arguments: { projectId: 'prj_cmt' },
      });
      const snap2 = JSON.parse((snap2Res.content as Array<{ text: string }>)[0]!.text) as {
        items: Array<{
          id: string;
          comments: Array<{ author: string; body: string }>;
        }>;
      };
      const task2 = snap2.items.find((i) => i.id === 'itm_cmt_1')!;
      expect(task2.comments.map((c) => [c.author, c.body])).toEqual([
        ['claude', 'Initial analysis complete; awaiting owner confirmation.'],
        ['owner', 'Approved — proceed with step 2.'],
      ]);

      // Unknown task gives 404
      const missingRes = await fetch(`${url}/api/items/itm_does_not_exist/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'Hello?' }),
      });
      expect(missingRes.status).toBe(404);
    } finally {
      await session1.close();
      await session2.close();
      await sse.close();
      await handle.close();
      store.close();
    }
  });

  it('persists project icon via upsert_progress, preserves it across partial updates, saves via appearance endpoint, and migrates old DBs', async () => {
    const home = makeTempHome('pharos-icons-');
    const dbPath = join(home, 'pharos.db');

    // Create an older DB whose projects table has no `icon` column
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL, summary TEXT NOT NULL, goal TEXT NOT NULL,
        status TEXT NOT NULL, accent TEXT NOT NULL DEFAULT 'blue',
        current_stage_id TEXT, is_sample INTEGER NOT NULL DEFAULT 0,
        last_viewed_at TEXT, updated_at TEXT NOT NULL
      );
      INSERT INTO projects VALUES (
        'prj_old_icon', 'Legacy Icon Project', 'legacy-icon-project', 'Legal',
        'Pre-icon DB row', 'Migrate cleanly', 'on_track', 'rose', NULL, 0, NULL, '2026-12-01'
      );
    `);
    legacy.close();

    const store = new PharosStore(home);
    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');
    const sse = await openSseCollector(`${url}/api/events`);
    await sse.waitForEvent((e) => e.event === 'connected');

    const client = new Client({ name: 'pharos-icon-agent', version: '1.0.0' });

    try {
      // Migrated old row has no icon yet
      expect(store.resolveProject('prj_old_icon').icon).toBeUndefined();

      // Still exactly 7 MCP tools
      await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(7);

      // Set icon via MCP upsert_progress
      const setRes = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: {
            id: 'prj_old_icon',
            name: 'Legacy Icon Project',
            summary: 'Updated with icon',
            icon: 'Landmark',
          },
        },
      });
      expect(setRes.isError).toBeFalsy();
      expect(store.resolveProject('prj_old_icon').icon).toBe('Landmark');

      // Partial upsert_progress without icon keeps the existing icon
      const partialRes = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: {
            id: 'prj_old_icon',
            name: 'Legacy Icon Project',
            summary: 'Partial update omitting icon',
          },
        },
      });
      expect(partialRes.isError).toBeFalsy();
      expect(store.resolveProject('prj_old_icon').icon).toBe('Landmark');

      // PATCH /api/projects/:id/appearance saves emoji icon and accent color and broadcasts SSE
      const patchBoth = await fetch(`${url}/api/projects/prj_old_icon/appearance`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ icon: '🚀', accent: 'emerald' }),
      });
      expect(patchBoth.status).toBe(200);
      const { project: patched } = (await patchBoth.json()) as {
        project: { icon?: string; accent: string };
      };
      expect(patched.icon).toBe('🚀');
      expect(patched.accent).toBe('emerald');

      await sse.waitForEvent(
        (e) =>
          e.event === 'workspace_updated' &&
          e.data.includes('project_appearance_updated') &&
          e.data.includes('prj_old_icon'),
      );

      // PATCH with accent only preserves icon
      const patchAccentOnly = await fetch(`${url}/api/projects/prj_old_icon/appearance`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accent: 'violet' }),
      });
      expect(patchAccentOnly.status).toBe(200);
      const afterAccent = store.resolveProject('prj_old_icon');
      expect(afterAccent.icon).toBe('🚀');
      expect(afterAccent.accent).toBe('violet');

      // Invalid icon returns 400
      const badIcon = await fetch(`${url}/api/projects/prj_old_icon/appearance`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ icon: 'NotAValidIcon' }),
      });
      expect(badIcon.status).toBe(400);

      // Persists across SQLite reopen
      await client.close();
      await sse.close();
      await handle.close();
      store.close();

      const reopened = new PharosStore(home);
      try {
        const persisted = reopened.resolveProject('prj_old_icon');
        expect(persisted.icon).toBe('🚀');
        expect(persisted.accent).toBe('violet');
      } finally {
        reopened.close();
      }
    } catch (err) {
      await client.close().catch(() => {});
      await sse.close().catch(() => {});
      await handle.close().catch(() => {});
      store.close();
      throw err;
    }
  });

  it('sends connect-time MCP instructions, omits defaults in published tool schemas, and preserves existing project fields on partial upsert_progress', async () => {
    const home = makeTempHome('pharos-mcp-contract-');
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);

    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');
    const client = new Client({ name: 'pharos-contract-agent', version: '1.0.0' });

    const collectDefaultKeys = (node: unknown, path = ''): string[] => {
      if (!node || typeof node !== 'object') return [];
      const found: string[] = [];
      const record = node as Record<string, unknown>;
      if ('default' in record) {
        found.push(path || '<root>');
      }
      for (const [k, v] of Object.entries(record)) {
        if (v && typeof v === 'object') {
          found.push(...collectDefaultKeys(v, path ? `${path}.${k}` : k));
        }
      }
      return found;
    };

    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));

      // Connect-time initialize result carries exact instructions text
      expect(client.getInstructions()).toBe(PHAROS_MCP_INSTRUCTIONS);

      // Still exactly 7 tools; upsert_progress advertises guidance sentence and no defaults
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(7);
      expect(tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);

      const upsertTool = tools.find((t) => t.name === 'upsert_progress')!;
      expect(upsertTool.description).toContain(
        'Claim a task before working on it; send only the fields you mean to change.',
      );

      const projectProps = (
        upsertTool.inputSchema.properties as Record<
          string,
          { properties?: Record<string, Record<string, unknown>> }
        >
      ).project?.properties;
      expect(projectProps).toBeDefined();
      expect(projectProps?.category).toBeDefined();
      expect(projectProps?.accent).toBeDefined();
      expect(projectProps?.status).toBeDefined();
      expect('default' in (projectProps?.category ?? {})).toBe(false);
      expect('default' in (projectProps?.accent ?? {})).toBe(false);
      expect('default' in (projectProps?.status ?? {})).toBe(false);

      // None of the 7 published tool input schemas advertise default values
      for (const tool of tools) {
        expect(collectDefaultKeys(tool.inputSchema)).toEqual([]);
      }

      // Partial upsert_progress over MCP on an existing project with non-default fields
      const before = store.resolveProject('prj_permit');
      expect(before.category).toBe('Legal');
      expect(before.accent).toBe('rose');
      expect(before.status).toBe('attention');
      expect(before.currentStageId).toBe('stg_prm_3');

      const partialRes = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: {
            id: 'prj_permit',
            name: 'Studio Permit & Launch',
            summary: 'Partial MCP update with only id, name, summary.',
          },
        },
      });
      expect(partialRes.isError).toBeFalsy();

      const after = store.resolveProject('prj_permit');
      expect(after.summary).toBe('Partial MCP update with only id, name, summary.');
      expect(after.category).toBe(before.category);
      expect(after.accent).toBe(before.accent);
      expect(after.status).toBe(before.status);
      expect(after.goal).toBe(before.goal);
      expect(after.currentStageId).toBe(before.currentStageId);

      // Creating a brand-new project still applies defaults at creation time
      const createRes = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: {
            id: 'prj_created_defaults',
            name: 'New Defaulted Project',
            summary: 'Created without optional fields.',
          },
        },
      });
      expect(createRes.isError).toBeFalsy();
      const created = store.resolveProject('prj_created_defaults');
      expect(created.category).toBe('General');
      expect(created.accent).toBe('blue');
      expect(created.status).toBe('on_track');
      expect(created.goal).toBe('Created without optional fields.');
    } finally {
      await client.close();
      await handle.close();
      store.close();
    }
  });

  it('validates the fill-in checklist example report with zero warnings and supports PUT /api/documents/:id/fields, MCP fieldValues prefill, snapshot readback, re-publish preservation, and changed-since signal', async () => {
    // 1. Validate 05-fill-in-checklist.html example
    const checklistHtml = readFileSync(example5Path, 'utf-8');
    expect(validateVisualReportHtml(checklistHtml)).toEqual({ ok: true });
    expect(
      lintVisualReportHtml(checklistHtml, {
        takeaway: 'Six documents must be confirmed before filing the kitchen renovation permit.',
      }).warnings,
    ).toEqual([]);
    expect(checklistHtml.match(/data-section="/g)?.length).toBe(2);
    expect(checklistHtml.match(/<tr\b/g)?.length).toBe(7); // 1 header row + 6 checklist rows
    expect(checklistHtml).toContain('type="checkbox"');
    expect(checklistHtml).toContain('type="text"');
    expect(checklistHtml).toContain('type="radio"');
    expect(checklistHtml).toContain('type="date"');
    expect(checklistHtml).toContain('<select');

    const home = makeTempHome('pharos-forms-');
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);

    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');
    const client = new Client({ name: 'pharos-forms-agent', version: '1.0.0' });

    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));

      // Hard cap: still exactly 7 MCP tools
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(7);
      expect(tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);

      // 2. publish_document with fieldValues + agent prefills values stamped with the agent's name
      const pubRes = await client.callTool({
        name: 'publish_document',
        arguments: {
          id: 'doc_renovation_checklist',
          projectId: 'prj_permit',
          folder: 'Checklists',
          title: 'Home Renovation Checklist',
          kind: 'checklist',
          summary: 'Documents needed before filing the home renovation permit.',
          takeaway: 'Six documents must be confirmed before filing the kitchen renovation permit.',
          certainty: 'sourced',
          html: checklistHtml,
          agent: 'planner-agent',
          fieldValues: {
            site_plan_done: false,
            site_plan_note: 'Draft v1 from architect',
            hoa_status: 'waiting',
          },
        },
      });
      expect(pubRes.isError).toBeFalsy();
      const pubJson = JSON.parse((pubRes.content as Array<{ text: string }>)[0]!.text) as {
        document: {
          id: string;
          fieldValues?: Record<
            string,
            { value: string | boolean; updatedAt: string; updatedBy: string }
          >;
        };
      };
      expect(pubJson.document.fieldValues?.site_plan_done?.value).toBe(false);
      expect(pubJson.document.fieldValues?.site_plan_done?.updatedBy).toBe('planner-agent');
      expect(pubJson.document.fieldValues?.site_plan_note?.value).toBe('Draft v1 from architect');
      expect(pubJson.document.fieldValues?.site_plan_note?.updatedBy).toBe('planner-agent');

      // Also verify omitted `agent` defaults updatedBy to 'agent'
      const defaultAgentPub = await client.callTool({
        name: 'publish_document',
        arguments: {
          id: 'doc_default_agent_fields',
          projectId: 'prj_permit',
          folder: 'Checklists',
          title: 'Default Agent Prefill',
          kind: 'checklist',
          summary: 'Verifies default updatedBy.',
          takeaway: 'Default agent name is stamped when agent is omitted.',
          certainty: 'draft',
          html: checklistHtml,
          fieldValues: { site_plan_done: true },
        },
      });
      expect(defaultAgentPub.isError).toBeFalsy();
      const defaultAgentJson = JSON.parse(
        (defaultAgentPub.content as Array<{ text: string }>)[0]!.text,
      ) as {
        document: {
          fieldValues?: Record<
            string,
            { value: string | boolean; updatedAt: string; updatedBy: string }
          >;
        };
      };
      expect(defaultAgentJson.document.fieldValues?.site_plan_done?.updatedBy).toBe('agent');

      // Record project viewed before owner edits so we can verify the changed-since signal
      const seenRes = await fetch(`${url}/api/projects/prj_permit/seen`, { method: 'POST' });
      expect(seenRes.status).toBe(200);
      await new Promise((r) => setTimeout(r, 15));

      // 3. PUT /api/documents/:id/fields merges keys and stamps updatedBy 'owner'
      const putRes = await fetch(`${url}/api/documents/doc_renovation_checklist/fields`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          values: {
            site_plan_done: true,
            filing_method: 'online',
            target_filing_date: '2026-12-22',
          },
        }),
      });
      expect(putRes.status).toBe(200);
      const putJson = (await putRes.json()) as {
        documentId: string;
        fieldValues: Record<
          string,
          { value: string | boolean; updatedAt: string; updatedBy: string }
        >;
        updatedAt: string;
      };
      expect(putJson.documentId).toBe('doc_renovation_checklist');
      expect(putJson.fieldValues.site_plan_done?.value).toBe(true);
      expect(putJson.fieldValues.site_plan_done?.updatedBy).toBe('owner');
      expect(putJson.fieldValues.filing_method?.value).toBe('online');
      expect(putJson.fieldValues.filing_method?.updatedBy).toBe('owner');
      expect(putJson.fieldValues.target_filing_date?.value).toBe('2026-12-22');
      // Untouched prefilled key is preserved with its original agent updatedBy!
      expect(putJson.fieldValues.site_plan_note?.value).toBe('Draft v1 from architect');
      expect(putJson.fieldValues.site_plan_note?.updatedBy).toBe('planner-agent');
      expect(putJson.fieldValues.hoa_status?.value).toBe('waiting');
      expect(putJson.fieldValues.hoa_status?.updatedBy).toBe('planner-agent');

      // 4. Changed-since signal: project now shows as changed via existing updatedAt rules
      const wsAfterEdit = store.getWorkspace();
      const permitProj = wsAfterEdit.projects.find((p) => p.id === 'prj_permit')!;
      const permitChanges = computeChangesSince({
        lastViewedAt: permitProj.lastViewedAt,
        documents: wsAfterEdit.documents.filter((d) => d.projectId === 'prj_permit'),
        items: wsAfterEdit.items.filter((i) => i.projectId === 'prj_permit'),
        decisions: wsAfterEdit.decisions.filter((d) => d.projectId === 'prj_permit'),
      });
      expect(permitChanges.hasUnseen).toBe(true);
      expect(permitChanges.updatedDocuments.some((d) => d.id === 'doc_renovation_checklist')).toBe(
        true,
      );

      // 5. Bad keys, oversize values, invalid types, and > 100 keys are refused with 400
      const badPayloads: unknown[] = [
        { values: { 'bad key': 'spaces not allowed' } },
        { values: { ['x'.repeat(65)]: 'key too long' } },
        { values: { note: 'a'.repeat(4001) } },
        { values: { count: 123 } },
        { values: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`k_${i}`, 'v'])) },
        { notValues: {} },
      ];
      for (const bad of badPayloads) {
        const res = await fetch(`${url}/api/documents/doc_renovation_checklist/fields`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bad),
        });
        expect(res.status).toBe(400);
      }

      // Merged total > 100 keys across multiple PUTs is also refused with 400
      const ninetySixKeys = Object.fromEntries(
        Array.from({ length: 96 }, (_, i) => [`bulk_${i}`, `v_${i}`]),
      );
      const overflowRes = await fetch(`${url}/api/documents/doc_renovation_checklist/fields`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ values: ninetySixKeys }),
      });
      expect(overflowRes.status).toBe(400);

      // 6. project_snapshot over MCP returns fieldValues for reports that have any (and omits for reports with none)
      const snapRes = await client.callTool({
        name: 'project_snapshot',
        arguments: { projectId: 'prj_permit' },
      });
      expect(snapRes.isError).toBeFalsy();
      const snapJson = JSON.parse((snapRes.content as Array<{ text: string }>)[0]!.text) as {
        documents: Array<{
          id: string;
          fieldValues?: Record<
            string,
            { value: string | boolean; updatedAt: string; updatedBy: string }
          >;
        }>;
      };
      const snapChecklist = snapJson.documents.find((d) => d.id === 'doc_renovation_checklist');
      expect(snapChecklist?.fieldValues?.site_plan_done?.value).toBe(true);
      expect(snapChecklist?.fieldValues?.site_plan_done?.updatedBy).toBe('owner');
      expect(snapChecklist?.fieldValues?.filing_method?.value).toBe('online');
      expect(snapChecklist?.fieldValues?.site_plan_note?.updatedBy).toBe('planner-agent');
      const snapPlainDoc = snapJson.documents.find((d) => d.id === 'doc_prm_escrow');
      expect(snapPlainDoc).toBeDefined();
      expect('fieldValues' in (snapPlainDoc ?? {})).toBe(false);

      // 7. Re-publishing the same document ID keeps all saved owner (and agent) values
      const repubRes = await client.callTool({
        name: 'publish_document',
        arguments: {
          id: 'doc_renovation_checklist',
          projectId: 'prj_permit',
          folder: 'Checklists',
          title: 'Home Renovation Checklist v2',
          kind: 'checklist',
          summary: 'Updated checklist copy.',
          takeaway: 'Six documents must be confirmed before filing the kitchen renovation permit.',
          certainty: 'confirmed',
          html: checklistHtml.replace('$420', '$450'),
        },
      });
      expect(repubRes.isError).toBeFalsy();
      const snapAfterRepub = await client.callTool({
        name: 'project_snapshot',
        arguments: { projectId: 'prj_permit' },
      });
      const snapAfterJson = JSON.parse(
        (snapAfterRepub.content as Array<{ text: string }>)[0]!.text,
      ) as {
        documents: Array<{
          id: string;
          title: string;
          fieldValues?: Record<
            string,
            { value: string | boolean; updatedAt: string; updatedBy: string }
          >;
        }>;
      };
      const repubDoc = snapAfterJson.documents.find((d) => d.id === 'doc_renovation_checklist');
      expect(repubDoc?.title).toBe('Home Renovation Checklist v2');
      expect(repubDoc?.fieldValues?.site_plan_done?.value).toBe(true);
      expect(repubDoc?.fieldValues?.site_plan_done?.updatedBy).toBe('owner');
      expect(repubDoc?.fieldValues?.filing_method?.value).toBe('online');
      expect(repubDoc?.fieldValues?.target_filing_date?.value).toBe('2026-12-22');
      expect(repubDoc?.fieldValues?.site_plan_note?.value).toBe('Draft v1 from architect');
    } finally {
      await client.close();
      await handle.close();
      store.close();
    }
  });

  it('records when an agent first connects over MCP and tells open browsers', async () => {
    const home = makeTempHome('pharos-agent-connect-');
    const store = new PharosStore(home);
    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');
    const sse = await openSseCollector(`${url}/api/events`);
    const client = new Client({ name: 'first-screen-agent', version: '1.0.0' });
    try {
      const before = (await (await fetch(`${url}/api/agent-connection`)).json()) as {
        lastConnectedAt: string | null;
      };
      expect(before.lastConnectedAt).toBeNull();

      await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));

      const after = (await (await fetch(`${url}/api/agent-connection`)).json()) as {
        lastConnectedAt: string | null;
        client: string | null;
      };
      expect(after.lastConnectedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(after.client).toBe('first-screen-agent');
      await sse.waitForEvent((e) => e.data.includes('"reason":"agent_connected"'));
    } finally {
      await sse.close();
      await client.close();
      await handle.close();
      store.close();
    }
  });

  it('supports addressed report & task comments, agent-filtered list_inbox, comment resolution, and preserves report comments on republish', async () => {
    const home = makeTempHome('pharos-layer1-');
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);

    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');
    const sse = await openSseCollector(`${url}/api/events`);
    await sse.waitForEvent((e) => e.event === 'connected');

    const geminiClient = new Client({ name: 'agent-gemini', version: '1.0.0' });
    const claudeClient = new Client({ name: 'agent-claude', version: '1.0.0' });

    try {
      await geminiClient.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));
      await claudeClient.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));

      // Hard cap still locked at 7 MCP tools
      const { tools } = await geminiClient.listTools();
      expect(tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);
      expect(tools).toHaveLength(7);

      // 1. Gemini leaves an addressed review note on a REPORT + a task note + a broadcast without resending project name/summary
      const noteRes = await geminiClient.callTool({
        name: 'upsert_progress',
        arguments: {
          project: { id: 'prj_prod' },
          comments: [
            {
              documentId: 'doc_prod_blueprint',
              author: 'gemini',
              to: 'claude',
              body: 'Use native inline includes for Antigravity and git worktree in Rule 7.',
            },
            {
              itemId: 'itm_prod_2',
              author: 'gemini',
              to: 'all',
              body: 'Backend API for addressed comments is ready for UI wiring.',
            },
            {
              itemId: 'itm_prod_2',
              author: 'gemini',
              body: 'Unaddressed internal log note (should not clutter list_inbox).',
            },
          ],
        },
      });
      expect(noteRes.isError).toBeFalsy();
      const noteJson = JSON.parse((noteRes.content as Array<{ text: string }>)[0]!.text) as {
        project: { name: string; category: string };
        commentIds: string[];
      };
      // Project metadata stayed intact
      expect(noteJson.project.name).toBe('Pharos Product');
      expect(noteJson.project.category).toBe('Product');
      expect(noteJson.commentIds).toHaveLength(3);
      const [docCommentId, broadcastCommentId] = noteJson.commentIds as [string, string, string];

      // 2. Owner adds an addressed comment directly on the report via HTTP REST + SSE
      const ownerDocRes = await fetch(`${url}/api/documents/doc_prod_blueprint/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: 'gemini',
          body: 'Looks good — please add a test for republish.',
        }),
      });
      expect(ownerDocRes.status).toBe(201);
      const { comment: ownerDocComment } = (await ownerDocRes.json()) as {
        comment: { id: string; documentId: string; author: string; to?: string; body: string };
      };
      expect(ownerDocComment.author).toBe('owner');
      expect(ownerDocComment.to).toBe('gemini');
      await sse.waitForEvent(
        (e) =>
          e.event === 'workspace_updated' &&
          e.data.includes('document_comment_created') &&
          e.data.includes(ownerDocComment.id),
      );

      // 3. Re-publishing the report via publish_document preserves its entire comment thread!
      const repubRes = await claudeClient.callTool({
        name: 'publish_document',
        arguments: {
          id: 'doc_prod_blueprint',
          projectId: 'prj_prod',
          folder: 'Blueprint',
          title: 'v2 Architecture & M1–M3 Log (Updated)',
          kind: 'report',
          summary: 'Updated blueprint report.',
          takeaway: 'Architecture verified with addressed comments preserved.',
          certainty: 'confirmed',
          html: '<html><body><div class="kpi">7 tools</div><svg viewBox="0 0 10 10"></svg></body></html>',
          sourceFileIds: [],
        },
      });
      expect(repubRes.isError).toBeFalsy();

      const snapAfterRepub = store.getProjectSnapshot('prj_prod');
      const blueprintDoc = snapAfterRepub.documents.find((d) => d.id === 'doc_prod_blueprint');
      expect(blueprintDoc?.comments?.map((c) => c.id)).toEqual([docCommentId, ownerDocComment.id]);

      // 4. Claude checks list_inbox(forAgent: 'CLAUDE') -> sees docComment + broadcast, NOT owner->gemini, NOT unaddressed log
      const claudeInboxRes = await claudeClient.callTool({
        name: 'list_inbox',
        arguments: { forAgent: 'CLAUDE' },
      });
      const claudeInbox = JSON.parse(
        (claudeInboxRes.content as Array<{ text: string }>)[0]!.text,
      ) as {
        openNoteCount: number;
        notes: Array<{
          id: string;
          targetKind: string;
          targetId: string;
          author: string;
          to?: string;
        }>;
      };
      expect(claudeInbox.openNoteCount).toBe(2);
      expect(new Set(claudeInbox.notes.map((n) => n.id))).toEqual(
        new Set([docCommentId, broadcastCommentId]),
      );
      expect(claudeInbox.notes.find((n) => n.id === docCommentId)?.targetKind).toBe('document');

      // 5. Gemini checks GET /api/inbox?forAgent=gemini -> sees owner->gemini, does NOT see its own 'all' broadcast
      const geminiHttpInbox = (await (await fetch(`${url}/api/inbox?forAgent=gemini`)).json()) as {
        openNoteCount: number;
        notes: Array<{ id: string }>;
      };
      expect(geminiHttpInbox.openNoteCount).toBe(1);
      expect(geminiHttpInbox.notes[0]?.id).toBe(ownerDocComment.id);

      // 6. Claude resolves the report review note via MCP upsert_progress(resolveComments)
      const resolveMcpRes = await claudeClient.callTool({
        name: 'upsert_progress',
        arguments: {
          project: { id: 'prj_prod' },
          resolveComments: [{ commentId: docCommentId, resolvedBy: 'claude' }],
        },
      });
      expect(resolveMcpRes.isError).toBeFalsy();

      // Owner resolves the task broadcast via HTTP POST /api/comments/:id/resolve + SSE
      const resolveHttpRes = await fetch(`${url}/api/comments/${broadcastCommentId}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(resolveHttpRes.status).toBe(200);
      await sse.waitForEvent(
        (e) =>
          e.event === 'workspace_updated' &&
          e.data.includes('comment_resolved') &&
          e.data.includes(broadcastCommentId),
      );

      // Claude's unresolved inbox is now empty, while includeResolved=true still returns both
      const claudeEmptyRes = await claudeClient.callTool({
        name: 'list_inbox',
        arguments: { forAgent: 'claude' },
      });
      const claudeEmpty = JSON.parse(
        (claudeEmptyRes.content as Array<{ text: string }>)[0]!.text,
      ) as { openNoteCount: number; notes: unknown[] };
      expect(claudeEmpty.openNoteCount).toBe(0);
      expect(claudeEmpty.notes).toHaveLength(0);

      const claudeAllRes = await claudeClient.callTool({
        name: 'list_inbox',
        arguments: { forAgent: 'claude', includeResolved: true },
      });
      const claudeAll = JSON.parse((claudeAllRes.content as Array<{ text: string }>)[0]!.text) as {
        openNoteCount: number;
        notes: Array<{ id: string; resolvedBy?: string }>;
      };
      expect(claudeAll.openNoteCount).toBe(0);
      expect(claudeAll.notes).toHaveLength(2);
      expect(claudeAll.notes.find((n) => n.id === docCommentId)?.resolvedBy).toBe('claude');

      // 7. Cross-project & unknown target guards
      const wrongProjRes = await geminiClient.callTool({
        name: 'upsert_progress',
        arguments: {
          project: { id: 'prj_permit' },
          comments: [
            { documentId: 'doc_prod_blueprint', author: 'gemini', body: 'Wrong project!' },
          ],
        },
      });
      expect(wrongProjRes.isError).toBe(true);

      const wrongProjResolveRes = await geminiClient.callTool({
        name: 'upsert_progress',
        arguments: {
          project: { id: 'prj_permit' },
          resolveComments: [{ commentId: ownerDocComment.id, resolvedBy: 'gemini' }],
        },
      });
      expect(wrongProjResolveRes.isError).toBe(true);
      expect(store.listInbox({ forAgent: 'gemini' }).openNoteCount).toBe(1);

      const missingDocHttp = await fetch(`${url}/api/documents/doc_missing/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'Missing doc' }),
      });
      expect(missingDocHttp.status).toBe(404);

      const missingResolveHttp = await fetch(`${url}/api/comments/cmt_missing/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(missingResolveHttp.status).toBe(404);
    } finally {
      await geminiClient.close();
      await claudeClient.close();
      await sse.close();
      await handle.close();
      store.close();
    }
  });

  it('auto-migrates pre-Layer-1 item_comments and documents tables cleanly', () => {
    const home = makeTempHome('pharos-migrate-layer1-');
    const dbPath = join(home, 'pharos.db');
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL, summary TEXT NOT NULL, goal TEXT NOT NULL,
        status TEXT NOT NULL, accent TEXT NOT NULL DEFAULT 'blue',
        current_stage_id TEXT, is_sample INTEGER NOT NULL DEFAULT 0,
        last_viewed_at TEXT, updated_at TEXT NOT NULL
      );
      CREATE TABLE stages (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
        sort_order INTEGER NOT NULL, status TEXT NOT NULL, summary TEXT NOT NULL, target_date TEXT
      );
      CREATE TABLE items (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, stage_id TEXT,
        title TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
        due_date TEXT, summary TEXT NOT NULL, done_when TEXT,
        outcomes_json TEXT NOT NULL DEFAULT '[]', depends_on_json TEXT NOT NULL DEFAULT '[]',
        related_docs_json TEXT NOT NULL DEFAULT '[]', evidence_json TEXT NOT NULL DEFAULT '[]',
        claimed_by TEXT, claimed_at TEXT, updated_at TEXT NOT NULL
      );
      CREATE TABLE item_comments (
        id TEXT PRIMARY KEY, item_id TEXT NOT NULL, author TEXT NOT NULL,
        body TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE documents (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, folder TEXT NOT NULL,
        title TEXT NOT NULL, kind TEXT NOT NULL, summary TEXT NOT NULL,
        takeaway TEXT NOT NULL, certainty TEXT NOT NULL DEFAULT 'sourced',
        html TEXT NOT NULL, sources_json TEXT NOT NULL DEFAULT '[]',
        warnings_json TEXT NOT NULL DEFAULT '[]', pinned INTEGER NOT NULL DEFAULT 0,
        last_viewed_at TEXT, updated_at TEXT NOT NULL
      );
      CREATE TABLE requests (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, document_id TEXT,
        target_folder TEXT NOT NULL, prompt TEXT NOT NULL, kind TEXT NOT NULL,
        status TEXT NOT NULL, reference_files_json TEXT NOT NULL DEFAULT '[]',
        result_document_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE decisions (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, document_id TEXT, stage_id TEXT,
        title TEXT NOT NULL, context TEXT NOT NULL, options_json TEXT NOT NULL,
        recommendation TEXT, status TEXT NOT NULL, chosen_option TEXT, decided_by TEXT,
        owner_note TEXT, sources_json TEXT NOT NULL DEFAULT '[]', due_date TEXT, updated_at TEXT NOT NULL
      );
      CREATE TABLE files (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL,
        folder TEXT NOT NULL, file_type TEXT NOT NULL, mime_type TEXT,
        size_bytes INTEGER, size_label TEXT NOT NULL, storage_key TEXT,
        certainty TEXT NOT NULL DEFAULT 'confirmed', summary TEXT NOT NULL,
        preview_sections_json TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL
      );
      INSERT INTO projects VALUES ('p1', 'Proj', 'proj', 'Product', 'S', 'G', 'on_track', 'blue', NULL, 0, NULL, '2026-12-08');
      INSERT INTO items VALUES ('i1', 'p1', NULL, 'Existing Task', 'action', 'open', NULL, 'S', NULL, '[]', '[]', '[]', '[]', NULL, NULL, '2026-12-08');
      INSERT INTO item_comments VALUES ('cmt_old', 'i1', 'claude', 'Pre-migration comment', '2026-12-08T10:00:00.000Z');
      INSERT INTO documents VALUES ('d1', 'p1', 'Reviews', 'Existing Report', 'report', 'S', 'T', 'draft', '<svg></svg>', '[]', '[]', 0, NULL, '2026-12-08');
    `);
    legacy.close();

    const store = new PharosStore(home);
    try {
      const snap = store.getProjectSnapshot('p1');
      expect(snap.items[0]?.comments).toEqual([
        {
          id: 'cmt_old',
          itemId: 'i1',
          author: 'claude',
          body: 'Pre-migration comment',
          createdAt: '2026-12-08T10:00:00.000Z',
        },
      ]);
      expect(snap.documents[0]?.comments).toEqual([]);

      const added = store.addDocumentComment(
        'd1',
        { to: 'claude', body: 'New report note' },
        'gemini',
      );
      expect(added.comment.to).toBe('claude');
      expect(store.listInbox({ forAgent: 'claude' }).openNoteCount).toBe(1);
    } finally {
      store.close();
    }
  });
});

describe('Task fields: who, priority and when', () => {
  function seededStore() {
    const home = makeTempHome();
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);
    return store;
  }
  const task = (store: PharosStore, id: string) =>
    store.getWorkspace().items.find((i) => i.id === id)!;
  const base = {
    title: 'Vendor list',
    kind: 'action' as const,
    summary: 'List vendors.',
    doneWhen: 'All active vendors are listed with renewal dates.',
  };

  it('saves the new fields on create, fills createdAt and normal priority, and returns them in project_snapshot', () => {
    const store = seededStore();
    try {
      store.upsertProgress({
        project: { id: 'prj_ops', name: 'Company Operations', summary: 'Ops.' },
        items: [
          {
            ...base,
            id: 'itm_new_1',
            status: 'open',
            assignee: 'Claude',
            reviewers: ['Alex', 'Gemini', 'Alex'],
            createdBy: 'owner',
          },
        ],
      });
      const t = task(store, 'itm_new_1');
      expect(t.assignee).toBe('Claude');
      expect(t.reviewers).toEqual(['Alex', 'Gemini']);
      expect(t.priority).toBe('normal');
      expect(t.createdBy).toBe('owner');
      expect(t.createdAt).toBeTruthy();
      expect(t.startedAt).toBeUndefined();
      expect(t.doneAt).toBeUndefined();
      const snapItem = store.getProjectSnapshot('prj_ops').items.find((i) => i.id === 'itm_new_1');
      expect(snapItem?.assignee).toBe('Claude');
      expect(snapItem?.createdBy).toBe('owner');
      expect(snapItem?.reviewers).toEqual(['Alex', 'Gemini']);
    } finally {
      store.close();
    }
  });

  it('a partial update keeps the fields it does not send; null clears assignee', () => {
    const store = seededStore();
    try {
      const project = { id: 'prj_ops', name: 'Company Operations', summary: 'Ops.' };
      store.upsertProgress({
        project,
        items: [
          {
            ...base,
            id: 'itm_new_2',
            status: 'open',
            assignee: 'Codex',
            reviewer: 'Claude',
            priority: 'high',
            createdBy: 'Codex',
          },
        ],
      });
      const created = task(store, 'itm_new_2');
      // Only the required fields and a new summary: nothing else changes
      store.upsertProgress({
        project,
        items: [{ ...base, id: 'itm_new_2', status: 'open', summary: 'List all vendors.' }],
      });
      const after = task(store, 'itm_new_2');
      expect(after.summary).toBe('List all vendors.');
      expect(after.assignee).toBe('Codex');
      // the older one-name reviewer is saved as a one-name list
      expect(after.reviewers).toEqual(['Claude']);
      expect(after.priority).toBe('high');
      expect(after.createdBy).toBe('Codex');
      expect(after.createdAt).toBe(created.createdAt);
      // createdBy is set on create only
      store.upsertProgress({
        project,
        items: [{ ...base, id: 'itm_new_2', status: 'open', createdBy: 'someone else' }],
      });
      expect(task(store, 'itm_new_2').createdBy).toBe('Codex');
      // null clears the assignee; priority changes only when sent
      store.upsertProgress({
        project,
        items: [{ ...base, id: 'itm_new_2', status: 'open', assignee: null, priority: 'low' }],
      });
      const cleared = task(store, 'itm_new_2');
      expect(cleared.assignee).toBeUndefined();
      expect(cleared.reviewers).toEqual(['Claude']);
      expect(cleared.priority).toBe('low');
      // a list replaces the reviewers; clearing all reviewers on an action task is rejected
      store.upsertProgress({
        project,
        items: [{ ...base, id: 'itm_new_2', status: 'open', reviewers: ['Claude', 'owner'] }],
      });
      expect(task(store, 'itm_new_2').reviewers).toEqual(['Claude', 'owner']);
      expect(() =>
        store.upsertProgress({
          project,
          items: [{ ...base, id: 'itm_new_2', status: 'open', reviewers: [] }],
        }),
      ).toThrow(/at least one independent agent\/peer reviewer/);
      expect(task(store, 'itm_new_2').reviewers).toEqual(['Claude', 'owner']);
    } finally {
      store.close();
    }
  });

  it('moves a reviewer saved before the list into the list when the database opens', () => {
    const home = makeTempHome('pharos-reviewer-');
    const first = new PharosStore(home);
    const seed = createDemoSeed();
    first.seedIfEmpty(seed.workspace, seed.starterFiles);
    const itemId = first.getWorkspace().items.find((i) => i.status !== 'done')!.id;
    first.close();
    // Make the file look like it did before the list: one reviewer column, no list column
    const raw = new DatabaseSync(join(home, 'pharos.db'));
    raw.exec(`UPDATE items SET reviewer = NULL, reviewers_json = NULL`);
    raw.prepare(`UPDATE items SET reviewer = 'Gemini' WHERE id = ?`).run(itemId);
    raw.exec(`ALTER TABLE items DROP COLUMN reviewers_json`);
    raw.close();
    const store = new PharosStore(home);
    try {
      const items = store.getWorkspace().items;
      expect(items.find((i) => i.id === itemId)?.reviewers).toEqual(['Gemini']);
      expect(items.filter((i) => i.reviewers).length).toBe(1);
      // the list can grow after the move
      const moved = items.find((i) => i.id === itemId)!;
      store.upsertProgress({
        project: { id: moved.projectId },
        items: [
          {
            id: moved.id,
            title: moved.title,
            kind: moved.kind,
            status: moved.status,
            summary: moved.summary,
            reviewers: ['Gemini', 'Claude'],
          },
        ],
      });
      expect(store.getWorkspace().items.find((i) => i.id === itemId)?.reviewers).toEqual([
        'Gemini',
        'Claude',
      ]);
    } finally {
      store.close();
    }
  });

  it('sets startedAt the first time a task is in progress and keeps it; sets doneAt when done and clears it when reopened', async () => {
    const store = seededStore();
    const wait = () => new Promise((r) => setTimeout(r, 5));
    try {
      const project = { id: 'prj_ops', name: 'Company Operations', summary: 'Ops.' };
      const send = (extra: Record<string, unknown>) =>
        store.upsertProgress({
          project,
          items: [{ ...base, id: 'itm_new_3', status: 'open', reviewers: ['Gemini'], ...extra }],
        });
      send({});
      expect(task(store, 'itm_new_3').startedAt).toBeUndefined();

      send({ status: 'in_progress' });
      const started = task(store, 'itm_new_3').startedAt;
      expect(started).toBeTruthy();
      await wait();
      // Still in progress, then claimed: the first start time stays
      send({ status: 'in_progress' });
      send({ status: 'open', claim: { agent: 'Claude' } });
      expect(task(store, 'itm_new_3').startedAt).toBe(started);

      send({ status: 'in_progress', confirmReview: { reviewer: 'Gemini' } });
      send({ status: 'done', release: { agent: 'Claude' } });
      const done = task(store, 'itm_new_3').doneAt;
      expect(done).toBeTruthy();
      await wait();
      // Updated again as done: the done time stays
      send({ status: 'done', summary: 'All vendors listed.' });
      expect(task(store, 'itm_new_3').doneAt).toBe(done);

      // Reopened: the done time is cleared, the start time stays
      send({ status: 'open' });
      const reopened = task(store, 'itm_new_3');
      expect(reopened.doneAt).toBeUndefined();
      expect(reopened.startedAt).toBe(started);

      // A claim cannot reopen a done task. Reopen it explicitly before claiming.
      send({ status: 'done', confirmReview: { reviewer: 'Gemini' } });
      const completedAt = task(store, 'itm_new_3').doneAt;
      expect(completedAt).toBeTruthy();
      expect(() => send({ status: 'open', claim: { agent: 'Codex' } })).toThrow(
        expect.objectContaining({ statusCode: 409, code: 'CLAIM_CONFLICT' }),
      );
      expect(task(store, 'itm_new_3').doneAt).toBe(completedAt);
      send({ status: 'open' });
      send({ status: 'open', claim: { agent: 'Codex' } });
      expect(task(store, 'itm_new_3').doneAt).toBeUndefined();
      expect(task(store, 'itm_new_3').status).toBe('in_progress');
    } finally {
      store.close();
    }
  });
});

describe('A database from before task fields, report comments, fill-in values and icons', () => {
  // Table shapes as saved by the server at commit ad309e6 (before these columns existed)
  const OLD_TABLES = `
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      summary TEXT NOT NULL,
      goal TEXT NOT NULL,
      status TEXT NOT NULL,
      accent TEXT NOT NULL DEFAULT 'blue',
      current_stage_id TEXT,
      is_sample INTEGER NOT NULL DEFAULT 0,
      last_viewed_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE stages (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      sort_order INTEGER NOT NULL,
      status TEXT NOT NULL,
      summary TEXT NOT NULL,
      target_date TEXT
    );
    CREATE INDEX idx_stages_project ON stages(project_id, sort_order);
    CREATE TABLE items (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      stage_id TEXT REFERENCES stages(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      due_date TEXT,
      summary TEXT NOT NULL,
      done_when TEXT,
      outcomes_json TEXT NOT NULL DEFAULT '[]',
      depends_on_json TEXT NOT NULL DEFAULT '[]',
      related_docs_json TEXT NOT NULL DEFAULT '[]',
      evidence_json TEXT NOT NULL DEFAULT '[]',
      claimed_by TEXT,
      claimed_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX idx_items_project ON items(project_id);
    CREATE TABLE item_comments (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      author TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX idx_item_comments_item ON item_comments(item_id, created_at);
    CREATE TABLE documents (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      folder TEXT NOT NULL,
      title TEXT NOT NULL,
      kind TEXT NOT NULL,
      summary TEXT NOT NULL,
      takeaway TEXT NOT NULL,
      certainty TEXT NOT NULL DEFAULT 'sourced',
      html TEXT NOT NULL,
      sources_json TEXT NOT NULL DEFAULT '[]',
      warnings_json TEXT NOT NULL DEFAULT '[]',
      pinned INTEGER NOT NULL DEFAULT 0,
      last_viewed_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX idx_documents_project ON documents(project_id, folder);
    CREATE TABLE requests (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
      target_folder TEXT NOT NULL,
      prompt TEXT NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      reference_files_json TEXT NOT NULL DEFAULT '[]',
      result_document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX idx_requests_project ON requests(project_id, status);
    CREATE TABLE decisions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
      stage_id TEXT REFERENCES stages(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      context TEXT NOT NULL,
      options_json TEXT NOT NULL,
      recommendation TEXT,
      status TEXT NOT NULL,
      chosen_option TEXT,
      decided_by TEXT,
      owner_note TEXT,
      sources_json TEXT NOT NULL DEFAULT '[]',
      due_date TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX idx_decisions_project ON decisions(project_id, status);
    CREATE TABLE files (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      folder TEXT NOT NULL,
      file_type TEXT NOT NULL,
      mime_type TEXT,
      size_bytes INTEGER,
      size_label TEXT NOT NULL,
      storage_key TEXT,
      certainty TEXT NOT NULL DEFAULT 'confirmed',
      summary TEXT NOT NULL,
      preview_sections_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );
    CREATE INDEX idx_files_project ON files(project_id, folder);
  `;

  it('loads the old rows with the new fields empty, and updates, comments and fill-in saves work', () => {
    const home = makeTempHome('pharos-old-db-');
    const legacy = new DatabaseSync(join(home, 'pharos.db'));
    legacy.exec(OLD_TABLES);
    legacy.exec(`
      INSERT INTO projects VALUES ('prj_old', 'Old Project', 'old-project', 'Product', 'Saved before the upgrade', 'Keep working', 'on_track', 'teal', 'stg_old', 0, NULL, '2026-12-01');
      INSERT INTO stages VALUES ('stg_old', 'prj_old', 'First phase', 0, 'active', 'The only phase', NULL);
      INSERT INTO items VALUES ('itm_old', 'prj_old', 'stg_old', 'Old Task', 'action', 'open', '2026-12-20', 'Saved before the upgrade', NULL, '[]', '[]', '[]', '[]', NULL, NULL, '2026-12-01');
      INSERT INTO item_comments VALUES ('cmt_old', 'itm_old', 'claude', 'Old note', '2026-12-01T10:00:00.000Z');
      INSERT INTO documents VALUES ('doc_old', 'prj_old', 'Reviews', 'Old Report', 'checklist', 'S', 'T', 'draft', '<html><body><input type="checkbox" data-pharos-field="ok"></body></html>', '[]', '[]', 0, NULL, '2026-12-01');
    `);
    legacy.close();

    const store = new PharosStore(home);
    try {
      // Everything loads; the new fields are empty
      const snap = store.getProjectSnapshot('prj_old');
      expect(snap.project.name).toBe('Old Project');
      expect(snap.project.icon).toBeUndefined();
      expect(snap.stages.map((s) => s.id)).toEqual(['stg_old']);
      const task = snap.items.find((i) => i.id === 'itm_old')!;
      expect(task.title).toBe('Old Task');
      expect(task.dueDate).toBe('2026-12-20');
      for (const key of [
        'assignee',
        'reviewers',
        'priority',
        'createdBy',
        'createdAt',
        'startedAt',
        'doneAt',
      ] as const) {
        expect(task[key]).toBeUndefined();
      }
      expect(task.comments?.map((c) => c.body)).toEqual(['Old note']);
      const doc = snap.documents.find((d) => d.id === 'doc_old')!;
      expect(doc.comments).toEqual([]);
      expect(doc.fieldValues).toBeUndefined();

      // A task update with the new fields works and keeps the old values it was not sent
      store.upsertProgress({
        project: { id: 'prj_old' },
        items: [
          {
            id: 'itm_old',
            title: 'Old Task',
            kind: 'action',
            status: 'in_progress',
            summary: 'Started after the upgrade',
            assignee: 'Claude',
            priority: 'high',
          },
        ],
      });
      const updated = store.getProjectSnapshot('prj_old').items.find((i) => i.id === 'itm_old')!;
      expect(updated.assignee).toBe('Claude');
      expect(updated.priority).toBe('high');
      expect(updated.startedAt).toBeTruthy();
      expect(updated.createdAt).toBeUndefined();
      expect(updated.dueDate).toBe('2026-12-20');
      expect(updated.comments?.map((c) => c.body)).toEqual(['Old note']);

      // Comments to an agent on the task and the report, then resolved
      const taskNote = store.addItemComment('itm_old', { body: 'Task note', to: 'claude' });
      const reportNote = store.addDocumentComment('doc_old', { body: 'Report note', to: 'claude' });
      expect(store.listInbox({ forAgent: 'claude' }).openNoteCount).toBe(2);
      store.resolveComment(taskNote.comment.id, { resolvedBy: 'claude' });
      expect(store.listInbox({ forAgent: 'claude' }).openNoteCount).toBe(1);
      expect(store.getProjectSnapshot('prj_old').documents[0]?.comments?.[0]?.id).toBe(
        reportNote.comment.id,
      );

      // Fill-in values save on the old report
      store.updateDocumentFields('doc_old', { values: { ok: true } });
      expect(
        store.getProjectSnapshot('prj_old').documents.find((d) => d.id === 'doc_old')?.fieldValues
          ?.ok?.value,
      ).toBe(true);
    } finally {
      store.close();
    }
  });
});

describe('Report pin route', () => {
  it('POST /api/documents/:id/pin pins, then unpins, keeps the list order and leaves the report HTML out', async () => {
    const home = makeTempHome('pharos-pin-');
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);
    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');
    try {
      const before = store.getWorkspace().documents;
      const doc = before.find((d) => !d.pinned) ?? before[0]!;
      const startPinned = doc.pinned;
      const order = before.map((d) => d.id);

      const first = await fetch(`${url}/api/documents/${encodeURIComponent(doc.id)}/pin`, {
        method: 'POST',
      });
      expect(first.status).toBe(200);
      const firstBody = (await first.json()) as { document: Record<string, unknown> };
      expect(firstBody.document['id']).toBe(doc.id);
      expect(firstBody.document['pinned']).toBe(!startPinned);
      expect('html' in firstBody.document).toBe(false);
      expect(store.getWorkspace().documents.find((d) => d.id === doc.id)!.pinned).toBe(
        !startPinned,
      );
      // Pinning does not reorder the reports
      expect(store.getWorkspace().documents.map((d) => d.id)).toEqual(order);

      const second = await fetch(`${url}/api/documents/${encodeURIComponent(doc.id)}/pin`, {
        method: 'POST',
      });
      expect(second.status).toBe(200);
      const secondBody = (await second.json()) as { document: Record<string, unknown> };
      expect(secondBody.document['pinned']).toBe(startPinned);

      const missing = await fetch(`${url}/api/documents/doc_missing/pin`, { method: 'POST' });
      expect(missing.status).toBe(404);
    } finally {
      await handle.close();
      store.close();
    }
  });
});

describe('Decision comments', () => {
  it('keeps comments on a decision, shows addressed ones in the inbox, and resolves them', () => {
    const home = makeTempHome('pharos-dec-cmt-');
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);
    try {
      const dec = store.getWorkspace().decisions[0]!;
      expect(dec.comments).toEqual([]);
      const owner = store.addDecisionComment(dec.id, { body: 'Why not both?', to: 'claude' });
      expect(owner.comment.author).toBe('owner');
      expect(owner.comment.decisionId).toBe(dec.id);
      // An agent answers through upsert_progress, on the same decision
      store.upsertProgress({
        project: { id: dec.projectId },
        comments: [{ decisionId: dec.id, author: 'claude', to: 'owner', body: 'Both cost more.' }],
      });
      const snap = store.getProjectSnapshot(dec.projectId);
      const saved = snap.decisions.find((d) => d.id === dec.id)!;
      expect(saved.comments?.map((c) => [c.author, c.body])).toEqual([
        ['owner', 'Why not both?'],
        ['claude', 'Both cost more.'],
      ]);
      const inbox = store.listInbox({ forAgent: 'claude' });
      const note = inbox.notes.find((n) => n.id === owner.comment.id)!;
      expect(note.targetKind).toBe('decision');
      expect(note.targetId).toBe(dec.id);
      const resolved = store.resolveComment(owner.comment.id, { resolvedBy: 'claude' });
      expect(resolved.targetKind).toBe('decision');
      expect(
        store.listInbox({ forAgent: 'claude' }).notes.some((n) => n.id === owner.comment.id),
      ).toBe(false);
      expect(() =>
        store.upsertProgress({
          project: { id: dec.projectId },
          comments: [{ decisionId: 'dec_missing', author: 'claude', body: 'x' }],
        }),
      ).toThrow(/Decision not found/);
    } finally {
      store.close();
    }
  });
});

describe("The comment box's default recipient reaches every agent", () => {
  it("an owner comment sent with to 'all' is in every agent's inbox; a blank one reaches none", async () => {
    const home = makeTempHome('pharos-cmt-all-');
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);
    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');
    try {
      const ws = store.getWorkspace();
      const post = async (path: string, body: { body: string; to?: string }) => {
        const res = await fetch(`${url}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        expect(res.status).toBe(201);
        return ((await res.json()) as { comment: { id: string; author: string } }).comment;
      };
      // What the comment box sends when the owner leaves "for" alone, on each kind of thread
      const onTask = await post(`/api/items/${ws.items[0]!.id}/comments`, { body: 'Check exhibit 22', to: 'all' });
      const onReport = await post(`/api/documents/${ws.documents[0]!.id}/comments`, { body: 'Is it current?', to: 'all' });
      const onDecision = await post(`/api/decisions/${ws.decisions[0]!.id}/comments`, { body: 'Is it firm?', to: 'all' });
      // What the box used to send for "For anyone"
      const blank = await post(`/api/items/${ws.items[0]!.id}/comments`, { body: 'Old blank note' });
      // Picking one agent
      const forGemini = await post(`/api/items/${ws.items[0]!.id}/comments`, { body: 'Gemini only', to: 'gemini' });
      expect(onTask.author).toBe('owner');

      const ids = (agent: string) => new Set(store.listInbox({ forAgent: agent }).notes.map((n) => n.id));
      for (const agent of ['claude', 'gemini', 'codex']) {
        const inbox = ids(agent);
        expect(inbox.has(onTask.id)).toBe(true);
        expect(inbox.has(onReport.id)).toBe(true);
        expect(inbox.has(onDecision.id)).toBe(true);
        expect(inbox.has(blank.id)).toBe(false);
        expect(inbox.has(forGemini.id)).toBe(agent === 'gemini');
      }
      expect(store.listInbox({ forAgent: 'claude' }).notes.find((n) => n.id === onTask.id)).toMatchObject({
        targetKind: 'item',
        to: 'all',
        body: 'Check exhibit 22',
      });
    } finally {
      await handle.close();
      store.close();
    }
  });
});

describe('Answering a decision ticks the owner notes that point to it', () => {
  function setup() {
    const home = makeTempHome('pharos-auto-tick-');
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);
    const ws = store.getWorkspace();
    const doc = ws.documents.find((d) =>
      ws.documents.some((o) => o.projectId === d.projectId && o.id !== d.id),
    )!;
    const projectId = doc.projectId;
    const item = ws.items.find((i) => i.projectId === projectId)!;
    const otherDoc = ws.documents.find((d) => d.projectId === projectId && d.id !== doc.id)!;
    const options = [
      { id: 'a', label: 'Option A', summary: 'First', recommended: true },
      { id: 'b', label: 'Option B', summary: 'Second' },
    ];
    const ask = (title: string, documentId?: string) =>
      store.askDecision({
        projectId,
        title,
        context: 'Which way',
        options,
        ...(documentId ? { documentId } : {}),
      });
    const add = (c: {
      itemId?: string;
      documentId?: string;
      decisionId?: string;
      author: string;
      to: string;
      body: string;
    }) => store.upsertProgress({ project: { id: projectId }, comments: [c] }).commentIds[0]!;
    const ownerCount = () => store.listInbox({ forAgent: 'owner' }).notes.length;
    const findComment = (id: string) => {
      const all = store.getWorkspace();
      return [
        ...all.items.flatMap((i) => i.comments ?? []),
        ...all.documents.flatMap((d) => d.comments ?? []),
        ...all.decisions.flatMap((d) => d.comments ?? []),
      ].find((c) => c.id === id)!;
    };
    return { store, doc, otherDoc, item, projectId, options, ask, add, ownerCount, findComment };
  }

  it('a short title does not count as a pointer, so it cannot tick an unrelated note by chance', () => {
    const { store, item, ask, add, findComment } = setup();
    try {
      const dec = ask('Merge');
      const note = add({
        itemId: item.id,
        author: 'gemini',
        to: 'owner',
        body: 'Merge the branch after lunch.',
      });
      store.answerDecision(dec.id, { chosenOptionId: 'a' });
      expect(findComment(note).resolvedAt).toBeUndefined();
    } finally {
      store.close();
    }
  });

  it('resolves (a) its thread, (b) notes naming its id or title, (c) notes on its report; leaves the rest; the count drops', () => {
    const { store, doc, otherDoc, item, ask, add, ownerCount, findComment } = setup();
    try {
      const dec = ask('Merge open-source hygiene into main', doc.id);
      const otherDec = ask('Pick a courier');
      const inThread = add({
        decisionId: dec.id,
        author: 'claude',
        to: 'owner',
        body: 'Option B?',
      });
      const byId = add({
        itemId: item.id,
        author: 'gemini',
        to: 'owner',
        body: `Ready to merge: see ${dec.id}`,
      });
      const byQuotedTitle = add({
        itemId: item.id,
        author: 'gemini',
        to: 'owner',
        body: "Ready to merge: see Decision Card 'Merge open-source hygiene into main'",
      });
      const byTitleOnReport = add({
        documentId: otherDoc.id,
        author: 'codex',
        to: 'owner',
        body: 'Waiting on Merge open-source hygiene into main before the next step.',
      });
      const onTiedReport = add({
        documentId: doc.id,
        author: 'claude',
        to: 'owner',
        body: 'Charts redone.',
      });
      const unrelated = add({
        itemId: item.id,
        author: 'claude',
        to: 'owner',
        body: 'Please add the key.',
      });
      const agentToAgent = add({
        itemId: item.id,
        author: 'claude',
        to: 'codex',
        body: `After ${dec.id}, rebase.`,
      });
      const otherThread = add({
        decisionId: otherDec.id,
        author: 'claude',
        to: 'owner',
        body: 'Courier costs.',
      });

      // A task in another project waiting on this decision (a merge question asked elsewhere)
      const elsewhere = store.getWorkspace().items.find((i) => i.projectId !== item.projectId)!;
      const inOtherProject = store.upsertProgress({
        project: { id: elsewhere.projectId },
        comments: [
          {
            itemId: elsewhere.id,
            author: 'gemini',
            to: 'owner',
            body: 'Ready to merge: see "Merge open-source hygiene into main"',
          },
        ],
      }).commentIds[0]!;

      const before = ownerCount();
      store.answerDecision(dec.id, { chosenOptionId: 'a' });
      expect(ownerCount()).toBe(before - 6);

      for (const id of [
        inThread,
        byId,
        byQuotedTitle,
        byTitleOnReport,
        onTiedReport,
        inOtherProject,
      ]) {
        expect(findComment(id).resolvedBy, id).toBe('pharos');
        expect(findComment(id).resolvedAt, id).toBeTruthy();
      }
      for (const id of [unrelated, otherThread, agentToAgent]) {
        expect(findComment(id).resolvedAt, id).toBeUndefined();
      }

      // Re-opening the decision does not reopen the notes
      store.reopenDecision(dec.id);
      expect(findComment(inThread).resolvedBy).toBe('pharos');
      expect(ownerCount()).toBe(before - 6);
    } finally {
      store.close();
    }
  });

  it('decline, defer and an agent recording the answer through ask_decision tick notes the same way', () => {
    const { store, item, projectId, options, ask, add, ownerCount, findComment } = setup();
    try {
      const declined = ask('Drop the old importer');
      const deferred = ask('Move the nightly run');
      const byAgent = ask('Rename the export folder');
      const ids = [declined, deferred, byAgent].map((d) =>
        add({ itemId: item.id, author: 'gemini', to: 'owner', body: `See '${d.title}'` }),
      );
      const before = ownerCount();
      store.declineDecision(declined.id, {});
      store.deferDecision(deferred.id, {});
      store.askDecision({
        id: byAgent.id,
        projectId,
        title: byAgent.title,
        context: 'Which way',
        options,
        status: 'decided',
        chosenOptionId: 'a',
      });
      expect(ownerCount()).toBe(before - 3);
      for (const id of ids) expect(findComment(id).resolvedBy).toBe('pharos');
    } finally {
      store.close();
    }
  });
});

describe('Ask an agent: an owner comment addressed to one agent', () => {
  it('a comment posted through the task, report and decision comment routes with "to" set to an agent appears in list_inbox for that agent only; "all" reaches every agent', async () => {
    const home = makeTempHome('pharos-ask-');
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);
    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');
    const codex = new Client({ name: 'agent-codex', version: '1.0.0' });
    const inboxFor = async (agent: string) => {
      const res = await codex.callTool({ name: 'list_inbox', arguments: { forAgent: agent } });
      return JSON.parse((res.content as Array<{ text: string }>)[0]!.text) as {
        notes: Array<{
          id: string;
          targetKind: string;
          targetId: string;
          to?: string;
          body: string;
        }>;
      };
    };
    try {
      await codex.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));
      const { tools } = await codex.listTools();
      expect(tools).toHaveLength(7);

      const ws = store.getWorkspace();
      const task = ws.items[0]!;
      const report = ws.documents[0]!;
      const decision = ws.decisions[0]!;
      const post = async (path: string, body: { body: string; to: string }) => {
        const res = await fetch(`${url}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        expect(res.status).toBe(201);
        return ((await res.json()) as { comment: { id: string } }).comment.id;
      };
      // The same bodies a comment for an agent sends
      const onTask = await post(`/api/items/${task.id}/comments`, {
        body: 'Who signs?',
        to: 'codex',
      });
      const onSection = await post(`/api/documents/${report.id}/comments`, {
        body: 'About “Readiness Ratio”: Why is it below one?',
        to: 'gemini',
      });
      const onDecision = await post(`/api/decisions/${decision.id}/comments`, {
        body: 'Is the deadline firm?',
        to: 'claude',
      });
      const onFile = await post(`/api/documents/${report.id}/comments`, {
        body: 'About the file “Ledger.pdf”:\nIs this final?',
        to: 'all',
      });

      const codexInbox = await inboxFor('codex');
      const ids = (inbox: { notes: Array<{ id: string }> }) =>
        new Set(
          inbox.notes
            .map((n) => n.id)
            .filter((id) => [onTask, onSection, onDecision, onFile].includes(id)),
        );
      expect(ids(codexInbox)).toEqual(new Set([onTask, onFile]));
      expect(codexInbox.notes.find((n) => n.id === onTask)).toMatchObject({
        targetKind: 'item',
        targetId: task.id,
        to: 'codex',
        body: 'Who signs?',
      });
      expect(ids(await inboxFor('gemini'))).toEqual(new Set([onSection, onFile]));
      const claudeInbox = await inboxFor('claude');
      expect(ids(claudeInbox)).toEqual(new Set([onDecision, onFile]));
      expect(claudeInbox.notes.find((n) => n.id === onDecision)).toMatchObject({
        targetKind: 'decision',
        targetId: decision.id,
      });
      expect(claudeInbox.notes.find((n) => n.id === onFile)).toMatchObject({
        targetKind: 'document',
        targetId: report.id,
        to: 'all',
      });
      // No report request was made by asking
      expect(store.getWorkspace().requests.length).toBe(ws.requests.length);
    } finally {
      await codex.close();
      await handle.close();
      store.close();
    }
  });
});

describe('Source Map & Topics (itm_arch_sourcemap_api) and 1-level Subprojects (itm_arch_subproj_api)', () => {
  it('maps local, cloud, remote, web, and frozen proof files with Topics, blocks unmapped local HTTP reads, and supports PATCH /api/files/:id', async () => {
    const home = makeTempHome('pharos-sourcemap-');
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);

    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');
    const sse = await openSseCollector(`${url}/api/events`);
    await sse.waitForEvent((e) => e.event === 'connected');

    const client = new Client({ name: 'sourcemap-agent', version: '1.0.0' });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));

      // 1. Register pointer-only local, cloud, remote, and web files + a cloud file with a frozen local proof copy
      const localRes = await client.callTool({
        name: 'attach_file',
        arguments: {
          projectId: 'prj_prod',
          name: 'Local-Spec.pdf',
          topic: 'Specs',
          locationType: 'local',
          location: '/etc/hosts',
          summary: 'Mapped local pointer only (must never be served over HTTP)',
        },
      });
      expect(localRes.isError).toBeFalsy();
      const localJson = JSON.parse((localRes.content as Array<{ text: string }>)[0]!.text) as {
        file: {
          id: string;
          folder: string;
          topic: string;
          locationType: string;
          location: string;
          hasContent: boolean;
        };
        contentUrl: string | null;
      };
      expect(localJson.file.topic).toBe('Specs');
      expect(localJson.file.folder).toBe('Specs');
      expect(localJson.file.locationType).toBe('local');
      expect(localJson.file.location).toBe('/etc/hosts');
      expect(localJson.file.hasContent).toBe(false);
      expect(localJson.contentUrl).toBeNull();

      // Security invariant: unmapped local location MUST return 404 from /api/files/:id/content
      const blockedRead = await fetch(`${url}/api/files/${localJson.file.id}/content`);
      expect(blockedRead.status).toBe(404);

      // Cloud pointer + optional frozen local proof copy
      const cloudProofRes = await client.callTool({
        name: 'attach_file',
        arguments: {
          projectId: 'prj_prod',
          name: 'Signed-Agreement.txt',
          topic: 'Legal',
          locationType: 'cloud',
          location: 'https://drive.google.com/file/d/example-id/view',
          contentText: 'Frozen snapshot of signed agreement.',
          summary: 'Live Drive link plus frozen snapshot.',
        },
      });
      expect(cloudProofRes.isError).toBeFalsy();
      const cloudProof = JSON.parse(
        (cloudProofRes.content as Array<{ text: string }>)[0]!.text,
      ) as {
        file: { id: string; locationType: string; location: string; hasContent: boolean };
        contentUrl: string | null;
      };
      expect(cloudProof.file.locationType).toBe('cloud');
      expect(cloudProof.file.hasContent).toBe(true);
      expect(cloudProof.contentUrl).toBe(`/api/files/${cloudProof.file.id}/content`);
      const proofBytes = await fetch(`${url}${cloudProof.contentUrl}`);
      expect(proofBytes.status).toBe(200);
      expect(await proofBytes.text()).toContain('Frozen snapshot');

      // Remote & web links (locationType inferred cleanly when omitted)
      const remoteRes = await client.callTool({
        name: 'attach_file',
        arguments: {
          projectId: 'prj_prod',
          name: 'Nightly-Metrics.csv',
          topic: 'Ops',
          location: '  worker-01:/srv/metrics/nightly.csv  ',
          summary: 'Remote machine metrics file',
        },
      });
      expect(remoteRes.isError).toBeFalsy();
      const remoteJson = JSON.parse((remoteRes.content as Array<{ text: string }>)[0]!.text) as {
        file: { locationType: string; location: string };
      };
      expect(remoteJson.file.locationType).toBe('remote');
      expect(remoteJson.file.location).toBe('worker-01:/srv/metrics/nightly.csv');

      // Reject unsafe URL schemes on web/cloud, local, remote, and inferred locations (and verify stored proof bytes stay untouched!)
      const badScheme = await client.callTool({
        name: 'attach_file',
        arguments: {
          projectId: 'prj_prod',
          name: 'Bad-Link',
          topic: 'Specs',
          locationType: 'web',
          location: 'javascript:alert(1)',
          summary: 'Must fail',
        },
      });
      expect(badScheme.isError).toBe(true);

      const badLocalScheme = await client.callTool({
        name: 'attach_file',
        arguments: {
          projectId: 'prj_prod',
          name: 'Bad-Local',
          topic: 'Specs',
          locationType: 'local',
          location: 'javascript:alert(1)',
          summary: 'Must fail',
        },
      });
      expect(badLocalScheme.isError).toBe(true);

      const badInferredFile = await client.callTool({
        name: 'attach_file',
        arguments: {
          projectId: 'prj_prod',
          name: 'Bad-File-Uri',
          topic: 'Specs',
          location: 'file:///etc/passwd',
          summary: 'Must fail',
        },
      });
      expect(badInferredFile.isError).toBe(true);

      // Re-attaching with a bad location must NOT overwrite existing stored proof bytes on disk
      const badOverwrite = await client.callTool({
        name: 'attach_file',
        arguments: {
          id: cloudProof.file.id,
          projectId: 'prj_prod',
          name: 'Signed-Agreement.txt',
          topic: 'Legal',
          locationType: 'remote',
          location: 'javascript://%0aalert(1)',
          contentText: 'CORRUPTED BYTES',
          summary: 'Must reject before writing disk bytes',
        },
      });
      expect(badOverwrite.isError).toBe(true);
      const proofAfterBadOverwrite = await fetch(`${url}${cloudProof.contentUrl}`);
      expect(await proofAfterBadOverwrite.text()).toContain('Frozen snapshot');

      // 2. Publish report using `topic` alias (no `folder`) and create request using `targetTopic`
      const pubTopicRes = await client.callTool({
        name: 'publish_document',
        arguments: {
          projectId: 'prj_prod',
          topic: 'Architecture',
          title: 'Source Map Brief',
          summary: 'Maps project sources.',
          takeaway: 'All 4 source locations mapped with zero duplicate working files.',
          html: '<html><body><div class="kpi">4 sources</div><svg viewBox="0 0 10 10"></svg></body></html>',
        },
      });
      expect(pubTopicRes.isError).toBeFalsy();
      const pubTopic = JSON.parse((pubTopicRes.content as Array<{ text: string }>)[0]!.text) as {
        document: { folder: string; topic: string };
      };
      expect(pubTopic.document.folder).toBe('Architecture');
      expect(pubTopic.document.topic).toBe('Architecture');

      const reqTopicRes = await fetch(`${url}/api/requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: 'prj_prod',
          targetTopic: 'Architecture',
          prompt: 'Verify remote source location.',
        }),
      });
      expect(reqTopicRes.status).toBe(201);
      const { request: topicReq } = (await reqTopicRes.json()) as {
        request: { targetFolder: string };
      };
      expect(topicReq.targetFolder).toBe('Architecture');

      // 3. PATCH /api/files/:id trims stored locations and updates location, topic, and summary with live SSE
      const patchRes = await fetch(`${url}/api/files/${localJson.file.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          locationType: 'web',
          location: '  https://example.com/specs/v2  ',
          topic: 'Architecture',
          summary: 'Moved to public spec URL.',
        }),
      });
      expect(patchRes.status).toBe(200);
      const { file: patchedFile } = (await patchRes.json()) as {
        file: { topic: string; locationType: string; location: string; summary: string };
      };
      expect(patchedFile.topic).toBe('Architecture');
      expect(patchedFile.locationType).toBe('web');
      expect(patchedFile.location).toBe('https://example.com/specs/v2');

      // Single-slash URL schemes on remote are rejected
      const badRemoteSingleSlash = await fetch(`${url}/api/files/${localJson.file.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          locationType: 'remote',
          location: 'http:/x',
        }),
      });
      expect(badRemoteSingleSlash.status).toBe(400);

      await sse.waitForEvent(
        (e) =>
          e.event === 'workspace_updated' &&
          e.data.includes('file_updated') &&
          e.data.includes(localJson.file.id),
      );

      // Snapshot exposes topics === folders and mapped trimmed file locations
      const snap = store.getProjectSnapshot('prj_prod');
      expect(snap.topics).toEqual(snap.folders);
      const mapped = snap.files.find((f) => f.id === localJson.file.id);
      expect(mapped?.locationType).toBe('web');
      expect(mapped?.location).toBe('https://example.com/specs/v2');

      // 4. replaceWorkspace pre-validates all files before writing any starter bytes to disk
      const atomicHome = makeTempHome('pharos-atomic-seed-');
      const atomicStore = new PharosStore(atomicHome);
      try {
        expect(() =>
          atomicStore.replaceWorkspace(
            {
              projects: [
                {
                  id: 'prj_atomic',
                  name: 'Atomic Seed Test',
                  slug: 'atomic-seed-test',
                  category: 'Product',
                  summary: 'Verifies pre-write validation',
                  goal: 'No orphan starter files on failure',
                  status: 'on_track',
                  accent: 'blue',
                  currentStageId: null,
                  isSample: false,
                  updatedAt: '2026-12-08',
                },
              ],
              stages: [],
              items: [],
              documents: [],
              requests: [],
              decisions: [],
              files: [
                {
                  id: 'file_good_first',
                  projectId: 'prj_atomic',
                  name: 'First-Good.txt',
                  folder: 'Docs',
                  fileType: 'note',
                  sizeLabel: '12 B',
                  certainty: 'confirmed',
                  updatedAt: '2026-12-08',
                  summary: 'Valid starter file before an invalid one',
                },
                {
                  id: 'file_bad_second',
                  projectId: 'prj_atomic',
                  name: 'Second-Bad.txt',
                  folder: 'Docs',
                  fileType: 'note',
                  sizeLabel: '—',
                  locationType: 'remote',
                  location: 'https:/bad-single-slash',
                  certainty: 'confirmed',
                  updatedAt: '2026-12-08',
                  summary: 'Invalid location must fail before file #1 writes bytes',
                },
              ],
            },
            [{ fileId: 'file_good_first', content: 'should never land on disk' }],
          ),
        ).toThrow();
        expect(existsSync(join(atomicHome, 'files', 'prj_atomic'))).toBe(false);
        expect(atomicStore.listProjectsSummary()).toEqual([]);
      } finally {
        atomicStore.close();
      }
    } finally {
      await client.close();
      await sse.close();
      await handle.close();
      store.close();
    }
  });

  it('supports 1-level Subprojects, parent roll-up, depth/cycle guards, partial preservation, and PATCH /api/projects/:id/parent', async () => {
    const home = makeTempHome('pharos-subproj-');
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);

    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');
    const sse = await openSseCollector(`${url}/api/events`);
    await sse.waitForEvent((e) => e.event === 'connected');

    const client = new Client({ name: 'subproj-agent', version: '1.0.0' });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));

      // 1. Create parent umbrella project and 2 child subprojects (one by ID, one by slug)
      const parentRes = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: {
            id: 'prj_umbrella',
            slug: 'launch-umbrella',
            name: 'Launch Umbrella',
            category: 'Business',
            summary: 'Umbrella initiative spanning legal and build tracks.',
          },
        },
      });
      expect(parentRes.isError).toBeFalsy();

      const child1Res = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: {
            id: 'prj_track_a',
            name: 'Track A · Legal',
            category: 'Business',
            summary: 'Legal filings track',
            status: 'attention',
            parentProjectId: 'prj_umbrella',
          },
          stages: [
            { id: 'stg_ta_1', title: 'Prep', order: 0, status: 'done', summary: 'Done' },
            {
              id: 'stg_ta_2',
              title: 'File',
              order: 1,
              status: 'active',
              summary: 'In flight',
              targetDate: '2026-12-15',
            },
          ],
          items: [
            {
              id: 'itm_ta_1',
              stageId: 'stg_ta_1',
              title: 'Draft filing',
              kind: 'action',
              status: 'in_progress',
              summary: 'Complete',
              doneWhen: 'Draft filing reviewed and approved',
              reviewers: ['Claude'],
            },
            {
              id: 'itm_ta_2',
              stageId: 'stg_ta_2',
              title: 'Submit filing',
              kind: 'deadline',
              status: 'open',
              dueDate: '2026-12-15',
              summary: 'Upcoming cutoff',
            },
          ],
        },
      });
      expect(child1Res.isError).toBeFalsy();
      const child1ConfirmRes = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: { id: 'prj_track_a' },
          items: [
            {
              id: 'itm_ta_1',
              stageId: 'stg_ta_1',
              title: 'Draft filing',
              kind: 'action',
              status: 'done',
              summary: 'Complete',
              confirmReview: { reviewer: 'Claude' },
            },
          ],
        },
      });
      expect(child1ConfirmRes.isError).toBeFalsy();

      const child2Res = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: {
            id: 'prj_track_b',
            name: 'Track B · Build',
            category: 'Business',
            summary: 'Build track',
            status: 'completed',
            parentProjectId: 'launch-umbrella', // resolved by slug!
          },
          stages: [{ id: 'stg_tb_1', title: 'Ship', order: 0, status: 'done', summary: 'Done' }],
          items: [
            {
              id: 'itm_tb_1',
              stageId: 'stg_tb_1',
              title: 'Shipped',
              kind: 'milestone',
              status: 'done',
              summary: 'All done',
            },
          ],
        },
      });
      expect(child2Res.isError).toBeFalsy();

      // Add 1 open decision on child1 so roll-up counts it
      store.askDecision({
        projectId: 'prj_track_a',
        title: 'Choose courier',
        context: 'Filing delivery choice',
        options: [
          { id: 'fast', label: 'Overnight', summary: 'Next day', recommended: true },
          { id: 'std', label: 'Standard', summary: '3 days' },
        ],
      });

      // 2. Partial update omitting parentProjectId must preserve parentProjectId
      const partialRes = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: { id: 'prj_track_a', summary: 'Updated legal track summary' },
        },
      });
      expect(partialRes.isError).toBeFalsy();
      expect(store.resolveProject('prj_track_a').parentProjectId).toBe('prj_umbrella');

      // 3. list_projects includes roll-up on parent & supports parentProjectId filter ('root' or parent slug)
      const listAllRes = await client.callTool({ name: 'list_projects', arguments: {} });
      const listAll = JSON.parse((listAllRes.content as Array<{ text: string }>)[0]!.text) as {
        projects: Array<{
          id: string;
          progressPercent: number;
          parentProjectId: string | null;
          subprojectCount: number;
          subprojectRollup: {
            subprojectCount: number;
            activeCount: number;
            completedCount: number;
            attentionCount: number;
            averageProgressPercent: number;
            openDecisions: number;
            nearestDeadline: { projectId: string; dueDate: string } | null;
          } | null;
        }>;
      };
      const umbrella = listAll.projects.find((p) => p.id === 'prj_umbrella')!;
      const trackASummary = listAll.projects.find((p) => p.id === 'prj_track_a')!;
      const trackBSummary = listAll.projects.find((p) => p.id === 'prj_track_b')!;
      expect(umbrella.parentProjectId).toBeNull();
      expect(umbrella.subprojectCount).toBe(2);
      expect(umbrella.subprojectRollup).toMatchObject({
        subprojectCount: 2,
        activeCount: 1,
        completedCount: 1,
        attentionCount: 1,
        averageProgressPercent: Math.round(
          (trackASummary.progressPercent + trackBSummary.progressPercent) / 2,
        ),
        openDecisions: 1,
      });
      expect(umbrella.subprojectRollup?.nearestDeadline?.projectId).toBe('prj_track_a');

      const rootOnlyRes = await client.callTool({
        name: 'list_projects',
        arguments: { parentProjectId: 'root' },
      });
      const rootOnly = JSON.parse((rootOnlyRes.content as Array<{ text: string }>)[0]!.text) as {
        projects: Array<{ id: string }>;
      };
      expect(rootOnly.projects.some((p) => p.id === 'prj_umbrella')).toBe(true);
      expect(rootOnly.projects.some((p) => p.id === 'prj_track_a')).toBe(false);

      const childrenOnlyRes = await client.callTool({
        name: 'list_projects',
        arguments: { parentProjectId: 'launch-umbrella' },
      });
      const childrenOnly = JSON.parse(
        (childrenOnlyRes.content as Array<{ text: string }>)[0]!.text,
      ) as { projects: Array<{ id: string }> };
      expect(childrenOnly.projects.map((p) => p.id).sort()).toEqual(['prj_track_a', 'prj_track_b']);

      // 4. project_snapshot on parent vs child
      const parentSnap = store.getProjectSnapshot('prj_umbrella');
      expect(parentSnap.parentProject).toBeNull();
      expect(parentSnap.subprojects).toHaveLength(2);
      expect(parentSnap.subprojectRollup?.subprojectCount).toBe(2);

      const childSnap = store.getProjectSnapshot('prj_track_a');
      expect(childSnap.parentProject?.id).toBe('prj_umbrella');
      expect(childSnap.subprojects).toEqual([]);
      expect(childSnap.subprojectRollup).toBeNull();

      // 5. Strict max depth = 1 and cycle guards
      // (a) Self-parent rejected (400)
      const selfRes = await client.callTool({
        name: 'upsert_progress',
        arguments: { project: { id: 'prj_umbrella', parentProjectId: 'prj_umbrella' } },
      });
      expect(selfRes.isError).toBe(true);

      // (b) Grandchild (subproject of a subproject) rejected (400)
      const grandRes = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: {
            id: 'prj_grandchild',
            name: 'Too Deep',
            summary: 'Should fail',
            parentProjectId: 'prj_track_a',
          },
        },
      });
      expect(grandRes.isError).toBe(true);

      // (c) Making a parent with existing children into a subproject rejected (400)
      const nestParentRes = await fetch(`${url}/api/projects/prj_umbrella/parent`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parentProjectId: 'prj_prod' }),
      });
      expect(nestParentRes.status).toBe(400);

      // (d) Unknown parent rejected (404)
      const missingParentRes = await fetch(`${url}/api/projects/prj_track_a/parent`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parentProjectId: 'prj_does_not_exist' }),
      });
      expect(missingParentRes.status).toBe(404);

      // 6. Promoting a subproject back to top-level via PATCH /api/projects/:id/parent with null + SSE
      const promoteRes = await fetch(`${url}/api/projects/prj_track_b/parent`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parentProjectId: null }),
      });
      expect(promoteRes.status).toBe(200);
      const { project: promoted } = (await promoteRes.json()) as {
        project: { id: string; parentProjectId?: string | null };
      };
      expect(promoted.parentProjectId).toBeUndefined();
      await sse.waitForEvent(
        (e) =>
          e.event === 'workspace_updated' &&
          e.data.includes('project_parent_updated') &&
          e.data.includes('prj_track_b'),
      );
      expect(store.getProjectSnapshot('prj_umbrella').subprojects).toHaveLength(1);
    } finally {
      await client.close();
      await sse.close();
      await handle.close();
      store.close();
    }
  });

  it('requires non-empty doneWhen for newly created action tasks while allowing partial updates and non-action kinds (itm_gap_15)', async () => {
    const home = makeTempHome('pharos-donewhen-');
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);

    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');
    const client = new Client({ name: 'donewhen-agent', version: '1.0.0' });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));

      // 1. New action task without doneWhen is rejected over MCP
      const missingRes = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: { id: 'prj_prod' },
          items: [
            {
              id: 'itm_action_no_dw',
              title: 'Missing Done When',
              kind: 'action',
              status: 'open',
              summary: 'Should fail without doneWhen',
            },
          ],
        },
      });
      expect(missingRes.isError).toBe(true);
      expect((missingRes.content as Array<{ text: string }>)[0]?.text).toContain('doneWhen');

      // 2. New action task with whitespace-only doneWhen is rejected
      const blankRes = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: { id: 'prj_prod' },
          items: [
            {
              id: 'itm_action_blank_dw',
              title: 'Blank Done When',
              kind: 'action',
              status: 'open',
              summary: 'Should fail on whitespace doneWhen',
              doneWhen: '   ',
            },
          ],
        },
      });
      expect(blankRes.isError).toBe(true);

      // 3. New action task WITH doneWhen succeeds and stores trimmed criterion
      const okRes = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: { id: 'prj_prod' },
          items: [
            {
              id: 'itm_action_ok',
              title: 'Valid Action Task',
              kind: 'action',
              status: 'open',
              summary: 'Has clear completion criterion',
              doneWhen: '  Unit and MCP tests pass cleanly.  ',
              reviewers: ['Claude'],
            },
          ],
        },
      });
      expect(okRes.isError).toBeFalsy();
      expect(
        store.getProjectSnapshot('prj_prod').items.find((i) => i.id === 'itm_action_ok')?.doneWhen,
      ).toBe('Unit and MCP tests pass cleanly.');

      // 4. Partial update of an existing action task omitting doneWhen preserves it
      const partialRes = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: { id: 'prj_prod' },
          items: [
            {
              id: 'itm_action_ok',
              title: 'Valid Action Task',
              kind: 'action',
              status: 'in_progress',
              summary: 'Work started',
            },
          ],
        },
      });
      expect(partialRes.isError).toBeFalsy();
      expect(
        store.getProjectSnapshot('prj_prod').items.find((i) => i.id === 'itm_action_ok')?.doneWhen,
      ).toBe('Unit and MCP tests pass cleanly.');

      // 5. New action task with claim but no doneWhen is also rejected
      const claimMissingRes = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: { id: 'prj_prod' },
          items: [
            {
              id: 'itm_action_claim_no_dw',
              title: 'Claimed Without Done When',
              kind: 'action',
              status: 'open',
              summary: 'Must reject even when claiming on create',
              claim: { agent: 'gemini' },
            },
          ],
        },
      });
      expect(claimMissingRes.isError).toBe(true);

      // 6. New milestone without doneWhen succeeds, but converting it to action without doneWhen is rejected
      const nonActionRes = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: { id: 'prj_prod' },
          items: [
            {
              id: 'itm_ms_no_dw',
              title: 'Release Cutoff',
              kind: 'milestone',
              status: 'open',
              summary: 'Milestone without explicit doneWhen',
            },
          ],
        },
      });
      expect(nonActionRes.isError).toBeFalsy();

      const convertBadRes = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: { id: 'prj_prod' },
          items: [
            {
              id: 'itm_ms_no_dw',
              title: 'Release Cutoff',
              kind: 'action',
              status: 'open',
              summary: 'Converting milestone to action without doneWhen must fail',
            },
          ],
        },
      });
      expect(convertBadRes.isError).toBe(true);

      const convertOkRes = await client.callTool({
        name: 'upsert_progress',
        arguments: {
          project: { id: 'prj_prod' },
          items: [
            {
              id: 'itm_ms_no_dw',
              title: 'Release Cutoff',
              kind: 'action',
              status: 'open',
              summary: 'Converting milestone to action with doneWhen succeeds',
              doneWhen: 'Release checklist verified cleanly.',
              reviewers: ['Claude'],
            },
          ],
        },
      });
      expect(convertOkRes.isError).toBeFalsy();
    } finally {
      await client.close();
      await handle.close();
      store.close();
    }
  });
});

describe("The owner's read state stays out of agent tools", () => {
  it('no tool result carries when the owner last opened a project or report, and there are still 7 tools', async () => {
    const home = makeTempHome();
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);
    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');
    const client = new Client({ name: 'pharos-read-state-agent', version: '1.0.0' });
    try {
      // The owner opens the project and one report: Pharos saves both times
      expect((await fetch(`${url}/api/projects/prj_permit/seen`, { method: 'POST' })).ok).toBe(
        true,
      );
      expect((await fetch(`${url}/api/documents/doc_prm_escrow/seen`, { method: 'POST' })).ok).toBe(
        true,
      );
      const snapshot = store.getProjectSnapshot('prj_permit');
      expect(snapshot.project.lastViewedAt).toBeTruthy();
      expect(snapshot.documents.find((d) => d.id === 'doc_prm_escrow')?.lastViewedAt).toBeTruthy();

      await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);
      expect(tools).toHaveLength(7);

      const texts: string[] = [];
      for (const call of [
        { name: 'list_projects', arguments: {} },
        { name: 'project_snapshot', arguments: { projectId: 'prj_permit' } },
        { name: 'list_inbox', arguments: {} },
        {
          name: 'upsert_progress',
          arguments: { project: { id: 'prj_permit', name: 'Studio Permit & Launch' } },
        },
      ]) {
        const res = await client.callTool(call);
        expect(res.isError).toBeFalsy();
        texts.push((res.content as Array<{ text: string }>)[0]!.text);
      }
      // The reports are still there for the agent, without the opened time
      const snap = JSON.parse(texts[1]!) as { documents: Array<{ id: string }> };
      expect(snap.documents.some((d) => d.id === 'doc_prm_escrow')).toBe(true);
      for (const text of texts) {
        expect(text).not.toContain('lastViewedAt');
        expect(text).not.toContain('LastViewedAt');
      }

      // An agent republishing the report keeps the owner's opened time (so the Library shows
      // "changed since you last looked", not "not opened yet") and still does not see it
      const openedAt = store
        .getProjectSnapshot('prj_permit')
        .documents.find((d) => d.id === 'doc_prm_escrow')!.lastViewedAt!;
      await new Promise((r) => setTimeout(r, 5));
      const pubRes = await client.callTool({
        name: 'publish_document',
        arguments: {
          id: 'doc_prm_escrow',
          projectId: 'prj_permit',
          folder: 'Financials',
          title: 'Escrow & Permit Readiness',
          kind: 'report',
          summary: 'Verified escrow waterfall.',
          takeaway: '$118.4k (82%) verified.',
          certainty: 'confirmed',
          html: readFileSync(example1Path, 'utf-8'),
        },
      });
      expect(pubRes.isError).toBeFalsy();
      expect((pubRes.content as Array<{ text: string }>)[0]!.text).not.toContain('lastViewedAt');
      const after = store
        .getProjectSnapshot('prj_permit')
        .documents.find((d) => d.id === 'doc_prm_escrow')!;
      expect(after.lastViewedAt).toBe(openedAt);
      expect(after.updatedAt > openedAt).toBe(true);
    } finally {
      await client.close();
      await handle.close();
      store.close();
    }
  });

  it('returns revisionNeeded on sloppy MCP publish_document calls, clears it on clean republish, and serves Editorial Base Kit + break-word frame styles', async () => {
    const home = makeTempHome('pharos-antislop-');
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);
    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');
    const client = new Client({ name: 'antislop-test', version: '1.0.0' });

    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));

      // 1. Publishing an AI-slop report triggers qualityWarnings + revisionNeeded: true
      const slopHtml = `<!doctype html>
      <html>
        <head>
          <style>
            [data-theme="dark"] { --ink: #fff; }
            .callout { border-left: 4px solid #1d4e89; border-radius: 10px; }
          </style>
        </head>
        <body>
          <div class="eyebrow">OPERATIONS BRIEF</div>
          <h1>Permit filing status (6/6 checks pass)</h1>
          <div class="kpis"><div class="kpi"><div class="val">6 / 6</div></div></div>
          <section data-section="1">
            <div class="card">1</div><div class="card">2</div><div class="card">3</div>
            <div class="card">4</div><div class="card">5</div>
            <span class="pill">A</span><span class="pill">B</span><span class="pill">C</span>
            <span class="pill">D</span><span class="pill">E</span>
            <div class="step-num">1</div><div class="step-num">2</div>
          </section>
        </body>
      </html>`;

      const sloppyRes = await client.callTool({
        name: 'publish_document',
        arguments: {
          id: 'doc_antislop_loop',
          projectId: 'prj_permit',
          topic: 'Reviews',
          title: 'Permit Filing Check',
          summary: 'Sloppy first draft.',
          takeaway: 'All six filing checks passed before submission.',
          certainty: 'confirmed',
          html: slopHtml,
        },
      });
      expect(sloppyRes.isError).toBeFalsy();
      const sloppyJson = JSON.parse((sloppyRes.content as Array<{ text: string }>)[0]!.text) as {
        document: { id: string; reportUrl: string };
        qualityWarnings: string[];
        revisionNeeded?: boolean;
        revisionGuidance?: string;
      };
      expect(sloppyJson.qualityWarnings.length).toBeGreaterThanOrEqual(7);
      expect(sloppyJson.revisionNeeded).toBe(true);
      expect(sloppyJson.revisionGuidance).toContain('qualityWarnings');
      expect(sloppyJson.revisionGuidance).toContain('at most 2 revision rounds');

      // 2. Re-publishing a clean editorial report with the same id clears revisionNeeded
      const cleanHtml = `<!doctype html>
      <html>
        <head><style>.custom-mark{color:#2a5c99}</style></head>
        <body>
          <main class="page pharos-editorial">
            <h1>Permit filing checks are complete and ready to submit</h1>
            <div class="kpis">
              <div class="kpi ok"><div class="val">6 / 6</div><div class="lab">Checks pass</div></div>
            </div>
            <section class="sec" data-section="Submission readiness">
              <div class="sec-grid">
                <div class="main">
                  <table>
                    <thead><tr><th>Check</th><th class="num">Result</th></tr></thead>
                    <tbody><tr><td class="custom-mark">Escrow receipt <code>escrow_2026_final_signed_receipt_ref</code></td><td class="num">Confirmed</td></tr></tbody>
                  </table>
                </div>
                <aside class="side">Verified before final binder assembly.</aside>
              </div>
            </section>
          </main>
        </body>
      </html>`;

      const cleanRes = await client.callTool({
        name: 'publish_document',
        arguments: {
          id: 'doc_antislop_loop',
          projectId: 'prj_permit',
          topic: 'Reviews',
          title: 'Permit Filing Check',
          summary: 'Clean editorial revision.',
          takeaway: 'All six filing checks passed before submission.',
          certainty: 'confirmed',
          html: cleanHtml,
        },
      });
      expect(cleanRes.isError).toBeFalsy();
      const cleanJson = JSON.parse((cleanRes.content as Array<{ text: string }>)[0]!.text) as {
        document: { id: string; reportUrl: string };
        qualityWarnings: string[];
        revisionNeeded?: boolean;
        revisionGuidance?: string;
      };
      expect(cleanJson.qualityWarnings).toEqual([]);
      expect(cleanJson.revisionNeeded).toBeUndefined();
      expect(cleanJson.revisionGuidance).toBeUndefined();

      // 3. Served report HTML gets Editorial Base Kit before report <style> and break-word frame style after
      const servedRes = await fetch(`${url}${cleanJson.document.reportUrl}`);
      expect(servedRes.status).toBe(200);
      const servedHtml = await servedRes.text();
      const editorialIdx = servedHtml.indexOf('data-pharos-editorial="1"');
      const customIdx = servedHtml.indexOf('.custom-mark');
      const frameIdx = servedHtml.indexOf('data-pharos-frame="1"');
      expect(editorialIdx).toBeGreaterThan(-1);
      expect(editorialIdx).toBeLessThan(customIdx);
      expect(frameIdx).toBeGreaterThan(customIdx);
      expect(servedHtml).toContain(':where(.pharos-editorial)');
      expect(servedHtml).toContain('background:transparent!important');
      expect(servedHtml).toContain('body{overflow-wrap:break-word}');
      expect(servedHtml).toContain(
        'td :is(a,code,kbd,samp),th :is(a,code,kbd,samp){overflow-wrap:anywhere}',
      );
    } finally {
      await client.close();
      await handle.close();
      store.close();
    }
  });

  it('supports sidebar project create, rename, pin, archive, delete, drag-and-drop reorder with Undo, and custom sections', async () => {
    const home = makeTempHome('pharos-navapi-');
    const store = new PharosStore(home);
    const seed = createDemoSeed();
    store.seedIfEmpty(seed.workspace, seed.starterFiles);
    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');
    const client = new Client({ name: 'navapi-test', version: '1.0.0' });

    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));

      // 1. Create two projects with the same name (verifies unique slugs & sequential sortOrder)
      const create1 = await fetch(`${url}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Bakery Launch', sectionName: 'Active Tracks', pinned: true }),
      });
      expect(create1.status).toBe(201);
      const p1 = (
        (await create1.json()) as {
          project: {
            id: string;
            slug: string;
            pinned?: boolean;
            sectionName?: string;
            sortOrder?: number;
            updatedAt: string;
          };
        }
      ).project;
      expect(p1.pinned).toBe(true);
      expect(p1.sectionName).toBe('Active Tracks');

      const create2 = await fetch(`${url}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Bakery Launch', parentProjectId: p1.id }),
      });
      expect(create2.status).toBe(201);
      const p2 = (
        (await create2.json()) as {
          project: { id: string; slug: string; parentProjectId?: string };
        }
      ).project;
      expect(p2.slug).not.toBe(p1.slug);
      expect(p2.parentProjectId).toBe(p1.id);

      // 2. Rename, archive (auto-unpins), reject pin while archived, unarchive; sidebar edits keep updatedAt stable
      const beforeUpdatedAt = p1.updatedAt;
      const patchArchive = await fetch(`${url}/api/projects/${p1.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Bakery Launch Q1', archived: true }),
      });
      expect(patchArchive.status).toBe(200);
      const archived = (
        (await patchArchive.json()) as {
          project: { name: string; pinned?: boolean; archivedAt?: string; updatedAt: string };
        }
      ).project;
      expect(archived.name).toBe('Bakery Launch Q1');
      expect(archived.archivedAt).toBeTruthy();
      expect(archived.pinned).toBe(false);
      expect(archived.updatedAt).toBe(beforeUpdatedAt);

      const badPin = await fetch(`${url}/api/projects/${p1.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pinned: true }),
      });
      expect(badPin.status).toBe(400);

      const unarchive = await fetch(`${url}/api/projects/${p1.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archived: false, pinned: true }),
      });
      expect(unarchive.status).toBe(200);
      const activeAgain = (
        (await unarchive.json()) as { project: { pinned?: boolean; archivedAt?: string } }
      ).project;
      expect(activeAgain.archivedAt).toBeUndefined();
      expect(activeAgain.pinned).toBe(true);

      // 3. Agent upsert_progress preserves owner's pinned, sectionName, and sortOrder
      const mcpUpd = await client.callTool({
        name: 'upsert_progress',
        arguments: { project: { id: p1.id, summary: 'Updated by agent' } },
      });
      expect(mcpUpd.isError).toBeFalsy();
      const afterMcp = store.resolveProject(p1.id);
      expect(afterMcp.pinned).toBe(true);
      expect(afterMcp.sectionName).toBe('Active Tracks');

      // 4. Drag-and-drop reorder + simultaneous promote/nest + 1-click Undo via previous snapshot
      const reorderRes = await fetch(`${url}/api/projects/reorder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          updates: [
            {
              projectId: p2.id,
              sortOrder: -2,
              sectionName: 'Studio',
              parentProjectId: null,
              pinned: true,
            },
            {
              projectId: p1.id,
              sortOrder: -1,
              sectionName: 'Studio',
              parentProjectId: p2.id,
              pinned: false,
            },
          ],
        }),
      });
      expect(reorderRes.status).toBe(200);
      const reorderJson = (await reorderRes.json()) as {
        projects: Array<{
          id: string;
          sortOrder?: number;
          sectionName?: string;
          parentProjectId?: string;
          pinned?: boolean;
        }>;
        previous: Array<{
          projectId: string;
          sortOrder: number;
          sectionName: string | null;
          parentProjectId: string | null;
          pinned: boolean;
        }>;
      };
      expect(reorderJson.projects[0]?.id).toBe(p2.id);
      expect(reorderJson.projects[1]?.id).toBe(p1.id);
      expect(reorderJson.projects[1]?.parentProjectId).toBe(p2.id);
      expect(reorderJson.previous).toHaveLength(2);

      // Reject depth > 1 nesting, duplicate projectIds, self-parenting, and pinning archived projects
      const badDepth = await fetch(`${url}/api/projects/reorder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          updates: [{ projectId: 'prj_permit', sortOrder: 2, parentProjectId: p1.id }],
        }),
      });
      expect(badDepth.status).toBe(400);

      const dupReorder = await fetch(`${url}/api/projects/reorder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          updates: [
            { projectId: p1.id, sortOrder: 1 },
            { projectId: p1.id, sortOrder: 2 },
          ],
        }),
      });
      expect(dupReorder.status).toBe(400);

      const selfParent = await fetch(`${url}/api/projects/reorder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          updates: [{ projectId: p2.id, sortOrder: 0, parentProjectId: p2.id }],
        }),
      });
      expect(selfParent.status).toBe(400);

      // 404 on unknown project PATCH and DELETE
      const missingPatch = await fetch(`${url}/api/projects/prj_does_not_exist`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Ghost' }),
      });
      expect(missingPatch.status).toBe(404);
      const missingDelete = await fetch(`${url}/api/projects/prj_does_not_exist`, {
        method: 'DELETE',
      });
      expect(missingDelete.status).toBe(404);

      // Undo via returned previous snapshot restores exact state
      const undoRes = await fetch(`${url}/api/projects/reorder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updates: reorderJson.previous }),
      });
      expect(undoRes.status).toBe(200);
      expect(store.resolveProject(p1.id).parentProjectId).toBeUndefined();
      expect(store.resolveProject(p1.id).sectionName).toBe('Active Tracks');
      expect(store.resolveProject(p1.id).pinned).toBe(true);
      expect(store.resolveProject(p2.id).parentProjectId).toBe(p1.id);

      // 5. Rename & delete custom sections (including '/' and '%' characters, plus malformed encoding -> 400)
      const renSec = await fetch(`${url}/api/sections/rename`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: 'Active Tracks', to: 'Q1 / 100% Priority' }),
      });
      expect(renSec.status).toBe(200);
      const renJson = (await renSec.json()) as { updatedCount: number };
      expect(renJson.updatedCount).toBe(1);
      expect(store.resolveProject(p1.id).sectionName).toBe('Q1 / 100% Priority');

      const badPercent = await fetch(`${url}/api/sections/%E0%A4%A`, { method: 'DELETE' });
      expect(badPercent.status).toBe(400);

      const delSec = await fetch(
        `${url}/api/sections/${encodeURIComponent('Q1 / 100% Priority')}`,
        {
          method: 'DELETE',
        },
      );
      expect(delSec.status).toBe(200);
      const delSecJson = (await delSec.json()) as { updatedCount: number; previous: unknown[] };
      expect(delSecJson.updatedCount).toBe(1);
      expect(store.resolveProject(p1.id).sectionName).toBeUndefined();

      // 6. Delete parent project detaches subproject cleanly and actually deletes stored files from disk
      const attached = store.attachFile({
        projectId: p1.id,
        name: 'Temp-Note.txt',
        topic: 'Notes',
        summary: 'Stored proof to verify disk cleanup',
        contentText: 'hello cleanup',
      });
      const filesDirBefore = join(home, 'files', p1.id);
      expect(existsSync(filesDirBefore)).toBe(true);
      const storedFilesBefore = readdirSync(filesDirBefore);
      expect(storedFilesBefore.length).toBeGreaterThan(0);
      const diskFilePath = join(filesDirBefore, storedFilesBefore[0]!);
      expect(existsSync(diskFilePath)).toBe(true);

      const delProj = await fetch(`${url}/api/projects/${p1.id}`, { method: 'DELETE' });
      expect(delProj.status).toBe(200);
      const delProjJson = (await delProj.json()) as {
        deletedProjectId: string;
        detachedSubprojectIds: string[];
      };
      expect(delProjJson.deletedProjectId).toBe(p1.id);
      expect(delProjJson.detachedSubprojectIds).toEqual([p2.id]);
      expect(store.resolveProject(p2.id).parentProjectId).toBeUndefined();
      expect(() => store.getStoredFileContent(attached.id)).toThrow();
      expect(existsSync(diskFilePath)).toBe(false);

      // Still exactly 7 MCP tools
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(7);
    } finally {
      await client.close();
      await handle.close();
      store.close();
    }
  });

  it('edits owner-authored comments on tasks, reports, and decisions via PATCH /api/comments/:id and blocks editing agent comments', async () => {
    const store = new PharosStore(makeTempHome());
    const handle = createPharosHttpServer({ store });
    try {
      const { url } = await handle.listen(0, '127.0.0.1');
      const project = store.createProject({ name: 'Comment Edit Test', summary: 'Verify PATCH /api/comments/:id' });
      const { itemIds } = store.upsertProgress({
        project: { id: project.id },
        items: [
          {
            title: 'Task with comments',
            kind: 'action',
            status: 'open',
            summary: 'Check edit flow',
            doneWhen: 'Owner can edit own comments via PATCH /api/comments/:id',
            reviewers: ['codex'],
          },
        ],
      });
      const itemId = itemIds[0]!;
      const { document: doc } = store.publishDocument({
        projectId: project.id,
        topic: 'General',
        title: 'Report with comments',
        summary: 'Report summary',
        takeaway: 'Key takeaway',
        html: '<main class="page pharos-editorial"><h1>Takeaway</h1><p>Body text.</p></main>',
      });
      const dec = store.askDecision({
        projectId: project.id,
        title: 'Decision with comments',
        context: 'Choose an option',
        options: [
          { id: 'a', label: 'Option A', summary: 'First' },
          { id: 'b', label: 'Option B', summary: 'Second' },
        ],
      });

      const ownerItemCmt = store.addItemComment(itemId, { body: 'Original task note', to: 'all' }, 'owner').comment;
      const agentItemCmt = store.addItemComment(itemId, { body: 'Agent task note', to: 'owner' }, 'claude').comment;
      const ownerDocCmt = store.addDocumentComment(doc.id, { body: 'Original doc note', to: 'codex' }, 'owner').comment;
      const ownerDecCmt = store.addDecisionComment(dec.id, { body: 'Original dec note', to: 'gemini' }, 'owner').comment;

      // 1. Owner edits task comment (body + recipient)
      const editItemRes = await fetch(`${url}/api/comments/${ownerItemCmt.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'Edited task note', to: 'claude' }),
      });
      expect(editItemRes.status).toBe(200);
      const editItemJson = (await editItemRes.json()) as {
        updated: { targetKind: string; comment: { body: string; to?: string; updatedAt?: string } };
      };
      expect(editItemJson.updated.targetKind).toBe('item');
      expect(editItemJson.updated.comment.body).toBe('Edited task note');
      expect(editItemJson.updated.comment.to).toBe('claude');
      expect(editItemJson.updated.comment.updatedAt).toBeTruthy();

      // 2. Owner edits report comment and decision comment
      const editDocRes = await fetch(`${url}/api/comments/${ownerDocCmt.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'Edited doc note' }),
      });
      expect(editDocRes.status).toBe(200);
      const editDecRes = await fetch(`${url}/api/comments/${ownerDecCmt.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'Edited dec note', to: 'all' }),
      });
      expect(editDecRes.status).toBe(200);

      // 3. Cannot edit an agent's comment (403)
      const forbiddenRes = await fetch(`${url}/api/comments/${agentItemCmt.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'Tampered' }),
      });
      expect(forbiddenRes.status).toBe(403);

      // 4. Rejects empty body (400) and missing comment (404)
      const emptyRes = await fetch(`${url}/api/comments/${ownerItemCmt.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: '   ' }),
      });
      expect(emptyRes.status).toBe(400);
      const missingRes = await fetch(`${url}/api/comments/cmt_missing`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'Missing' }),
      });
      expect(missingRes.status).toBe(404);

      // 5. Persisted in workspace snapshot with updatedAt intact
      const ws = store.getWorkspace({ slim: true });
      const savedItem = ws.items.find((i) => i.id === itemId)!;
      const savedDoc = ws.documents.find((d) => d.id === doc.id)!;
      const savedDec = ws.decisions.find((d) => d.id === dec.id)!;
      expect(savedItem.comments?.find((c) => c.id === ownerItemCmt.id)?.body).toBe('Edited task note');
      expect(savedItem.comments?.find((c) => c.id === ownerItemCmt.id)?.updatedAt).toBeTruthy();
      expect(savedDoc.comments?.find((c) => c.id === ownerDocCmt.id)?.body).toBe('Edited doc note');
      expect(savedDec.comments?.find((c) => c.id === ownerDecCmt.id)?.body).toBe('Edited dec note');
      expect(savedDec.comments?.find((c) => c.id === ownerDecCmt.id)?.to).toBe('all');
    } finally {
      await handle.close();
      store.close();
    }
  });
});
