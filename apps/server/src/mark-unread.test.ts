import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PharosDocument, WorkspaceData } from '@pharos/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';

const tempDirs: string[] = [];

function makeTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pharos-unread-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const HTML = `<main class="page pharos-editorial">
  <h1>Release Health Brief</h1>
  <p class="lead">Stable.</p>
  <section class="sec" data-section="Overview"><h2>Overview</h2><p>Body.</p></section>
</main>`;

function seed(store: PharosStore): { projectId: string; docId: string } {
  const project = store.createProject({
    name: 'Read State',
    category: 'Product',
    summary: 'Read state',
    goal: 'Mark unread',
  });
  const published = store.publishDocument({
    projectId: project.id,
    id: 'doc_unread',
    topic: 'Specs',
    title: 'Unread Brief',
    summary: 's',
    takeaway: 't',
    html: HTML,
  });
  return { projectId: project.id, docId: published.document.id };
}

/** Collects named SSE events from /api/events until closed. */
async function openEvents(url: string) {
  const controller = new AbortController();
  const res = await fetch(`${url}/api/events`, {
    headers: { Accept: 'text/event-stream' },
    signal: controller.signal,
  });
  expect(res.status).toBe(200);
  const seen: string[] = [];
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  void (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        seen.push(decoder.decode(value, { stream: true }));
      }
    } catch {
      // aborted
    }
  })();
  return {
    async waitFor(text: string, timeoutMs = 4000): Promise<string> {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const all = seen.join('');
        if (all.includes(text)) return all;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`SSE text not seen: ${text}`);
    },
    close: () => controller.abort(),
  };
}

/** The report's read state; the report must exist, so a missing one cannot pass as "unread". */
function readState(doc: PharosDocument | undefined) {
  expect(doc, 'the report exists').toBeDefined();
  expect(doc!.id).toBeTruthy();
  return { at: doc!.lastViewedAt, rev: doc!.lastViewedRevision };
}

describe('Mark unread (DELETE /api/documents/:id/seen)', () => {
  it('store.markDocumentUnread clears both read-state columns and persists across reopening the database', () => {
    const home = makeTempHome();
    let store = new PharosStore(home);
    let docId: string;
    try {
      ({ docId } = seed(store));
      store.markDocumentViewed(docId);
      const viewed = store.getDocument(docId);
      expect(viewed.lastViewedAt).toBeTruthy();
      expect(viewed.lastViewedRevision).toBe(1);

      const result = store.markDocumentUnread(docId);
      expect(result).toMatchObject({
        documentId: docId,
        lastViewedAt: null,
        lastViewedRevision: null,
        previousLastViewedRevision: 1,
      });
      expect(result.previousLastViewedAt).toBe(viewed.lastViewedAt);
      expect(readState(store.getDocument(docId))).toEqual({ at: undefined, rev: undefined });
    } finally {
      store.close();
    }

    // Reopen: the startup backfill must not restore last_viewed_revision for an unread report
    store = new PharosStore(home);
    try {
      expect(readState(store.getDocument(docId))).toEqual({ at: undefined, rev: undefined });
      const ws = store.getWorkspace();
      expect(readState(ws.documents.find((d) => d.id === docId))).toEqual({
        at: undefined,
        rev: undefined,
      });
      expect(() => store.markDocumentUnread('doc_missing')).toThrow(/not found/i);
    } finally {
      store.close();
    }
  });

  it('serves DELETE /seen, broadcasts a live update, and /api/workspace reads the report as unread', async () => {
    const home = makeTempHome();
    const store = new PharosStore(home);
    const handle = createPharosHttpServer({ store });
    let events: Awaited<ReturnType<typeof openEvents>> | undefined;
    try {
      const { url } = await handle.listen(0, '127.0.0.1');
      const { projectId, docId } = seed(store);

      const seenRes = await fetch(`${url}/api/documents/${docId}/seen`, { method: 'POST' });
      expect(seenRes.status).toBe(200);

      events = await openEvents(url);
      await events.waitFor('connected');

      const unreadRes = await fetch(`${url}/api/documents/${docId}/seen`, { method: 'DELETE' });
      expect(unreadRes.status).toBe(200);
      const body = (await unreadRes.json()) as Record<string, unknown>;
      expect(body).toMatchObject({
        documentId: docId,
        projectId,
        lastViewedAt: null,
        lastViewedRevision: null,
      });
      const stream = await events.waitFor('document_read_state_updated');
      expect(stream).toContain(docId);

      const wsRes = await fetch(`${url}/api/workspace`);
      const ws = (await wsRes.json()) as WorkspaceData;
      expect(readState(ws.documents.find((d) => d.id === docId))).toEqual({
        at: undefined,
        rev: undefined,
      });

      // Idempotent on an already-unread report
      expect(
        (await fetch(`${url}/api/documents/${docId}/seen`, { method: 'DELETE' })).status,
      ).toBe(200);
      // Unknown report: 404
      expect(
        (await fetch(`${url}/api/documents/doc_nope/seen`, { method: 'DELETE' })).status,
      ).toBe(404);
      // Form-encoded bodies are refused like on POST /seen
      expect(
        (
          await fetch(`${url}/api/documents/${docId}/seen`, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'x=1',
          })
        ).status,
      ).toBe(415);

      // Opening it again marks it read again
      expect(
        (await fetch(`${url}/api/documents/${docId}/seen`, { method: 'POST' })).status,
      ).toBe(200);
      expect(store.getDocument(docId).lastViewedRevision).toBe(1);
    } finally {
      events?.close();
      await handle.close();
      store.close();
    }
  });
});
