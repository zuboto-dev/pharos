import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_UI_PREFERENCES, MCP_TOOL_NAMES } from '@pharos/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PharosStore } from './db.js';
import { SseHub } from './events.js';
import { createPharosHttpServer } from './http.js';
import type { PharosStorePort } from './store-interface.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Persistent workspace UI preferences (/api/settings/preferences)', () => {
  it('merges partial updates atomically with monotonic revisions, supports ifAbsent migration, survives restarts & backups, and enforces owner-only auth + CSRF + size limits', async () => {
    const home = makeTempDir('pharos-prefs-');
    const store = new PharosStore(home);
    const { server, close } = createPharosHttpServer({
      store,
      authToken: 'owner-secret-token-123',
      mcpAuthToken: 'mcp-only-secret-token-456',
      authScope: 'all',
    });

    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected TCP address');
      const base = `http://127.0.0.1:${addr.port}`;
      const ownerHeaders = {
        Authorization: 'Bearer owner-secret-token-123',
        Origin: base,
      };
      const mcpHeaders = {
        Authorization: 'Bearer mcp-only-secret-token-456',
        Origin: base,
      };

      // 1. Fresh DB returns defaults with persisted: false, revision: 0, hideSamples: null, alertPosition: 'bottom-left'
      expect(DEFAULT_UI_PREFERENCES.hideSamples).toBeNull();
      expect(DEFAULT_UI_PREFERENCES.alertPosition).toBe('bottom-left');
      const initial = await fetch(`${base}/api/settings/preferences`, { headers: ownerHeaders });
      expect(initial.status).toBe(200);
      const initialJson = (await initial.json()) as Record<string, unknown>;
      expect(typeof initialJson.epoch).toBe('string');
      const serverEpoch = initialJson.epoch as string;
      expect(initialJson).toEqual({
        preferences: DEFAULT_UI_PREFERENCES,
        persisted: false,
        revision: 0,
        epoch: serverEpoch,
        writable: true,
      });

      // 2. MCP-only token is rejected with 403 on both GET and PUT; cross-origin PUT is rejected with 403
      expect((await fetch(`${base}/api/settings/preferences`, { headers: mcpHeaders })).status).toBe(403);
      expect(
        (
          await fetch(`${base}/api/settings/preferences`, {
            method: 'PUT',
            headers: { ...mcpHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ theme: 'dark' }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${base}/api/settings/preferences`, {
            method: 'PUT',
            headers: {
              Authorization: 'Bearer owner-secret-token-123',
              Origin: 'https://evil.example',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ theme: 'dark' }),
          })
        ).status,
      ).toBe(403);

      // 3a. Atomic insert-if-absent migration writes on empty DB (revision 1, changed: true)
      const mig1 = await fetch(`${base}/api/settings/preferences?ifAbsent=1`, {
        method: 'PUT',
        headers: { ...ownerHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: 'dark' }),
      });
      expect(mig1.status).toBe(200);
      expect(await mig1.json()).toEqual({
        preferences: {
          ...DEFAULT_UI_PREFERENCES,
          theme: 'dark',
          hideSamples: null,
        },
        persisted: true,
        revision: 1,
        epoch: serverEpoch,
        changed: true,
      });

      // 3b. Second ifAbsent migration from another browser does NOT overwrite existing persisted row
      const mig2 = await fetch(`${base}/api/settings/preferences?ifAbsent=1`, {
        method: 'PUT',
        headers: { ...ownerHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: 'light', sidebarPinned: false }),
      });
      expect(mig2.status).toBe(200);
      expect(await mig2.json()).toEqual({
        preferences: {
          ...DEFAULT_UI_PREFERENCES,
          theme: 'dark',
          hideSamples: null,
        },
        persisted: true,
        revision: 1,
        epoch: serverEpoch,
        changed: false,
      });

      // 3c. Explicit partial PUT merges without clobbering sibling fields and increments revision
      const r1 = await fetch(`${base}/api/settings/preferences`, {
        method: 'PUT',
        headers: { ...ownerHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ hideSamples: true }),
      });
      expect(r1.status).toBe(200);
      expect(await r1.json()).toEqual({
        preferences: {
          ...DEFAULT_UI_PREFERENCES,
          theme: 'dark',
          hideSamples: true,
        },
        persisted: true,
        revision: 2,
        epoch: serverEpoch,
        changed: true,
      });

      const r2 = await fetch(`${base}/api/settings/preferences`, {
        method: 'PUT',
        headers: { ...ownerHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          alertPosition: 'top-right',
          screenAlertsEnabled: false,
          sidebarPinned: false,
          plugins: { calendar: true },
        }),
      });
      expect(r2.status).toBe(200);
      expect(await r2.json()).toEqual({
        preferences: {
          theme: 'dark',
          hideSamples: true,
          screenAlertsEnabled: false,
          alertPosition: 'top-right',
          sidebarPinned: false,
          plugins: { bookmarks: true, calendar: true },
        },
        persisted: true,
        revision: 3,
        epoch: serverEpoch,
        changed: true,
      });

      // 4. Unknown keys, invalid enum values, and oversized (> 16 KiB) payloads are rejected
      expect(
        (
          await fetch(`${base}/api/settings/preferences`, {
            method: 'PUT',
            headers: { ...ownerHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ theme: 'sepia' }),
          })
        ).status,
      ).toBe(400);

      expect(
        (
          await fetch(`${base}/api/settings/preferences`, {
            method: 'PUT',
            headers: { ...ownerHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ extraField: true }),
          })
        ).status,
      ).toBe(400);

      expect(
        (
          await fetch(`${base}/api/settings/preferences`, {
            method: 'PUT',
            headers: { ...ownerHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ theme: 'dark', pad: 'x'.repeat(20 * 1024) }),
          })
        ).status,
      ).toBe(413);

      // 5. Snapshot backup preserves workspace_settings cleanly (including revision)
      const snapDir = makeTempDir('pharos-prefs-backup-');
      const snapPath = join(snapDir, 'pharos.db');
      store.writeSnapshot(snapPath);
      const restored = new PharosStore(snapDir);
      try {
        const snapRes = restored.getUiPreferences();
        expect(snapRes.epoch).toBeTruthy();
        expect(snapRes.epoch).not.toBe(serverEpoch);
        expect(snapRes).toMatchObject({
          preferences: {
            theme: 'dark',
            hideSamples: true,
            screenAlertsEnabled: false,
            alertPosition: 'top-right',
            sidebarPinned: false,
            plugins: { bookmarks: true, calendar: true },
          },
          persisted: true,
          revision: 3,
        });
      } finally {
        restored.close();
      }
    } finally {
      await close();
      store.close();
    }

    // 6. Reopening the same home directory preserves persisted preferences & revision with a fresh instance epoch
    const reopened = new PharosStore(home);
    try {
      expect(reopened.getUiPreferences()).toMatchObject({
        preferences: {
          theme: 'dark',
          hideSamples: true,
          screenAlertsEnabled: false,
          alertPosition: 'top-right',
          sidebarPinned: false,
          plugins: { bookmarks: true, calendar: true },
        },
        persisted: true,
        revision: 3,
      });
      expect(MCP_TOOL_NAMES).toHaveLength(8);
    } finally {
      reopened.close();
    }
  });

  it('recovers valid sibling fields when stored JSON contains future unknown keys or a damaged field', () => {
    const home = makeTempDir('pharos-prefs-recover-');
    const store = new PharosStore(home);
    store.updateUiPreferences({
      theme: 'dark',
      alertPosition: 'top-left',
      sidebarPinned: false,
      plugins: { calendar: true },
    });
    store.close();

    // Inject an unknown future key AND one invalid field directly into SQLite
    const rawDb = new DatabaseSync(join(home, 'pharos.db'));
    try {
      rawDb
        .prepare('UPDATE workspace_settings SET value_json = ? WHERE key = ?')
        .run(
          JSON.stringify({
            theme: 'dark',
            alertPosition: 'not-a-corner',
            sidebarPinned: false,
            plugins: { calendar: true, bookmarks: 'broken' },
            futureFeatureFlag: true,
          }),
          'ui_preferences',
        );
    } finally {
      rawDb.close();
    }

    const recoveredStore = new PharosStore(home);
    try {
      expect(recoveredStore.getUiPreferences()).toMatchObject({
        preferences: {
          theme: 'dark',
          hideSamples: null,
          screenAlertsEnabled: true,
          alertPosition: 'bottom-left',
          sidebarPinned: false,
          plugins: { bookmarks: true, calendar: true },
        },
        persisted: true,
        revision: 1,
      });

      // Next partial write preserves the recovered sibling values instead of wiping them
      const afterPartial = recoveredStore.updateUiPreferences({ screenAlertsEnabled: false });
      expect(afterPartial).toMatchObject({
        preferences: {
          theme: 'dark',
          hideSamples: null,
          screenAlertsEnabled: false,
          alertPosition: 'bottom-left',
          sidebarPinned: false,
          plugins: { bookmarks: true, calendar: true },
        },
        persisted: true,
        revision: 2,
        changed: true,
      });
    } finally {
      recoveredStore.close();
    }

    // Corrupt non-JSON falls back cleanly to defaults while preserving stored revision (2 -> next write 3!)
    const corruptDb = new DatabaseSync(join(home, 'pharos.db'));
    try {
      corruptDb
        .prepare('UPDATE workspace_settings SET value_json = ? WHERE key = ?')
        .run('{not-json', 'ui_preferences');
    } finally {
      corruptDb.close();
    }
    const corruptStore = new PharosStore(home);
    try {
      expect(corruptStore.getUiPreferences()).toMatchObject({
        preferences: DEFAULT_UI_PREFERENCES,
        persisted: false,
        revision: 2,
      });
      const recoveredWrite = corruptStore.updateUiPreferences({ theme: 'dark' });
      expect(recoveredWrite.revision).toBe(3);
      expect(recoveredWrite.preferences.theme).toBe('dark');
    } finally {
      corruptStore.close();
    }
  });

  it('creates a pre-restore safety backup for a settings-only database with zero projects', () => {
    const home = makeTempDir('pharos-prefs-restore-');
    const sourceDir = makeTempDir('pharos-prefs-source-');

    const sourceStore = new PharosStore(sourceDir);
    sourceStore.updateUiPreferences({ theme: 'light', sidebarPinned: true });
    const backupFile = join(sourceDir, 'source-backup.db');
    sourceStore.writeSnapshot(backupFile);
    sourceStore.close();

    // Target workspace has zero projects, only persisted dark theme settings
    const targetStore = new PharosStore(home);
    targetStore.updateUiPreferences({ theme: 'dark', sidebarPinned: false });
    targetStore.close();

    const result = PharosStore.restoreDatabase(backupFile, home);
    expect(result.safetyBackupPath).toBeTruthy();

    const restored = new PharosStore(home);
    try {
      expect(restored.getUiPreferences().preferences.theme).toBe('light');
    } finally {
      restored.close();
    }
  });

  it('does not mask concurrent external SQLite commits when broadcasting preferences_updated', () => {
    vi.useFakeTimers();
    let dataVersion = 1;
    const mockStore = {
      getDataVersion: () => dataVersion,
    } as unknown as PharosStorePort;

    const hub = new SseHub(mockStore);
    const written: string[] = [];
    const mockClient = {
      writeHead: () => mockClient,
      write: (chunk: string) => {
        written.push(chunk);
        return true;
      },
      end: () => {},
      on: () => {},
    } as unknown as import('node:http').ServerResponse;

    try {
      hub.attach(mockClient);
      // Simulate an external stdio MCP commit arriving before a settings save
      dataVersion = 2;
      hub.broadcast('preferences_updated');
      // Next 600ms poll MUST still detect the external commit and broadcast external_db_commit
      vi.advanceTimersByTime(650);

      const reasons = written
        .filter((f) => f.includes('event: workspace_updated'))
        .map((f) => {
          const line = f.split('\n').find((l) => l.startsWith('data: '));
          return line ? (JSON.parse(line.slice(6)) as { reason: string }).reason : '';
        });
      expect(reasons).toContain('preferences_updated');
      expect(reasons).toContain('external_db_commit');

      // Reverse direction: if an external process commits (e.g. saves preferences) and this server
      // broadcasts an ordinary `project_updated` before polling, `syncPreferences: true` is flagged.
      written.length = 0;
      dataVersion = 3;
      hub.broadcast('project_updated', { projectId: 'prj_test' });
      const payloads = written
        .filter((f) => f.includes('event: workspace_updated'))
        .map((f) => {
          const line = f.split('\n').find((l) => l.startsWith('data: '));
          return line ? (JSON.parse(line.slice(6)) as { reason: string; syncPreferences?: boolean }) : null;
        })
        .filter(Boolean);
      expect(payloads).toContainEqual(
        expect.objectContaining({ reason: 'project_updated', syncPreferences: true }),
      );
    } finally {
      hub.close();
    }
  });

  it('returns defaults on GET and 501 on PUT when a storage adapter omits optional UI preference methods', async () => {
    const home = makeTempDir('pharos-prefs-501-');
    const realStore = new PharosStore(home);
    // Proxy omitting getUiPreferences & updateUiPreferences to simulate a custom adapter without preferences support
    const adapterWithoutPrefs = new Proxy(realStore as PharosStorePort, {
      get(target, prop, receiver) {
        if (prop === 'getUiPreferences' || prop === 'updateUiPreferences') return undefined;
        const val = Reflect.get(target, prop, receiver);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });
    const { server, close } = createPharosHttpServer({ store: adapterWithoutPrefs });

    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected TCP address');
      const base = `http://127.0.0.1:${addr.port}`;

      const getRes = await fetch(`${base}/api/settings/preferences`);
      expect(getRes.status).toBe(200);
      expect(await getRes.json()).toMatchObject({
        preferences: DEFAULT_UI_PREFERENCES,
        persisted: false,
        revision: 0,
        writable: false,
      });

      const putRes = await fetch(`${base}/api/settings/preferences`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({ theme: 'dark' }),
      });
      expect(putRes.status).toBe(501);
    } finally {
      await close();
      realStore.close();
    }
  });
});
