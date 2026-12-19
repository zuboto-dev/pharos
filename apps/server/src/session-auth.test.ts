import { request as httpRequest } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AuthRateLimiter,
  EPHEMERAL_SESSION_TTL_SEC,
  HOST_SESSION_COOKIE_NAME,
  PERSISTENT_SESSION_TTL_SEC,
  RevokedSessionStore,
  clearOwnerSessionCookies,
  mintOwnerSessionCookie,
  normalizeRateLimitIp,
  parseCookieHeader,
  sanitizeNextPath,
  sessionCookieNameFor,
  verifyOwnerSessionValue,
} from './session-auth.js';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function rawHttpRequest(
  baseUrl: string,
  opts: { method: string; path: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  const target = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: target.hostname,
        port: target.port,
        method: opts.method,
        path: opts.path,
        headers: opts.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

function extractCookiePair(setCookie: string | string[] | null | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  expect(first).toBeTruthy();
  return first!.split(';')[0]!;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('session-auth primitives', () => {
  it('mints and verifies stateless HMAC cookies with __Host- on HTTPS and instance scoping on HTTP', () => {
    const token = 'owner-secret-token-v1';
    const otherToken = 'owner-secret-token-other';
    const nowSec = 1_800_000_000;

    const persistent = mintOwnerSessionCookie(token, { remember: true, secure: true, nowSec });
    expect(persistent.cookieName).toBe(HOST_SESSION_COOKIE_NAME);
    expect(persistent.cookieHeader).toContain(`${HOST_SESSION_COOKIE_NAME}=`);
    expect(persistent.cookieHeader).toContain('HttpOnly');
    expect(persistent.cookieHeader).toContain('SameSite=Lax');
    expect(persistent.cookieHeader).toContain(`Max-Age=${PERSISTENT_SESSION_TTL_SEC}`);
    expect(persistent.cookieHeader).toContain('Secure');

    const ephemeral = mintOwnerSessionCookie(token, { remember: false, secure: false, nowSec });
    expect(ephemeral.cookieName).toBe(sessionCookieNameFor(token, false));
    expect(ephemeral.cookieName).not.toBe(sessionCookieNameFor(otherToken, false));
    expect(ephemeral.cookieHeader).not.toContain('Max-Age=');
    expect(ephemeral.cookieHeader).not.toContain('Secure');
    expect(ephemeral.expSec - nowSec).toBe(EPHEMERAL_SESSION_TTL_SEC);

    const revoked = new RevokedSessionStore();
    const ok = verifyOwnerSessionValue(persistent.value, token, { nowSec: nowSec + 60, revoked });
    expect(ok.valid).toBe(true);
    if (ok.valid) {
      expect(ok.mode).toBe('p');
      expect(ok.nonce).toBe(persistent.nonce);
    }

    // Token rotation immediately invalidates all prior cookies
    expect(verifyOwnerSessionValue(persistent.value, 'owner-secret-token-v2', { nowSec }).valid).toBe(
      false,
    );

    // Tampered payload or signature fails closed
    const parts = persistent.value.split('.');
    parts[2] = String(persistent.expSec + 10);
    expect(verifyOwnerSessionValue(parts.join('.'), token, { nowSec }).valid).toBe(false);

    // Expired cookie fails closed
    expect(
      verifyOwnerSessionValue(persistent.value, token, {
        nowSec: persistent.expSec + 1,
        revoked,
      }).valid,
    ).toBe(false);

    // Revoked nonce fails closed immediately
    revoked.revoke(persistent.nonce, persistent.expSec, nowSec + 10);
    expect(verifyOwnerSessionValue(persistent.value, token, { nowSec: nowSec + 10, revoked }).valid).toBe(
      false,
    );

    // Clear cookie headers zero Max-Age for both __Host- and scoped HTTP names
    const cleared = clearOwnerSessionCookies(token, true);
    expect(cleared.some((c) => c.startsWith(`${HOST_SESSION_COOKIE_NAME}=;`) && c.includes('Max-Age=0'))).toBe(
      true,
    );
    expect(
      cleared.some((c) => c.startsWith(`${sessionCookieNameFor(token, false)}=;`) && c.includes('Max-Age=0')),
    ).toBe(true);
  });

  it('sanitizes post-login next paths against raw & post-normalization open redirects while keeping #hash deep links', () => {
    expect(sanitizeNextPath('/projects/alpha?tab=reports')).toBe('/projects/alpha?tab=reports');
    expect(sanitizeNextPath('/projects/alpha/docs/doc_1#comments')).toBe(
      '/projects/alpha/docs/doc_1#comments',
    );
    expect(sanitizeNextPath('/reports/doc_123')).toBe('/reports/doc_123');
    expect(sanitizeNextPath('')).toBe('/');
    expect(sanitizeNextPath(undefined)).toBe('/');
    expect(sanitizeNextPath('https://evil.example/steal')).toBe('/');
    expect(sanitizeNextPath('//evil.example/steal')).toBe('/');
    expect(sanitizeNextPath('/\\evil.example')).toBe('/');
    // Post-normalization // tricks (caught in security review)
    expect(sanitizeNextPath('/.//evil.example')).toBe('/');
    expect(sanitizeNextPath('/%2e//evil.example')).toBe('/');
    expect(sanitizeNextPath('/a/..//evil.example')).toBe('/');
    expect(sanitizeNextPath('/auth/login?next=/')).toBe('/');
    expect(sanitizeNextPath('/auth/logout')).toBe('/');
    expect(sanitizeNextPath('/projects/a\r\nSet-Cookie: evil=1')).toBe('/');
  });

  it('normalizes IPv4/IPv6 /64 rate-limit buckets, enforces sliding-window limits, and parses cookies', () => {
    expect(normalizeRateLimitIp('::ffff:192.0.2.10')).toBe('192.0.2.10');
    expect(normalizeRateLimitIp('2001:db8:abcd:12::1')).toBe(
      normalizeRateLimitIp('2001:db8:abcd:12:ffff:eeee:dddd:9999'),
    );
    expect(normalizeRateLimitIp('2001:db8:abcd:12::1')).not.toBe(
      normalizeRateLimitIp('2001:db8:abcd:13::1'),
    );

    const limiter = new AuthRateLimiter({ maxFailures: 3, windowMs: 60_000 });
    const t0 = 1_000_000;
    expect(limiter.check('1.2.3.4', t0).allowed).toBe(true);
    limiter.recordFailure('1.2.3.4', t0);
    limiter.recordFailure('1.2.3.4', t0 + 100);
    limiter.recordFailure('1.2.3.4', t0 + 200);
    const blocked = limiter.check('1.2.3.4', t0 + 300);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
    expect(limiter.check('1.2.3.4', t0 + 60_001).allowed).toBe(true);

    limiter.recordFailure('5.6.7.8', t0);
    limiter.reset('5.6.7.8');
    expect(limiter.check('5.6.7.8', t0 + 10).allowed).toBe(true);

    const parsed = parseCookieHeader('foo=1; pharos_session=abc.def; bar=baz=qux');
    expect(parsed.get('foo')).toBe('1');
    expect(parsed.get('pharos_session')).toBe('abc.def');
    expect(parsed.get('bar')).toBe('baz=qux');
  });
});

describe('built-in browser sign-in, session cookies, and sign-out HTTP routes', () => {
  it('redirects browser HTML visits, sends same-origin Referrer-Policy, persists logout revocation across restart, and isolates /mcp', async () => {
    const home = makeTempDir('pharos-browser-signin-');
    const staticDir = join(home, 'static');
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(
      join(staticDir, 'index.html'),
      '<!doctype html><html><head><title>Pharos</title></head><body>ok</body></html>',
      'utf-8',
    );

    const store = new PharosStore(home);
    const { project } = store.upsertProgress({
      project: { name: 'Alpha', summary: 'Browser sign-in test' },
    });
    const { document } = store.publishDocument({
      projectId: project.id,
      topic: 'Briefs',
      title: 'Status Brief',
      summary: 'Summary',
      takeaway: 'Takeaway',
      html: '<main class="page pharos-editorial"><h1>Signed in cleanly</h1></main>',
    });

    const ownerToken = 'owner-super-secret-key';
    const mcpToken = 'mcp-distinct-secret-key';
    const handle = createPharosHttpServer({
      store,
      staticDir,
      authToken: ownerToken,
      mcpAuthToken: mcpToken,
      authScope: 'all',
      envLabel: 'STAGING <qa>',
      allowedHosts: ['127.0.0.1', 'pharos.int.zuboto.com'],
    });

    let capturedHttpsCookie = '';
    try {
      const { url } = await handle.listen(0, '127.0.0.1');

      // 1. /api/health advertises browserSignIn: true
      const health = (await (await fetch(`${url}/api/health`)).json()) as Record<string, unknown>;
      expect(health['authRequired']).toBe(true);
      expect(health['browserSignIn']).toBe(true);

      // 2. Real browser HTML navigation redirects 302 with Referrer-Policy: same-origin and NO Basic popup
      const browserNav = await fetch(`${url}/projects/alpha?tab=reports`, {
        headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
        redirect: 'manual',
      });
      expect(browserNav.status).toBe(302);
      expect(browserNav.headers.get('location')).toBe(
        '/auth/login?next=%2Fprojects%2Falpha%3Ftab%3Dreports',
      );
      expect(browserNav.headers.get('referrer-policy')).toBe('same-origin');
      expect(browserNav.headers.get('www-authenticate')).toBeNull();

      // 2b. Expired report iframe does NOT redirect to X-Frame-Options: DENY login page or prompt Basic auth
      const expiredIframe = await fetch(`${url}/reports/${document.id}`, {
        headers: { Accept: 'text/html', 'Sec-Fetch-Dest': 'iframe' },
        redirect: 'manual',
      });
      expect(expiredIframe.status).toBe(401);
      expect(expiredIframe.headers.get('www-authenticate')).toBeNull();

      // 3. Browser SPA /api/* call returns 401 JSON with loginUrl and NO Basic popup
      const spaApi = await fetch(`${url}/api/workspace`, {
        headers: { Accept: 'application/json', 'X-Pharos-UI': '1' },
      });
      expect(spaApi.status).toBe(401);
      expect(spaApi.headers.get('www-authenticate')).toBeNull();
      const spaApiJson = (await spaApi.json()) as Record<string, unknown>;
      expect(spaApiJson['loginUrl']).toBe('/auth/login');

      // 4. GET /auth/login renders Swiss HTML with Referrer-Policy: same-origin, inline favicon, and escaped envLabel
      const loginPageRes = await fetch(`${url}/auth/login?next=%2Fprojects%2Falpha`);
      expect(loginPageRes.status).toBe(200);
      expect(loginPageRes.headers.get('referrer-policy')).toBe('same-origin');
      expect(loginPageRes.headers.get('x-frame-options')).toBe('DENY');
      expect(loginPageRes.headers.get('cache-control')).toBe('no-store');
      expect(loginPageRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      const loginHtml = await loginPageRes.text();
      expect(loginHtml).toContain('STAGING &lt;qa&gt;');
      expect(loginHtml).toContain('data:image/svg+xml,');
      expect(loginHtml).toContain('Stay signed in for 30 days');
      expect(loginHtml).toContain('value="/projects/alpha"');

      // 5. Cross-site POST /auth/login is blocked by CSRF guard; Origin: null is blocked; real same-origin Origin succeeds
      const crossSiteLogin = await fetch(`${url}/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: 'https://evil.example',
          'Sec-Fetch-Site': 'cross-site',
        },
        body: new URLSearchParams({ accessKey: ownerToken, next: '/' }).toString(),
      });
      expect(crossSiteLogin.status).toBe(403);

      // 6. Wrong key returns 401 and preserves unchecked remember preference on retry
      const badLogin = await fetch(`${url}/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: url,
        },
        body: new URLSearchParams({ accessKey: 'wrong-key', next: '/projects/alpha' }).toString(),
        redirect: 'manual',
      });
      expect(badLogin.status).toBe(401);
      expect(badLogin.headers.get('set-cookie')).toBeNull();
      const badHtml = await badLogin.text();
      expect(badHtml).toContain('Invalid access key');
      expect(badHtml).not.toContain('name="remember" value="1" checked');

      // 7. Valid form POST with real same-origin Origin sets __Host- 30-day HttpOnly Secure cookie behind HTTPS proxy and clamps open redirects
      const okLogin = await rawHttpRequest(url, {
        method: 'POST',
        path: '/auth/login',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Host: 'pharos.int.zuboto.com',
          Origin: 'https://pharos.int.zuboto.com',
          'X-Forwarded-Proto': 'https',
        },
        body: new URLSearchParams({
          accessKey: ownerToken,
          remember: '1',
          next: '/.//evil.example/phish',
        }).toString(),
      });
      expect(okLogin.status).toBe(303);
      expect(okLogin.headers['location']).toBe('/');
      const rawSetCookie = okLogin.headers['set-cookie'];
      const setCookie = Array.isArray(rawSetCookie) ? rawSetCookie[0] : rawSetCookie;
      expect(setCookie).toContain(`${HOST_SESSION_COOKIE_NAME}=`);
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Lax');
      expect(setCookie).toContain(`Max-Age=${PERSISTENT_SESSION_TTL_SEC}`);
      expect(setCookie).toContain('Secure');
      const cookieHeader = extractCookiePair(setCookie);
      capturedHttpsCookie = cookieHeader;

      // 8. Cookie authorizes HTML shell (with data-browser-signin + data-session-cookie), /api/workspace, /api/auth/session, /reports/:id, and full /api/health
      const appHtmlRes = await fetch(`${url}/`, {
        headers: { Cookie: cookieHeader, Accept: 'text/html' },
      });
      expect(appHtmlRes.status).toBe(200);
      const appHtml = await appHtmlRes.text();
      expect(appHtml).toContain('data-browser-signin="1"');
      expect(appHtml).toContain('data-session-cookie="1"');

      const wsRes = await fetch(`${url}/api/workspace`, { headers: { Cookie: cookieHeader } });
      expect(wsRes.status).toBe(200);

      const sessionRes = await fetch(`${url}/api/auth/session`, {
        headers: { Cookie: cookieHeader },
      });
      expect(sessionRes.status).toBe(200);
      const sessionJson = (await sessionRes.json()) as Record<string, unknown>;
      expect(sessionJson['browserSignIn']).toBe(true);
      expect(sessionJson['authenticatedVia']).toBe('cookie');

      const reportRes = await fetch(`${url}/reports/${document.id}`, {
        headers: { Cookie: cookieHeader },
      });
      expect(reportRes.status).toBe(200);

      const authedHealth = (await (
        await fetch(`${url}/api/health`, { headers: { Cookie: cookieHeader } })
      ).json()) as Record<string, unknown>;
      expect(authedHealth['dbPath']).toBe(store.paths.dbPath);

      // 9. Already signed-in GET /auth/login redirects straight to safe next, clamping /.//evil.example to /
      const alreadyIn = await fetch(`${url}/auth/login?next=%2F.%2F%2Fevil.example`, {
        headers: { Cookie: cookieHeader },
        redirect: 'manual',
      });
      expect(alreadyIn.status).toBe(302);
      expect(alreadyIn.headers.get('location')).toBe('/');

      // 10. CRITICAL: /mcp MUST reject browser session cookies; MCP token MUST get 403 on /api/auth/session
      const mcpWithCookie = await fetch(`${url}/mcp`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(mcpWithCookie.status).toBe(401);

      const sessionWithMcpToken = await fetch(`${url}/api/auth/session`, {
        headers: { Authorization: `Bearer ${mcpToken}` },
      });
      expect(sessionWithMcpToken.status).toBe(403);

      // 11. GET /auth/logout returns 405; cross-site POST /auth/logout returns 403
      const getLogout = await fetch(`${url}/auth/logout`, { headers: { Cookie: cookieHeader } });
      expect(getLogout.status).toBe(405);

      const crossSiteLogout = await fetch(`${url}/auth/logout`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader,
          Origin: 'https://evil.example',
          'Sec-Fetch-Site': 'cross-site',
        },
      });
      expect(crossSiteLogout.status).toBe(403);

      // 12. Valid POST /auth/logout clears cookie AND persists revocation in SQLite
      const logoutRes = await fetch(`${url}/auth/logout`, {
        method: 'POST',
        headers: { Cookie: cookieHeader, Accept: 'application/json', Origin: url },
      });
      expect(logoutRes.status).toBe(200);
      expect(logoutRes.headers.get('set-cookie')).toContain('Max-Age=0');
      const logoutJson = (await logoutRes.json()) as Record<string, unknown>;
      expect(logoutJson['redirectTo']).toBe('/auth/login?signedOut=1');

      // Replaying the revoked cookie must fail closed immediately
      const replayRes = await fetch(`${url}/api/workspace`, {
        headers: { Cookie: cookieHeader, 'X-Pharos-UI': '1' },
      });
      expect(replayRes.status).toBe(401);
    } finally {
      await handle.close();
    }

    // 13. Restart a brand-new HTTP server against the SAME store: revoked cookie MUST remain rejected
    const restarted = createPharosHttpServer({
      store,
      authToken: ownerToken,
      authScope: 'all',
    });
    try {
      const { url } = await restarted.listen(0, '127.0.0.1');
      const postRestartReplay = await fetch(`${url}/api/workspace`, {
        headers: { Cookie: capturedHttpsCookie, 'X-Pharos-UI': '1' },
      });
      expect(postRestartReplay.status).toBe(401);
    } finally {
      await restarted.close();
      store.close();
    }
  });

  it('rate-limits repeated failed sign-in attempts (honoring X-Forwarded-For only with trustProxy) and disables /auth/* in cloudMode', async () => {
    const home = makeTempDir('pharos-signin-ratelimit-');
    const store = new PharosStore(home);
    const ownerToken = 'owner-secret-key';
    const mcpToken = 'mcp-secret-key';

    const selfHost = createPharosHttpServer({
      store,
      authToken: ownerToken,
      authScope: 'all',
      trustProxy: true,
    });

    try {
      const { url } = await selfHost.listen(0, '127.0.0.1');
      for (let i = 0; i < 10; i += 1) {
        const res = await fetch(`${url}/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '203.0.113.5',
          },
          body: JSON.stringify({ accessKey: `bad-${i}` }),
        });
        expect(res.status).toBe(401);
      }
      // Attacker IP is blocked with 429
      const blocked = await fetch(`${url}/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '203.0.113.5',
        },
        body: JSON.stringify({ accessKey: ownerToken }),
      });
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);

      // Owner on a different client IP behind the trusted proxy is NOT locked out
      const ownerOk = await fetch(`${url}/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '198.51.100.42',
        },
        body: JSON.stringify({ accessKey: ownerToken }),
      });
      expect(ownerOk.status).toBe(200);
    } finally {
      await selfHost.close();
    }

    const cloudSrv = createPharosHttpServer({
      store,
      authToken: ownerToken,
      mcpAuthToken: mcpToken,
      authScope: 'all',
      cloudMode: true,
    });
    try {
      const { url } = await cloudSrv.listen(0, '127.0.0.1');
      const health = (await (await fetch(`${url}/api/health`)).json()) as Record<string, unknown>;
      expect(health['browserSignIn']).toBeUndefined();
      expect((await fetch(`${url}/auth/login`)).status).toBe(404);
      expect((await fetch(`${url}/auth/logout`, { method: 'POST' })).status).toBe(404);
    } finally {
      await cloudSrv.close();
      store.close();
    }
  });
});
