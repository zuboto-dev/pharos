import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterEach, describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';
import { mergeImpulseEmbedIntoReportHtml } from './impulse.js';
import { createPharosMcpServer } from './mcp.js';
import {
  LocalReportUploadStore,
  readReportUploadStream,
  type ReportUploadStore,
} from './report-uploads.js';
import { runTranscriptAudit } from './transcript-audit.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

function sha256Hex(content: string | Buffer): string {
  return typeof content === 'string'
    ? createHash('sha256').update(content, 'utf8').digest('hex')
    : createHash('sha256').update(content).digest('hex');
}

async function startAuthServer(opts?: {
  authToken?: string;
  reportUploadStore?: ReportUploadStore;
}) {
  const dir = mkdtempSync(join(tmpdir(), 'pharos-report-upload-test-'));
  const store = new PharosStore(dir);
  const token = opts?.authToken ?? 'secret-staged-html-token';
  const srv = createPharosHttpServer({
    store,
    authToken: token,
    authScope: 'all',
    ...(opts?.reportUploadStore ? { reportUploadStore: opts.reportUploadStore } : {}),
  });
  const bound = await srv.listen(0, '127.0.0.1');
  cleanups.push(async () => {
    await srv.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, store, baseUrl: bound.url, token, srv };
}

async function callMcpTool(
  baseUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string; json?: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  expect(res.status).toBe(200);
  const raw = await res.text();
  const dataLine = raw
    .split('\n')
    .find((line) => line.startsWith('data: '));
  const payload = JSON.parse(dataLine ? dataLine.slice(6) : raw) as {
    result?: { isError?: boolean; content?: Array<{ text?: string }> };
    error?: { message?: string };
  };
  if (payload.error) {
    return { isError: true, text: payload.error.message ?? 'MCP error' };
  }
  const text = payload.result?.content?.[0]?.text ?? '';
  let json: Record<string, unknown> | undefined;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = undefined;
  }
  return { isError: Boolean(payload.result?.isError), text, json };
}

async function listMcpTools(baseUrl: string, token: string) {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    }),
  });
  expect(res.status).toBe(200);
  const raw = await res.text();
  const dataLine = raw
    .split('\n')
    .find((line) => line.startsWith('data: '));
  const payload = JSON.parse(dataLine ? dataLine.slice(6) : raw) as {
    result: { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> };
  };
  return payload.result.tools;
}

