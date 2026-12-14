import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  extractReportSectionTitles,
  hashReportHtml,
  type PharosDocument,
  type WorkspaceData,
} from '@pharos/schema';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';

const tempDirs: string[] = [];

function makeTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pharos-slim-test-'));
  tempDirs.push(dir);
  return dir;
}

function rawGet(
  baseUrl: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(path, baseUrl);
    const req = httpRequest(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup failures
    }
  }
});

describe('Slim /api/workspace, gzip compression, on-demand doc fetch & DELETE /api/files', () => {
  it('omits non-board report HTML (>80% reduction), keeps board HTML, preserves htmlHash/sectionTitles, and supports gzip + ?includeHtml=1', async () => {
    const store = new PharosStore(makeTempHome());
    const handle = createPharosHttpServer({ store });
    try {
      const { url } = await handle.listen(0, '127.0.0.1');
      const project = store.createProject({
        id: 'prj_perf',
        name: 'Payload Perf',
        summary: 'Slim payload verification',
      });

      const bigFiller = '<p>' + 'Verified operational telemetry data row. '.repeat(600) + '</p>';
      const reportHtml = `<!doctype html><html><body><main class="page pharos-editorial">
        <h1>Quarterly Telemetry Audit</h1>
        <section class="sec" data-section="Executive Summary"><h2>Executive Summary</h2>${bigFiller}</section>
        <section class="sec" data-section="Cost Breakdown &amp; Risks"><h2>Cost Breakdown &amp; Risks</h2>${bigFiller}</section>
      </main></body></html>`;

      let publishedHeavyHtml = '';
      for (let i = 0; i < 6; i++) {
        const pub = store.publishDocument({
          id: `doc_heavy_${i}`,
          projectId: project.id,
          topic: 'Audits',
          title: `Heavy Report ${i}`,
          summary: `Heavy report summary ${i}`,
          takeaway: `Takeaway for heavy report ${i}`,
          html: reportHtml,
        });
        if (i === 0) publishedHeavyHtml = pub.document.html;
      }

      const boardHtml = `<main class="page pharos-editorial"><h1>Release Map</h1><svg viewBox="0 0 100 20"></svg>
        <script type="application/pharos-board+json">{"title":"Release Map","nodes":[{"id":"g","label":"Ship","kind":"goal"}],"edges":[]}</script>
      </main>`;
      store.publishDocument({
        id: 'doc_board_1',
        projectId: project.id,
        topic: 'Boards',
        kind: 'board',
        title: 'Release Board',
        summary: 'Map board',
        takeaway: 'Visual release board',
        html: boardHtml,
      });

      // Compare raw full payload vs raw slim payload
      const fullRes = await rawGet(url, '/api/workspace?includeHtml=1', { 'Accept-Encoding': 'identity' });
      const slimRes = await rawGet(url, '/api/workspace', { 'Accept-Encoding': 'identity' });
      expect(fullRes.status).toBe(200);
      expect(slimRes.status).toBe(200);
      expect(slimRes.headers['content-encoding']).toBeUndefined();

      const reduction = 1 - slimRes.body.byteLength / fullRes.body.byteLength;
      expect(reduction).toBeGreaterThan(0.8);

      const slimWs = JSON.parse(slimRes.body.toString('utf-8')) as WorkspaceData;
      const heavyDoc = slimWs.documents.find((d) => d.id === 'doc_heavy_0')!;
      expect(heavyDoc.html).toBe('');
      expect(heavyDoc.htmlOmitted).toBe(true);
      expect(heavyDoc.htmlHash).toBe(hashReportHtml(publishedHeavyHtml));
      expect(heavyDoc.sectionTitles).toEqual(extractReportSectionTitles(publishedHeavyHtml));
      expect(heavyDoc.sectionTitles).toEqual(['Executive Summary', 'Cost Breakdown & Risks']);

      // Board document stays inline for instant map rendering
      const boardDoc = slimWs.documents.find((d) => d.id === 'doc_board_1')!;
      expect(boardDoc.html).toContain('application/pharos-board+json');
      expect(boardDoc.htmlOmitted).toBeUndefined();

      // Explicit ?slim=0 returns full HTML
      const slimZero = await rawGet(url, '/api/workspace?slim=0', { 'Accept-Encoding': 'identity' });
      const fullWs = JSON.parse(slimZero.body.toString('utf-8')) as WorkspaceData;
      expect(fullWs.documents.find((d) => d.id === 'doc_heavy_0')?.html).toContain('Quarterly Telemetry Audit');

      // Gzip compression works when Accept-Encoding: gzip is sent, and respects gzip;q=0
      const gzRes = await rawGet(url, '/api/workspace', { 'Accept-Encoding': 'gzip, deflate' });
      expect(gzRes.status).toBe(200);
      expect(gzRes.headers['content-encoding']).toBe('gzip');
      expect(gzRes.headers['vary']).toBe('Accept-Encoding');
      expect(gzRes.body.byteLength).toBeLessThan(slimRes.body.byteLength);
      const decompressed = JSON.parse(gunzipSync(gzRes.body).toString('utf-8')) as WorkspaceData;
      expect(decompressed.documents).toHaveLength(7);

      const gzRejected = await rawGet(url, '/api/workspace', { 'Accept-Encoding': 'gzip;q=0, identity' });
      expect(gzRejected.headers['content-encoding']).toBeUndefined();

      // On-demand single document fetch returns full HTML + hash + sectionTitles
      const singleRes = await fetch(`${url}/api/documents/doc_heavy_0`);
      expect(singleRes.status).toBe(200);
      const { document } = (await singleRes.json()) as { document: PharosDocument };
      expect(document.html).toContain('Quarterly Telemetry Audit');
      expect(document.htmlOmitted).toBeUndefined();
      expect(document.htmlHash).toBe(hashReportHtml(publishedHeavyHtml));
      expect(document.sectionTitles).toEqual(['Executive Summary', 'Cost Breakdown & Risks']);

      // Unknown document returns 404
      expect((await fetch(`${url}/api/documents/doc_missing`)).status).toBe(404);

      // listInbox works via slim projection with notes preserved
      store.addDocumentComment('doc_heavy_0', { body: 'Check section 2 numbers', to: 'owner' }, 'claude');
      const inbox = store.listInbox({ projectId: project.id });
      expect(inbox.openNoteCount).toBe(1);
      expect(inbox.notes[0]?.targetTitle).toBe('Heavy Report 0');
    } finally {
      await handle.close();
      store.close();
    }
  });

  it('enforces confirm=1 on DELETE /api/files/:id, cleans references and unreferenced disk bytes safely', async () => {
    const store = new PharosStore(makeTempHome());
    const handle = createPharosHttpServer({ store });
    try {
      const { url } = await handle.listen(0, '127.0.0.1');
      const project = store.createProject({
        id: 'prj_files',
        name: 'File Cleanup',
        summary: 'Test safe owner file delete',
      });

      const file = store.attachFile({
        id: 'file_cleanup_1',
        projectId: project.id,
        topic: 'Proofs',
        name: 'receipt.txt',
        summary: 'Sample proof file',
        contentText: 'Invoice #1042 paid in full.',
      });
      const storedOnDisk = store.getStoredFileDescriptor(file.id).absPath!;
      expect(existsSync(storedOnDisk)).toBe(true);

      store.upsertProgress({
        project: { id: project.id },
        items: [
          {
            id: 'itm_file_ref',
            title: 'Verify receipt',
            kind: 'action',
            status: 'open',
            summary: 'Check invoice receipt',
            doneWhen: 'Receipt verified',
            reviewers: ['Claude'],
            evidenceFileIds: [file.id],
          },
        ],
      });
      const pub = store.publishDocument({
        id: 'doc_file_ref',
        projectId: project.id,
        topic: 'Proofs',
        title: 'Receipt Audit',
        summary: 'Audit with source file',
        takeaway: 'Receipt confirmed.',
        sourceFileIds: [file.id],
        html: `<main class="page pharos-editorial"><h1>Audit</h1><button type="button" data-file-id="${file.id}">receipt.txt</button></main>`,
      });
      const dec = store.askDecision({
        id: 'dec_file_ref',
        projectId: project.id,
        documentId: pub.document.id,
        title: 'Approve invoice?',
        context: 'Invoice check',
        sourceFileIds: [file.id],
        options: [
          { id: 'yes', label: 'Yes', summary: 'Approve' },
          { id: 'no', label: 'No', summary: 'Hold' },
        ],
      });
      const req = store.createRequest({
        projectId: project.id,
        targetFolder: 'Proofs',
        prompt: 'Check receipt',
        referenceFileIds: [file.id],
      });

      // Without confirm=1 -> 428 Precondition Required
      const noConfirm = await fetch(`${url}/api/files/${file.id}`, { method: 'DELETE' });
      expect(noConfirm.status).toBe(428);
      expect(existsSync(storedOnDisk)).toBe(true);

      // With confirm=1 -> 200 OK, DB references & disk bytes cleaned
      const delRes = await fetch(`${url}/api/files/${file.id}?confirm=1`, { method: 'DELETE' });
      expect(delRes.status).toBe(200);
      expect(await delRes.json()).toEqual({
        deletedFileId: file.id,
        projectId: project.id,
      });

      expect(existsSync(storedOnDisk)).toBe(false);
      const wsAfter = store.getWorkspace({ slim: true });
      expect(wsAfter.files.find((f) => f.id === file.id)).toBeUndefined();
      expect(wsAfter.items.find((i) => i.id === 'itm_file_ref')?.evidenceFileIds).toEqual([]);
      expect(wsAfter.documents.find((d) => d.id === pub.document.id)?.sourceFileIds).toEqual([]);
      expect(wsAfter.decisions.find((d) => d.id === dec.id)?.sourceFileIds).toEqual([]);
      expect(wsAfter.requests.find((r) => r.id === req.id)?.referenceFileIds).toEqual([]);

      // Second delete -> 404
      expect((await fetch(`${url}/api/files/${file.id}?confirm=1`, { method: 'DELETE' })).status).toBe(404);
    } finally {
      await handle.close();
      store.close();
    }
  });
});
