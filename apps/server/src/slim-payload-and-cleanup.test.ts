import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough } from 'node:stream';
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

      // Oversized (>150 KB) report carrying a legacy board block (<script id="pharos-board" type="application/json">)
      // Plus literal prose containing data-section="fake" (must NOT match as a real section attribute!)
      const legacyOversizedBoardHtml = `<main class="page pharos-editorial">
        <h1>Legacy Embedded Board</h1>
        <h2><span class="sec-num">1</span>Caf&eacute; Owner&rsquo;s <code>Run</code>book &mdash; &euro;10</h2>
        <p>Literal prose mentioning data-section="NotARealSection" must never be parsed as an attribute.</p>
        <p>${'Oversized filler content for board report. '.repeat(4000)}</p>
        <script id="pharos-board" type="application/json">{"title":"Legacy Map","nodes":[{"id":"a","label":"Legacy Goal","kind":"goal"}],"edges":[]}</script>
      </main>`;
      store.publishDocument({
        id: 'doc_board_legacy_big',
        projectId: project.id,
        topic: 'Audits',
        kind: 'report',
        title: 'Legacy Big Board Report',
        summary: 'Report with embedded legacy board',
        takeaway: 'Legacy board stays discoverable even when >150 KB HTML is slimmed.',
        html: legacyOversizedBoardHtml,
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

      // Both modern and oversized legacy boards stay discoverable via hasBoard + boardJson while omitting full HTML
      const boardDoc = slimWs.documents.find((d) => d.id === 'doc_board_1')!;
      expect(boardDoc.html).toBe('');
      expect(boardDoc.htmlOmitted).toBe(true);
      expect(boardDoc.hasBoard).toBe(true);
      expect(boardDoc.boardJson).toContain('"Release Map"');

      const legacyBoardDoc = slimWs.documents.find((d) => d.id === 'doc_board_legacy_big')!;
      expect(legacyBoardDoc.html).toBe('');
      expect(legacyBoardDoc.htmlOmitted).toBe(true);
      expect(legacyBoardDoc.hasBoard).toBe(true);
      expect(legacyBoardDoc.boardJson).toContain('"Legacy Map"');
      expect(legacyBoardDoc.sectionTitles).toEqual(['1Café Owner’s Runbook — €10']);

      // Fail-closed snapshot protection: replaceWorkspace refuses slim documents so HTML is never lost
      expect(() => store.replaceWorkspace(slimWs)).toThrow(/slim\/omitted document HTML/i);

      // Explicit ?slim=0 returns full HTML
      const slimZero = await rawGet(url, '/api/workspace?slim=0', { 'Accept-Encoding': 'identity' });
      const fullWs = JSON.parse(slimZero.body.toString('utf-8')) as WorkspaceData;
      expect(fullWs.documents.find((d) => d.id === 'doc_heavy_0')?.html).toContain('Quarterly Telemetry Audit');

      // Async gzip compression works for explicit gzip and wildcard *, and respects q=0
      const gzRes = await rawGet(url, '/api/workspace', { 'Accept-Encoding': 'gzip, deflate' });
      expect(gzRes.status).toBe(200);
      expect(gzRes.headers['content-encoding']).toBe('gzip');
      expect(gzRes.headers['vary']).toBe('Accept-Encoding');
      expect(gzRes.body.byteLength).toBeLessThan(slimRes.body.byteLength);
      const decompressed = JSON.parse(gunzipSync(gzRes.body).toString('utf-8')) as WorkspaceData;
      expect(decompressed.documents).toHaveLength(8);

      const gzWildcard = await rawGet(url, '/api/workspace', { 'Accept-Encoding': '*' });
      expect(gzWildcard.headers['content-encoding']).toBe('gzip');

      const gzWildcardOff = await rawGet(url, '/api/workspace', { 'Accept-Encoding': '*;q=0' });
      expect(gzWildcardOff.headers['content-encoding']).toBeUndefined();

      const gzRejected = await rawGet(url, '/api/workspace', { 'Accept-Encoding': 'gzip;q=0, *' });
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
        kind: 'question',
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

  it('filters GET /api/search by state and updatedAfter before applying limit so eligible matches are never truncated', async () => {
    const home = makeTempHome();
    const store = new PharosStore(home);
    const handle = createPharosHttpServer({ store });
    try {
      const { url } = await handle.listen(0, '127.0.0.1');
      const project = store.createProject({
        name: 'Filter Scale',
        summary: 'Server-side state & date filtering before limit',
      });
      const oldDate = '2026-01-10T10:00:00.000Z';
      const cutoffDate = '2026-06-01T00:00:00.000Z';

      store.upsertProgress({
        project: { id: project.id },
        items: [
          ...Array.from({ length: 110 }, (_, idx) => ({
            id: `itm_done_${idx}`,
            title: `Zebra checklist ${idx}`,
            kind: 'milestone' as const,
            status: 'done' as const,
            summary: 'Completed older item',
            createdAt: oldDate,
            doneAt: oldDate,
          })),
          {
            id: 'itm_open_old',
            title: 'Zebra stale open task',
            kind: 'action' as const,
            status: 'open' as const,
            summary: 'Open item backdated before cutoff',
            doneWhen: 'Verified',
            reviewers: ['Claude'],
          },
          {
            id: 'itm_open_target',
            title: 'Zebra target task',
            kind: 'action' as const,
            status: 'open' as const,
            summary: 'Active recent open match',
            doneWhen: 'Verified',
            reviewers: ['Claude'],
          },
        ],
      });

      // Independently backdate updated_at in SQLite so updatedAfter is verified against real timestamps
      const rawDb = new DatabaseSync(join(home, 'pharos.db'));
      try {
        rawDb
          .prepare("UPDATE items SET updated_at = ? WHERE id LIKE 'itm_done_%' OR id = 'itm_open_old'")
          .run(oldDate);
      } finally {
        rawDb.close();
      }

      const searchOpenRecent = await fetch(
        `${url}/api/search?q=zebra&state=open&updatedAfter=${encodeURIComponent(cutoffDate)}&limit=5`,
      );
      expect(searchOpenRecent.status).toBe(200);
      const body = (await searchOpenRecent.json()) as {
        total: number;
        results: Array<{ id: string }>;
      };
      expect(body.total).toBe(1);
      expect(body.results.map((r) => r.id)).toEqual(['itm_open_target']);

      // updatedAfter alone (without state filter) also skips all 111 backdated items
      const searchDateOnly = await fetch(
        `${url}/api/search?q=zebra&updatedAfter=${encodeURIComponent(cutoffDate)}&limit=5`,
      );
      expect(searchDateOnly.status).toBe(200);
      const dateBody = (await searchDateOnly.json()) as {
        total: number;
        results: Array<{ id: string }>;
      };
      expect(dateBody.total).toBe(1);
      expect(dateBody.results.map((r) => r.id)).toEqual(['itm_open_target']);

      // Invalid state / updatedAfter rejected cleanly with 400
      expect((await fetch(`${url}/api/search?q=zebra&state=bogus`)).status).toBe(400);
      expect((await fetch(`${url}/api/search?q=zebra&updatedAfter=not-a-date`)).status).toBe(400);
    } finally {
      await handle.close();
      store.close();
    }
  });

  it('matches DOMParser section extraction for quoted attributes containing >, embedded attr text, hex entities, and case-sensitive arrows', () => {
    expect(
      extractReportSectionTitles('<section data-section="A > B"><h2>Other</h2></section>'),
    ).toEqual(['A > B']);

    expect(
      extractReportSectionTitles(
        `<section title='See data-section="Example" syntax'><h2>Real heading</h2></section>`,
      ),
    ).toEqual(['Real heading']);

    expect(
      extractReportSectionTitles('<h2>Caf&#xE9; &amp; &rArr; &rarr; Tea</h2>'),
    ).toEqual(['Café & ⇒ → Tea']);

    expect(
      extractReportSectionTitles(
        '<nav><section data-section="Nav Skip"></section></nav><section data-section="Kept &mdash; &euro;50"></section>',
      ),
    ).toEqual(['Kept — €50']);
  });

  it('rejects in-flight writeStoredFileContent with 404 and leaves no restored or temp bytes when deleteFile races mid-upload', async () => {
    const home = makeTempHome();
    const store = new PharosStore(home);
    try {
      const project = store.createProject({
        name: 'Upload Race',
        summary: 'Verify concurrent deleteFile vs writeStoredFileContent',
      });
      const attached = store.attachFile({
        id: 'file_race_1',
        projectId: project.id,
        topic: 'Media',
        name: 'clip.bin',
        summary: 'Streaming upload target',
        locationType: 'attached',
      });

      const stream = new PassThrough();
      const uploadPromise = store.writeStoredFileContent(attached.id, stream, {
        mimeType: 'application/octet-stream',
      });

      // Emit first chunk so temp file is created and stream is active
      stream.write(Buffer.from('chunk-1-'));
      await new Promise((r) => setTimeout(r, 20));

      // Delete the file while the upload is still in flight
      store.deleteFile(attached.id);

      // Finish the stream
      stream.end(Buffer.from('chunk-2'));

      await expect(uploadPromise).rejects.toMatchObject({ statusCode: 404 });

      // Neither final file nor temporary upload file may remain on disk
      const projectFilesDir = join(home, 'files', project.id);
      if (existsSync(projectFilesDir)) {
        expect(readdirSync(projectFilesDir)).toEqual([]);
      }
      expect(store.getWorkspace({ slim: true }).files.find((f) => f.id === attached.id)).toBeUndefined();
      // Keep dirname import used cleanly if needed
      expect(dirname(projectFilesDir)).toBe(join(home, 'files'));
    } finally {
      store.close();
    }
  });

  it('rejects old in-flight upload with 404 when the file is deleted and recreated with the same ID', async () => {
    const home = makeTempHome();
    const store = new PharosStore(home);
    try {
      const project = store.createProject({
        name: 'Recreate Race',
        summary: 'Ensure deleted upload never overwrites a replacement attachment reusing the same ID',
      });
      store.attachFile({
        id: 'file_reused_1',
        projectId: project.id,
        topic: 'Media',
        name: 'note.txt',
        summary: 'Original attachment',
        locationType: 'attached',
      });

      const oldStream = new PassThrough();
      const oldUpload = store.writeStoredFileContent('file_reused_1', oldStream, {
        mimeType: 'text/plain',
      });

      oldStream.write(Buffer.from('old-'));
      await new Promise((r) => setTimeout(r, 20));

      // Delete original attachment and immediately recreate with the EXACT same ID
      store.deleteFile('file_reused_1');
      store.attachFile({
        id: 'file_reused_1',
        projectId: project.id,
        topic: 'Media',
        name: 'note.txt',
        summary: 'Replacement attachment',
        contentText: 'REPLACEMENT',
      });

      oldStream.end(Buffer.from('bytes'));

      await expect(oldUpload).rejects.toMatchObject({ statusCode: 404 });

      // Replacement content on disk must remain completely untouched and no tmp files left behind
      const content = store.getStoredFileContent('file_reused_1');
      expect(content.buffer.toString('utf-8')).toBe('REPLACEMENT');
      const projectFilesDir = join(home, 'files', project.id);
      const entries = readdirSync(projectFilesDir);
      expect(entries.some((name) => name.includes('.tmp-'))).toBe(false);
    } finally {
      store.close();
    }
  });

  it('supports idempotent explicit { pinned: boolean } and legacy toggle on POST /api/documents/:id/pin', async () => {
    const store = new PharosStore(makeTempHome());
    const handle = createPharosHttpServer({ store });
    try {
      const { url } = await handle.listen(0, '127.0.0.1');
      const project = store.createProject({ name: 'Pin API', summary: 'Test idempotent pin' });
      const pub = store.publishDocument({
        id: 'doc_pin_api',
        projectId: project.id,
        topic: 'Notes',
        title: 'Pin Target',
        summary: 'Summary',
        takeaway: 'Takeaway',
        html: '<main><h1>Pin Target</h1></main>',
      });
      expect(pub.document.pinned).toBe(false);

      // Legacy empty POST toggles false -> true
      const toggle1 = await fetch(`${url}/api/documents/${pub.document.id}/pin`, { method: 'POST' });
      expect(toggle1.status).toBe(200);
      expect(((await toggle1.json()) as { document: { pinned: boolean } }).document.pinned).toBe(true);

      // Explicit { pinned: false } unpins idempotently even when called twice
      for (let i = 0; i < 2; i++) {
        const res = await fetch(`${url}/api/documents/${pub.document.id}/pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pinned: false }),
        });
        expect(res.status).toBe(200);
        expect(((await res.json()) as { document: { pinned: boolean } }).document.pinned).toBe(false);
      }

      // Invalid non-boolean or non-object/unknown-key pin payloads return 400 without mutating state
      for (const invalidBody of ['false', 'null', '[]', '{"pin":false}', '{"pinned":"nope"}']) {
        const bad = await fetch(`${url}/api/documents/${pub.document.id}/pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: invalidBody,
        });
        expect(bad.status).toBe(400);
        expect(store.getWorkspace({ slim: true }).documents.find((d) => d.id === pub.document.id)?.pinned).toBe(false);
      }
    } finally {
      await handle.close();
      store.close();
    }
  });
});
