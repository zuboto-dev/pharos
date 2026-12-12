import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  AskDecisionInputSchema,
  AttachFileInputSchema,
  ListInboxInputSchema,
  ListProjectsInputSchema,
  MCP_TOOL_NAMES,
  ProjectSnapshotInputSchema,
  UpsertProgressInputSchema,
} from '@pharos/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';
import { backupFileName, createPharosHttpServer } from './http.js';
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

async function withServer(fn: (url: string, store: PharosStore) => Promise<void>, prefix: string) {
  const store = new PharosStore(makeTempHome(prefix));
  const seed = createDemoSeed();
  store.seedIfEmpty(seed.workspace, seed.starterFiles);
  const handle = createPharosHttpServer({ store });
  const { url } = await handle.listen(0, '127.0.0.1');
  try {
    await fn(url, store);
  } finally {
    await handle.close();
    store.close();
  }
}

function rowCounts(db: DatabaseSync): Record<string, number> {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string }>;
  const out: Record<string, number> = {};
  for (const { name } of tables) {
    out[name] = Number((db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get() as { n: number }).n);
  }
  return out;
}

describe('Owner rename of reports and tasks', () => {
  it('PATCH /api/documents/:id and /api/items/:id rename, keep the date, refuse an empty title', async () => {
    await withServer(async (url, store) => {
      const ws = store.getWorkspace();
      const doc = ws.documents[0]!;
      const item = ws.items[0]!;

      const r1 = await fetch(`${url}/api/documents/${encodeURIComponent(doc.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '  Renamed report  ' }),
      });
      expect(r1.status).toBe(200);
      const d2 = store.getWorkspace().documents.find((d) => d.id === doc.id)!;
      expect(d2.title).toBe('Renamed report');
      expect(d2.updatedAt).toBe(doc.updatedAt);

      const r2 = await fetch(`${url}/api/items/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Renamed task' }),
      });
      expect(r2.status).toBe(200);
      const i2 = store.getWorkspace().items.find((i) => i.id === item.id)!;
      expect(i2.title).toBe('Renamed task');
      expect(i2.updatedAt).toBe(item.updatedAt);

      const empty = await fetch(`${url}/api/items/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '   ' }),
      });
      expect(empty.status).toBe(400);
      const missing = await fetch(`${url}/api/documents/doc_missing`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'x' }),
      });
      expect(missing.status).toBe(404);
    }, 'pharos-owner-rename-');
  });
});

describe('Owner delete of reports and tasks never runs without confirmation', () => {
  it('DELETE without confirm=1 is refused and changes nothing', async () => {
    await withServer(async (url, store) => {
      const ws = store.getWorkspace();
      const doc = ws.documents[0]!;
      const item = ws.items[0]!;
      for (const path of [
        `/api/documents/${encodeURIComponent(doc.id)}`,
        `/api/items/${encodeURIComponent(item.id)}`,
        `/api/documents/${encodeURIComponent(doc.id)}?confirm=true`,
        `/api/items/${encodeURIComponent(item.id)}?confirm=0`,
      ]) {
        const res = await fetch(`${url}${path}`, { method: 'DELETE' });
        expect(res.status, path).toBe(428);
      }
      const after = store.getWorkspace();
      expect(after.documents.some((d) => d.id === doc.id)).toBe(true);
      expect(after.items.some((i) => i.id === item.id)).toBe(true);
    }, 'pharos-owner-noconfirm-');
  });

  it('a confirmed report delete removes it and clears the links that named it', async () => {
    await withServer(async (url, store) => {
      const ws = store.getWorkspace();
      const doc = ws.documents.find((d) => ws.items.some((i) => i.relatedDocumentIds.includes(d.id)))!;
      expect(doc).toBeTruthy();
      const res = await fetch(`${url}/api/documents/${encodeURIComponent(doc.id)}?confirm=1`, {
        method: 'DELETE',
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ deletedDocumentId: doc.id, projectId: doc.projectId });
      const after = store.getWorkspace();
      expect(after.documents.some((d) => d.id === doc.id)).toBe(false);
      for (const i of after.items) expect(i.relatedDocumentIds).not.toContain(doc.id);
      for (const d of after.decisions) expect(d.documentId).not.toBe(doc.id);
      const again = await fetch(`${url}/api/documents/${encodeURIComponent(doc.id)}?confirm=1`, {
        method: 'DELETE',
      });
      expect(again.status).toBe(404);
    }, 'pharos-owner-deldoc-');
  });

  it('a confirmed task delete removes it, its comments, and other tasks stop depending on it', async () => {
    await withServer(async (url, store) => {
      const ws = store.getWorkspace();
      const item = ws.items.find((t) => ws.items.some((o) => o.dependsOnItemIds.includes(t.id)))!;
      expect(item).toBeTruthy();
      store.addItemComment(item.id, { body: 'Note before delete' } as never, 'owner');
      const res = await fetch(`${url}/api/items/${encodeURIComponent(item.id)}?confirm=1`, {
        method: 'DELETE',
      });
      expect(res.status).toBe(200);
      const after = store.getWorkspace();
      expect(after.items.some((i) => i.id === item.id)).toBe(false);
      for (const i of after.items) expect(i.dependsOnItemIds).not.toContain(item.id);
      const db = new DatabaseSync(store.paths.dbPath, { readOnly: true });
      try {
        const n = db.prepare('SELECT COUNT(*) AS n FROM item_comments WHERE item_id = ?').get(item.id) as { n: number };
        expect(Number(n.n)).toBe(0);
      } finally {
        db.close();
      }
    }, 'pharos-owner-delitem-');
  });
});

describe('Workspace backup download', () => {
  it('backupFileName is pharos-backup-YYYY-MM-DD-HHMM.db', () => {
    expect(backupFileName(new Date(2026, 11, 9, 7, 5))).toBe('pharos-backup-2026-12-09-0705.db');
  });

  it('GET /api/backup streams a copy that opens with sqlite and holds the same row counts', async () => {
    await withServer(async (url, store) => {
      const res = await fetch(`${url}/api/backup`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-disposition')).toMatch(
        /^attachment; filename="pharos-backup-\d{4}-\d{2}-\d{2}-\d{4}\.db"$/,
      );
      const bytes = Buffer.from(await res.arrayBuffer());
      expect(bytes.subarray(0, 16).toString('latin1')).toBe('SQLite format 3\u0000');

      const out = join(makeTempHome('pharos-owner-backup-out-'), 'copy.db');
      writeFileSync(out, bytes);
      const copy = new DatabaseSync(out, { readOnly: true });
      const source = new DatabaseSync(store.paths.dbPath, { readOnly: true });
      try {
        const copyCounts = rowCounts(copy);
        const sourceCounts = rowCounts(source);
        expect(Object.keys(copyCounts).length).toBeGreaterThan(5);
        expect(copyCounts['projects']).toBeGreaterThan(0);
        expect(copyCounts).toEqual(sourceCounts);
        expect((copy.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check).toBe('ok');
      } finally {
        copy.close();
        source.close();
      }
    }, 'pharos-owner-backup-');
  });
});

describe('Owner controls add no agent tool', () => {
  it('there are still exactly 7 agent tools and none deletes, renames or backs up', () => {
    expect(MCP_TOOL_NAMES).toHaveLength(7);
    for (const name of MCP_TOOL_NAMES) expect(name).not.toMatch(/delete|remove|rename|archive|backup/i);
  });
});

async function post(url: string, body: unknown) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('Owner archive of reports and tasks', () => {
  it('POST …/archive archives and brings back a report and a task, keeping the date', async () => {
    await withServer(async (url, store) => {
      const ws = store.getWorkspace();
      const doc = ws.documents[0]!;
      const item = ws.items[0]!;
      const a = await post(`${url}/api/documents/${encodeURIComponent(doc.id)}/archive`, { archived: true });
      expect(a.status).toBe(200);
      const b = await post(`${url}/api/items/${encodeURIComponent(item.id)}/archive`, { archived: true });
      expect(b.status).toBe(200);
      let after = store.getWorkspace();
      const d2 = after.documents.find((d) => d.id === doc.id)!;
      const i2 = after.items.find((i) => i.id === item.id)!;
      expect(d2.archivedAt).toBeTruthy();
      expect(i2.archivedAt).toBeTruthy();
      expect(d2.updatedAt).toBe(doc.updatedAt);
      expect(i2.updatedAt).toBe(item.updatedAt);
      // Archiving again keeps the first time
      await post(`${url}/api/items/${encodeURIComponent(item.id)}/archive`, { archived: true });
      expect(store.getWorkspace().items.find((i) => i.id === item.id)!.archivedAt).toBe(i2.archivedAt);

      await post(`${url}/api/documents/${encodeURIComponent(doc.id)}/archive`, { archived: false });
      await post(`${url}/api/items/${encodeURIComponent(item.id)}/archive`, { archived: false });
      after = store.getWorkspace();
      expect(after.documents.find((d) => d.id === doc.id)!.archivedAt).toBeUndefined();
      expect(after.items.find((i) => i.id === item.id)!.archivedAt).toBeUndefined();

      expect((await post(`${url}/api/items/itm_missing/archive`, { archived: true })).status).toBe(404);
      expect((await post(`${url}/api/items/${encodeURIComponent(item.id)}/archive`, {})).status).toBe(400);
    }, 'pharos-owner-archive-');
  });

  it('agent read tools leave archived reports and tasks out unless asked; tool inputs gain nothing', async () => {
    await withServer(async (_url, store) => {
      const ws = store.getWorkspace();
      const ready = store.listInbox().ready;
      expect(ready.length).toBeGreaterThan(0);
      const readyTask = ws.items.find((i) => i.id === ready[0]!.id)!;
      const doc = ws.documents.find((d) => d.projectId === readyTask.projectId) ?? ws.documents[0]!;
      const before = store.getProjectSnapshot(doc.projectId);
      const summaryBefore = store.listProjectsSummary().find((p) => p.id === doc.projectId)!;

      store.setArchived('item', readyTask.id, { archived: true });
      store.setArchived('document', doc.id, { archived: true });

      expect(store.listInbox().ready.map((r) => r.id)).not.toContain(readyTask.id);
      const snap = store.getProjectSnapshot(doc.projectId);
      expect(snap.documents.map((d) => d.id)).not.toContain(doc.id);
      expect(snap.documents).toHaveLength(before.documents.length - 1);
      if (readyTask.projectId === doc.projectId) {
        expect(snap.items.map((i) => i.id)).not.toContain(readyTask.id);
      }
      const summary = store.listProjectsSummary().find((p) => p.id === doc.projectId)!;
      expect(summary.documentCount).toBe(summaryBefore.documentCount - 1);
      // Asked for: the store still gives them
      const full = store.getProjectSnapshot(doc.projectId, { includeArchived: true });
      expect(full.documents.map((d) => d.id)).toContain(doc.id);
      // The owner's web app still sees them, to show under "Show archived"
      expect(store.getWorkspace().documents.some((d) => d.id === doc.id)).toBe(true);
    }, 'pharos-owner-agentview-');

    for (const s of [
      ListProjectsInputSchema,
      ProjectSnapshotInputSchema,
      ListInboxInputSchema,
      UpsertProgressInputSchema,
      AttachFileInputSchema,
      AskDecisionInputSchema,
    ]) {
      const keys = Object.keys((s as unknown as { shape: Record<string, unknown> }).shape);
      expect(keys.join(',')).not.toMatch(/archiv/i);
    }
  });

  it('the migration adds archived_at to an older database, twice without harm, and keeps every report and task', () => {
    const home = makeTempHome('pharos-owner-migrate-');
    const first = new PharosStore(home);
    const seed = createDemoSeed();
    first.seedIfEmpty(seed.workspace, seed.starterFiles);
    const before = first.getWorkspace();
    first.close();
    // Make it look like a database from before this change
    const raw = new DatabaseSync(join(home, 'pharos.db'));
    raw.exec('ALTER TABLE documents DROP COLUMN archived_at; ALTER TABLE items DROP COLUMN archived_at;');
    raw.close();

    for (let run = 0; run < 2; run += 1) {
      const store = new PharosStore(home);
      const after = store.getWorkspace();
      expect(after.items.map((i) => i.id)).toEqual(before.items.map((i) => i.id));
      expect(after.documents.map((d) => d.id)).toEqual(before.documents.map((d) => d.id));
      expect(after.items.every((i) => i.archivedAt === undefined)).toBe(true);
      store.close();
    }
    const check = new DatabaseSync(join(home, 'pharos.db'), { readOnly: true });
    for (const table of ['documents', 'items']) {
      const cols = (check.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
        (c) => c.name,
      );
      expect(cols.filter((c) => c === 'archived_at')).toHaveLength(1);
    }
    check.close();
  });
});

describe('Owner topic rename', () => {
  it('moves every report and source of the topic within the project, refuses a taken name, and goes back', async () => {
    await withServer(async (url, store) => {
      const ws = store.getWorkspace();
      const doc =
        ws.documents.find((d) =>
          ws.files.some((f) => f.projectId === d.projectId && f.folder === d.folder),
        ) ?? ws.documents[0]!;
      const pid = doc.projectId;
      const from = doc.folder;
      const docsIn = ws.documents.filter((d) => d.projectId === pid && d.folder === from).length;
      const filesIn = ws.files.filter((f) => f.projectId === pid && f.folder === from).length;
      const elsewhere = ws.documents
        .filter((d) => d.projectId !== pid && d.folder === from)
        .map((d) => d.id);
      const route = `${url}/api/projects/${encodeURIComponent(pid)}/topics/rename`;

      const res = await post(route, { from, to: 'Renamed topic' });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        projectId: pid,
        from,
        to: 'Renamed topic',
        documents: docsIn,
        files: filesIn,
      });
      let after = store.getWorkspace();
      expect(after.documents.filter((d) => d.projectId === pid && d.folder === from)).toHaveLength(0);
      expect(after.files.filter((f) => f.projectId === pid && f.folder === from)).toHaveLength(0);
      expect(
        after.documents.filter((d) => d.projectId === pid && d.folder === 'Renamed topic'),
      ).toHaveLength(docsIn);
      // Another project's topic with the same name stays
      for (const id of elsewhere) expect(after.documents.find((d) => d.id === id)!.folder).toBe(from);

      const other = after.documents.find((d) => d.projectId === pid && d.folder !== 'Renamed topic');
      if (other) {
        expect((await post(route, { from: 'Renamed topic', to: other.folder })).status).toBe(409);
      }
      expect((await post(route, { from: 'No such topic', to: 'X' })).status).toBe(404);

      // Undo is the same route back
      expect((await post(route, { from: 'Renamed topic', to: from })).status).toBe(200);
      after = store.getWorkspace();
      expect(after.documents.filter((d) => d.projectId === pid && d.folder === from)).toHaveLength(docsIn);
      expect(after.files.filter((f) => f.projectId === pid && f.folder === from)).toHaveLength(filesIn);
    }, 'pharos-owner-topic-');
  });
});
