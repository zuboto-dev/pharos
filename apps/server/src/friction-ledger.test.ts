import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { MCP_TOOL_NAMES } from '@pharos/schema';
import { PharosStore } from './db.js';
import { LocalFrictionLedger } from './friction-ledger.js';
import { createPharosHttpServer } from './http.js';
import type { PharosStorePort } from './store-interface.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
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

describe('LocalFrictionLedger (zero-PII local SQLite sidecar)', () => {
  it('records strictly bounded events, prunes >30d rows, and computes 7-day summary metrics', () => {
    const dir = makeTempDir('pharos-friction-unit-');
    const ledger = new LocalFrictionLedger(join(dir, 'friction.db'));
    try {
      const base = new Date('2026-12-12T10:00:00.000Z');
      const old = new Date('2026-11-01T10:00:00.000Z'); // > 30 days ago

      ledger.record({ kind: 'quick_back', routeKind: 'portfolio', fromRouteKind: 'project', durationMs: 900 }, old);
      ledger.record({ kind: 'quick_back', routeKind: 'portfolio', fromRouteKind: 'project', durationMs: 1200 }, base);
      ledger.record({ kind: 'report_bounce', routeKind: 'library', fromRouteKind: 'report', durationMs: 850 }, base);
      ledger.record({ kind: 'findbox_open', routeKind: 'project', durationMs: 1500 }, base);
      ledger.record({ kind: 'findbox_copy', routeKind: 'report', durationMs: 700 }, base);
      ledger.record({ kind: 'findbox_abandon', routeKind: 'inbox', durationMs: 2100 }, base);
      ledger.record({ kind: 'checkin_complete', routeKind: 'portfolio', durationMs: 14_000 }, base);
      ledger.record({ kind: 'checkin_complete', routeKind: 'inbox', durationMs: 26_000 }, base);

      const summary = ledger.summarize(7, base);
      expect(summary.windowDays).toBe(7);
      expect(summary.totalEvents).toBe(7); // >30d row pruned automatically
      expect(summary.countsByKind).toEqual({
        quick_back: 1,
        report_bounce: 1,
        findbox_open: 1,
        findbox_copy: 1,
        findbox_abandon: 1,
        checkin_complete: 2,
      });
      expect(summary.medianCheckinMs).toBe(20_000);
      expect(summary.findboxAbandonRate).toBe(0.333);
      expect(summary.byDay).toHaveLength(1);
      expect(summary.byDay[0]).toMatchObject({
        date: '2026-12-12',
        total: 7,
        quickBacks: 1,
        reportBounces: 1,
        findboxOpens: 1,
        findboxCopies: 1,
        findboxAbandons: 1,
        checkins: 2,
      });
    } finally {
      ledger.close();
    }
  });

  it('rejects any extra/PII fields via HTTP POST /api/friction and adds zero tables to pharos.db', async () => {
    const dir = makeTempDir('pharos-friction-http-');
    const store = new PharosStore(dir);
    const server = createPharosHttpServer({ store });
    const { url } = await server.listen(0, '127.0.0.1');

    try {
      // Reject PII / extra fields
      for (const badBody of [
        { kind: 'findbox_abandon', routeKind: 'inbox', query: 'secret search' },
        { kind: 'quick_back', routeKind: 'project', projectId: 'prj_secret' },
        { kind: 'report_bounce', routeKind: 'report', title: 'Confidential Report' },
        { kind: 'quick_back', routeKind: 'portfolio', keystrokes: 'abc' },
      ]) {
        const res = await fetch(`${url}/api/friction`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(badBody),
        });
        expect(res.status).toBe(400);
      }

      // Accept valid coarse zero-PII event
      const okPost = await fetch(`${url}/api/friction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'quick_back',
          routeKind: 'portfolio',
          fromRouteKind: 'project',
          durationMs: 1100,
        }),
      });
      expect(okPost.status).toBe(201);
      const rec = (await okPost.json()) as { id: number; kind: string; routeKind: string };
      expect(rec.kind).toBe('quick_back');
      expect(rec.routeKind).toBe('portfolio');

      // Summary returns aggregated metrics
      const sumRes = await fetch(`${url}/api/friction/summary?days=7`);
      expect(sumRes.status).toBe(200);
      const summary = (await sumRes.json()) as { totalEvents: number; countsByKind: Record<string, number> };
      expect(summary.totalEvents).toBe(1);
      expect(summary.countsByKind['quick_back']).toBe(1);

      // Invalid days parameter rejected
      const badDays = await fetch(`${url}/api/friction/summary?days=99`);
      expect(badDays.status).toBe(400);

      // Workspace pharos.db still has strictly the 9 core tables (friction lives in sidecar friction.db)
      const db = new DatabaseSync(store.paths.dbPath, { readOnly: true });
      try {
        const tables = (
          db
            .prepare(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
            )
            .all() as Array<{ name: string }>
        ).map((t) => t.name);
        expect(tables).not.toContain('friction_events');
        expect(tables).toHaveLength(9);
      } finally {
        db.close();
      }

      // MCP surface remains strictly 7 tools (never exposes friction endpoints)
      const client = new Client({ name: 'friction-cap-check', version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp`));
      await client.connect(transport);
      try {
        const { tools } = await client.listTools();
        expect(tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);
      } finally {
        await client.close();
      }
    } finally {
      await server.close();
      store.close();
    }
  });

  it('degrades gracefully (204 POST / 501 GET) when a custom PharosStorePort omits friction methods', async () => {
    const dir = makeTempDir('pharos-friction-optional-');
    const baseStore = new PharosStore(dir);
    const adapter = new Proxy<PharosStorePort>(baseStore, {
      get(target, prop, receiver) {
        if (prop === 'recordFrictionEvent' || prop === 'getFrictionSummary') return undefined;
        const val = Reflect.get(target, prop, receiver);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });
    const server = createPharosHttpServer({ store: adapter });
    const { url } = await server.listen(0, '127.0.0.1');

    try {
      const postRes = await fetch(`${url}/api/friction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'findbox_open', routeKind: 'portfolio', durationMs: 400 }),
      });
      expect(postRes.status).toBe(204);

      const getRes = await fetch(`${url}/api/friction/summary`);
      expect(getRes.status).toBe(501);
    } finally {
      await server.close();
      baseStore.close();
    }
  });
});
