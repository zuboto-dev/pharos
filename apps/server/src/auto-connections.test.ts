import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { computeConnections } from '@pharos/schema';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Pharos Auto-Connections in publish_document and ask_decision', () => {
  it('auto-extracts HTML data-file-id and data-item-id citations and wires them atomically', () => {
    const store = new PharosStore(makeTempDir('pharos-autoconn-html-'));
    try {
      const { project } = store.upsertProgress({
        project: { id: 'prj_a', name: 'Project A', summary: 'Auto link test' },
        stages: [{ id: 'stg_a1', title: 'Build', order: 0, status: 'active', summary: 'Building' }],
        items: [
          {
            id: 'itm_a1',
            stageId: 'stg_a1',
            title: 'Implement connector',
            kind: 'action',
            status: 'in_progress',
            summary: 'Working on connector',
            doneWhen: 'Connector tests pass',
            reviewers: ['Claude'],
          },
        ],
      });
      const file = store.attachFile({
        id: 'file_a1',
        projectId: project.id,
        name: 'spec.txt',
        topic: 'Specs',
        summary: 'Connector spec',
        contentText: 'spec text',
      });

      const pub = store.publishDocument({
        id: 'doc_a1',
        projectId: project.id,
        topic: 'Reviews',
        title: 'Connector Review',
        summary: 'Summary of review',
        takeaway: 'Connector spec and task are verified and ready.',
        html: `<main class="page pharos-editorial">
          <h1>Connector ready for review</h1>
          <div class="kpis"><div class="kpi"><div class="val">1</div><div class="lab">Spec verified</div></div></div>
          <p><button data-file-id="${file.id}">Spec</button><button data-item-id="itm_a1">Task</button><button data-file-id="file_nonexistent">Ignored</button></p>
        </main>`,
      });

      expect(pub.document.sourceFileIds).toEqual([file.id]);
      expect(pub.autoLinkedFileIds).toEqual([file.id]);
      expect(pub.linkedItemIds).toEqual(['itm_a1']);
      expect(pub.autoLinkedItemIds).toEqual(['itm_a1']);
      expect(pub.suggestedItems).toBeUndefined();

      // ask_decision linked to doc_a1 inherits sourceFileIds AND unambiguous stageId automatically
      const dec = store.askDecision({
        id: 'dec_a1',
        projectId: project.id,
        documentId: pub.document.id,
        title: 'Merge connector?',
        context: 'Ready to merge.',
        options: [
          { id: 'yes', label: 'Merge', summary: 'Merge now', recommended: true },
          { id: 'no', label: 'Hold', summary: 'Hold' },
        ],
      });
      expect(dec.sourceFileIds).toEqual([file.id]);
      expect(dec.stageId).toBe('stg_a1');

      // Shared computeConnections reflects the full bidirectional graph across all 4 entity types
      const ws = store.getWorkspace();
      const repConn = computeConnections(ws, { kind: 'report', id: 'doc_a1' });
      expect(repConn.tasks.map((t) => t.id)).toEqual(['itm_a1']);
      expect(repConn.decisions.map((d) => d.id)).toEqual(['dec_a1']);
      expect(repConn.files.map((f) => f.id)).toEqual([file.id]);
      expect(repConn.stage?.id).toBe('stg_a1');

      const decConn = computeConnections(ws, { kind: 'decision', id: 'dec_a1' });
      expect(decConn.tasks.map((t) => t.id)).toEqual(['itm_a1']);
      expect(decConn.files.map((f) => f.id)).toEqual([file.id]);
      expect(decConn.stage?.id).toBe('stg_a1');
    } finally {
      store.close();
    }
  });

  it('auto-links single active claimed task, avoids guessing on multiple claims, and emits suggestedItems when unlinked', () => {
    const store = new PharosStore(makeTempDir('pharos-autoconn-claim-'));
    try {
      const { project } = store.upsertProgress({
        project: { id: 'prj_b', name: 'Project B', summary: 'Claim test' },
        stages: [
          { id: 'stg_b1', title: 'S1', order: 0, status: 'active', summary: 'Stage 1' },
          { id: 'stg_b2', title: 'S2', order: 1, status: 'upcoming', summary: 'Stage 2' },
        ],
        items: [
          {
            id: 'itm_b1',
            stageId: 'stg_b1',
            title: 'Single claimed task',
            kind: 'action',
            status: 'in_progress',
            claim: { agent: 'Gemini' },
            reviewers: ['Claude'],
            summary: 'Actively claimed by Gemini',
            doneWhen: 'Done',
          },
          {
            id: 'itm_b2',
            stageId: 'stg_b2',
            title: 'Second open task',
            kind: 'action',
            status: 'open',
            reviewers: ['Claude'],
            summary: 'Unclaimed',
            doneWhen: 'Done',
          },
        ],
      });

      // 1. Single active claim by Gemini auto-links automatically
      const single = store.publishDocument({
        id: 'doc_b1',
        projectId: project.id,
        topic: 'Notes',
        title: 'Progress Note',
        summary: 'Summary',
        takeaway: 'Claimed task auto-linked.',
        agent: 'gemini',
        html: '<main class="page pharos-editorial"><h1>Progress</h1><div class="kpis"><div class="kpi"><div class="val">1</div><div class="lab">Task</div></div></div></main>',
      });
      expect(single.linkedItemIds).toEqual(['itm_b1']);
      expect(single.autoLinkedItemIds).toEqual(['itm_b1']);
      expect(single.suggestedItems).toBeUndefined();

      // 2. Explicit relatedItemIds: [] opts out of single-claim auto-link and returns suggestedItems
      const optedOut = store.publishDocument({
        id: 'doc_b2',
        projectId: project.id,
        topic: 'Notes',
        title: 'Standalone Note',
        summary: 'Summary',
        takeaway: 'Standalone note without task link.',
        agent: 'Gemini',
        relatedItemIds: [],
        html: '<main class="page pharos-editorial"><h1>Standalone</h1><div class="kpis"><div class="kpi"><div class="val">0</div><div class="lab">Links</div></div></div></main>',
      });
      expect(optedOut.linkedItemIds).toEqual([]);
      expect(optedOut.autoLinkedItemIds).toBeUndefined();
      expect(optedOut.suggestedItems?.map((s) => s.id)).toEqual(['itm_b1', 'itm_b2']);

      // 3. When agent holds 2 active claims, Pharos does NOT guess and returns suggestedItems instead
      store.upsertProgress({
        project: { id: project.id },
        items: [
          {
            id: 'itm_b2',
            stageId: 'stg_b2',
            title: 'Second open task',
            kind: 'action',
            status: 'in_progress',
            claim: { agent: 'Gemini' },
            summary: 'Now also claimed by Gemini',
          },
        ],
      });
      const ambiguous = store.publishDocument({
        id: 'doc_b3',
        projectId: project.id,
        topic: 'Notes',
        title: 'Ambiguous Claim Note',
        summary: 'Summary',
        takeaway: 'Two claims prevent guessing.',
        agent: 'Gemini',
        html: '<main class="page pharos-editorial"><h1>Two claims</h1><div class="kpis"><div class="kpi"><div class="val">2</div><div class="lab">Claims</div></div></div></main>',
      });
      expect(ambiguous.linkedItemIds).toEqual([]);
      expect(ambiguous.autoLinkedItemIds).toBeUndefined();
      expect(ambiguous.suggestedItems?.length).toBe(2);

      // 4. Explicit relatedItemIds across 2 stages links both; ask_decision does NOT guess stageId when ambiguous
      const explicit = store.publishDocument({
        id: 'doc_b4',
        projectId: project.id,
        topic: 'Reviews',
        title: 'Cross-stage Review',
        summary: 'Summary',
        takeaway: 'Links both tasks explicitly.',
        relatedItemIds: ['itm_b1', 'itm_b2'],
        html: '<main class="page pharos-editorial"><h1>Both stages</h1><div class="kpis"><div class="kpi"><div class="val">2</div><div class="lab">Stages</div></div></div></main>',
      });
      expect(explicit.linkedItemIds).toEqual(['itm_b1', 'itm_b2']);
      expect(explicit.autoLinkedItemIds).toBeUndefined();

      const multiStageDec = store.askDecision({
        id: 'dec_b4',
        projectId: project.id,
        documentId: 'doc_b4',
        title: 'Cross-stage choice?',
        context: 'Spans stg_b1 and stg_b2.',
        options: [
          { id: 'a', label: 'A', summary: 'Option A' },
          { id: 'b', label: 'B', summary: 'Option B' },
        ],
      });
      expect(multiStageDec.stageId).toBeUndefined();
    } finally {
      store.close();
    }
  });

  it('inherits source-document tasks and request reference files when fulfilling requestId and surfaces metadata over MCP', async () => {
    const store = new PharosStore(makeTempDir('pharos-autoconn-req-'));
    const handle = createPharosHttpServer({ store });
    try {
      const { url } = await handle.listen(0, '127.0.0.1');
      const { project } = store.upsertProgress({
        project: { id: 'prj_c', name: 'Project C', summary: 'Request inheritance' },
        items: [
          {
            id: 'itm_c1',
            title: 'Audit numbers',
            kind: 'action',
            status: 'in_progress',
            summary: 'Auditing',
            doneWhen: 'Numbers verified',
            reviewers: ['Claude'],
          },
        ],
      });
      const refFile = store.attachFile({
        id: 'file_c1',
        projectId: project.id,
        name: 'ledger.csv',
        topic: 'Data',
        summary: 'Ledger export',
        contentText: 'a,b\n1,2\n',
      });
      const origDoc = store.publishDocument({
        id: 'doc_c1',
        projectId: project.id,
        topic: 'Briefs',
        title: 'Original Brief',
        summary: 'Original',
        takeaway: 'Initial analysis.',
        relatedItemIds: ['itm_c1'],
        html: '<main class="page pharos-editorial"><h1>Original</h1><div class="kpis"><div class="kpi"><div class="val">1</div><div class="lab">Pass</div></div></div></main>',
      });
      const req = store.createRequest({
        projectId: project.id,
        documentId: origDoc.document.id,
        targetFolder: 'Briefs',
        prompt: 'Follow up with ledger numbers',
        kind: 'update_report',
        referenceFileIds: [refFile.id],
      });

      const mcpRes = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'publish_document',
            arguments: {
              id: 'doc_c2',
              projectId: project.id,
              requestId: req.id,
              topic: 'Briefs',
              title: 'Follow-up Brief',
              summary: 'Follow up',
              takeaway: 'Follow-up linked automatically to task and ledger.',
              html: `<main class="page pharos-editorial"><h1>Follow-up</h1><div class="kpis"><div class="kpi"><div class="val">2</div><div class="lab">Rows</div></div></div><button data-file-id="${refFile.id}">Ledger</button></main>`,
            },
          },
        }),
      });
      expect(mcpRes.status).toBe(200);
      const rawText = await mcpRes.text();
      expect(rawText).toContain('fulfilledRequestId');
      expect(rawText).toContain('autoLinkedItemIds');
      expect(rawText).toContain('itm_c1');
      expect(rawText).toContain('autoLinkedFileIds');
      expect(rawText).toContain(refFile.id);

      // Unknown explicit relatedItemIds fails cleanly with 404
      expect(() =>
        store.publishDocument({
          projectId: project.id,
          topic: 'Briefs',
          title: 'Bad Link',
          summary: 'Bad',
          takeaway: 'Should reject missing item.',
          relatedItemIds: ['itm_does_not_exist'],
          html: '<main class="page pharos-editorial"><h1>Bad</h1><div class="kpis"><div class="kpi"><div class="val">0</div><div class="lab">Bad</div></div></div></main>',
        }),
      ).toThrow(/Item not found in project/);

      // Cross-project ID collision guard returns 409 for both documents and decisions
      const { project: other } = store.upsertProgress({
        project: { id: 'prj_other', name: 'Other', summary: 'Other project' },
      });
      expect(() =>
        store.publishDocument({
          id: 'doc_c1',
          projectId: other.id,
          topic: 'Briefs',
          title: 'Hijack',
          summary: 'Should fail',
          takeaway: 'Cross-project overwrite blocked.',
          html: '<main class="page pharos-editorial"><h1>No</h1></main>',
        }),
      ).toThrow(/belongs to a different project/);

      // askDecision validates documentId in project, re-inherits files on re-point, and clears with null
      const file2 = store.attachFile({
        id: 'file_c2',
        projectId: project.id,
        name: 'v2.csv',
        topic: 'Data',
        summary: 'Version 2',
        contentText: 'x,y\n3,4\n',
      });
      store.publishDocument({
        id: 'doc_c3',
        projectId: project.id,
        topic: 'Briefs',
        title: 'Second Brief',
        summary: 'Second',
        takeaway: 'Uses file_c2.',
        html: `<main class="page pharos-editorial"><h1>Second</h1><div class="kpis"><div class="kpi"><div class="val">1</div><div class="lab">File</div></div></div><button data-file-id="${file2.id}">V2</button></main>`,
      });

      expect(() =>
        store.askDecision({
          projectId: project.id,
          documentId: 'doc_missing',
          title: 'Missing doc?',
          context: 'Should fail 404',
          options: [
            { id: 'a', label: 'A', summary: 'A' },
            { id: 'b', label: 'B', summary: 'B' },
          ],
        }),
      ).toThrow(/Document not found in project/);

      const decC = store.askDecision({
        id: 'dec_c1',
        projectId: project.id,
        documentId: 'doc_c2',
        title: 'Pick version?',
        context: 'Initial doc_c2',
        options: [
          { id: 'a', label: 'A', summary: 'A' },
          { id: 'b', label: 'B', summary: 'B' },
        ],
      });
      expect(decC.sourceFileIds).toEqual([refFile.id]);

      // Re-pointing decision to doc_c3 re-inherits doc_c3's files instead of keeping stale refFile
      const repointed = store.askDecision({
        id: 'dec_c1',
        projectId: project.id,
        documentId: 'doc_c3',
        title: 'Pick version?',
        context: 'Moved to doc_c3',
        options: [
          { id: 'a', label: 'A', summary: 'A' },
          { id: 'b', label: 'B', summary: 'B' },
        ],
      });
      expect(repointed.documentId).toBe('doc_c3');
      expect(repointed.sourceFileIds).toEqual([file2.id]);

      // Passing null explicitly clears documentId and stageId
      const cleared = store.askDecision({
        id: 'dec_c1',
        projectId: project.id,
        documentId: null,
        stageId: null,
        title: 'Pick version?',
        context: 'Detached',
        options: [
          { id: 'a', label: 'A', summary: 'A' },
          { id: 'b', label: 'B', summary: 'B' },
        ],
      });
      expect(cleared.documentId).toBeUndefined();
      expect(cleared.stageId).toBeUndefined();
      expect(cleared.sourceFileIds).toEqual([]);

      // Cross-project decision update guard returns 409
      expect(() =>
        store.askDecision({
          id: 'dec_c1',
          projectId: other.id,
          title: 'Hijack decision',
          context: 'Should fail',
          options: [
            { id: 'a', label: 'A', summary: 'A' },
            { id: 'b', label: 'B', summary: 'B' },
          ],
        }),
      ).toThrow(/belongs to a different project/);
    } finally {
      await handle.close();
      store.close();
    }
  });
});
