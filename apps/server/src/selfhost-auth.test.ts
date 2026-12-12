import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  constantTimeTokenEquals,
  extractBasicPassword,
  extractBearerToken,
  isLoopbackHost,
  normalizeCommitSha,
  normalizeEnvLabel,
  parseAuthScope,
  parseReportFrameAncestors,
} from './auth.js';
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
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('self-host auth & config helpers', () => {
  it('parses auth scope strictly and normalizes labels and origins', () => {
    expect(parseAuthScope(undefined)).toBe('all');
    expect(parseAuthScope('')).toBe('all');
    expect(parseAuthScope('ALL')).toBe('all');
    expect(parseAuthScope(' mcp ')).toBe('mcp');
    expect(() => parseAuthScope('none')).toThrow(/Invalid PHAROS_AUTH_SCOPE/);

    expect(normalizeEnvLabel('  staging \n preview ')).toBe('staging preview');
    expect(normalizeEnvLabel('   ')).toBeUndefined();
    expect(normalizeEnvLabel('x'.repeat(50))?.length).toBe(32);

    expect(normalizeCommitSha(' abc1234\n')).toBe('abc1234');
    expect(normalizeCommitSha('   ')).toBeUndefined();

    expect(parseReportFrameAncestors('https://a.example.com, http://b.example.com:8080')).toEqual([
      'https://a.example.com',
      'http://b.example.com:8080',
    ]);

    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('::1')).toBe(true);
    expect(isLoopbackHost('0.0.0.0')).toBe(false);
    expect(isLoopbackHost('192.168.10.50')).toBe(false);
  });

  it('compares tokens in constant time and parses Bearer and Basic headers', () => {
    expect(constantTimeTokenEquals('super-secret', 'super-secret')).toBe(true);
    expect(constantTimeTokenEquals('short', 'super-secret')).toBe(false);
    expect(constantTimeTokenEquals('', 'super-secret')).toBe(false);

    expect(extractBearerToken('Bearer my-token-123')).toBe('my-token-123');
    expect(extractBearerToken('bearer   spaced-token  ')).toBe('spaced-token');
    expect(extractBearerToken('Basic dXNlcjpwYXNz')).toBeNull();
    expect(extractBearerToken('Bearer   ')).toBeNull();

    const basicWithColon = Buffer.from('owner:tok:with:colons', 'utf8').toString('base64');
    expect(extractBasicPassword(`Basic ${basicWithColon}`)).toBe('tok:with:colons');
    const basicEmptyPass = Buffer.from('owner:', 'utf8').toString('base64');
    expect(extractBasicPassword(`Basic ${basicEmptyPass}`)).toBeNull();
    expect(extractBasicPassword('Bearer abc')).toBeNull();
  });
});

