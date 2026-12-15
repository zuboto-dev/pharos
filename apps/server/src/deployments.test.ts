import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PharosStore } from './db.js';
import { isBlockedProbeIp, parseHealthBody, probeDeploymentHealthUrl } from './deployment-probe.js';
import { createPharosHttpServer } from './http.js';

const tempDirs: string[] = [];
function makeTempHome(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('Project deployment stages & SSRF-hardened remote health probes', () => {
  it('blocks loopback, link-local, cloud-metadata, and non-HTTPS targets in probeDeploymentHealthUrl', async () => {
    expect(isBlockedProbeIp('127.0.0.1')).toBe(true);
    expect(isBlockedProbeIp('169.254.169.254')).toBe(true);
    expect(isBlockedProbeIp('0.0.0.0')).toBe(true);
    expect(isBlockedProbeIp('::1')).toBe(true);
    expect(isBlockedProbeIp('fe80::1')).toBe(true);
    expect(isBlockedProbeIp('::ffff:127.0.0.1')).toBe(true);
    expect(isBlockedProbeIp('::ffff:169.254.169.254')).toBe(true);
    expect(isBlockedProbeIp('::ffff:7f00:1')).toBe(true);
    // Allowed LAN / Tailscale / public remote IPs
    expect(isBlockedProbeIp('100.88.12.4')).toBe(false);
    expect(isBlockedProbeIp('192.168.1.50')).toBe(false);
    expect(isBlockedProbeIp('93.184.216.34')).toBe(false);

    const httpBlocked = await probeDeploymentHealthUrl('http://example.com/api/health');
    expect(httpBlocked.ok).toBe(false);
    expect(httpBlocked.note).toMatch(/https/i);

    const metaBlocked = await probeDeploymentHealthUrl('https://169.254.169.254/latest/meta-data/');
    expect(metaBlocked.ok).toBe(false);
    expect(metaBlocked.note).toMatch(/blocked/i);

    const localBlocked = await probeDeploymentHealthUrl('https://localhost:4310/api/health');
    expect(localBlocked.ok).toBe(false);
    expect(localBlocked.note).toMatch(/blocked/i);

    const credsBlocked = await probeDeploymentHealthUrl('https://admin:secret@example.com/health');
    expect(credsBlocked.ok).toBe(false);
    expect(credsBlocked.note).toMatch(/credentials/i);

    // Incomplete/malformed JSON, HTML pages, {"ok":"false"}, and explicit statuses must never fall through to healthy
    expect(parseHealthBody(200, '{"ok": true', { contentType: 'application/json' }).status).toBe('degraded');
    expect(parseHealthBody(200, '{"ok": true}', { contentType: 'application/json', truncated: true }).status).toBe('degraded');
    expect(parseHealthBody(200, '<!doctype html><html><body>Login</body></html>', { contentType: 'text/html' }).status).toBe('unknown');
    expect(parseHealthBody(200, '{"ok":"false"}', { contentType: 'application/json' }).status).toBe('down');
    expect(parseHealthBody(200, '{"hello":"world"}', { contentType: 'application/json' }).status).toBe('unknown');
    expect(parseHealthBody(200, 'OK', { contentType: 'text/plain' }).status).toBe('healthy');
    expect(parseHealthBody(200, '{"status":"unhealthy"}', { contentType: 'application/json' }).status).toBe('down');
    expect(parseHealthBody(200, '{"status":"stopped"}', { contentType: 'application/json' }).status).toBe('stopped');
    expect(parseHealthBody(200, '{"status":"unknown"}', { contentType: 'application/json' }).status).toBe('unknown');
    expect(parseHealthBody(200, '{"status":"deploying","version":"v0.4.0"}', { contentType: 'application/json' })).toMatchObject({
      status: 'deploying',
      ok: true,
      version: 'v0.4.0',
    });
  });

  it('migrates legacy projects DB, merges deployments via upsert_progress and PATCH, and probes remote stages via POST', async () => {
    // 1. Legacy DB without `projects.deployments_json` migrates cleanly
    const legacyHome = makeTempHome('pharos-dep-legacy-');
    const legacyDb = new DatabaseSync(join(legacyHome, 'pharos.db'));
    legacyDb.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL, summary TEXT NOT NULL, goal TEXT NOT NULL,
        status TEXT NOT NULL, accent TEXT NOT NULL, current_stage_id TEXT,
        updated_at TEXT NOT NULL
      );
      INSERT INTO projects (id, name, slug, category, summary, goal, status, accent, updated_at)
      VALUES ('prj_dep', 'Deploy Lab', 'deploy-lab', 'Product', 'S', 'G', 'on_track', 'blue', '2026-12-01T00:00:00.000Z');
    `);
    legacyDb.close();

    const store = new PharosStore(legacyHome);
    const probeSpy = vi.fn(async (healthUrl: string) => {
      if (healthUrl.includes('stage')) {
        return {
          healthUrl,
          ok: true,
          status: 'healthy' as const,
          httpStatus: 200,
          version: 'v0.4.0-rc1',
          commitSha: '999aaaa',
          checkedAt: '2026-12-15T21:00:00.000Z',
        };
      }
      return {
        healthUrl,
        ok: true,
        status: 'healthy' as const,
        httpStatus: 200,
        version: 'v0.3.0',
        commitSha: '3c84aac',
        checkedAt: '2026-12-15T21:00:00.000Z',
      };
    });

    const token = 'pharos_dep_auth_token_123';
    const handle = createPharosHttpServer({
      store,
      authToken: token,
      probeDeploymentHealth: probeSpy,
    });
    const { url } = await handle.listen(0, '127.0.0.1');

    try {
      // Agent upsert_progress records local_dev + remote_production
      store.upsertProgress({
        project: { id: 'prj_dep' },
        deployments: [
          {
            key: 'local_dev',
            status: 'healthy',
            version: 'v0.4.0-dev',
            commitSha: 'abc1234',
            branch: 'feat/next',
            url: 'http://127.0.0.1:4310',
            updatedBy: 'gemini',
          },
          {
            key: 'remote_production',
            status: 'degraded',
            version: 'v0.2.9',
            commitSha: 'old1111',
            url: 'https://app.example.com',
            healthUrl: 'https://app.example.com/api/health',
            note: 'Owner production note',
            probeNote: 'Previous probe timeout',
            updatedBy: 'health-probe',
          },
        ],
      });

      const afterUpsert = store.getProjectSnapshot('prj_dep').project.deployments ?? [];
      expect(afterUpsert.map((d) => d.key)).toEqual(['local_dev', 'remote_production']);

      // Auth enforced on PATCH
      const unauth = await fetch(`${url}/api/projects/prj_dep/deployments`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deployments: [{ key: 'remote_stage', status: 'healthy' }] }),
      });
      expect(unauth.status).toBe(401);

      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

      // PATCH adds remote_stage while preserving local_dev & remote_production, and supports null clearing
      const patchRes = await fetch(`${url}/api/projects/prj_dep/deployments`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          deployments: [
            {
              key: 'remote_stage',
              status: 'unknown',
              url: 'https://stage.example.com',
              healthUrl: 'https://stage.example.com/api/health',
              note: 'Human note preserved',
            },
            {
              key: 'local_dev',
              branch: null,
            },
          ],
        }),
      });
      expect(patchRes.status).toBe(200);
      const patched = (await patchRes.json()) as {
        deployments: Array<{ key: string; branch?: string; version?: string; healthUrl?: string }>;
      };
      expect(patched.deployments.map((d) => d.key)).toEqual([
        'local_dev',
        'remote_stage',
        'remote_production',
      ]);
      expect(patched.deployments[0]?.version).toBe('v0.4.0-dev');
      expect(patched.deployments[0]?.branch).toBeUndefined();

      // POST /probe skips local_dev, probes remote_stage & remote_production, clears old probe error note, keeps human note
      const probeRes = await fetch(`${url}/api/projects/prj_dep/deployments/probe`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ keys: ['local_dev', 'remote_stage', 'remote_production'] }),
      });
      expect(probeRes.status).toBe(200);
      const probed = (await probeRes.json()) as {
        deployments: Array<{
          key: string;
          status: string;
          version?: string;
          commitSha?: string;
          note?: string;
        }>;
        results: Array<{ key: string; skipped?: boolean; ok: boolean }>;
      };
      expect(probeSpy).toHaveBeenCalledTimes(2);
      expect(probed.results.find((r) => r.key === 'local_dev')?.skipped).toBe(true);
      expect(probed.results.find((r) => r.key === 'remote_stage')?.ok).toBe(true);
      expect(probed.results.find((r) => r.key === 'remote_production')?.ok).toBe(true);

      const stageAfter = probed.deployments.find((d) => d.key === 'remote_stage')!;
      expect(stageAfter.status).toBe('healthy');
      expect(stageAfter.version).toBe('v0.4.0-rc1');
      expect(stageAfter.note).toBe('Human note preserved');

      const prodAfter = probed.deployments.find((d) => d.key === 'remote_production')! as {
        status: string;
        version?: string;
        commitSha?: string;
        note?: string;
        probeNote?: string;
      };
      expect(prodAfter.status).toBe('healthy');
      expect(prodAfter.version).toBe('v0.3.0');
      expect(prodAfter.commitSha).toBe('3c84aac');
      // Owner note stays intact across consecutive probes while probeNote clears on recovery
      expect(prodAfter.note).toBe('Owner production note');
      expect(prodAfter.probeNote).toBeUndefined();

      // Second consecutive probe still preserves owner notes on both remote_stage and remote_production
      const probeRes2 = await fetch(`${url}/api/projects/prj_dep/deployments/probe`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ keys: ['remote_stage', 'remote_production'] }),
      });
      expect(probeRes2.status).toBe(200);
      const probed2 = (await probeRes2.json()) as {
        deployments: Array<{ key: string; note?: string; probeNote?: string }>;
      };
      expect(probed2.deployments.find((d) => d.key === 'remote_stage')?.note).toBe(
        'Human note preserved',
      );
      expect(probed2.deployments.find((d) => d.key === 'remote_production')?.note).toBe(
        'Owner production note',
      );

      // Expanding a 7-char SHA into its full 40-char equivalent does not reset deployedAt
      const beforeExpand = store.getProjectSnapshot('prj_dep').project.deployments!
        .find((d) => d.key === 'remote_production')!;
      const expandRes = store.upsertProjectDeployments('prj_dep', [
        { key: 'remote_production', commitSha: '3c84aac0123456789abcdef0123456789abcdef0' },
      ]);
      const afterExpand = expandRes.deployments.find((d) => d.key === 'remote_production')!;
      expect(afterExpand.deployedAt).toBe(beforeExpand.deployedAt);
    } finally {
      await handle.close();
      store.close();
    }

    // Persists cleanly across SQLite reopen
    const reopened = new PharosStore(legacyHome);
    try {
      const deps = reopened.getProjectSnapshot('prj_dep').project.deployments ?? [];
      expect(deps.find((d) => d.key === 'remote_production')?.commitSha).toBe(
        '3c84aac0123456789abcdef0123456789abcdef0',
      );
    } finally {
      reopened.close();
    }
  });

  it('guards against stale probes, isolates rejected probes, preserves owner notes on failure, and clears stale SHAs when probe reports a newer version only', async () => {
    const home = makeTempHome('pharos-dep-races-');
    const store = new PharosStore(home);
    store.upsertProgress({
      project: { id: 'prj_race', name: 'Race Test', slug: 'race-test', category: 'Product', summary: 'S', goal: 'G' },
      deployments: [
        {
          key: 'remote_dev',
          status: 'healthy',
          version: 'v1.0.0',
          commitSha: '1111111',
          healthUrl: 'https://dev.example.com/api/health',
          note: 'Dev human note',
        },
        {
          key: 'remote_stage',
          status: 'healthy',
          version: 'v1.0.0',
          commitSha: '1111111',
          healthUrl: 'https://stage.example.com/api/health',
          note: 'Stage human note',
        },
        {
          key: 'remote_production',
          status: 'healthy',
          version: 'v1.0.0',
          commitSha: '1111111',
          healthUrl: 'https://prod.example.com/api/health',
          note: 'Prod human note',
        },
      ],
    });

    const probeFn = vi.fn(async (healthUrl: string) => {
      if (healthUrl.includes('dev')) {
        throw new Error('Synthetic adapter crash');
      }
      if (healthUrl.includes('stage')) {
        // Simulate concurrent newer write landing while probe is in flight
        store.upsertProjectDeployments('prj_race', [
          {
            key: 'remote_stage',
            status: 'healthy',
            version: 'v2.0.0',
            commitSha: '2222222',
            updatedBy: 'agent',
          },
        ]);
        return {
          healthUrl,
          ok: true,
          status: 'healthy' as const,
          httpStatus: 200,
          version: 'v1.0.0',
          commitSha: '1111111',
          checkedAt: '2026-12-15T21:00:00.000Z',
        };
      }
      // Production reports a newer version WITHOUT a commitSha -> stale SHA must be cleared
      return {
        healthUrl,
        ok: true,
        status: 'healthy' as const,
        httpStatus: 200,
        version: 'v2.0.0',
        checkedAt: '2026-12-15T21:00:00.000Z',
      };
    });

    const handle = createPharosHttpServer({ store, probeDeploymentHealth: probeFn });
    const { url } = await handle.listen(0, '127.0.0.1');
    try {
      const res = await fetch(`${url}/api/projects/prj_race/deployments/probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        deployments: Array<{
          key: string;
          status: string;
          version?: string;
          commitSha?: string;
          note?: string;
          probeNote?: string;
        }>;
        results: Array<{ key: string; skipped?: boolean; ok: boolean; note?: string }>;
      };

      // Rejected dev probe becomes diagnostic probeNote without losing batch or erasing owner note
      const dev = body.deployments.find((d) => d.key === 'remote_dev')!;
      expect(dev.status).toBe('down');
      expect(dev.note).toBe('Dev human note');
      expect(dev.probeNote).toMatch(/failed unexpectedly/i);

      // Superseded stage probe is discarded -> newer v2.0.0 / 2222222 stays intact
      const stage = body.deployments.find((d) => d.key === 'remote_stage')!;
      expect(stage.version).toBe('v2.0.0');
      expect(stage.commitSha).toBe('2222222');
      expect(stage.note).toBe('Stage human note');
      expect(body.results.find((r) => r.key === 'remote_stage')?.skipped).toBe(true);

      // Prod updated to v2.0.0 without SHA -> stale 1111111 cleared, owner note preserved
      const prod = body.deployments.find((d) => d.key === 'remote_production')!;
      expect(prod.version).toBe('v2.0.0');
      expect(prod.commitSha).toBeUndefined();
      expect(prod.note).toBe('Prod human note');
    } finally {
      await handle.close();
      store.close();
    }
  });

  it('persists custom zone names, skips planned stages during probes, and probes active cloud stages', async () => {
    const home = makeTempHome('pharos-dep-zones-');
    const store = new PharosStore(home);
    store.upsertProgress({
      project: {
        id: 'prj_zones',
        name: 'Zones Lab',
        slug: 'zones-lab',
        category: 'Product',
        summary: 'S',
        goal: 'G',
      },
      deployments: [
        {
          key: 'remote_production',
          zone: 'Home Cluster',
          status: 'healthy',
          version: 'v0.3.0',
          commitSha: '111aaaa',
          healthUrl: 'https://cluster.example.com/api/health',
        },
        {
          key: 'cloud_stage',
          zone: 'Cloud',
          status: 'healthy',
          version: 'v0.3.0',
          healthUrl: 'https://cloud-stage.example.com/api/health',
        },
        {
          key: 'cloud_production',
          zone: 'Cloud',
          status: 'planned',
          healthUrl: 'https://cloud.example.com/api/health',
          note: 'Future hosted SaaS',
        },
      ],
    });

    const probeSpy = vi.fn(async (healthUrl: string) => ({
      healthUrl,
      ok: true,
      status: 'healthy' as const,
      httpStatus: 200,
      version: 'v0.3.1',
      commitSha: '222bbbb',
      checkedAt: '2026-12-15T22:00:00.000Z',
    }));

    const handle = createPharosHttpServer({ store, probeDeploymentHealth: probeSpy });
    const { url } = await handle.listen(0, '127.0.0.1');
    try {
      const snap = store.getProjectSnapshot('prj_zones').project.deployments ?? [];
      expect(snap.find((d) => d.key === 'remote_production')?.zone).toBe('Home Cluster');
      expect(snap.find((d) => d.key === 'cloud_production')?.status).toBe('planned');

      // Default probe probes remote_production & active cloud_stage, skips planned cloud_production
      const res = await fetch(`${url}/api/projects/prj_zones/deployments/probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(200);
      expect(probeSpy).toHaveBeenCalledTimes(2);

      // Explicitly requesting a planned stage skips it cleanly without hitting network
      const explicitRes = await fetch(`${url}/api/projects/prj_zones/deployments/probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keys: ['cloud_production'] }),
      });
      expect(explicitRes.status).toBe(200);
      const explicitBody = (await explicitRes.json()) as {
        results: Array<{ key: string; skipped?: boolean; note?: string }>;
      };
      expect(explicitBody.results[0]?.skipped).toBe(true);
      expect(explicitBody.results[0]?.note).toMatch(/planned/i);
      expect(probeSpy).toHaveBeenCalledTimes(2);

      // Clearing zone via PATCH with null removes the custom zone cleanly
      const clearRes = await fetch(`${url}/api/projects/prj_zones/deployments`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deployments: [{ key: 'remote_production', zone: null }] }),
      });
      expect(clearRes.status).toBe(200);
      const cleared = (await clearRes.json()) as {
        deployments: Array<{ key: string; zone?: string }>;
      };
      expect(cleared.deployments.find((d) => d.key === 'remote_production')?.zone).toBeUndefined();
    } finally {
      await handle.close();
      store.close();
    }
  });
});
