import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { DocumentMeta, DocumentRecord } from '@pharos/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';
import { createPharosMcpServer } from './mcp.js';

const cleanups: Array<() => Promise<void>> = [];
const reportHtml =
  '<main class="page pharos-editorial"><h1>Delivery guidance</h1><div class="kpis"><div class="kpi"><span class="val">3</span><span class="lab">delivery checks</span></div></div><section class="sec" data-section="Delivery checks keep releases consistent"><h2>Delivery checks keep releases consistent</h2><p>Review the release checklist before sending a change to the owner.</p></section></main>';

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as Array<{ text: string }>)[0]!.text;
  return {
    isError: result.isError === true,
    text,
    json: (result.isError ? {} : JSON.parse(text)) as Record<string, unknown>,
  };
}

async function startWikiApi() {
  const dir = mkdtempSync(join(tmpdir(), 'pharos-wiki-api-'));
  const store = new PharosStore(dir);
  const http = createPharosHttpServer({ store });
  cleanups.push(async () => {
    await http.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { url } = await http.listen(0, '127.0.0.1');
  const mcp = createPharosMcpServer(store);
  const client = new Client({ name: 'wiki-api-test', version: '1.0.0' });
  cleanups.push(async () => {
    await client.close();
    await mcp.close();
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([mcp.connect(serverTransport), client.connect(clientTransport)]);
  store.upsertProgress({
    project: { id: 'prj_wiki', name: 'Delivery Handbook', summary: 'Reusable release guidance' },
  });
  store.upsertProgress({
    project: { id: 'prj_other', name: 'Other Handbook', summary: 'A separate project' },
  });

  const publishArgs = (id: string, metadata: Record<string, unknown> = {}) => ({
    projectId: 'prj_wiki',
    id,
    topic: 'Delivery',
    title: 'Delivery guidance',
    summary: 'The release checklist and its current replacement.',
    takeaway: 'Review the checklist before releasing a change.',
    html: reportHtml,
    ...metadata,
  });
  const publish = async (id: string, metadata: Record<string, unknown> = {}) => {
    const result = await call(client, 'publish_document', publishArgs(id, metadata));
    expect(result.isError, result.text).toBe(false);
    return result.json.document as DocumentMeta;
  };
  const getDocument = async (id: string) => {
    const response = await fetch(`${url}/api/documents/${id}`);
    expect(response.status).toBe(200);
    return ((await response.json()) as { document: DocumentRecord }).document;
  };
  await publish('doc_parent', { title: 'Release handbook' });
  await publish('doc_replacement', { title: 'Current release guidance' });
  return { client, url, publishArgs, publish, getDocument };
}

describe('Document hierarchy and replacement metadata at API boundaries', () => {
  it('returns published metadata through MCP snapshots and HTTP reads, and preserves it when renamed', async () => {
    const { client, url, publish, getDocument } = await startWikiApi();
    const metadata = {
      parentDocumentId: 'doc_parent',
      supersededBy: 'doc_replacement',
      sortOrder: 12,
    };
    const document = await publish('doc_checklist', metadata);
    expect(document).toMatchObject({ id: 'doc_checklist', ...metadata });

    const snapshot = await call(client, 'project_snapshot', { projectId: 'prj_wiki' });
    expect(snapshot.isError, snapshot.text).toBe(false);
    const documents = snapshot.json.documents as DocumentMeta[];
    expect(documents.find((doc) => doc.id === document.id)).toMatchObject(metadata);
    expect(documents.find((doc) => doc.id === document.id)).not.toHaveProperty('html');

    const projectResponse = await fetch(`${url}/api/projects/prj_wiki`);
    expect(projectResponse.status).toBe(200);
    const project = (await projectResponse.json()) as { documents: DocumentMeta[] };
    expect(project.documents.find((doc) => doc.id === document.id)).toMatchObject(metadata);
    expect(await getDocument(document.id)).toMatchObject({ ...metadata, html: expect.any(String) });

    const renamed = await fetch(`${url}/api/documents/${document.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Previous release checklist' }),
    });
    expect(renamed.status).toBe(200);
    expect(await getDocument(document.id)).toMatchObject({
      title: 'Previous release checklist',
      ...metadata,
    });
  });

  it('preserves omitted metadata on republish and clears links and ordering with explicit null', async () => {
    const { client, publish, getDocument } = await startWikiApi();
    const metadata = {
      parentDocumentId: 'doc_parent',
      supersededBy: 'doc_replacement',
      sortOrder: -4,
    };
    await publish('doc_checklist', metadata);
    expect(await publish('doc_checklist', { summary: 'Revised checklist summary.' })).toMatchObject(
      metadata,
    );
    expect(await getDocument('doc_checklist')).toMatchObject(metadata);

    const cleared = { parentDocumentId: null, supersededBy: null, sortOrder: null };
    expect(await publish('doc_checklist', cleared)).toMatchObject({ ...cleared, sortOrder: 0 });
    expect(await getDocument('doc_checklist')).toMatchObject({ ...cleared, sortOrder: 0 });
    const snapshot = await call(client, 'project_snapshot', { projectId: 'prj_wiki' });
    expect(snapshot.isError, snapshot.text).toBe(false);
    expect(
      (snapshot.json.documents as DocumentMeta[]).find((doc) => doc.id === 'doc_checklist'),
    ).toMatchObject({ ...cleared, sortOrder: 0 });
  });

  it('patches links atomically with a title, and keeps the report URL after parent deletion', async () => {
    const { url, publish, getDocument } = await startWikiApi();
    const original = await publish('doc_checklist');
    const patch = (fields: Record<string, unknown>) =>
      fetch(`${url}/api/documents/${original.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(fields),
      });
    const metadata = {
      title: 'Archived guidance',
      parentDocumentId: 'doc_parent',
      sortOrder: 6,
      supersededBy: 'doc_replacement',
    };
    const updated = await patch(metadata);
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject(metadata);
    expect((await patch({ title: 'Invalid', parentDocumentId: original.id })).status).toBe(400);
    expect((await patch({ sortOrder: 1.25 })).status).toBe(400);
    expect((await patch({})).status).toBe(400);
    expect(await getDocument(original.id)).toMatchObject(metadata);

    expect((await patch({ supersededBy: null, sortOrder: null })).status).toBe(200);
    expect(await getDocument(original.id)).toMatchObject({
      ...metadata,
      supersededBy: null,
      sortOrder: 0,
      revisionNumber: original.revisionNumber,
      updatedAt: original.updatedAt,
    });
    const deleted = await fetch(`${url}/api/documents/doc_parent?confirm=1`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    expect((await getDocument(original.id)).parentDocumentId).toBeNull();
    const report = await fetch(`${url}/reports/${original.id}`);
    expect(report.status).toBe(200);
    expect(await report.text()).toContain('Review the release checklist');
  });

  it('returns an actionable topic warning while still publishing the requested topic', async () => {
    const { client, publishArgs, getDocument } = await startWikiApi();
    const args = publishArgs('doc_variant', { topic: 'deliveries' });
    const result = await call(client, 'publish_document', args);
    expect(result.isError, result.text).toBe(false);
    expect(result.json.qualityWarnings).toContainEqual(expect.stringContaining('Reuse "Delivery"'));
    expect(result.json.fixHints).toContainEqual(expect.stringContaining('topic'));
    expect((await getDocument(args.id)).topic).toBe('deliveries');
  });

  it('rejects invalid link targets and non-integer ordering without changing the document', async () => {
    const { client, publishArgs, publish, getDocument } = await startWikiApi();
    await publish('doc_foreign', { projectId: 'prj_other', title: 'Separate project guidance' });
    await publish('doc_checklist', {
      parentDocumentId: 'doc_parent',
      supersededBy: 'doc_replacement',
      sortOrder: 5,
    });
    const before = await getDocument('doc_checklist');
    for (const invalid of [
      { parentDocumentId: 'doc_foreign' },
      { supersededBy: 'doc_foreign' },
      { parentDocumentId: 'doc_missing' },
      { supersededBy: 'doc_missing' },
      { sortOrder: 1.5 },
      { sortOrder: '2' },
    ]) {
      const rejected = await call(
        client,
        'publish_document',
        publishArgs('doc_checklist', invalid),
      );
      expect(rejected.isError, JSON.stringify(invalid)).toBe(true);
      expect(await getDocument('doc_checklist')).toEqual(before);
    }
  });
});