function makeLargeImpulseReport(versionTag: string, paddingBytes = 250_000): {
  html: string;
  byteLength: number;
  sha256: string;
  impulseHash: string;
} {
  const template = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Large Interactive Brief</title>
  <style>
    body { color: var(--ink); }
    <!-- pharos:impulse-styles -->
  </style>
</head>
<body>
<main class="page pharos-editorial">
  <h1>Large Interactive Brief</h1>
  <p class="lead">Staged HTML upload delivers a 260 KB interactive Impulse player without LLM tool-call bloat.</p>
  <div class="kpis">
    <div class="kpi"><span class="val">7</span><span class="lab">MCP tools</span></div>
    <div class="kpi"><span class="val">0</span><span class="lab">New tables</span></div>
  </div>
  <!-- pharos:impulse walkthrough -->
  <section class="sec" data-section="Architecture Verdict">
    <h2><span class="sec-num">2</span>Architecture Verdict</h2>
    <p>Separating temporary HTML upload from authenticated MCP publication keeps authorization clean.</p>
  </section>
</main>
<!-- pharos:impulse-scripts -->
</body>
</html>`;

  const filler = 'x'.repeat(paddingBytes);
  const bundle = {
    mountId: 'imp',
    css: '.imp-wrap { margin: 12px 0; }',
    markup: `<div id="imp_wrap" class="imp-wrap"><div id="imp_stage">${versionTag}</div></div>`,
    script: `(function(){ const DATA = {"audioSrc":"./narration.mp3","ver":"${versionTag}","pad":"${filler}"}; window.__IMP_VER = DATA.ver; })();`,
  };
  const merged = mergeImpulseEmbedIntoReportHtml(template, bundle, {
    audioFileId: 'file_imp_audio',
    posterFileId: 'file_imp_poster',
  });
  return {
    html: merged.html,
    byteLength: merged.byteLength,
    sha256: merged.sha256,
    impulseHash: merged.impulseHash,
  };
}

describe('Staged report HTML upload & authenticated MCP finalization', () => {
  it('preserves exactly 7 MCP tools with an object inputSchema for publish_document', async () => {
    const { baseUrl, token } = await startAuthServer();
    const tools = await listMcpTools(baseUrl, token);
    expect(tools).toHaveLength(7);
    const pub = tools.find((t) => t.name === 'publish_document');
    expect(pub).toBeDefined();
    expect(pub!.inputSchema.type).toBe('object');
    const props = pub!.inputSchema.properties as Record<string, unknown>;
    expect(props.prepareHtmlUpload).toBeDefined();
    expect(props.htmlUploadId).toBeDefined();
    expect(props.html).toBeDefined();
    expect(props.parentDocumentId).toBeDefined();
    expect(props.sortOrder).toBeDefined();
    expect(props.supersededBy).toBeDefined();
  });

  it('propagates wiki metadata through staged uploads and distinguishes omitted fields from null on retries', async () => {
    const { store, baseUrl, token } = await startAuthServer();
    store.upsertProgress({
      project: {
        id: 'prj_wiki_upload',
        name: 'Uploaded Handbook',
        summary: 'Staged wiki metadata',
      },
    });
    const html =
      '<main class="page pharos-editorial"><h1>Release checklist</h1><p>Review the delivery checks before releasing a change.</p></main>';
    const metadata = {
      projectId: 'prj_wiki_upload',
      topic: 'Delivery',
      title: 'Release checklist',
      summary: 'The release checklist and its replacement.',
      takeaway: 'Review the checklist before releasing a change.',
    };
    for (const id of ['doc_upload_parent', 'doc_upload_replacement']) {
      const published = await callMcpTool(baseUrl, token, 'publish_document', {
        ...metadata,
        id,
        title: id === 'doc_upload_parent' ? 'Release handbook' : 'Current release guidance',
        html,
      });
      expect(published.isError, published.text).toBe(false);
    }

    const publishStaged = async (fields: Record<string, unknown>, id?: string) => {
      const prepared = await callMcpTool(baseUrl, token, 'publish_document', {
        projectId: metadata.projectId,
        ...(id ? { id } : {}),
        prepareHtmlUpload: { byteLength: Buffer.byteLength(html), sha256: sha256Hex(html) },
      });
      expect(prepared.isError, prepared.text).toBe(false);
      const put = await fetch(String(prepared.json?.htmlUploadUrl), {
        method: 'PUT',
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
        body: html,
      });
      expect(put.status).toBe(200);
      const args = {
        ...metadata,
        id: String(prepared.json?.documentId),
        htmlUploadId: String(prepared.json?.htmlUploadId),
        ...fields,
      };
      const published = await callMcpTool(baseUrl, token, 'publish_document', args);
      expect(published.isError, published.text).toBe(false);
      return { args, document: published.json?.document as Record<string, unknown> };
    };

    const links = {
      parentDocumentId: 'doc_upload_parent',
      supersededBy: 'doc_upload_replacement',
      sortOrder: 8,
    };
    const created = await publishStaged(links);
    expect(created.document).toMatchObject(links);
    const updated = await publishStaged({}, String(created.document.id));
    expect(updated.document).toMatchObject(links);
    const retry = await callMcpTool(baseUrl, token, 'publish_document', updated.args);
    expect(retry.isError, retry.text).toBe(false);
    expect(retry.json?.document).toMatchObject(links);

    for (const changed of [
      { parentDocumentId: null },
      { supersededBy: null },
      { sortOrder: null },
    ]) {
      const conflict = await callMcpTool(baseUrl, token, 'publish_document', {
        ...updated.args,
        ...changed,
      });
      expect(conflict.isError, JSON.stringify(changed)).toBe(true);
      expect(conflict.text).toMatch(/already finalized/i);
    }

    const cleared = await publishStaged(
      {
        parentDocumentId: null,
        supersededBy: null,
        sortOrder: null,
      },
      String(created.document.id),
    );
    expect(cleared.document).toMatchObject({
      parentDocumentId: null,
      supersededBy: null,
      sortOrder: 0,
    });
    const response = await fetch(`${baseUrl}/api/documents/${String(created.document.id)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    expect(
      ((await response.json()) as { document: Record<string, unknown> }).document,
    ).toMatchObject({ parentDocumentId: null, supersededBy: null, sortOrder: 0 });
  });

  it('publishes and updates a ~260 KB Impulse report via 3-step staged upload without shell auth token and surfaces Impulse diffs', async () => {
    const { dir, store, baseUrl, token } = await startAuthServer();
    store.upsertProgress({
      project: { id: 'prj_stage', name: 'Staged Lab', summary: 'Large report publishing test' },
    });
    store.attachFile({
      id: 'file_imp_audio',
      projectId: 'prj_stage',
      name: 'narration.mp3',
      topic: 'Briefs',
      fileType: 'audio',
      summary: 'Narration audio',
      contentBase64: Buffer.from('ID3fake-mp3').toString('base64'),
    });
    store.attachFile({
      id: 'file_imp_poster',
      projectId: 'prj_stage',
      name: 'poster.jpg',
      topic: 'Briefs',
      fileType: 'image',
      summary: '16:9 poster',
      contentBase64: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64'),
    });

    const v1 = makeLargeImpulseReport('walkthrough-v1', 250_000);
    expect(v1.byteLength).toBeGreaterThan(250_000);

    // Step 1: Authenticated MCP prepare (creates NO DB row yet)
    const prep1 = await callMcpTool(baseUrl, token, 'publish_document', {
      projectId: 'prj_stage',
      prepareHtmlUpload: { byteLength: v1.byteLength, sha256: v1.sha256 },
    });
    expect(prep1.isError).toBe(false);
    expect(prep1.json?.status).toBe('awaiting_upload');
    expect(prep1.json?.published).toBe(false);
    const uploadId1 = String(prep1.json?.htmlUploadId);
    const reservedDocId = String(prep1.json?.documentId);
    const uploadUrl1 = String(prep1.json?.htmlUploadUrl);
    expect(uploadUrl1).toContain(`/api/report-uploads/${uploadId1}?ut=`);
    expect(store.getProjectSnapshot('prj_stage').documents).toHaveLength(0);

    // Finalizing before PUT fails cleanly with 409 semantics
    const premature = await callMcpTool(baseUrl, token, 'publish_document', {
      projectId: 'prj_stage',
      id: reservedDocId,
      topic: 'Briefs',
      title: 'Large Interactive Brief',
      summary: 'Test summary',
      takeaway: 'Main conclusion without premature write.',
      htmlUploadId: uploadId1,
    });
    expect(premature.isError).toBe(true);
    expect(premature.text).toMatch(/has not completed yet/i);

    // Step 2: Shell HTTP PUT WITHOUT Authorization header (signed single-use ?ut= grant only!)
    const put1 = await fetch(uploadUrl1, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
      body: v1.html,
    });
    expect(put1.status).toBe(200);
    const put1Json = (await put1.json()) as Record<string, unknown>;
    expect(put1Json).toEqual({
      status: 'uploaded',
      htmlUploadId: uploadId1,
      byteLength: v1.byteLength,
      sha256: v1.sha256,
      published: false,
    });
    // Still NOT committed to SQLite until authenticated MCP finalize
    expect(store.getProjectSnapshot('prj_stage').documents).toHaveLength(0);

    // Immediate replay of consumed PUT URL fails with 401
    const replayPut = await fetch(uploadUrl1, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
      body: v1.html,
    });
    expect(replayPut.status).toBe(401);

    // Step 3: Authenticated MCP finalize commits atomically and returns standard publish_document result
    const fin1 = await callMcpTool(baseUrl, token, 'publish_document', {
      projectId: 'prj_stage',
      id: reservedDocId,
      topic: 'Briefs',
      title: 'Large Interactive Brief',
      summary: 'Staged 260 KB Impulse report',
      takeaway: 'Interactive Impulse player uploaded cleanly without shell token or MCP bloat.',
      htmlUploadId: uploadId1,
      agent: 'gemini',
    });
    expect(fin1.isError).toBe(false);
    const doc1 = fin1.json?.document as {
      id: string;
      revisionNumber: number;
      sourceFileIds: string[];
      lastViewedAt?: unknown;
    };
    expect(doc1.id).toBe(reservedDocId);
    expect(doc1.revisionNumber).toBe(1);
    expect(doc1.sourceFileIds).toEqual(expect.arrayContaining(['file_imp_audio', 'file_imp_poster']));
    expect(doc1.lastViewedAt).toBeUndefined();

    // Temp staged file is deleted immediately after finalize (inside per-instance subdir)
    const stagingBaseDir = join(dir, 'tmp', 'report-uploads');
    const leftoverHtmlFiles = existsSync(stagingBaseDir)
      ? readdirSync(stagingBaseDir).flatMap((sub) => {
          const p = join(stagingBaseDir, sub);
          return existsSync(p) && sub.startsWith('inst-') ? readdirSync(p) : [];
        })
      : [];
    expect(leftoverHtmlFiles).toEqual([]);

    // Exact network-retry with same htmlUploadId + metadata (even omitting `id`) returns cached receipt idempotently
    const retry1 = await callMcpTool(baseUrl, token, 'publish_document', {
      projectId: 'prj_stage',
      topic: 'Briefs',
      title: 'Large Interactive Brief',
      summary: 'Staged 260 KB Impulse report',
      takeaway: 'Interactive Impulse player uploaded cleanly without shell token or MCP bloat.',
      htmlUploadId: uploadId1,
      agent: 'gemini',
    });
    expect(retry1.isError).toBe(false);
    expect((retry1.json?.document as { id: string; revisionNumber: number }).id).toBe(reservedDocId);
    expect((retry1.json?.document as { revisionNumber: number }).revisionNumber).toBe(1);

    // Mismatched metadata retry against an already-committed htmlUploadId returns conflict
    const badRetry = await callMcpTool(baseUrl, token, 'publish_document', {
      projectId: 'prj_stage',
      id: reservedDocId,
      topic: 'Briefs',
      title: 'Different Title',
      summary: 'Staged 260 KB Impulse report',
      takeaway: 'Interactive Impulse player uploaded cleanly without shell token or MCP bloat.',
      htmlUploadId: uploadId1,
      agent: 'gemini',
    });
    expect(badRetry.isError).toBe(true);
    expect(badRetry.text).toMatch(/already finalized/i);

    // Step 4: Update report with a new Impulse walkthrough (v2); owner viewing in between must NOT cause 409!
    const v2 = makeLargeImpulseReport('walkthrough-v2', 250_000);
    const prep2 = await callMcpTool(baseUrl, token, 'publish_document', {
      projectId: 'prj_stage',
      id: reservedDocId,
      prepareHtmlUpload: { byteLength: v2.byteLength, sha256: v2.sha256 },
    });
    expect(prep2.isError).toBe(false);
    const uploadId2 = String(prep2.json?.htmlUploadId);
    const uploadUrl2 = String(prep2.json?.htmlUploadUrl);

    // Owner opens the report while agent is uploading — read-state must NOT conflict!
    store.markDocumentViewed(reservedDocId, 1);

    const put2 = await fetch(uploadUrl2, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
      body: v2.html,
    });
    expect(put2.status).toBe(200);

    const fin2 = await callMcpTool(baseUrl, token, 'publish_document', {
      projectId: 'prj_stage',
      id: reservedDocId,
      topic: 'Briefs',
      title: 'Large Interactive Brief',
      summary: 'Updated 260 KB Impulse report',
      takeaway: 'Interactive Impulse player uploaded cleanly without shell token or MCP bloat.',
      htmlUploadId: uploadId2,
      agent: 'gemini',
    });
    expect(fin2.isError).toBe(false);
    expect((fin2.json?.document as { revisionNumber: number }).revisionNumber).toBe(2);

    // Structural revision diff explicitly detects the updated Impulse walkthrough!
    const diffRes = store.getDocumentRevisionDiff(reservedDocId, { fromRevision: 1, toRevision: 2 });
    expect(diffRes.diff.hasChanges).toBe(true);
    expect(diffRes.diff.sections).toHaveLength(1);
    expect(diffRes.diff.sections[0]!.title).toBe('Video Walkthrough');
    expect(diffRes.diff.sections[0]!.preview).toBe('Interactive walkthrough updated');

    // Served report route signs the embedded audio/poster media cleanly
    const reportRes = await fetch(`${baseUrl}/reports/${reservedDocId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(reportRes.status).toBe(200);
    const servedHtml = await reportRes.text();
    expect(servedHtml).toContain('walkthrough-v2');
    expect(servedHtml).toMatch(/\/api\/files\/file_imp_audio\/content\?mt=/);
  });

  it('enforces strict security boundaries, content integrity, and concurrency conflict guards', async () => {
    const { store, baseUrl, token } = await startAuthServer();
    store.upsertProgress({
      project: { id: 'prj_a', name: 'Project A', summary: 'Primary' },
    });
    store.upsertProgress({
      project: { id: 'prj_b', name: 'Project B', summary: 'Other project' },
    });
    const baseDoc = store.publishDocument({
      id: 'doc_target',
      projectId: 'prj_a',
      topic: 'Briefs',
      title: 'Initial Title',
      summary: 'Initial',
      takeaway: 'Initial takeaway',
      html: '<main class="page pharos-editorial"><h1>Initial Title</h1><p>Base.</p></main>',
    }).document;

    const nextHtml =
      '<main class="page pharos-editorial"><h1>Updated Title</h1><p>Updated body.</p></main>';
    const nextBytes = Buffer.from(nextHtml, 'utf8');
    const nextSha = sha256Hex(nextBytes);

    // Unauthenticated & non-PUT probes on /api/report-uploads/:id
    const noTokenPut = await fetch(`${baseUrl}/api/report-uploads/ru_fake123456`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/html' },
      body: nextBytes,
    });
    expect(noTokenPut.status).toBe(401);

    const unauthGet = await fetch(`${baseUrl}/api/report-uploads/ru_fake123456`);
    expect(unauthGet.status).toBe(401);

    const authGet = await fetch(`${baseUrl}/api/report-uploads/ru_fake123456`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(authGet.status).toBe(405);
    expect(authGet.headers.get('allow')).toBe('PUT');

    // Duplicate ?ut= query parameter is rejected
    const prepDup = await callMcpTool(baseUrl, token, 'publish_document', {
      projectId: 'prj_a',
      id: baseDoc.id,
      prepareHtmlUpload: { byteLength: nextBytes.length, sha256: nextSha },
    });
    expect(prepDup.isError).toBe(false);
    const dupUrl = `${String(prepDup.json?.htmlUploadUrl)}&ut=extra`;
    expect(
      (
        await fetch(dupUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'text/html' },
          body: nextBytes,
        })
      ).status,
    ).toBe(401);

    // Wrong Content-Type returns 415 without burning the valid token
    const badCtRes = await fetch(String(prepDup.json?.htmlUploadUrl), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: nextBytes,
    });
    expect(badCtRes.status).toBe(415);

    // Tampered body (SHA-256 mismatch) fails 400 and discards the upload
    const wrongBody = Buffer.from(nextHtml.replace('Updated body.', 'Tampered body'), 'utf8');
    expect(wrongBody.length).toBe(nextBytes.length);
    const badShaRes = await fetch(String(prepDup.json?.htmlUploadUrl), {
      method: 'PUT',
      headers: { 'Content-Type': 'text/html' },
      body: wrongBody,
    });
    expect(badShaRes.status).toBe(400);

    // Invalid UTF-8 bytes fail 400
    const badUtf8 = Buffer.from([0xff, 0xfe, 0x3c, 0x6d, 0x61, 0x69, 0x6e, 0x3e]);
    const prepUtf8 = await callMcpTool(baseUrl, token, 'publish_document', {
      projectId: 'prj_a',
      prepareHtmlUpload: { byteLength: badUtf8.length, sha256: sha256Hex(badUtf8) },
    });
    const utf8Res = await fetch(String(prepUtf8.json?.htmlUploadUrl), {
      method: 'PUT',
      headers: { 'Content-Type': 'text/html' },
      body: badUtf8,
    });
    expect(utf8Res.status).toBe(400);

    // Intervening owner rename (without bumping revisionNumber!) causes 409 Conflict on finalize
    const prepRenameConflict = await callMcpTool(baseUrl, token, 'publish_document', {
      projectId: 'prj_a',
      id: baseDoc.id,
      prepareHtmlUpload: { byteLength: nextBytes.length, sha256: nextSha },
    });
    const uploadIdConflict = String(prepRenameConflict.json?.htmlUploadId);
    const putConflict = await fetch(String(prepRenameConflict.json?.htmlUploadUrl), {
      method: 'PUT',
      headers: { 'Content-Type': 'text/html' },
      body: nextBytes,
    });
    expect(putConflict.status).toBe(200);

    store.renameDocument(baseDoc.id, { title: 'Owner Renamed Title' });

    const finConflict = await callMcpTool(baseUrl, token, 'publish_document', {
      projectId: 'prj_a',
      id: baseDoc.id,
      topic: 'Briefs',
      title: 'Agent Overwrite Attempt',
      summary: 'Should conflict',
      takeaway: 'Must not overwrite owner rename.',
      htmlUploadId: uploadIdConflict,
    });
    expect(finConflict.isError).toBe(true);
    expect(finConflict.text).toMatch(/modified while the staged HTML upload was in progress/i);
    expect(store.getDocument(baseDoc.id).title).toBe('Owner Renamed Title');

    // Cross-project hijack of a ready htmlUploadId is rejected (403)
    const prepCross = await callMcpTool(baseUrl, token, 'publish_document', {
      projectId: 'prj_a',
      prepareHtmlUpload: { byteLength: nextBytes.length, sha256: nextSha },
    });
    const crossUploadId = String(prepCross.json?.htmlUploadId);
    expect(
      (
        await fetch(String(prepCross.json?.htmlUploadUrl), {
          method: 'PUT',
          headers: { 'Content-Type': 'text/html' },
          body: nextBytes,
        })
      ).status,
    ).toBe(200);

    const hijack = await callMcpTool(baseUrl, token, 'publish_document', {
      projectId: 'prj_b',
      topic: 'Briefs',
      title: 'Cross-project steal',
      summary: 'Bad',
      takeaway: 'Must fail',
      htmlUploadId: crossUploadId,
    });
    expect(hijack.isError).toBe(true);
    expect(hijack.text).toMatch(/different project/i);

    // Recoverable metadata failure (bad requestId -> 404) preserves staged HTML so caller can fix & retry without re-uploading!
    const badReqFin = await callMcpTool(baseUrl, token, 'publish_document', {
      projectId: 'prj_a',
      topic: 'Briefs',
      title: 'Recoverable Retry',
      summary: 'Summary',
      takeaway: 'Takeaway',
      requestId: 'req_does_not_exist',
      htmlUploadId: crossUploadId,
    });
    expect(badReqFin.isError).toBe(true);
    expect(badReqFin.text).toMatch(/Request not found/i);

    const fixedFin = await callMcpTool(baseUrl, token, 'publish_document', {
      projectId: 'prj_a',
      topic: 'Briefs',
      title: 'Recoverable Retry',
      summary: 'Summary',
      takeaway: 'Takeaway',
      htmlUploadId: crossUploadId,
    });
    expect(fixedFin.isError).toBe(false);
    expect((fixedFin.json?.document as { title: string }).title).toBe('Recoverable Retry');

    // Unsafe HTML (<iframe) fails finalize AND discards staged upload immediately
    const unsafeHtml = '<main><h1>Bad</h1><iframe src="https://evil.example"></iframe></main>';
    const unsafeBytes = Buffer.from(unsafeHtml, 'utf8');
    const prepUnsafe = await callMcpTool(baseUrl, token, 'publish_document', {
      projectId: 'prj_a',
      prepareHtmlUpload: { byteLength: unsafeBytes.length, sha256: sha256Hex(unsafeBytes) },
    });
    const unsafeUploadId = String(prepUnsafe.json?.htmlUploadId);
    expect(
      (
        await fetch(String(prepUnsafe.json?.htmlUploadUrl), {
          method: 'PUT',
          headers: { 'Content-Type': 'text/html' },
          body: unsafeBytes,
        })
      ).status,
    ).toBe(200);
    const finUnsafe = await callMcpTool(baseUrl, token, 'publish_document', {
      projectId: 'prj_a',
      topic: 'Briefs',
      title: 'Unsafe',
      summary: 'Bad',
      takeaway: 'Blocked',
      htmlUploadId: unsafeUploadId,
    });
    expect(finUnsafe.isError).toBe(true);
    expect(finUnsafe.text).toMatch(/iframe/i);
    // Discarded: cannot be retried
    const retryUnsafe = await callMcpTool(baseUrl, token, 'publish_document', {
      projectId: 'prj_a',
      topic: 'Briefs',
      title: 'Unsafe',
      summary: 'Bad',
      takeaway: 'Blocked',
      htmlUploadId: unsafeUploadId,
    });
    expect(retryUnsafe.isError).toBe(true);
    expect(retryUnsafe.text).toMatch(/not found or expired/i);
  });

  it('enforces bounded pending count, total staged bytes budget, and TTL expiry in LocalReportUploadStore', () => {
    let clockMs = 1_700_000_000_000;
    const uploadStore = new LocalReportUploadStore({
      maxPendingUploads: 2,
      maxTotalStagedBytes: 2048,
      grantTtlSec: 60,
      readyTtlSec: 120,
      nowMs: () => clockMs,
    });
    cleanups.push(() => uploadStore.close());

    const bufA = Buffer.from('<main><h1>A</h1></main>', 'utf8');
    const shaA = sha256Hex(bufA);

    // Byte budget cap blocks over-commitment
    const g1 = uploadStore.prepare({
      projectId: 'prj_1',
      byteLength: 1500,
      sha256: shaA,
      precondition: { mode: 'create' },
    });
    expect(() =>
      uploadStore.prepare({
        projectId: 'prj_1',
        byteLength: 600,
        sha256: shaA,
        precondition: { mode: 'create' },
      }),
    ).toThrow(/capacity is temporarily full/i);

    // Pending count cap (2) blocks third upload
    const g2 = uploadStore.prepare({
      projectId: 'prj_1',
      byteLength: bufA.length,
      sha256: shaA,
      precondition: { mode: 'create' },
    });
    expect(() =>
      uploadStore.prepare({
        projectId: 'prj_1',
        byteLength: 10,
        sha256: shaA,
        precondition: { mode: 'create' },
      }),
    ).toThrow(/Too many staged HTML uploads/i);

    // Upload g2 before expiry, advance clock past grantTtl (g1 expires, g2 stays ready)
    const lease2 = uploadStore.verifyAndBeginUpload({
      uploadId: g2.uploadId,
      token: g2.token,
      contentType: 'text/html; charset=utf-8',
      contentLength: bufA.length,
    });
    uploadStore.completeUpload(lease2, bufA);

    clockMs += 61_000;
    expect(() =>
      uploadStore.verifyAndBeginUpload({
        uploadId: g1.uploadId,
        token: g1.token,
        contentType: 'text/html',
      }),
    ).toThrow(/Unauthorized/);

    // g1's reserved 1500 bytes were pruned, so a new 1500-byte upload succeeds cleanly
    const g3 = uploadStore.prepare({
      projectId: 'prj_1',
      byteLength: 1500,
      sha256: shaA,
      precondition: { mode: 'create' },
    });
    expect(g3.uploadId).toMatch(/^ru_/);

    // Advance past readyTtlSec -> g2 expires and its staged file is purged
    clockMs += 121_000;
    expect(() =>
      uploadStore.claimForPublish({
        uploadId: g2.uploadId,
        projectId: 'prj_1',
        requestFingerprint: 'fp_test',
      }),
    ).toThrow(/not found or expired/i);
  });

  it('rejects staged HTML upload modes cleanly over stdio MCP without breaking inline publish_document', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pharos-stdio-staged-'));
    const store = new PharosStore(dir);
    store.upsertProgress({
      project: { id: 'prj_stdio', name: 'Stdio Lab', summary: 'Stdio test' },
    });
    const mcpServer = createPharosMcpServer(store);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-stdio', version: '0.1.0' });
    await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(async () => {
      await client.close();
      await mcpServer.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const prepRes = await client.callTool({
      name: 'publish_document',
      arguments: {
        projectId: 'prj_stdio',
        prepareHtmlUpload: { byteLength: 512, sha256: 'b'.repeat(64) },
      },
    });
    expect(prepRes.isError).toBe(true);
    expect((prepRes.content as Array<{ text: string }>)[0]!.text).toMatch(/require an HTTP MCP server/i);

    const inlineRes = await client.callTool({
      name: 'publish_document',
      arguments: {
        projectId: 'prj_stdio',
        topic: 'Briefs',
        title: 'Stdio Inline',
        summary: 'Works over stdio',
        takeaway: 'Inline publishing stays intact over stdio.',
        html: '<main class="page pharos-editorial"><h1>Stdio Inline</h1><p>Works.</p></main>',
      },
    });
    expect(inlineRes.isError).toBeFalsy();

    // Stdio tool description and long-report videoSuggestion must NOT advertise unsupported staged HTTP uploads
    const { tools } = await client.listTools();
    const pubDesc = tools.find((t) => t.name === 'publish_document')?.description ?? '';
    expect(pubDesc).not.toContain('prepareHtmlUpload');

    const longBody = Array.from({ length: 740 }, (_, i) => `word${i}`).join(' ');
    const longStdioRes = await client.callTool({
      name: 'publish_document',
      arguments: {
        projectId: 'prj_stdio',
        topic: 'Briefs',
        title: 'Long Stdio Brief',
        summary: 'Long brief over stdio',
        takeaway: 'Stdio video guidance avoids HTTP-only upload instructions.',
        html: `<main class="page pharos-editorial"><h1>Long Stdio Brief</h1><section class="sec" data-section="Analysis"><p>${longBody}</p></section></main>`,
      },
    });
    expect(longStdioRes.isError).toBeFalsy();
    const longPayload = JSON.parse((longStdioRes.content as Array<{ text: string }>)[0]!.text) as {
      videoSuggestion?: { guidance?: string };
    };
    expect(longPayload.videoSuggestion?.guidance).toBeTruthy();
    expect(longPayload.videoSuggestion?.guidance).not.toContain('prepareHtmlUpload');
  });

  it('isolates post-commit notification/receipt/revocation errors, handles premature stream closes, isolates sibling servers, and excludes prepareHtmlUpload from retry metrics', async () => {
    // 1. Two LocalReportUploadStore instances sharing a stagingDir must NOT wipe each other's staged files
    const sharedDir = mkdtempSync(join(tmpdir(), 'pharos-shared-staging-'));
    cleanups.push(() => rmSync(sharedDir, { recursive: true, force: true }));
    const s1 = new LocalReportUploadStore({ stagingDir: sharedDir });
    cleanups.push(() => s1.close());
    const buf = Buffer.from('<main><h1>Shared</h1></main>', 'utf8');
    const sha = sha256Hex(buf);
    const prep = s1.prepare({
      projectId: 'prj_shared',
      byteLength: buf.length,
      sha256: sha,
      precondition: { mode: 'create' },
    });
    const lease = s1.verifyAndBeginUpload({
      uploadId: prep.uploadId,
      token: prep.token,
      contentType: 'text/html',
    });
    s1.completeUpload(lease, buf);

    // Constructing a second instance against the same directory keeps s1's ready file intact
    const s2 = new LocalReportUploadStore({ stagingDir: sharedDir });
    cleanups.push(() => s2.close());
    const claimed = s1.claimForPublish({
      uploadId: prep.uploadId,
      projectId: 'prj_shared',
      requestFingerprint: 'fp_shared',
    });
    expect(claimed.kind).toBe('claimed');

    // 2. Premature stream close settles cleanly instead of hanging
    const premature = new Readable({ read() {} });
    const streamPromise = readReportUploadStream(premature, { expectedByteLength: 100 });
    premature.push('partial');
    premature.destroy();
    await expect(streamPromise).rejects.toThrow(/closed before completion/i);

    // Already-destroyed stream before subscribing also rejects immediately
    const dead = new Readable({ read() {} });
    dead.destroy();
    await expect(readReportUploadStream(dead, { expectedByteLength: 10 })).rejects.toThrow(
      /closed before completion/i,
    );

    // 3. Post-commit onMutation / finishPublish failure still returns the committed publish cleanly
    const dir = mkdtempSync(join(tmpdir(), 'pharos-postcommit-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = new PharosStore(dir);
    cleanups.push(() => store.close());
    store.upsertProgress({ project: { id: 'prj_pc', name: 'PostCommit', summary: 'Test' } });
    const innerUpload = new LocalReportUploadStore();
    cleanups.push(() => innerUpload.close());
    const flakyFinishStore: ReportUploadStore = {
      prepare: (i) => innerUpload.prepare(i),
      verifyAndBeginUpload: (i) => innerUpload.verifyAndBeginUpload(i),
      completeUpload: (l, b) => innerUpload.completeUpload(l, b),
      abortUpload: (l) => innerUpload.abortUpload(l),
      claimForPublish: (i) => innerUpload.claimForPublish(i),
      releaseAfterRecoverableFailure: (id) => innerUpload.releaseAfterRecoverableFailure(id),
      finishPublish: () => Promise.reject(new Error('transient receipt store outage')),
      discard: (id) => innerUpload.discard(id),
      revokeForProject: () => Promise.reject(new Error('transient revoke outage')),
      revokeForDocument: () => Promise.reject(new Error('transient revoke outage')),
      close: () => innerUpload.close(),
    };
    const mcp = createPharosMcpServer(
      store,
      () => {
        throw new Error('SSE hub unavailable');
      },
      {
        reportUploads: {
          store: flakyFinishStore,
          buildUploadUrl: (id, tok) => `http://127.0.0.1/api/report-uploads/${id}?ut=${tok}`,
        },
      },
    );
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-pc', version: '0.1.0' });
    await Promise.all([mcp.connect(st), client.connect(ct)]);
    cleanups.push(async () => {
      await client.close();
      await mcp.close();
    });
    const prepPc = await client.callTool({
      name: 'publish_document',
      arguments: {
        projectId: 'prj_pc',
        prepareHtmlUpload: { byteLength: buf.length, sha256: sha },
      },
    });
    expect(prepPc.isError).toBeFalsy();
    const prepJson = JSON.parse((prepPc.content as Array<{ text: string }>)[0]!.text) as {
      htmlUploadId: string;
      htmlUploadUrl: string;
      documentId: string;
    };
    const tok = new URL(prepJson.htmlUploadUrl).searchParams.get('ut')!;
    const lPc = await flakyFinishStore.verifyAndBeginUpload({
      uploadId: prepJson.htmlUploadId,
      token: tok,
      contentType: 'text/html',
    });
    await flakyFinishStore.completeUpload(lPc, buf);

    const finPc = await client.callTool({
      name: 'publish_document',
      arguments: {
        projectId: 'prj_pc',
        topic: 'Briefs',
        title: 'Committed Despite Receipt Failure',
        summary: 'Summary',
        takeaway: 'Committed result is returned cleanly.',
        htmlUploadId: prepJson.htmlUploadId,
      },
    });
    expect(finPc.isError).toBeFalsy();
    expect(store.getDocument(prepJson.documentId).title).toBe('Committed Despite Receipt Failure');

    // 4. Failed revokeForDocument does NOT fail an authoritative HTTP DELETE /api/documents/:id
    const { baseUrl, token, store: delStore } = await startAuthServer({
      reportUploadStore: flakyFinishStore,
    });
    delStore.upsertProgress({ project: { id: 'prj_del', name: 'Del', summary: 'Del test' } });
    const delDoc = delStore.publishDocument({
      projectId: 'prj_del',
      topic: 'Briefs',
      title: 'To Delete',
      summary: 'S',
      takeaway: 'T',
      html: '<main><h1>Delete Me</h1></main>',
    }).document;
    const delRes = await fetch(`${baseUrl}/api/documents/${delDoc.id}?confirm=1`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(delRes.status).toBe(200);

    // 5. transcript-audit excludes prepareHtmlUpload from publish retry counting
    const auditHome = mkdtempSync(join(tmpdir(), 'pharos-audit-prepare-'));
    cleanups.push(() => rmSync(auditHome, { recursive: true, force: true }));
    const claudeDir = join(auditHome, '.claude', 'projects', 'demo-pharos');
    const fsMod = await import('node:fs');
    fsMod.mkdirSync(claudeDir, { recursive: true });
    const now = new Date().toISOString();
    const lines = [
      JSON.stringify({
        type: 'assistant',
        timestamp: now,
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'tu_1',
              name: 'mcp__pharos__publish_document',
              input: {
                projectId: 'prj_1',
                id: 'doc_same',
                prepareHtmlUpload: { byteLength: 260000, sha256: 'a'.repeat(64) },
              },
            },
            {
              type: 'tool_use',
              id: 'tu_2',
              name: 'mcp__pharos__publish_document',
              input: {
                projectId: 'prj_1',
                id: 'doc_same',
                topic: 'Briefs',
                title: 'Staged Brief',
                summary: 'S',
                takeaway: 'T',
                htmlUploadId: 'ru_1234567890',
              },
            },
          ],
        },
      }),
    ];
    fsMod.writeFileSync(join(claudeDir, 'session.jsonl'), `${lines.join('\n')}\n`, 'utf8');
    const audit = runTranscriptAudit({
      days: 7,
      claudeProjectsDir: join(auditHome, '.claude', 'projects'),
      antigravityBrainDir: null,
    });
    expect(audit.combined.mcpToolCalls['publish_document']).toBe(2);
    expect(audit.combined.publishSessions).toBe(1);
    expect(audit.combined.publishFirstPassSessions).toBe(1);
    expect(audit.combined.publishRetrySessions).toBe(0);
  });
});