describe('self-host HTTP auth, health metadata, CSP origins & remote attach_file', () => {
  it('enforces authScope="all" across UI, API, reports, and MCP while keeping /api/health redacted for probes', async () => {
    const home = makeTempDir('pharos-selfhost-all-');
    const staticDir = join(home, 'static');
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(
      join(staticDir, 'index.html'),
      '<!doctype html><html><head><title>Pharos</title></head><body>ok</body></html>',
      'utf-8',
    );

    const store = new PharosStore(home);
    const { project } = store.upsertProgress({
      project: { name: 'Alpha', summary: 'Self-host auth test' },
    });
    const { document } = store.publishDocument({
      projectId: project.id,
      topic: 'Briefs',
      title: 'Status Brief',
      summary: 'Summary',
      takeaway: 'Takeaway',
      html: '<main class="page pharos-editorial"><h1>All systems ready</h1></main>',
    });

    const token = 'secret-token:with-colon';
    const basicAuth = `Basic ${Buffer.from(`owner:${token}`, 'utf8').toString('base64')}`;
    const bearerAuth = `Bearer ${token}`;

    const handle = createPharosHttpServer({
      store,
      staticDir,
      authToken: token,
      authScope: 'all',
      envLabel: 'STAGING <test>',
      commitSha: 'deadbeef',
      version: '2.0.0-test',
      reportFrameAncestors: ['https://app.example.com'],
    });

    try {
      const { url } = await handle.listen(0, '127.0.0.1');

      // 1. Unauthenticated /api/health returns 200 with minimal metadata and no filesystem paths
      const unauthHealthRes = await fetch(`${url}/api/health`);
      expect(unauthHealthRes.status).toBe(200);
      const unauthHealth = (await unauthHealthRes.json()) as Record<string, unknown>;
      expect(unauthHealth['ok']).toBe(true);
      expect(unauthHealth['version']).toBe('2.0.0-test');
      expect(unauthHealth['commitSha']).toBe('deadbeef');
      expect(unauthHealth['envLabel']).toBe('STAGING <test>');
      expect(unauthHealth['authRequired']).toBe(true);
      expect(unauthHealth['authScope']).toBe('all');
      expect(unauthHealth['toolCount']).toBe(7);
      expect(unauthHealth['dbPath']).toBeUndefined();
      expect(unauthHealth['homeDir']).toBeUndefined();
      expect(unauthHealth['filesDir']).toBeUndefined();

      // 2. Authenticated /api/health returns full storage metrics
      const authHealthRes = await fetch(`${url}/api/health`, {
        headers: { Authorization: basicAuth },
      });
      expect(authHealthRes.status).toBe(200);
      const authHealth = (await authHealthRes.json()) as Record<string, unknown>;
      expect(authHealth['dbPath']).toBe(store.paths.dbPath);
      expect(authHealth['homeDir']).toBe(store.paths.homeDir);
      expect(Array.isArray(authHealth['tools'])).toBe(true);

      // 3. Unauthenticated UI, API, and report routes return 401 with Basic challenge
      for (const path of ['/', '/projects/alpha', '/api/workspace', `/reports/${document.id}`]) {
        const res = await fetch(`${url}${path}`);
        expect(res.status).toBe(401);
        expect(res.headers.get('www-authenticate')).toContain('Basic realm="Pharos"');
      }

      // 4. Both Basic and Bearer authorize UI, API, and reports; HTML <title> carries escaped envLabel
      const indexRes = await fetch(`${url}/`, { headers: { Authorization: basicAuth } });
      expect(indexRes.status).toBe(200);
      expect(await indexRes.text()).toContain('<title>[STAGING &lt;test&gt;] Pharos</title>');

      const spaRes = await fetch(`${url}/projects/alpha`, {
        headers: { Authorization: bearerAuth },
      });
      expect(spaRes.status).toBe(200);
      expect(await spaRes.text()).toContain('<title>[STAGING &lt;test&gt;] Pharos</title>');

      const wsRes = await fetch(`${url}/api/workspace`, {
        headers: { Authorization: bearerAuth },
      });
      expect(wsRes.status).toBe(200);

      const reportRes = await fetch(`${url}/reports/${document.id}`, {
        headers: { Authorization: basicAuth },
      });
      expect(reportRes.status).toBe(200);
      expect(reportRes.headers.get('content-security-policy')).toContain('https://app.example.com');

      // 5. /mcp rejects missing auth, wrong token, GET probe, AND Basic auth; accepts Bearer only
      const mcpUnauth = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(mcpUnauth.status).toBe(401);
      expect(mcpUnauth.headers.get('www-authenticate')).toContain('Bearer');

      const mcpGetUnauth = await fetch(`${url}/mcp`);
      expect(mcpGetUnauth.status).toBe(401);

      const mcpBasicRejected = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          Authorization: basicAuth,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(mcpBasicRejected.status).toBe(401);

      const mcpAuthed = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          Authorization: bearerAuth,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(mcpAuthed.status).toBe(200);
      const mcpBody = await mcpAuthed.text();
      expect(mcpBody).toContain('list_projects');
      expect(mcpBody).toContain('ask_decision');
    } finally {
      await handle.close();
      store.close();
    }
  });

  it('supports authScope="mcp" for SSO reverse-proxy deployments and custom authenticate hooks', async () => {
    const home = makeTempDir('pharos-selfhost-mcp-');
    const store = new PharosStore(home);
    const token = 'mcp-only-secret';

    const mcpOnly = createPharosHttpServer({
      store,
      authToken: token,
      authScope: 'mcp',
    });

    try {
      const { url } = await mcpOnly.listen(0, '127.0.0.1');

      // Browser/API/Health pass through (SSO proxy handles them)
      expect((await fetch(`${url}/api/workspace`)).status).toBe(200);
      const health = (await (await fetch(`${url}/api/health`)).json()) as Record<string, unknown>;
      expect(health['authRequired']).toBe(true);
      expect(health['authScope']).toBe('mcp');
      expect(health['dbPath']).toBe(store.paths.dbPath);

      // /mcp still requires Bearer
      const mcpDenied = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(mcpDenied.status).toBe(401);

      const mcpOk = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(mcpOk.status).toBe(200);
    } finally {
      await mcpOnly.close();
    }

    // Custom authenticate hook seam
    const customHookServer = createPharosHttpServer({
      store,
      authenticate: (req) => req.headers['x-custom-auth'] === 'let-me-in',
    });

    try {
      const { url } = await customHookServer.listen(0, '127.0.0.1');
      expect((await fetch(`${url}/api/workspace`)).status).toBe(401);
      expect(
        (await fetch(`${url}/api/workspace`, { headers: { 'x-custom-auth': 'let-me-in' } })).status,
      ).toBe(200);

      const redactedHealth = (await (await fetch(`${url}/api/health`)).json()) as Record<
        string,
        unknown
      >;
      expect(redactedHealth['ok']).toBe(true);
      expect(redactedHealth['authRequired']).toBe(true);
      expect(redactedHealth['dbPath']).toBeUndefined();

      const fullHealth = (await (
        await fetch(`${url}/api/health`, { headers: { 'x-custom-auth': 'let-me-in' } })
      ).json()) as Record<string, unknown>;
      expect(fullHealth['dbPath']).toBe(store.paths.dbPath);
    } finally {
      await customHookServer.close();
    }

    // Throwing authenticate hook must not break /api/health liveness probes
    const throwingHookServer = createPharosHttpServer({
      store,
      authenticate: () => {
        throw new Error('upstream auth outage');
      },
    });
    try {
      const { url } = await throwingHookServer.listen(0, '127.0.0.1');
      const healthRes = await fetch(`${url}/api/health`);
      expect(healthRes.status).toBe(200);
      const body = (await healthRes.json()) as Record<string, unknown>;
      expect(body['ok']).toBe(true);
      expect(body['authRequired']).toBe(true);
      expect(body['dbPath']).toBeUndefined();
    } finally {
      await throwingHookServer.close();
      store.close();
    }
  });

  it('gives actionable remote-host guidance when attach_file sourcePath does not exist on server', () => {
    const home = makeTempDir('pharos-selfhost-attach-');
    const store = new PharosStore(home);
    try {
      const { project } = store.upsertProgress({
        project: { name: 'Remote Guidance', summary: 'Check attach_file error' },
      });
      expect(() =>
        store.attachFile({
          projectId: project.id,
          name: 'missing.png',
          topic: 'Evidence',
          summary: 'Missing local path',
          sourcePath: '/definitely/missing/client-path.png',
        }),
      ).toThrow(/Source file not found[\s\S]*contentBase64[\s\S]*contentText[\s\S]*locationType/);
    } finally {
      store.close();
    }
  });
});
