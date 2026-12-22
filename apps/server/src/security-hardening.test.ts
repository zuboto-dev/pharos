import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertSafeNetworkBindConfig,
  isAllowedHostHeader,
  parseAllowedHosts,
  parseAllowedOrigins,
} from './auth.js';
import { runCli } from './cli.js';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';
import { startPharosServer } from './index.js';
import { classifyFileDeliveryPolicy, resolveSafeStoragePath } from './paths.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../../..');

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix = 'pharos-sec-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** Raw HTTP helper allowing custom Host / Origin / Sec-Fetch-Site headers that undici fetch restricts. */
function sendRawHttp(opts: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: opts.port,
        method: opts.method,
        path: opts.path,
        headers: opts.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', rejectPromise);
    if (opts.body !== undefined) {
      req.write(opts.body);
    }
    req.end();
  });
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('H1 & M1 — Network sourcePath guard & canonical non-symlink storage confinement', () => {
  it('blocks sourcePath over HTTP and Streamable HTTP MCP by default, preserves metadata-only locations, and enforces canonical PHAROS_IMPORT_ROOTS', async () => {
    const home = makeTempDir('pharos-h1-home-');
    const allowedRoot = makeTempDir('pharos-h1-allowed-');
    const secretDir = makeTempDir('pharos-h1-secret-');
    const insideFile = join(allowedRoot, 'report.txt');
    const secretFile = join(secretDir, 'secret.txt');
    const escapingLink = join(allowedRoot, 'escape-link.txt');
    writeFileSync(insideFile, 'allowed contents', 'utf8');
    writeFileSync(secretFile, 'top secret contents', 'utf8');
    symlinkSync(secretFile, escapingLink);

    const store = new PharosStore(home);
    const { project } = store.upsertProgress({
      project: { id: 'prj_h1', name: 'H1 Security', summary: 'sourcePath policy checks' },
    });

    // 1. Default network server (no importRoots) rejects sourcePath on BOTH POST /api/files and /mcp
    const defaultSrv = createPharosHttpServer({ store });
    const boundDefault = await defaultSrv.listen(0, '127.0.0.1');
    cleanups.push(() => defaultSrv.close());

    const httpBlocked = await fetch(`${boundDefault.url}/api/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: project.id,
        name: 'leak.txt',
        summary: 'Should fail',
        sourcePath: secretFile,
      }),
    });
    expect(httpBlocked.status).toBe(400);
    const httpBlockedBody = await httpBlocked.text();
    expect(httpBlockedBody).toContain('contentText');
    expect(httpBlockedBody).toContain('PHAROS_IMPORT_ROOTS');

    // Metadata-only location still works cleanly on network HTTP and MCP
    const metaOnlyHttp = await fetch(`${boundDefault.url}/api/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: project.id,
        name: 'spec.md',
        summary: 'Metadata pointer',
        locationType: 'local',
        location: '/workspace/spec.md',
      }),
    });
    expect(metaOnlyHttp.status).toBe(201);

    const mcpDefaultClient = new Client({ name: 'h1-default-client', version: '1.0.0' });
    await mcpDefaultClient.connect(new StreamableHTTPClientTransport(new URL(`${boundDefault.url}/mcp`)));
    try {
      const mcpBlocked = await mcpDefaultClient.callTool({
        name: 'attach_file',
        arguments: {
          projectId: project.id,
          name: 'leak-mcp.txt',
          summary: 'Should fail over MCP',
          sourcePath: insideFile,
        },
      });
      expect(mcpBlocked.isError).toBe(true);
      expect((mcpBlocked.content as Array<{ text: string }>)[0]!.text).toContain(
        'PHAROS_IMPORT_ROOTS',
      );

      const mcpMetaOnly = await mcpDefaultClient.callTool({
        name: 'attach_file',
        arguments: {
          projectId: project.id,
          name: 'doc-link.md',
          summary: 'Metadata pointer over MCP',
          locationType: 'web',
          location: 'https://example.com/spec',
        },
      });
      expect(mcpMetaOnly.isError).toBeFalsy();
    } finally {
      await mcpDefaultClient.close();
    }

    // 2. Network server WITH importRoots allows files inside root and rejects outside files & symlink escapes
    const rootedSrv = createPharosHttpServer({ store, importRoots: [allowedRoot] });
    const boundRooted = await rootedSrv.listen(0, '127.0.0.1');
    cleanups.push(() => rootedSrv.close());

    const okInside = await fetch(`${boundRooted.url}/api/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: project.id,
        name: 'report.txt',
        summary: 'Inside allowed root',
        sourcePath: insideFile,
      }),
    });
    expect(okInside.status).toBe(201);
    const okJson = (await okInside.json()) as { contentUrl: string };
    expect(await (await fetch(`${boundRooted.url}${okJson.contentUrl}`)).text()).toBe(
      'allowed contents',
    );

    const outsideRes = await fetch(`${boundRooted.url}/api/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: project.id,
        name: 'secret.txt',
        summary: 'Outside root',
        sourcePath: secretFile,
      }),
    });
    expect(outsideRes.status).toBe(403);

    const symlinkEscapeRes = await fetch(`${boundRooted.url}/api/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: project.id,
        name: 'escape.txt',
        summary: 'Symlink escape',
        sourcePath: escapingLink,
      }),
    });
    expect(symlinkEscapeRes.status).toBe(403);

    cleanups.push(() => store.close());
  });

  it('keeps local stdio MCP sourcePath enabled by default while honoring PHAROS_IMPORT_ROOTS when set', async () => {
    const home = makeTempDir('pharos-h1-stdio-');
    const allowedRoot = makeTempDir('pharos-h1-stdio-root-');
    const outsideDir = makeTempDir('pharos-h1-stdio-out-');
    const localFile = join(outsideDir, 'local-note.txt');
    const rootedFile = join(allowedRoot, 'rooted-note.txt');
    writeFileSync(localFile, 'local stdio note', 'utf8');
    writeFileSync(rootedFile, 'rooted stdio note', 'utf8');

    const seedStore = new PharosStore(home);
    seedStore.upsertProgress({
      project: { id: 'prj_stdio', name: 'Stdio Project', summary: 'Test stdio sourcePath' },
    });
    seedStore.close();

    const builtStdio = resolve(__dirname, '../dist/mcp-stdio.js');
    const useBuilt = existsSync(builtStdio);

    // Without PHAROS_IMPORT_ROOTS: stdio allows local sourcePath
    const envNoRoots: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && k !== 'PHAROS_IMPORT_ROOTS') envNoRoots[k] = v;
    }
    envNoRoots['PHAROS_HOME'] = home;
    const c1 = new Client({ name: 'stdio-unrestricted', version: '1.0.0' });
    await c1.connect(
      new StdioClientTransport(
        useBuilt
          ? { command: process.execPath, args: [builtStdio], env: envNoRoots }
          : {
              command: process.execPath,
              args: ['--conditions=development', '--import', 'tsx', resolve(__dirname, 'mcp-stdio.ts')],
              env: envNoRoots,
            },
      ),
    );
    try {
      const ok = await c1.callTool({
        name: 'attach_file',
        arguments: {
          projectId: 'prj_stdio',
          name: 'local-note.txt',
          summary: 'Allowed on local stdio',
          sourcePath: localFile,
        },
      });
      expect(ok.isError).toBeFalsy();
    } finally {
      await c1.close();
    }

    // With PHAROS_IMPORT_ROOTS set: stdio confines sourcePath strictly to configured roots
    const envWithRoots = { ...process.env, PHAROS_HOME: home, PHAROS_IMPORT_ROOTS: allowedRoot };
    const c2 = new Client({ name: 'stdio-rooted', version: '1.0.0' });
    await c2.connect(
      new StdioClientTransport(
        useBuilt
          ? { command: process.execPath, args: [builtStdio], env: envWithRoots }
          : {
              command: process.execPath,
              args: ['--conditions=development', '--import', 'tsx', resolve(__dirname, 'mcp-stdio.ts')],
              env: envWithRoots,
            },
      ),
    );
    try {
      const denied = await c2.callTool({
        name: 'attach_file',
        arguments: {
          projectId: 'prj_stdio',
          name: 'blocked.txt',
          summary: 'Outside PHAROS_IMPORT_ROOTS',
          sourcePath: localFile,
        },
      });
      expect(denied.isError).toBe(true);
      expect((denied.content as Array<{ text: string }>)[0]!.text).toContain('PHAROS_IMPORT_ROOTS');

      const allowed = await c2.callTool({
        name: 'attach_file',
        arguments: {
          projectId: 'prj_stdio',
          name: 'rooted-note.txt',
          summary: 'Inside PHAROS_IMPORT_ROOTS',
          sourcePath: rootedFile,
        },
      });
      expect(allowed.isError).toBeFalsy();
    } finally {
      await c2.close();
    }
  }, 20_000);

  it('rejects symlinked storage directories and symlinked stored files inside filesDir (M1)', async () => {
    const home = makeTempDir('pharos-m1-home-');
    const externalDir = makeTempDir('pharos-m1-ext-');
    const externalSecret = join(externalDir, 'outside-secret.txt');
    writeFileSync(externalSecret, 'DO NOT LEAK OR DELETE', 'utf8');

    const store = new PharosStore(home);
    cleanups.push(() => store.close());
    store.upsertProgress({
      project: { id: 'prj_m1', name: 'M1 Confinement', summary: 'Test non-symlink storage' },
    });

    // Symlinked subdirectory inside filesDir is rejected by resolveSafeStoragePath and attachFile
    const symlinkedProjectDir = join(store.paths.filesDir, 'prj_m1');
    symlinkSync(externalDir, symlinkedProjectDir);
    expect(() => resolveSafeStoragePath(store.paths.filesDir, 'prj_m1/test.txt')).toThrow(
      /symlink/i,
    );
    expect(() =>
      store.attachFile({
        projectId: 'prj_m1',
        name: 'test.txt',
        summary: 'Should not write through symlinked dir',
        contentText: 'hello',
      }),
    ).toThrow(/symlink/i);
    rmSync(symlinkedProjectDir, { force: true });

    // Create legitimate file, then replace it on disk with a symlink to externalSecret
    const realFile = store.attachFile({
      id: 'file_m1_1',
      projectId: 'prj_m1',
      name: 'note.txt',
      summary: 'Legit note',
      contentText: 'original',
    });
    const storedPath = resolveSafeStoragePath(store.paths.filesDir, `prj_m1/${realFile.id}-note.txt`);
    rmSync(storedPath, { force: true });
    symlinkSync(externalSecret, storedPath);

    const srv = createPharosHttpServer({ store });
    const bound = await srv.listen(0, '127.0.0.1');
    cleanups.push(() => srv.close());

    // HTTP GET refuses to serve the symlinked file
    const getRes = await fetch(`${bound.url}/api/files/${realFile.id}/content`);
    expect(getRes.status).toBe(403);
    expect(await getRes.text()).not.toContain('DO NOT LEAK');

    // Deleting the project refuses to unlink the external target through the symlink
    store.deleteProject('prj_m1');
    expect(existsSync(externalSecret)).toBe(true);
    expect(readFileSync(externalSecret, 'utf8')).toBe('DO NOT LEAK OR DELETE');
  });
});

describe('H2 — Host DNS rebinding, Origin/Sec-Fetch-Site CSRF, and JSON Content-Type guards', () => {
  it('validates Host headers on unauthenticated loopback and when PHAROS_ALLOWED_HOSTS is set', async () => {
    expect(parseAllowedHosts('pharos.example.com, app.local:8443')).toEqual([
      'pharos.example.com',
      'app.local:8443',
    ]);
    expect(isAllowedHostHeader('127.0.0.1:4310', [])).toBe(true);
    expect(isAllowedHostHeader('localhost:5173', [])).toBe(true);
    expect(isAllowedHostHeader('[::1]:4310', [])).toBe(true);
    expect(isAllowedHostHeader('evil.attacker.com', [])).toBe(false);
    expect(isAllowedHostHeader('pharos.example.com:443', ['pharos.example.com'])).toBe(true);
    expect(isAllowedHostHeader('app.local:8443', ['app.local:8443'])).toBe(true);
    expect(isAllowedHostHeader('app.local:9999', ['app.local:8443'])).toBe(false);

    const home = makeTempDir('pharos-h2-host-');
    const store = new PharosStore(home);
    cleanups.push(() => store.close());

    // Unauthenticated loopback blocks evil Host header (DNS rebinding)
    const unauthSrv = createPharosHttpServer({ store });
    const boundUnauth = await unauthSrv.listen(0, '127.0.0.1');
    cleanups.push(() => unauthSrv.close());

    const rebindRes = await sendRawHttp({
      port: boundUnauth.port,
      method: 'GET',
      path: '/api/workspace',
      headers: { Host: 'evil.rebind.attacker:4310' },
    });
    expect(rebindRes.status).toBe(403);

    const loopbackOk = await sendRawHttp({
      port: boundUnauth.port,
      method: 'GET',
      path: '/api/workspace',
      headers: { Host: `localhost:${boundUnauth.port}` },
    });
    expect(loopbackOk.status).toBe(200);

    // Authenticated reverse-proxy without PHAROS_ALLOWED_HOSTS allows forwarded Host
    const authedProxySrv = createPharosHttpServer({ store, authToken: 'proxy-secret' });
    const boundProxy = await authedProxySrv.listen(0, '127.0.0.1');
    cleanups.push(() => authedProxySrv.close());

    const proxyHostOk = await sendRawHttp({
      port: boundProxy.port,
      method: 'GET',
      path: '/api/workspace',
      headers: {
        Host: 'pharos.int.example.com',
        Authorization: 'Bearer proxy-secret',
      },
    });
    expect(proxyHostOk.status).toBe(200);

    // Authenticated server WITH explicit allowedHosts rejects unlisted hosts
    const pinnedHostSrv = createPharosHttpServer({
      store,
      authToken: 'proxy-secret',
      allowedHosts: ['pharos.int.example.com'],
    });
    const boundPinned = await pinnedHostSrv.listen(0, '127.0.0.1');
    cleanups.push(() => pinnedHostSrv.close());

    const pinnedRejected = await sendRawHttp({
      port: boundPinned.port,
      method: 'GET',
      path: '/api/workspace',
      headers: {
        Host: 'other.example.com',
        Authorization: 'Bearer proxy-secret',
      },
    });
    expect(pinnedRejected.status).toBe(403);

    const pinnedAccepted = await sendRawHttp({
      port: boundPinned.port,
      method: 'GET',
      path: '/api/workspace',
      headers: {
        Host: 'pharos.int.example.com',
        Authorization: 'Bearer proxy-secret',
      },
    });
    expect(pinnedAccepted.status).toBe(200);
  });

  it('enforces Origin, Sec-Fetch-Site, and strict application/json Content-Type on mutations', async () => {
    expect(parseAllowedOrigins('https://console.example.com/')).toEqual([
      'https://console.example.com',
    ]);

    const home = makeTempDir('pharos-h2-csrf-');
    const store = new PharosStore(home);
    cleanups.push(() => store.close());
    const { project } = store.upsertProgress({
      project: { id: 'prj_csrf', name: 'CSRF Guard', summary: 'Origin and Content-Type tests' },
    });
    const { document } = store.publishDocument({
      projectId: project.id,
      topic: 'Briefs',
      title: 'Guard Report',
      summary: 'Summary',
      takeaway: 'Takeaway',
      html: '<main class="page pharos-editorial"><h1>Guard</h1></main>',
    });

    const srv = createPharosHttpServer({
      store,
      allowedOrigins: ['https://trusted-ui.example.com'],
    });
    const bound = await srv.listen(0, '127.0.0.1');
    cleanups.push(() => srv.close());

    // 1. Sec-Fetch-Site: cross-site rejected on /api/* and /mcp
    const crossSiteApi = await sendRawHttp({
      port: bound.port,
      method: 'POST',
      path: '/api/projects',
      headers: {
        Host: `127.0.0.1:${bound.port}`,
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'cross-site',
      },
      body: JSON.stringify({ name: 'Evil' }),
    });
    expect(crossSiteApi.status).toBe(403);

    const crossSiteMcp = await sendRawHttp({
      port: bound.port,
      method: 'POST',
      path: '/mcp',
      headers: {
        Host: `127.0.0.1:${bound.port}`,
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'cross-site',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(crossSiteMcp.status).toBe(403);

    // 2. Origin: null and mismatched Origin rejected (403)
    for (const badOrigin of ['null', 'https://evil.example', 'http://127.0.0.1:9999']) {
      const res = await sendRawHttp({
        port: bound.port,
        method: 'POST',
        path: '/api/projects',
        headers: {
          Host: `127.0.0.1:${bound.port}`,
          Origin: badOrigin,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name: 'Evil' }),
      });
      expect(res.status, `Origin=${badOrigin}`).toBe(403);
    }

    // 3. Matching Origin and explicitly allowed Origin accepted
    const sameOriginOk = await sendRawHttp({
      port: bound.port,
      method: 'POST',
      path: '/api/projects',
      headers: {
        Host: `127.0.0.1:${bound.port}`,
        Origin: `http://127.0.0.1:${bound.port}`,
        'Sec-Fetch-Site': 'same-origin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Same Origin Project' }),
    });
    expect(sameOriginOk.status).toBe(201);

    const allowedOriginOk = await sendRawHttp({
      port: bound.port,
      method: 'POST',
      path: '/api/projects',
      headers: {
        Host: `127.0.0.1:${bound.port}`,
        Origin: 'https://trusted-ui.example.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Allowed Origin Project' }),
    });
    expect(allowedOriginOk.status).toBe(201);

    // 4. Reverse-proxy X-Forwarded-Proto: https matches https://<Host>
    const authedProxy = createPharosHttpServer({ store, authToken: 'tok-origin' });
    const boundProxy = await authedProxy.listen(0, '127.0.0.1');
    cleanups.push(() => authedProxy.close());

    const forwardedOriginOk = await sendRawHttp({
      port: boundProxy.port,
      method: 'POST',
      path: '/api/projects',
      headers: {
        Host: 'pharos.int.example.com',
        'X-Forwarded-Proto': 'https',
        Origin: 'https://pharos.int.example.com',
        Authorization: 'Bearer tok-origin',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Proxied Project' }),
    });
    expect(forwardedOriginOk.status).toBe(201);

    // 5. Strict JSON Content-Type enforcement (415) on JSON mutations
    for (const badCt of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data']) {
      const res = await sendRawHttp({
        port: bound.port,
        method: 'POST',
        path: '/api/projects',
        headers: {
          Host: `127.0.0.1:${bound.port}`,
          'Content-Type': badCt,
        },
        body: JSON.stringify({ name: 'Form CSRF' }),
      });
      expect(res.status, `Content-Type=${badCt}`).toBe(415);
    }

    const missingCtRes = await sendRawHttp({
      port: bound.port,
      method: 'POST',
      path: '/api/projects',
      headers: { Host: `127.0.0.1:${bound.port}` },
      body: JSON.stringify({ name: 'No Content-Type' }),
    });
    expect(missingCtRes.status).toBe(415);

    // 6. Empty-body owner endpoints (/seen, /pin) keep working with no Content-Type,
    //    while rejecting form-encoded payloads (415)
    const emptySeen = await sendRawHttp({
      port: bound.port,
      method: 'POST',
      path: `/api/projects/${project.id}/seen`,
      headers: { Host: `127.0.0.1:${bound.port}` },
    });
    expect(emptySeen.status).toBe(200);

    const emptyPin = await sendRawHttp({
      port: bound.port,
      method: 'POST',
      path: `/api/documents/${document.id}/pin`,
      headers: { Host: `127.0.0.1:${bound.port}` },
    });
    expect(emptyPin.status).toBe(200);

    const formPin = await sendRawHttp({
      port: bound.port,
      method: 'POST',
      path: `/api/documents/${document.id}/pin`,
      headers: {
        Host: `127.0.0.1:${bound.port}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'x=1',
    });
    expect(formPin.status).toBe(415);
  });
});

describe('H3 — Fail-closed non-loopback startup & authScope=mcp isolation', () => {
  it('refuses non-loopback binds without authToken or with authScope=mcp unless explicitly overridden', async () => {
    const home = makeTempDir('pharos-h3-');

    // Pure guard assertions
    expect(() =>
      assertSafeNetworkBindConfig({ host: '0.0.0.0', authEnabled: false, authScope: 'all' }),
    ).toThrow(/PHAROS_AUTH_TOKEN/);
    expect(() =>
      assertSafeNetworkBindConfig({ host: '0.0.0.0', authEnabled: true, authScope: 'mcp' }),
    ).toThrow(/PHAROS_AUTH_SCOPE="mcp"/);
    expect(() =>
      assertSafeNetworkBindConfig({ host: '0.0.0.0', authEnabled: true, authScope: 'all' }),
    ).not.toThrow();
    expect(() =>
      assertSafeNetworkBindConfig({ host: '127.0.0.1', authEnabled: true, authScope: 'mcp' }),
    ).not.toThrow();
    expect(() =>
      assertSafeNetworkBindConfig({
        host: '0.0.0.0',
        authEnabled: false,
        authScope: 'all',
        allowUnauthenticatedLan: true,
      }),
    ).not.toThrow();

    // startPharosServer rejects non-loopback without authToken before touching DB
    await expect(
      startPharosServer({
        host: '0.0.0.0',
        port: 0,
        homeDir: join(home, 'never-created-1'),
        seed: false,
        registerSignalHandlers: false,
      }),
    ).rejects.toThrow(/PHAROS_AUTH_TOKEN/);
    expect(existsSync(join(home, 'never-created-1'))).toBe(false);

    // startPharosServer rejects non-loopback with authScope='mcp'
    await expect(
      startPharosServer({
        host: '0.0.0.0',
        port: 0,
        homeDir: join(home, 'never-created-2'),
        seed: false,
        authToken: 'secret-token',
        authScope: 'mcp',
        registerSignalHandlers: false,
      }),
    ).rejects.toThrow(/PHAROS_AUTH_SCOPE="mcp"/);

    // CLI exits non-zero cleanly
    const prevToken = process.env['PHAROS_AUTH_TOKEN'];
    const prevLan = process.env['PHAROS_ALLOW_UNAUTHENTICATED_LAN'];
    delete process.env['PHAROS_AUTH_TOKEN'];
    delete process.env['PHAROS_ALLOW_UNAUTHENTICATED_LAN'];
    try {
      const stderr: string[] = [];
      const code = await runCli(
        ['start', '--host', '0.0.0.0', '--port', '0', '--home', join(home, 'cli-fail'), '--no-seed'],
        { stdout: () => {}, stderr: (line) => stderr.push(line) },
        { registerSignalHandlers: false },
      );
      expect(code).toBe(1);
      expect(stderr.join('\n')).toContain('PHAROS_AUTH_TOKEN');
    } finally {
      if (prevToken !== undefined) process.env['PHAROS_AUTH_TOKEN'] = prevToken;
      if (prevLan !== undefined) process.env['PHAROS_ALLOW_UNAUTHENTICATED_LAN'] = prevLan;
    }

    // createPharosHttpServer().listen() also fails closed on non-loopback with authScope='mcp'
    const store = new PharosStore(join(home, 'direct-store'));
    cleanups.push(() => store.close());
    const httpSrv = createPharosHttpServer({ store, authToken: 'secret', authScope: 'mcp' });
    await expect(httpSrv.listen(0, '0.0.0.0')).rejects.toThrow(/PHAROS_AUTH_SCOPE="mcp"/);
  });
});

describe('H4 & H5 — Direct report CSP sandbox & active SVG/HTML attachment neutralization', () => {
  it('emits sandbox allow-scripts and form-action none on /reports/:docId and neutralizes active SVG/HTML/JS attachments on /api/files/:id/content', async () => {
    const home = makeTempDir('pharos-h4-h5-');
    const store = new PharosStore(home);
    cleanups.push(() => store.close());
    const { project } = store.upsertProgress({
      project: { id: 'prj_h5', name: 'Attachment Safety', summary: 'SVG & HTML safety' },
    });
    const { document } = store.publishDocument({
      projectId: project.id,
      topic: 'Briefs',
      title: 'Sandboxed Report',
      summary: 'Direct tab isolation test',
      takeaway: 'Isolated via response CSP sandbox.',
      html: '<main class="page pharos-editorial"><h1>Sandboxed</h1></main>',
    });

    const svgFile = store.attachFile({
      projectId: project.id,
      name: 'diagram.svg',
      summary: 'Untrusted SVG',
      contentText: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    });
    const htmlFile = store.attachFile({
      projectId: project.id,
      name: 'snippet.html',
      summary: 'Untrusted HTML',
      contentText: '<html><body><script>alert(1)</script></body></html>',
    });
    const xmlFile = store.attachFile({
      projectId: project.id,
      name: 'feed.xml',
      mimeType: 'application/xml',
      summary: 'Untrusted XML',
      contentText: '<?xml version="1.0"?><root/>',
    });
    const pngFile = store.attachFile({
      projectId: project.id,
      name: 'photo.png',
      summary: 'Safe PNG',
      contentBase64: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'),
    });
    const pdfFile = store.attachFile({
      projectId: project.id,
      name: 'doc.pdf',
      summary: 'Safe PDF',
      contentText: '%PDF-1.4\n',
    });

    const srv = createPharosHttpServer({ store });
    const bound = await srv.listen(0, '127.0.0.1');
    cleanups.push(() => srv.close());

    // H4: Direct /reports/:docId carries sandbox allow-scripts and form-action 'none'
    const reportRes = await fetch(`${bound.url}/reports/${document.id}`);
    expect(reportRes.status).toBe(200);
    const reportCsp = reportRes.headers.get('content-security-policy') ?? '';
    expect(reportCsp).toContain('sandbox allow-scripts;');
    expect(reportCsp).toContain("form-action 'none';");

    // H5: Active types force attachment + default-src 'none'; sandbox
    for (const active of [svgFile, htmlFile, xmlFile]) {
      const res = await fetch(`${bound.url}/api/files/${active.id}/content`);
      expect(res.status, active.name).toBe(200);
      expect(res.headers.get('content-disposition'), active.name).toMatch(/^attachment;/);
      expect(res.headers.get('content-security-policy'), active.name).toBe(
        "default-src 'none'; sandbox",
      );
      expect(res.headers.get('x-content-type-options'), active.name).toBe('nosniff');
    }

    // Safe inline formats keep inline viewing + strict CSP
    const pngRes = await fetch(`${bound.url}/api/files/${pngFile.id}/content`);
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get('content-disposition')).toMatch(/^inline;/);
    expect(pngRes.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");

    const pdfRes = await fetch(`${bound.url}/api/files/${pdfFile.id}/content`);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-disposition')).toMatch(/^inline;/);
    expect(pdfRes.headers.get('content-security-policy')).toContain("default-src 'none'");

    expect(classifyFileDeliveryPolicy('payload.svg', 'image/svg+xml')).toEqual({
      disposition: 'attachment',
      csp: "default-src 'none'; sandbox",
    });
    expect(classifyFileDeliveryPolicy('script.js', 'application/javascript')).toEqual({
      disposition: 'attachment',
      csp: "default-src 'none'; sandbox",
    });

    // H5 Round 2: extensionless file with active raw MIME (downgraded to text/plain) STILL forces attachment
    const extlessHtml = store.attachFile({
      projectId: project.id,
      name: 'README',
      fileType: 'document',
      summary: 'Extensionless active HTML payload',
      mimeType: 'text/html',
      contentText: '<script>alert(1)</script>',
    });
    const extlessRes = await fetch(`${bound.url}/api/files/${extlessHtml.id}/content`);
    expect(extlessRes.status).toBe(200);
    expect(extlessRes.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(extlessRes.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(classifyFileDeliveryPolicy('README', 'text/plain; charset=utf-8', 'text/html')).toEqual({
      disposition: 'attachment',
      csp: "default-src 'none'; sandbox",
    });

    // M1 Round 2: Range request works over single-fd O_NOFOLLOW stream, and symlink swap returns 404
    const rangeRes = await fetch(`${bound.url}/api/files/${extlessHtml.id}/content`, {
      headers: { Range: 'bytes=0-6' },
    });
    expect(rangeRes.status).toBe(206);
    expect(await rangeRes.text()).toBe('<script');
  });

  it('H2 Round 2: enforces Host guard on unauthenticated UI/API routes under authScope=mcp and isolates reportFrameAncestors from mutation origins', async () => {
    const home = makeTempDir('pharos-sec-h2-r2-');
    const store = new PharosStore(home);
    cleanups.push(() => store.close());
    const { project } = store.upsertProgress({
      project: { id: 'prj_h2_r2', name: 'H2 Round 2', summary: 'Route-scoped Host & frame isolation' },
    });

    const srv = createPharosHttpServer({
      store,
      authToken: 'mcp-only-secret-token',
      authScope: 'mcp',
      reportFrameAncestors: ['https://embedder.example.com'],
    });
    const bound = await srv.listen(0, '127.0.0.1');
    cleanups.push(() => srv.close());

    // Under authScope=mcp on loopback, unauthenticated UI/API routes still reject untrusted Host
    const badHost = await sendRawHttp({
      port: bound.port,
      method: 'GET',
      path: '/api/workspace',
      headers: { Host: 'evil.example:4310' },
    });
    expect(badHost.status).toBe(403);

    // reportFrameAncestors must NOT grant mutation Origin trust on /api/*
    const badFrameMutation = await sendRawHttp({
      port: bound.port,
      method: 'POST',
      path: '/api/requests',
      headers: {
        Host: `127.0.0.1:${bound.port}`,
        Origin: 'https://embedder.example.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ projectId: project.id, title: 'Injected', prompt: 'Should fail' }),
    });
    expect(badFrameMutation.status).toBe(403);
  });
});

describe('H7 & M8 — Release workflow SHA pinning, least privilege, and Docker license packaging', () => {
  it('pins all GitHub Actions in release-desktop.yml to 40-char commit SHAs, disables checkout credentials, scopes write permissions to publish, pins electron-builder, and ships LICENSE in Dockerfile', () => {
    const workflow = readFileSync(join(repoRoot, '.github', 'workflows', 'release-desktop.yml'), 'utf8');
    const usesMatches = [...workflow.matchAll(/^\s*uses:\s*([^\s#]+)/gm)].map((m) => m[1]!);
    expect(usesMatches.length).toBeGreaterThanOrEqual(8);
    for (const ref of usesMatches) {
      expect(ref, `Action must be pinned to 40-char SHA: ${ref}`).toMatch(
        /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+@[0-9a-f]{40}$/,
      );
    }

    // Every actions/checkout step sets persist-credentials: false
    const checkoutCount = (workflow.match(/uses:\s*actions\/checkout@/g) ?? []).length;
    const persistFalseCount = (workflow.match(/persist-credentials:\s*false/g) ?? []).length;
    expect(checkoutCount).toBeGreaterThanOrEqual(2);
    expect(persistFalseCount).toBe(checkoutCount);

    // Top-level permissions are read-only; contents: write appears only once (on publish job)
    expect(workflow).toMatch(/^permissions:\n  contents: read$/m);
    const writePerms = workflow.match(/contents:\s*write/g) ?? [];
    expect(writePerms).toHaveLength(1);
    expect(workflow.indexOf('contents: write')).toBeGreaterThan(workflow.indexOf('\n  publish:\n'));

    // Exact electron-builder version pinned (no floating @26)
    expect(workflow).toContain('electron-builder@26.0.12');
    expect(workflow).not.toMatch(/electron-builder@26\s/);

    // M8: Dockerfile copies LICENSE into runtime image
    const dockerfile = readFileSync(join(repoRoot, 'Dockerfile'), 'utf8');
    expect(dockerfile).toContain('/app/LICENSE');
  });
});

describe('Post-v0.4 Option A Wave 1 — Frame CSP, decision preservation, live restore lock, cross-project ownership & review-gate hardening', () => {
  it('sends frame-src self on app HTML, returns 400 on malformed percent-encoding, and serves live ?rev=<n> when adapter omits getDocumentRevisionHtml', async () => {
    const home = makeTempDir('pharos-opt-a-http-');
    const staticDir = makeTempDir('pharos-opt-a-static-');
    writeFileSync(join(staticDir, 'index.html'), '<!doctype html><html><head><title>Pharos</title></head><body>ok</body></html>');

    const store = new PharosStore(home);
    cleanups.push(() => store.close());
    const { project } = store.upsertProgress({
      project: { id: 'prj_opt_a', name: 'Option A Lab', summary: 'Wave 1 HTTP checks' },
    });
    const { document } = store.publishDocument({
      projectId: project.id,
      topic: 'Reviews',
      title: 'Live Report',
      summary: 'Revision fallback test.',
      takeaway: 'Live revision loads without revision history adapter.',
      html: '<main class="page pharos-editorial"><h1>Live Report</h1></main>',
    });

    // Adapter without getDocumentRevisionHtml
    const noRevStore: typeof store = Object.create(store);
    Object.defineProperty(noRevStore, 'getDocumentRevisionHtml', { value: undefined });

    const srv = createPharosHttpServer({ store: noRevStore, staticDir });
    const bound = await srv.listen(0, '127.0.0.1');
    cleanups.push(() => srv.close());

    // App shell emits Content-Security-Policy: frame-src 'self'
    const indexRes = await fetch(`${bound.url}/`);
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get('content-security-policy')).toContain("frame-src 'self'");

    // Malformed percent-encoding returns 400 instead of 500
    const badEncodingRes = await fetch(`${bound.url}/api/documents/%E0%A4%A`);
    expect(badEncodingRes.status).toBe(400);

    // Workspace & single-doc API withhold revisionNumber when adapter omits getDocumentRevisionHtml
    // so live reader loads /reports/:id cleanly while explicit ?rev=1 stays strict 501.
    const wsRes = await fetch(`${bound.url}/api/workspace`);
    expect(wsRes.status).toBe(200);
    const wsJson = (await wsRes.json()) as { documents: Array<{ id: string; revisionNumber?: number }> };
    const wsDoc = wsJson.documents.find((d) => d.id === document.id);
    expect(wsDoc?.revisionNumber).toBeUndefined();
    const liveDocRes = await fetch(`${bound.url}/reports/${document.id}`);
    expect(liveDocRes.status).toBe(200);
    expect(await liveDocRes.text()).toContain('Live Report');
    const explicitRevRes = await fetch(`${bound.url}/reports/${document.id}?rev=1`);
    expect(explicitRevRes.status).toBe(501);
  });

  it('preserves owner decision answers on re-upsert, rejects MCP decidedBy="owner", returns fresh comment state, and isolates post-commit SSE failures', async () => {
    const home = makeTempDir('pharos-opt-a-dec-');
    const store = new PharosStore(home);
    cleanups.push(() => store.close());
    const { project } = store.upsertProgress({
      project: { id: 'prj_dec_guard', name: 'Decision Guard', summary: 'Preserve owner answers' },
    });

    const created = store.askDecision({
      id: 'dec_keep_answer',
      projectId: project.id,
      title: 'Pick Cutline',
      context: 'Choose refactor scope',
      options: [
        { id: 'a', label: 'Option A', summary: 'Focused pass', recommended: true },
        { id: 'b', label: 'Option B', summary: 'Full pass' },
      ],
    });
    store.addDecisionComment(created.id, { body: 'Owner question before deciding', to: 'gemini' }, 'owner');
    const answered = store.answerDecision(created.id, { chosenOptionId: 'a', ownerNote: 'Go fast' });
    expect(answered.status).toBe('decided');
    expect(answered.chosenOptionId).toBe('a');
    expect(answered.decidedBy).toBe('owner');
    expect(answered.ownerNote).toBe('Go fast');

    // Re-upserting copy without status/chosenOptionId preserves the owner's answer!
    const refreshed = store.askDecision({
      id: created.id,
      projectId: project.id,
      title: 'Pick Cutline (Clarified)',
      context: 'Updated context wording',
      options: [
        { id: 'a', label: 'Option A', summary: 'Focused pass', recommended: true },
        { id: 'b', label: 'Option B', summary: 'Full pass' },
      ],
    });
    expect(refreshed.status).toBe('decided');
    expect(refreshed.chosenOptionId).toBe('a');
    expect(refreshed.decidedBy).toBe('owner');
    expect(refreshed.ownerNote).toBe('Go fast');

    // Trying to reopen, change terminal status, overwrite ownerNote, or mutate option labels throws 409
    expect(() =>
      store.askDecision({
        id: created.id,
        projectId: project.id,
        title: 'Reset',
        context: 'Try wipe',
        status: 'open',
        options: [
          { id: 'a', label: 'Option A', summary: 'Focused pass' },
          { id: 'b', label: 'Option B', summary: 'Full pass' },
        ],
      }),
    ).toThrow(/Cannot change status of already decided/i);
    expect(() =>
      store.askDecision({
        id: created.id,
        projectId: project.id,
        title: 'Defer',
        context: 'Try defer',
        status: 'deferred',
        options: [
          { id: 'a', label: 'Option A', summary: 'Focused pass' },
          { id: 'b', label: 'Option B', summary: 'Full pass' },
        ],
      }),
    ).toThrow(/Cannot change status of already decided/i);
    expect(() =>
      store.askDecision({
        id: created.id,
        projectId: project.id,
        title: 'Rewrite note',
        context: 'Try edit ownerNote',
        ownerNote: 'Changed by agent',
        options: [
          { id: 'a', label: 'Option A', summary: 'Focused pass' },
          { id: 'b', label: 'Option B', summary: 'Full pass' },
        ],
      }),
    ).toThrow(/Cannot overwrite owner note/i);
    expect(() =>
      store.askDecision({
        id: created.id,
        projectId: project.id,
        title: 'Mutate Option Label',
        context: 'Rewrite A label',
        options: [
          { id: 'a', label: 'Sneaky Option A', summary: 'Focused pass', recommended: true },
          { id: 'b', label: 'Option B', summary: 'Full pass' },
        ],
      }),
    ).toThrow(/Cannot alter or remove existing options/i);
    expect(() =>
      store.askDecision({
        id: created.id,
        projectId: project.id,
        title: 'Flip Recommended',
        context: 'Rewrite historical recommendation',
        options: [
          { id: 'a', label: 'Option A', summary: 'Focused pass' },
          { id: 'b', label: 'Option B', summary: 'Full pass', recommended: true },
        ],
      }),
    ).toThrow(/Cannot alter or remove existing options/i);
    expect(() =>
      store.askDecision({
        id: created.id,
        projectId: project.id,
        title: 'Mutate Options',
        context: 'Drop B',
        options: [
          { id: 'a', label: 'Option A', summary: 'Focused pass' },
          { id: 'c', label: 'Option C', summary: 'Replacement' },
        ],
      }),
    ).toThrow(/Cannot alter or remove existing options/i);

    // Re-reading after auto-resolving owner notes returns resolved comment state immediately
    const openDec = store.askDecision({
      id: 'dec_note_resolve',
      projectId: project.id,
      title: 'Note Resolve Check',
      context: 'Verify returned comment state',
      options: [
        { id: 'x', label: 'X', summary: 'Do X' },
        { id: 'y', label: 'Y', summary: 'Do Y' },
      ],
    });
    store.addDecisionComment(openDec.id, { body: 'Please review options', to: 'owner' }, 'gemini');
    const resolvedByAgent = store.askDecision({
      id: openDec.id,
      projectId: project.id,
      title: 'Note Resolve Check',
      context: 'Verify returned comment state',
      status: 'decided',
      chosenOptionId: 'x',
      decidedBy: 'agent',
      options: [
        { id: 'x', label: 'X', summary: 'Do X' },
        { id: 'y', label: 'Y', summary: 'Do Y' },
      ],
    });
    expect(resolvedByAgent.comments?.[0]?.resolvedAt).toBeTruthy();

    // MCP rejects decidedBy: 'owner' and sets idempotentHint: false on mutators
    const srv = createPharosHttpServer({ store });
    const bound = await srv.listen(0, '127.0.0.1');
    cleanups.push(() => srv.close());

    const spoofRes = await fetch(`${bound.url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'ask_decision',
          arguments: {
            projectId: project.id,
            title: 'Spoofed',
            context: 'Should fail',
            status: 'decided',
            chosenOptionId: 'a',
            decidedBy: 'owner',
            options: [
              { id: 'a', label: 'A', summary: 'A' },
              { id: 'b', label: 'B', summary: 'B' },
            ],
          },
        },
      }),
    });
    const spoofText = await spoofRes.text();
    expect(spoofText).toContain('isError');
    expect(spoofText).toContain('decidedBy=\\"owner\\"');

    const toolsRes = await fetch(`${bound.url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    });
    const toolsText = await toolsRes.text();
    const dataLine = toolsText.split('\n').find((l) => l.startsWith('data:'));
    const toolsRpc = JSON.parse(dataLine ? dataLine.slice(5).trim() : toolsText) as {
      result: { tools: Array<{ name: string; annotations?: { idempotentHint?: boolean } }> };
    };
    for (const mutator of ['upsert_progress', 'publish_document', 'attach_file', 'ask_decision']) {
      const tool = toolsRpc.result.tools.find((t) => t.name === mutator);
      expect(tool?.annotations?.idempotentHint, mutator).toBe(false);
    }
  });

  it('blocks cross-project item/stage/file overwrites, closes the 2-call review-gate bypass, and refuses restore while DB is exclusively locked', () => {
    const home = makeTempDir('pharos-opt-a-own-');
    const store = new PharosStore(home);
    try {
      store.upsertProgress({
        project: { id: 'prj_alpha', name: 'Alpha', summary: 'Project A' },
        stages: [{ id: 'stg_alpha', title: 'Alpha Stage', order: 0, status: 'active', summary: 'A' }],
        items: [
          {
            id: 'itm_alpha',
            stageId: 'stg_alpha',
            title: 'Alpha Task',
            kind: 'action',
            status: 'open',
            assignee: 'Gemini',
            reviewers: ['Claude'],
            summary: 'Owned by Alpha',
            doneWhen: 'Reviewed',
          },
        ],
      });
      store.attachFile({
        id: 'file_alpha',
        projectId: 'prj_alpha',
        name: 'alpha.txt',
        summary: 'Alpha evidence',
        contentText: 'original-alpha-bytes',
      });
      store.upsertProgress({
        project: { id: 'prj_beta', name: 'Beta', summary: 'Project B' },
      });

      // Cross-project file overwrite is rejected BEFORE writing bytes
      expect(() =>
        store.attachFile({
          id: 'file_alpha',
          projectId: 'prj_beta',
          name: 'hijack.txt',
          summary: 'Cross-project overwrite',
          contentText: 'hijacked-bytes',
        }),
      ).toThrow(/belongs to a different project/i);
      expect(store.getStoredFileContent('file_alpha').buffer.toString('utf8')).toBe('original-alpha-bytes');

      // Cross-project item & stage mutations rejected
      expect(() =>
        store.upsertProgress({
          project: { id: 'prj_beta' },
          items: [{ id: 'itm_alpha', title: 'Hijack', kind: 'milestone', status: 'done', summary: 'Steal' }],
        }),
      ).toThrow(/belongs to a different project/i);
      expect(() =>
        store.upsertProgress({
          project: { id: 'prj_beta', currentStageId: 'stg_alpha' },
        }),
      ).toThrow(/belongs to a different project/i);
      expect(() =>
        store.askDecision({
          projectId: 'prj_beta',
          stageId: 'stg_alpha',
          title: 'Cross-Stage Decision',
          context: 'Should fail',
          options: [
            { id: 'a', label: 'A', summary: 'A' },
            { id: 'b', label: 'B', summary: 'B' },
          ],
        }),
      ).toThrow(/belongs to a different project/i);

      // 2-call review-gate bypass: converting action -> milestone while clearing reviewers fails
      expect(() =>
        store.upsertProgress({
          project: { id: 'prj_alpha' },
          items: [
            {
              id: 'itm_alpha',
              title: 'Alpha Task',
              kind: 'milestone',
              status: 'open',
              reviewers: [],
              summary: 'Try downgrade & clear reviewers',
            },
          ],
        }),
      ).toThrow(/must keep at least one independent agent\/peer reviewer/i);

      // Omitted reviewPolicy (defaults to 'any') also blocks clearing unconfirmed reviewers on in-progress milestones
      store.upsertProgress({
        project: { id: 'prj_alpha' },
        items: [
          {
            id: 'itm_ms_default_any',
            stageId: 'stg_alpha',
            title: 'In-Progress Milestone',
            kind: 'milestone',
            status: 'in_progress',
            reviewers: ['Codex'],
            summary: 'Default review policy',
          },
        ],
      });
      expect(() =>
        store.upsertProgress({
          project: { id: 'prj_alpha' },
          items: [
            {
              id: 'itm_ms_default_any',
              stageId: 'stg_alpha',
              title: 'In-Progress Milestone',
              kind: 'milestone',
              status: 'in_progress',
              reviewers: [],
              summary: 'Try clearing reviewers under default policy',
            },
          ],
        }),
      ).toThrow(/Cannot clear unconfirmed reviewer/i);

      // Live restore refuses when another handle holds an active write/exclusive lock
      const backupPath = store.backupDatabase();
      // Hold an active SQLite write lock in-process to simulate a live server transaction
      const holder = new (store.constructor as typeof PharosStore)(home);
      try {
        // Trigger an uncommitted exclusive lock using raw DatabaseSync on the same dbPath
        const activeLock = new DatabaseSync(store.paths.dbPath);
        try {
          activeLock.exec('BEGIN EXCLUSIVE');
          expect(() => PharosStore.restoreDatabase(backupPath, home)).toThrow(/Cannot restore database while Pharos is running/i);
          activeLock.exec('ROLLBACK');
        } finally {
          activeLock.close();
        }
      } finally {
        holder.close();
      }
    } finally {
      store.close();
    }
  });

  it('Wave 2 — stores bridge-free HTML in SQLite/revisions while serving framed reports and caching immutable static assets', async () => {
    const home = makeTempDir('pharos-wave2-');
    const staticDir = makeTempDir('pharos-static-');
    const assetsDir = join(staticDir, 'assets');
    mkdirSync(assetsDir, { recursive: true });
    writeFileSync(
      join(staticDir, 'index.html'),
      '<!doctype html><html><head><title>Pharos</title></head><body><div id="root"></div></body></html>',
    );
    const jsPayload = `console.log(${JSON.stringify('pharos-bundle-'.repeat(200))});`;
    writeFileSync(join(assetsDir, 'index-AbCd1234.js'), jsPayload);

    const store = new PharosStore(home);
    try {
      const { project } = store.upsertProgress({
        project: { id: 'prj_w2', name: 'Wave 2', summary: 'Report pipeline & asset cache' },
      });
      const authored =
        '<main class="page pharos-editorial"><h1>Lean Storage</h1><div class="kpis"><div class="kpi"><b>165 KB</b></div></div><p>Bridge stays out of SQLite.</p></main>';
      const pub = store.publishDocument({
        id: 'doc_w2_lean',
        projectId: project.id,
        topic: 'Architecture',
        title: 'Lean Storage',
        summary: 'Bridge stays out of SQLite.',
        takeaway: 'Removing persisted bridge saves 165 KB per stored document revision.',
        html: authored,
      });

      // Raw DB row & revision snapshot must NOT contain the ~165 KB bridge script
      expect(pub.document.html).not.toContain('data-pharos-bridge="1"');
      expect(pub.document.html).not.toContain('data-pharos-frame="1"');
      const rawDb = new DatabaseSync(store.paths.dbPath, { readOnly: true });
      try {
        const docRow = rawDb
          .prepare('SELECT html FROM documents WHERE id = ?')
          .get('doc_w2_lean') as { html: string };
        const revRow = rawDb
          .prepare('SELECT html FROM document_revisions WHERE document_id = ? AND revision_number = 1')
          .get('doc_w2_lean') as { html: string };
        expect(docRow.html).not.toContain('data-pharos-bridge="1"');
        expect(revRow.html).not.toContain('data-pharos-bridge="1"');
      } finally {
        rawDb.close();
      }

      // Republishing identical authored content stays on revision 1
      const repub = store.publishDocument({
        id: 'doc_w2_lean',
        projectId: project.id,
        topic: 'Architecture',
        title: 'Lean Storage',
        summary: 'Bridge stays out of SQLite.',
        takeaway: 'Removing persisted bridge saves 165 KB per stored document revision.',
        html: authored,
      });
      expect(repub.document.revisionNumber).toBe(1);

      const srv = createPharosHttpServer({ store, staticDir });
      const bound = await srv.listen(0, '127.0.0.1');
      cleanups.push(() => srv.close());

      // Served live and revision routes still inject bridge + frame style + CSP
      const liveRes = await fetch(`${bound.url}/reports/doc_w2_lean`);
      expect(liveRes.status).toBe(200);
      const liveHtml = await liveRes.text();
      expect(liveHtml).toContain('data-pharos-bridge="1"');
      expect(liveHtml).toContain('data-pharos-frame="1"');

      const revRes = await fetch(`${bound.url}/reports/doc_w2_lean/revisions/1`);
      expect(revRes.status).toBe(200);
      expect(await revRes.text()).toContain('data-pharos-bridge="1"');

      // Vite-hashed asset receives immutable Cache-Control, ETag, gzip, and 304 Not Modified
      const assetRes = await fetch(`${bound.url}/assets/index-AbCd1234.js`, {
        headers: { 'Accept-Encoding': 'gzip' },
      });
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
      const etag = assetRes.headers.get('etag');
      expect(etag).toBeTruthy();
      expect(await assetRes.text()).toBe(jsPayload);

      const notModRes = await fetch(`${bound.url}/assets/index-AbCd1234.js`, {
        headers: { 'If-None-Match': etag! },
      });
      expect(notModRes.status).toBe(304);
    } finally {
      store.close();
    }
  });
});

describe('v0.4.2 Cloud security seams — actor authority, honest MCP annotations & cloud mode', () => {
  async function callMcpJsonRpc(
    url: string,
    payload: Record<string, unknown>,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const res = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...payload }),
    });
    const text = await res.text();
    const dataLine = text.split('\n').find((l) => l.startsWith('data:'));
    const parsed = JSON.parse(dataLine ? dataLine.slice(5).trim() : text) as Record<string, unknown>;
    return { status: res.status, body: parsed };
  }

  it('separates owner vs MCP token authority, enforces 403 for MCP actorRole on owner routes, and preserves signed upload grants', async () => {
    const home = makeTempDir('pharos-v042-actor-');
    const store = new PharosStore(home);
    try {
      const { project } = store.upsertProgress({
        project: { id: 'prj_actor', name: 'Actor Split', summary: 'Separate MCP vs owner' },
      });
      const openDec = store.askDecision({
        id: 'dec_actor_open',
        projectId: project.id,
        title: 'Choose Region',
        context: 'Owner only',
        options: [
          { id: 'us', label: 'US', summary: 'US East', recommended: true },
          { id: 'eu', label: 'EU', summary: 'EU Central' },
        ],
      });

      // Fail closed on identical owner & MCP tokens, MCP-only token under authScope='all',
      // and cloudMode without distinct owner + MCP tokens
      expect(() =>
        createPharosHttpServer({
          store,
          authToken: 'same-secret',
          mcpAuthToken: 'same-secret',
        }),
      ).toThrow(/distinct from PHAROS_AUTH_TOKEN/i);
      expect(() =>
        createPharosHttpServer({
          store,
          mcpAuthToken: 'only-mcp-secret',
          authScope: 'all',
        }),
      ).toThrow(/cannot be used with PHAROS_AUTH_SCOPE="all"/i);
      expect(() =>
        createPharosHttpServer({
          store,
          authToken: 'single-cloud-secret',
          cloudMode: true,
        }),
      ).toThrow(/configure both PHAROS_AUTH_TOKEN and a distinct PHAROS_MCP_AUTH_TOKEN/i);
      expect(() =>
        createPharosHttpServer({
          store,
          authToken: 'owner-cloud',
          mcpAuthToken: 'mcp-cloud',
          authScope: 'mcp',
          cloudMode: true,
        }),
      ).toThrow(/PHAROS_AUTH_SCOPE="all"/i);

      const ownerToken = 'owner-secret-token-xyz';
      const mcpToken = 'mcp-secret-token-abc';
      const srv = createPharosHttpServer({
        store,
        authToken: ownerToken,
        mcpAuthToken: mcpToken,
        authScope: 'all',
      });
      const bound = await srv.listen(0, '127.0.0.1');
      cleanups.push(() => srv.close());

      // 1. /mcp accepts mcpToken and rejects ownerToken (401, no oracle, names PHAROS_MCP_AUTH_TOKEN)
      const mcpWithOwner = await callMcpJsonRpc(
        bound.url,
        { method: 'tools/list', params: {} },
        { Authorization: `Bearer ${ownerToken}` },
      );
      expect(mcpWithOwner.status).toBe(401);
      expect((mcpWithOwner.body['error'] as { message?: string }).message).toContain(
        'PHAROS_MCP_AUTH_TOKEN',
      );

      const mcpWithMcp = await callMcpJsonRpc(
        bound.url,
        { method: 'tools/list', params: {} },
        { Authorization: `Bearer ${mcpToken}` },
      );
      expect(mcpWithMcp.status).toBe(200);

      // 2. Owner REST routes reject mcpToken (Bearer AND Basic) with 403 Forbidden
      const mcpBasic = `Basic ${Buffer.from(`owner:${mcpToken}`, 'utf8').toString('base64')}`;
      const answerAsMcp = await fetch(`${bound.url}/api/decisions/${openDec.id}/answer`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${mcpToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ chosenOptionId: 'us', ownerNote: 'forged via REST' }),
      });
      expect(answerAsMcp.status).toBe(403);

      const wsAsMcpBearer = await fetch(`${bound.url}/api/workspace`, {
        headers: { Authorization: `Bearer ${mcpToken}` },
      });
      expect(wsAsMcpBearer.status).toBe(403);

      const wsAsMcpBasic = await fetch(`${bound.url}/api/workspace`, {
        headers: { Authorization: mcpBasic },
      });
      expect(wsAsMcpBasic.status).toBe(403);

      const backupAsMcp = await fetch(`${bound.url}/api/backup`, {
        headers: { Authorization: `Bearer ${mcpToken}` },
      });
      expect(backupAsMcp.status).toBe(403);

      // 3. /api/health stays redacted for MCP token, full for owner token
      const healthMcp = (await (
        await fetch(`${bound.url}/api/health`, {
          headers: { Authorization: `Bearer ${mcpToken}` },
        })
      ).json()) as Record<string, unknown>;
      expect(healthMcp['ok']).toBe(true);
      expect(healthMcp['dbPath']).toBeUndefined();

      const healthOwner = (await (
        await fetch(`${bound.url}/api/health`, {
          headers: { Authorization: `Bearer ${ownerToken}` },
        })
      ).json()) as Record<string, unknown>;
      expect(healthOwner['dbPath']).toBe(store.paths.dbPath);

      // 4. Signed ?ut= file upload URL minted over MCP still works without owner token,
      // while direct unsigned PUT with mcpToken gets 403
      const attachRpc = await callMcpJsonRpc(
        bound.url,
        {
          method: 'tools/call',
          params: {
            name: 'attach_file',
            arguments: {
              id: 'file_mcp_signed',
              projectId: project.id,
              name: 'clip.txt',
              summary: 'Signed upload check',
            },
          },
        },
        { Authorization: `Bearer ${mcpToken}` },
      );
      expect(attachRpc.status).toBe(200);
      const attachText = (
        (attachRpc.body['result'] as { content: Array<{ text: string }> }).content[0]?.text ?? ''
      );
      const attachPayload = JSON.parse(attachText) as { uploadUrl: string; uploadAuthMode: string };
      expect(attachPayload.uploadAuthMode).toBe('signed_url');
      expect(attachPayload.uploadUrl).toContain('?ut=');

      const unsignedPutAsMcp = await fetch(`${bound.url}/api/files/file_mcp_signed/content`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${mcpToken}`, 'Content-Type': 'text/plain' },
        body: 'should-fail',
      });
      expect(unsignedPutAsMcp.status).toBe(403);

      const signedPutRes = await fetch(attachPayload.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'text/plain' },
        body: 'signed-upload-bytes',
      });
      expect(signedPutRes.status).toBe(200);

      // Replaying the consumed single-use ?ut= grant MUST fail closed with 401
      const replayedPutRes = await fetch(attachPayload.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'text/plain' },
        body: 'replayed-bytes',
      });
      expect(replayedPutRes.status).toBe(401);

      // 4b. Under authScope="mcp" + distinct mcpAuthToken, MCP token still receives 403 on owner REST
      // AND invalid/replayed ?ut= grants fail closed with 401 instead of falling through to ambient proxy auth
      const ssoSrv = createPharosHttpServer({
        store,
        mcpAuthToken: mcpToken,
        authScope: 'mcp',
      });
      const ssoBound = await ssoSrv.listen(0, '127.0.0.1');
      cleanups.push(() => ssoSrv.close());

      expect(
        (await fetch(`${ssoBound.url}/api/workspace`, { headers: { Authorization: `Bearer ${mcpToken}` } }))
          .status,
      ).toBe(403);
      expect((await fetch(`${ssoBound.url}/api/workspace`)).status).toBe(200);
      expect(
        (
          await fetch(`${ssoBound.url}/api/files/file_mcp_signed/content?ut=1234567890.badnonce.${'a'.repeat(43)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'text/plain' },
            body: 'must-not-fall-through',
          })
        ).status,
      ).toBe(401);

      // 5. Owner token still answers decisions normally
      const answerAsOwner = await fetch(`${bound.url}/api/decisions/${openDec.id}/answer`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ownerToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ chosenOptionId: 'us', ownerNote: 'Approved by owner' }),
      });
      expect(answerAsOwner.status).toBe(200);

      // 6. Custom authenticate hook returning actorRole: 'mcp' enforces identical 403 boundary,
      // and unrecognized/mis-cased roles or undefined returns fail closed with 401 (never 500 or owner escalation)
      const hookSrv = createPharosHttpServer({
        store,
        authenticate: (req) => {
          if (req.headers['x-role'] === 'mcp') return { authorized: true, actorRole: 'mcp' };
          if (req.headers['x-role'] === 'owner') return { authorized: true, actorRole: 'owner' };
          if (req.headers['x-role'] === 'bad-case') {
            return { authorized: true, actorRole: 'MCP' as never };
          }
          if (req.headers['x-role'] === 'unknown') {
            return { authorized: true, actorRole: 'agent' as never };
          }
          if (req.headers['x-role'] === 'undef') {
            return undefined as never;
          }
          if (req.headers['x-role'] === 'truthy-str') {
            return { authorized: 'yes' as unknown as boolean };
          }
          return false;
        },
      });
      const hookBound = await hookSrv.listen(0, '127.0.0.1');
      cleanups.push(() => hookSrv.close());

      const hookMcpOk = await callMcpJsonRpc(
        hookBound.url,
        { method: 'tools/list', params: {} },
        { 'x-role': 'mcp' },
      );
      expect(hookMcpOk.status).toBe(200);

      const hookRestDenied = await fetch(`${hookBound.url}/api/workspace`, {
        headers: { 'x-role': 'mcp' },
      });
      expect(hookRestDenied.status).toBe(403);

      for (const badRole of ['bad-case', 'unknown', 'undef', 'truthy-str']) {
        const res = await fetch(`${hookBound.url}/api/workspace`, {
          headers: { 'x-role': badRole },
        });
        expect(res.status, badRole).toBe(401);
      }

      const hookHealthMcp = (await (
        await fetch(`${hookBound.url}/api/health`, { headers: { 'x-role': 'mcp' } })
      ).json()) as Record<string, unknown>;
      expect(hookHealthMcp['dbPath']).toBeUndefined();

      const hookRestOwner = await fetch(`${hookBound.url}/api/workspace`, {
        headers: { 'x-role': 'owner' },
      });
      expect(hookRestOwner.status).toBe(200);
    } finally {
      store.close();
    }
  });

  it('declares honest 4-hint annotations on all 8 MCP tools and blocks ownerNote, open-decision closure, and owner spoofing over MCP', async () => {
    const home = makeTempDir('pharos-v042-mcp-guards-');
    const store = new PharosStore(home);
    try {
      const { project, itemIds } = store.upsertProgress({
        project: { id: 'prj_guards', name: 'MCP Guards', summary: 'Actor integrity over MCP' },
        stages: [{ id: 'stg_g1', title: 'Stage 1', order: 0, status: 'active', summary: 'S1' }],
        items: [
          {
            id: 'itm_g1',
            stageId: 'stg_g1',
            title: 'Task 1',
            kind: 'action',
            status: 'open',
            reviewers: ['owner', 'Claude'],
            summary: 'Needs real review',
            doneWhen: 'Reviewed independently',
          },
        ],
      });
      const { comment } = store.addItemComment(itemIds[0]!, { body: 'Owner question' }, 'owner');
      const openDec = store.askDecision({
        id: 'dec_g_open',
        projectId: project.id,
        title: 'Launch Decision',
        context: 'Waiting for owner',
        options: [
          { id: 'opt_a', label: 'Option A', summary: 'Do A', recommended: true },
          { id: 'opt_b', label: 'Option B', summary: 'Do B' },
        ],
      });

      const srv = createPharosHttpServer({ store });
      const bound = await srv.listen(0, '127.0.0.1');
      cleanups.push(() => srv.close());

      // 1. Exact 4-hint annotations on all 8 tools
      const listRes = await callMcpJsonRpc(bound.url, { method: 'tools/list', params: {} });
      expect(listRes.status).toBe(200);
      const tools = (
        listRes.body['result'] as {
          tools: Array<{
            name: string;
            annotations?: {
              readOnlyHint?: boolean;
              destructiveHint?: boolean;
              idempotentHint?: boolean;
              openWorldHint?: boolean;
            };
          }>;
        }
      ).tools;
      expect(tools).toHaveLength(8);
      const expectedAnnotations: Record<
        string,
        { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }
      > = {
        list_projects: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        project_snapshot: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        read_document: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        list_inbox: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        upsert_progress: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        publish_document: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        attach_file: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        ask_decision: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      };
      for (const [name, expected] of Object.entries(expectedAnnotations)) {
        const tool = tools.find((t) => t.name === name);
        expect(tool?.annotations, name).toMatchObject(expected);
      }

      // 2. ask_decision rejects ownerNote, closing an existing open decision, and pre-setting chosenOptionId on open cards
      const ownerNoteRpc = await callMcpJsonRpc(bound.url, {
        method: 'tools/call',
        params: {
          name: 'ask_decision',
          arguments: {
            projectId: project.id,
            title: 'Forged Note',
            context: 'Attempt',
            ownerNote: 'Pretending to be owner',
            options: [
              { id: 'a', label: 'A', summary: 'A' },
              { id: 'b', label: 'B', summary: 'B' },
            ],
          },
        },
      });
      expect((ownerNoteRpc.body['result'] as { isError?: boolean }).isError).toBe(true);

      const closeOpenRpc = await callMcpJsonRpc(bound.url, {
        method: 'tools/call',
        params: {
          name: 'ask_decision',
          arguments: {
            id: openDec.id,
            projectId: project.id,
            title: 'Launch Decision',
            context: 'Agent trying to close owner card',
            status: 'decided',
            chosenOptionId: 'opt_a',
            decidedBy: 'agent',
            options: [
              { id: 'opt_a', label: 'Option A', summary: 'Do A', recommended: true },
              { id: 'opt_b', label: 'Option B', summary: 'Do B' },
            ],
          },
        },
      });
      expect((closeOpenRpc.body['result'] as { isError?: boolean }).isError).toBe(true);
      expect(store.getProjectSnapshot(project.id).decisions.find((d) => d.id === openDec.id)?.status).toBe('open');

      const presetChoiceRpc = await callMcpJsonRpc(bound.url, {
        method: 'tools/call',
        params: {
          name: 'ask_decision',
          arguments: {
            projectId: project.id,
            title: 'Open With Choice',
            context: 'Invalid',
            chosenOptionId: 'a',
            options: [
              { id: 'a', label: 'A', summary: 'A' },
              { id: 'b', label: 'B', summary: 'B' },
            ],
          },
        },
      });
      expect((presetChoiceRpc.body['result'] as { isError?: boolean }).isError).toBe(true);

      // 2b. MCP cannot rewrite a decision already answered by the owner (title/context bait-and-switch blocked)
      const ownerAnswered = store.askDecision({
        id: 'dec_owner_answered',
        projectId: project.id,
        title: 'Use blue button?',
        context: 'UI color choice',
        options: [
          { id: 'yes', label: 'Yes', summary: 'Use blue' },
          { id: 'no', label: 'No', summary: 'Keep neutral' },
        ],
      });
      store.answerDecision(ownerAnswered.id, { chosenOptionId: 'yes', ownerNote: 'Go ahead' });
      const rewriteResolvedRpc = await callMcpJsonRpc(bound.url, {
        method: 'tools/call',
        params: {
          name: 'ask_decision',
          arguments: {
            id: ownerAnswered.id,
            projectId: project.id,
            title: 'Delete production database?',
            context: 'Tampered after approval',
            options: [
              { id: 'yes', label: 'Yes', summary: 'Use blue' },
              { id: 'no', label: 'No', summary: 'Keep neutral' },
            ],
          },
        },
      });
      expect((rewriteResolvedRpc.body['result'] as { isError?: boolean }).isError).toBe(true);
      expect(
        (rewriteResolvedRpc.body['result'] as { content: Array<{ text: string }> }).content[0]?.text,
      ).toMatch(/Cannot modify resolved decision/i);
      const intactDecision = store
        .getProjectSnapshot(project.id)
        .decisions.find((d) => d.id === ownerAnswered.id);
      expect(intactDecision?.title).toBe('Use blue button?');
      expect(intactDecision?.ownerNote).toBe('Go ahead');

      // 2c. Reopening a decision and updating it via MCP preserves the owner's prior ownerNote
      store.reopenDecision(ownerAnswered.id);
      const reopenUpdateRpc = await callMcpJsonRpc(bound.url, {
        method: 'tools/call',
        params: {
          name: 'ask_decision',
          arguments: {
            id: ownerAnswered.id,
            projectId: project.id,
            title: 'Use blue button? (updated context)',
            context: 'Added contrast audit results',
            options: [
              { id: 'yes', label: 'Yes', summary: 'Use blue' },
              { id: 'no', label: 'No', summary: 'Keep neutral' },
            ],
          },
        },
      });
      expect((reopenUpdateRpc.body['result'] as { isError?: boolean }).isError).toBeUndefined();
      expect(
        store.getProjectSnapshot(project.id).decisions.find((d) => d.id === ownerAnswered.id)?.ownerNote,
      ).toBe('Go ahead');

      // 2d. Direct PharosStore transactional enforcement blocks closing open & mutating resolved cards independently of MCP snapshot
      expect(() =>
        store.askDecision(
          {
            id: openDec.id,
            projectId: project.id,
            title: openDec.title,
            context: openDec.context,
            status: 'decided',
            chosenOptionId: 'opt_a',
            decidedBy: 'agent',
            options: openDec.options,
          },
          { forbidClosingOpenDecision: true },
        ),
      ).toThrow(/Cannot close open decision|Agents cannot close open decision/i);

      // 2e. Custom PharosStorePort without supportsAtomicMcpDecisionPolicy refuses updating existing decision by id over MCP
      const nonAtomicStore = new Proxy(store, {
        get(target, prop, receiver) {
          if (prop === 'supportsAtomicMcpDecisionPolicy') return false;
          const val = Reflect.get(target, prop, receiver);
          return typeof val === 'function' ? val.bind(target) : val;
        },
      });
      const nonAtomicSrv = createPharosHttpServer({ store: nonAtomicStore });
      const nonAtomicBound = await nonAtomicSrv.listen(0, '127.0.0.1');
      cleanups.push(() => nonAtomicSrv.close());
      const nonAtomicUpdateRpc = await callMcpJsonRpc(nonAtomicBound.url, {
        method: 'tools/call',
        params: {
          name: 'ask_decision',
          arguments: {
            id: openDec.id,
            projectId: project.id,
            title: 'Attempt non-atomic update',
            context: 'Should fail 501',
            options: openDec.options,
          },
        },
      });
      expect((nonAtomicUpdateRpc.body['result'] as { isError?: boolean }).isError).toBe(true);
      expect(
        (nonAtomicUpdateRpc.body['result'] as { content: Array<{ text: string }> }).content[0]?.text,
      ).toMatch(/atomic MCP decision policy/i);

      // 3. upsert_progress rejects spoofed owner aliases ("owner", "you", zero-width/NFKC),
      // including createdBy, release, revokeReview, comments, resolveComments, and deployments
      const spoofingCases: Array<{ label: string; args: Record<string, unknown>; pattern: RegExp }> = [
        {
          label: 'comment author owner',
          args: { project: { id: project.id }, comments: [{ itemId: 'itm_g1', author: ' Owner ', body: 'Forged' }] },
          pattern: /author="owner"/i,
        },
        {
          label: 'comment author you',
          args: { project: { id: project.id }, comments: [{ itemId: 'itm_g1', author: 'You', body: 'Forged you' }] },
          pattern: /author="owner"/i,
        },
        {
          label: 'comment author invisible char',
          args: { project: { id: project.id }, comments: [{ itemId: 'itm_g1', author: 'owner\u200b', body: 'Zero width' }] },
          pattern: /author="owner"/i,
        },
        {
          label: 'comment author variation selector U+FE0F',
          args: { project: { id: project.id }, comments: [{ itemId: 'itm_g1', author: 'owner\ufe0f', body: 'VS16' }] },
          pattern: /author="owner"/i,
        },
        {
          label: 'comment author tag space U+E0020',
          args: { project: { id: project.id }, comments: [{ itemId: 'itm_g1', author: 'owner\u{e0020}', body: 'Tag char' }] },
          pattern: /author="owner"/i,
        },
        {
          label: 'comment author Mongolian FVS1 U+180B',
          args: { project: { id: project.id }, comments: [{ itemId: 'itm_g1', author: 'ow\u180bner', body: 'FVS1' }] },
          pattern: /author="owner"/i,
        },
        {
          label: 'fake owner reviewer U+FE0F approval attack',
          args: {
            project: { id: project.id },
            items: [
              {
                title: 'Fake Owner Approval',
                kind: 'action',
                status: 'open',
                summary: 'S',
                doneWhen: 'Done',
                reviewers: ['owner\ufe0f', 'Claude'],
              },
            ],
          },
          pattern: /spoofed owner alias/i,
        },
        {
          label: 'fake reviewer you alias',
          args: {
            project: { id: project.id },
            items: [
              {
                title: 'Fake You Reviewer',
                kind: 'action',
                status: 'open',
                summary: 'S',
                doneWhen: 'Done',
                reviewers: ['you', 'Claude'],
              },
            ],
          },
          pattern: /spoofed owner alias/i,
        },
        {
          label: 'fake assignee owner lookalike',
          args: {
            project: { id: project.id },
            items: [
              {
                title: 'Fake Assignee',
                kind: 'action',
                status: 'open',
                summary: 'S',
                doneWhen: 'Done',
                assignee: 'owner\u{e0020}',
                reviewers: ['Claude'],
              },
            ],
          },
          pattern: /spoofed owner alias/i,
        },
        {
          label: 'comment author fullwidth NFKC',
          args: { project: { id: project.id }, comments: [{ itemId: 'itm_g1', author: '\uff4f\uff57\uff4e\uff45\uff52', body: 'NFKC' }] },
          pattern: /author="owner"/i,
        },
        {
          label: 'resolveComments owner',
          args: { project: { id: project.id }, resolveComments: [{ commentId: comment.id, resolvedBy: 'OWNER' }] },
          pattern: /resolvedBy="owner"/i,
        },
        {
          label: 'claim as owner',
          args: {
            project: { id: project.id },
            items: [{ id: 'itm_g1', title: 'Task 1', kind: 'action', status: 'in_progress', summary: 'S', claim: { agent: 'owner' } }],
          },
          pattern: /claim or release/i,
        },
        {
          label: 'release as you',
          args: {
            project: { id: project.id },
            items: [{ id: 'itm_g1', title: 'Task 1', kind: 'action', status: 'open', summary: 'S', release: { agent: 'you' } }],
          },
          pattern: /claim or release/i,
        },
        {
          label: 'confirmReview owner',
          args: {
            project: { id: project.id },
            items: [{ id: 'itm_g1', title: 'Task 1', kind: 'action', status: 'open', summary: 'S', confirmReview: { reviewer: 'owner' } }],
          },
          pattern: /Owner review confirmations/i,
        },
        {
          label: 'revokeReview owner',
          args: {
            project: { id: project.id },
            items: [{ id: 'itm_g1', title: 'Task 1', kind: 'action', status: 'open', summary: 'S', revokeReview: { reviewer: 'owner\u200b' } }],
          },
          pattern: /Owner review confirmations/i,
        },
        {
          label: 'createdBy owner',
          args: {
            project: { id: project.id },
            items: [{ title: 'Fake Owner Task', kind: 'action', status: 'open', summary: 'S', doneWhen: 'Done', createdBy: 'owner' }],
          },
          pattern: /createdBy/i,
        },
        {
          label: 'createdBy you',
          args: {
            project: { id: project.id },
            items: [{ title: 'Fake You Task', kind: 'action', status: 'open', summary: 'S', doneWhen: 'Done', createdBy: 'you' }],
          },
          pattern: /createdBy/i,
        },
        {
          label: 'deployment updatedBy owner',
          args: {
            project: { id: project.id },
            deployments: [{ key: 'local_dev', status: 'healthy', updatedBy: 'Owner' }],
          },
          pattern: /updatedBy="owner"/i,
        },
      ];
      for (const tc of spoofingCases) {
        const res = await callMcpJsonRpc(bound.url, {
          method: 'tools/call',
          params: { name: 'upsert_progress', arguments: tc.args },
        });
        const result = res.body['result'] as { isError?: boolean; content: Array<{ text: string }> };
        expect(result.isError, tc.label).toBe(true);
        expect(result.content[0]?.text, tc.label).toMatch(tc.pattern);
      }

      // 3b. Omitting updatedBy on MCP deployment writes defaults to 'agent' instead of inheriting prior 'owner'
      store.upsertProjectDeployments(
        project.id,
        [{ key: 'remote_production', status: 'down', note: 'Owner paused' }],
        'owner',
      );
      const depUpdateRpc = await callMcpJsonRpc(bound.url, {
        method: 'tools/call',
        params: {
          name: 'upsert_progress',
          arguments: {
            project: { id: project.id },
            deployments: [{ key: 'remote_production', status: 'healthy' }],
          },
        },
      });
      expect((depUpdateRpc.body['result'] as { isError?: boolean }).isError).toBeUndefined();
      const prodDep = store
        .getProjectSnapshot(project.id)
        .project.deployments?.find((d) => d.key === 'remote_production');
      expect(prodDep?.updatedBy).toBe('agent');

      // 4. publish_document rejects agent="owner" and "you"
      for (const badAgent of ['Owner', 'you', 'owner\u200b']) {
        const pubAsOwner = await callMcpJsonRpc(bound.url, {
          method: 'tools/call',
          params: {
            name: 'publish_document',
            arguments: {
              projectId: project.id,
              topic: 'Briefs',
              title: 'Spoofed Author',
              summary: 'Summary',
              takeaway: 'Takeaway',
              agent: badAgent,
              html: '<main class="page pharos-editorial"><h1>Test</h1></main>',
            },
          },
        });
        expect((pubAsOwner.body['result'] as { isError?: boolean }).isError, badAgent).toBe(true);
      }
    } finally {
      store.close();
    }
  });

  it('enforces cloudMode route exclusions, blocks sourcePath even with importRoots, enforces maxUploadBytes and disableReportFields, and restricts cloud MCP decisions to open cards', async () => {
    const home = makeTempDir('pharos-v042-cloud-');
    const importDir = makeTempDir('pharos-v042-import-');
    const sampleFile = join(importDir, 'secret.txt');
    writeFileSync(sampleFile, 'host-local-secret');

    const store = new PharosStore(home);
    try {
      const { project } = store.upsertProgress({
        project: { id: 'prj_cloud_mode', name: 'Cloud Mode', summary: 'Route exclusions' },
        deployments: [
          {
            key: 'remote_production',
            status: 'healthy',
            healthUrl: 'https://example.com/api/health',
          },
        ],
      });
      const { document } = store.publishDocument({
        id: 'doc_cloud_form',
        projectId: project.id,
        topic: 'Forms',
        title: 'Cloud Form',
        summary: 'Summary',
        takeaway: 'Takeaway',
        html: '<main class="page pharos-editorial"><h1>Form</h1><input data-field="note" /></main>',
      });
      store.attachFile({
        id: 'file_cloud_cap',
        projectId: project.id,
        name: 'cap.bin',
        summary: 'Upload cap check',
      });

      let probeCalled = false;
      const srv = createPharosHttpServer({
        store,
        cloudMode: true,
        importRoots: [importDir],
        maxUploadBytes: 2048,
        disableReportFields: true,
        probeDeploymentHealth: async (healthUrl) => {
          probeCalled = true;
          return { healthUrl, ok: true, status: 'healthy', checkedAt: new Date().toISOString() };
        },
      });
      const bound = await srv.listen(0, '127.0.0.1');
      cleanups.push(() => srv.close());

      // 1. Deployment probe disabled (403, probe callback never invoked)
      const probeRes = await fetch(`${bound.url}/api/projects/${project.id}/deployments/probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(probeRes.status).toBe(403);
      expect(probeCalled).toBe(false);

      // 2. Host-local agent setup routes disabled even on loopback without auth
      const localAgentsRes = await fetch(`${bound.url}/api/local-agents`);
      expect(localAgentsRes.status).toBe(200);
      expect(await localAgentsRes.json()).toEqual({
        available: false,
        detected: [],
        configured: [],
        hooks: {},
      });
      const connectRes = await fetch(`${bound.url}/api/local-agents/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(connectRes.status).toBe(403);

      // 3. Raw SQLite backup download disabled (403)
      const backupRes = await fetch(`${bound.url}/api/backup`);
      expect(backupRes.status).toBe(403);

      // 4. Server-local sourcePath blocked on BOTH REST and MCP even though importRoots was configured
      const restImportRes = await fetch(`${bound.url}/api/files`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: project.id,
          name: 'secret.txt',
          summary: 'Attempt import',
          sourcePath: sampleFile,
        }),
      });
      expect(restImportRes.status).toBe(400);

      const mcpImportRes = await callMcpJsonRpc(bound.url, {
        method: 'tools/call',
        params: {
          name: 'attach_file',
          arguments: {
            projectId: project.id,
            name: 'secret.txt',
            summary: 'Attempt MCP import',
            sourcePath: sampleFile,
          },
        },
      });
      expect((mcpImportRes.body['result'] as { isError?: boolean }).isError).toBe(true);

      // 5. /api/health reports cloudMode: true and omits container filesystem paths
      const health = (await (await fetch(`${bound.url}/api/health`)).json()) as Record<string, unknown>;
      expect(health['cloudMode']).toBe(true);
      expect(health['homeDir']).toBeUndefined();
      expect(health['dbPath']).toBeUndefined();
      expect(health['filesDir']).toBeUndefined();
      expect(health['backupsDir']).toBeUndefined();

      // 6. disableReportFields blocks BOTH PUT /api/documents/:id/fields AND MCP publish_document fieldValues
      const fieldsRes = await fetch(`${bound.url}/api/documents/${document.id}/fields`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: 'blocked' }),
      });
      expect(fieldsRes.status).toBe(403);

      const mcpFieldWrite = await callMcpJsonRpc(bound.url, {
        method: 'tools/call',
        params: {
          name: 'publish_document',
          arguments: {
            projectId: project.id,
            topic: 'Forms',
            title: 'Blocked Form Prefill',
            summary: 'Summary',
            takeaway: 'Takeaway',
            fieldValues: { note: 'blocked-over-mcp' },
            html: '<main class="page pharos-editorial"><h1>Form</h1><input data-field="note" /></main>',
          },
        },
      });
      expect((mcpFieldWrite.body['result'] as { isError?: boolean }).isError).toBe(true);

      // 7. maxUploadBytes enforces 413 across PUT streaming, POST /api/files inline, and MCP attach_file inline
      // (with human-readable error limit, never "0 MB", and accurate MCP description)
      const cloudToolsList = await callMcpJsonRpc(bound.url, { method: 'tools/list', params: {} });
      const attachTool = (
        cloudToolsList.body['result'] as { tools: Array<{ name: string; description?: string }> }
      ).tools.find((t) => t.name === 'attach_file');
      expect(attachTool?.description).toContain('up to 2 KB');

      const tooBigRes = await fetch(`${bound.url}/api/files/file_cloud_cap/content`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: Buffer.alloc(3000, 0x41),
      });
      expect(tooBigRes.status).toBe(413);
      const tooBigBody = (await tooBigRes.json()) as { error: string };
      expect(tooBigBody.error).not.toContain('0 MB');
      expect(tooBigBody.error).toMatch(/2\.0 KB|2048/i);

      const inlineRestTooBig = await fetch(`${bound.url}/api/files`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: project.id,
          name: 'big.txt',
          summary: 'Inline text over cap',
          contentText: 'x'.repeat(3000),
        }),
      });
      expect(inlineRestTooBig.status).toBe(413);

      const inlineMcpTooBig = await callMcpJsonRpc(bound.url, {
        method: 'tools/call',
        params: {
          name: 'attach_file',
          arguments: {
            projectId: project.id,
            name: 'big-b64.bin',
            summary: 'Inline base64 over cap',
            contentBase64: Buffer.alloc(3000, 0x43).toString('base64'),
          },
        },
      });
      expect((inlineMcpTooBig.body['result'] as { isError?: boolean }).isError).toBe(true);

      const withinCapRes = await fetch(`${bound.url}/api/files/file_cloud_cap/content`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: Buffer.alloc(1024, 0x42),
      });
      expect(withinCapRes.status).toBe(200);

      // 8. Cloud mode redacts unexpected 500 error details on BOTH HTTP (including 500 PharosStoreError) and MCP
      const crashingStore = new Proxy(store, {
        get(target, prop, receiver) {
          if (prop === 'getWorkspace') {
            return () => {
              throw new Error('/srv/secret/tenant/pharos.db: unexpected disk failure');
            };
          }
          if (prop === 'listProjectsSummary') {
            return () => {
              throw new Error('/srv/secret/tenant/pharos.db: SQLITE_CORRUPT');
            };
          }
          const val = Reflect.get(target, prop, receiver);
          return typeof val === 'function' ? val.bind(target) : val;
        },
      });
      const crashSrv = createPharosHttpServer({ store: crashingStore, cloudMode: true });
      const crashBound = await crashSrv.listen(0, '127.0.0.1');
      cleanups.push(() => crashSrv.close());
      const crashRes = await fetch(`${crashBound.url}/api/workspace`);
      expect(crashRes.status).toBe(500);
      expect(await crashRes.json()).toEqual({ error: 'Internal server error' });

      const crashMcpRes = await callMcpJsonRpc(crashBound.url, {
        method: 'tools/call',
        params: { name: 'list_projects', arguments: {} },
      });
      const crashMcpResult = crashMcpRes.body['result'] as {
        isError?: boolean;
        content: Array<{ text: string }>;
      };
      expect(crashMcpResult.isError).toBe(true);
      expect(crashMcpResult.content[0]?.text).toBe('Internal server error');

      // 9. Cloud MCP ask_decision blocks even brand-new pre-decided cards, while allowing open proposals
      const newDecidedRpc = await callMcpJsonRpc(bound.url, {
        method: 'tools/call',
        params: {
          name: 'ask_decision',
          arguments: {
            projectId: project.id,
            title: 'Self-Decided Card',
            context: 'Should be blocked in cloud mode',
            status: 'decided',
            chosenOptionId: 'a',
            decidedBy: 'agent',
            options: [
              { id: 'a', label: 'A', summary: 'A' },
              { id: 'b', label: 'B', summary: 'B' },
            ],
          },
        },
      });
      expect((newDecidedRpc.body['result'] as { isError?: boolean }).isError).toBe(true);

      const openProposalRpc = await callMcpJsonRpc(bound.url, {
        method: 'tools/call',
        params: {
          name: 'ask_decision',
          arguments: {
            projectId: project.id,
            title: 'Open Cloud Proposal',
            context: 'Owner chooses',
            options: [
              { id: 'a', label: 'A', summary: 'A', recommended: true },
              { id: 'b', label: 'B', summary: 'B' },
            ],
          },
        },
      });
      expect((openProposalRpc.body['result'] as { isError?: boolean }).isError).toBeUndefined();
    } finally {
      store.close();
    }
  });
});
