import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';

export const SESSION_COOKIE_NAME = 'pharos_session';
export const HOST_SESSION_COOKIE_NAME = '__Host-pharos_session';
export const PERSISTENT_SESSION_TTL_SEC = 30 * 24 * 60 * 60; // 30 days
export const EPHEMERAL_SESSION_TTL_SEC = 24 * 60 * 60; // 24 hours (browser session cookie)

const SESSION_VALUE_RE =
  /^s1\.(\d{9,12})\.(\d{9,12})\.(p|s)\.([A-Za-z0-9_-]{16,32})\.([A-Za-z0-9_-]{32,64})$/;

const STATIC_ASSET_EXT_RE =
  /\.(?:js|mjs|cjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|json|xml|txt|ics|wasm|mp3|mp4|webm|pdf)$/i;

const MAX_REVOKED_NONCES = 10_000;
const MAX_RATE_LIMIT_BUCKETS = 4_096;

export interface VerifiedOwnerSession {
  valid: true;
  nonce: string;
  iatSec: number;
  expSec: number;
  mode: 'p' | 's';
}

export type SessionVerificationResult = VerifiedOwnerSession | { valid: false };

function deriveSessionSigningKey(authToken: string): Buffer {
  return createHmac('sha256', 'pharos:owner-session-key:v1').update(authToken, 'utf8').digest();
}

/**
 * Returns the cookie name for a given server instance and transport security:
 * - Over HTTPS (`secure: true`), uses the `__Host-` prefix so sibling subdomains cannot shadow it.
 * - Over plain HTTP (`secure: false`), appends a deterministic 8-hex instance tag derived from
 *   the token so multiple local Pharos servers on different ports do not overwrite each other.
 */
export function sessionCookieNameFor(authToken: string, secure: boolean): string {
  if (secure) return HOST_SESSION_COOKIE_NAME;
  const tag = createHmac('sha256', 'pharos:cookie-scope:v1')
    .update(authToken, 'utf8')
    .digest('hex')
    .slice(0, 8);
  return `${SESSION_COOKIE_NAME}_${tag}`;
}

export function parseCookieHeader(rawCookie: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!rawCookie) return out;
  for (const part of rawCookie.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const name = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!name || out.has(name)) continue;
    out.set(name, val);
  }
  return out;
}

export function extractRequestCookie(req: IncomingMessage, name: string): string | null {
  const rawHeader = req.headers.cookie;
  const header = Array.isArray(rawHeader) ? rawHeader.join('; ') : rawHeader;
  const cookies = parseCookieHeader(header);
  return cookies.get(name) ?? null;
}

export class RevokedSessionStore {
  private readonly entries = new Map<string, number>();

  revoke(nonce: string, expSec: number, nowSec = Math.floor(Date.now() / 1000)): void {
    this.prune(nowSec);
    if (expSec <= nowSec) return;
    if (this.entries.size >= MAX_REVOKED_NONCES) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) this.entries.delete(oldestKey);
    }
    this.entries.set(nonce, expSec);
  }

  isRevoked(nonce: string, nowSec = Math.floor(Date.now() / 1000)): boolean {
    const expSec = this.entries.get(nonce);
    if (expSec === undefined) return false;
    if (expSec <= nowSec) {
      this.entries.delete(nonce);
      return false;
    }
    return true;
  }

  private prune(nowSec: number): void {
    for (const [nonce, expSec] of this.entries) {
      if (expSec <= nowSec) this.entries.delete(nonce);
    }
  }
}

export class AuthRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxFailures: number;
  private readonly windowMs: number;

  constructor(opts?: { maxFailures?: number; windowMs?: number }) {
    this.maxFailures = opts?.maxFailures ?? 10;
    this.windowMs = opts?.windowMs ?? 5 * 60 * 1000;
  }

  check(key: string, nowMs = Date.now()): { allowed: boolean; retryAfterSec: number } {
    const recent = this.pruneKey(key, nowMs);
    if (recent.length < this.maxFailures) {
      return { allowed: true, retryAfterSec: 0 };
    }
    const oldest = recent[0] ?? nowMs;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
    return { allowed: false, retryAfterSec };
  }

  recordFailure(key: string, nowMs = Date.now()): void {
    const recent = this.pruneKey(key, nowMs);
    recent.push(nowMs);
    if (!this.buckets.has(key) && this.buckets.size >= MAX_RATE_LIMIT_BUCKETS) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey !== undefined) this.buckets.delete(oldestKey);
    }
    this.buckets.set(key, recent);
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  private pruneKey(key: string, nowMs: number): number[] {
    const cutoff = nowMs - this.windowMs;
    const existing = this.buckets.get(key);
    if (!existing) return [];
    const kept = existing.filter((ts) => ts > cutoff);
    if (kept.length === 0) {
      this.buckets.delete(key);
      return [];
    }
    this.buckets.set(key, kept);
    return kept;
  }
}

/**
 * Normalizes an IP address into a stable rate-limit bucket key:
 * - Strips IPv4-mapped IPv6 prefixes (`::ffff:1.2.3.4` -> `1.2.3.4`).
 * - Buckets IPv6 addresses by their `/64` prefix so interface-ID rotation cannot bypass limits.
 */
export function normalizeRateLimitIp(rawIp: string): string {
  const trimmed = rawIp.trim().replace(/^\[|\]$/g, '');
  if (!trimmed) return 'unknown';
  const mappedV4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(trimmed);
  if (mappedV4) return mappedV4[1]!;
  const version = isIP(trimmed);
  if (version === 4) return trimmed;
  if (version === 6) {
    const withoutZone = trimmed.split('%')[0] ?? trimmed;
    const parts = withoutZone.split('::');
    const left = parts[0] ? parts[0].split(':').filter(Boolean) : [];
    const right = parts[1] ? parts[1].split(':').filter(Boolean) : [];
    const missing = Math.max(0, 8 - left.length - right.length);
    const full = [...left, ...Array<string>(missing).fill('0'), ...right].slice(0, 8);
    const prefix64 = full
      .slice(0, 4)
      .map((g) => g.padStart(4, '0').toLowerCase())
      .join(':');
    return `${prefix64}::/64`;
  }
  return 'unknown';
}

export function extractClientRateLimitKey(req: IncomingMessage, trustProxy = false): string {
  if (trustProxy) {
    const rawXff = Array.isArray(req.headers['x-forwarded-for'])
      ? req.headers['x-forwarded-for'][0]
      : req.headers['x-forwarded-for'];
    if (typeof rawXff === 'string' && rawXff.trim()) {
      // Inspect ONLY the final raw comma-separated entry appended by the directly connected
      // trusted proxy (empty trailing entries fall back to socket IP rather than walking left).
      const parts = rawXff.split(',');
      const rightmost = parts[parts.length - 1]?.trim();
      if (rightmost) {
        let candidate = rightmost;
        if (candidate.startsWith('[')) {
          const endBracket = candidate.indexOf(']');
          if (endBracket > 1) candidate = candidate.slice(1, endBracket);
        } else {
          const v4Port = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/.exec(candidate);
          if (v4Port) candidate = v4Port[1]!;
        }
        if (isIP(candidate) !== 0) {
          return normalizeRateLimitIp(candidate);
        }
      }
    }
  }
  const remote = req.socket?.remoteAddress?.trim();
  return remote ? normalizeRateLimitIp(remote) : 'unknown';
}

export function mintOwnerSessionCookie(
  authToken: string,
  opts: {
    remember: boolean;
    secure: boolean;
    nowSec?: number;
  },
): { cookieHeader: string; cookieName: string; nonce: string; expSec: number; value: string } {
  const iatSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const ttlSec = opts.remember ? PERSISTENT_SESSION_TTL_SEC : EPHEMERAL_SESSION_TTL_SEC;
  const expSec = iatSec + ttlSec;
  const mode: 'p' | 's' = opts.remember ? 'p' : 's';
  const nonce = randomBytes(16).toString('base64url');
  const key = deriveSessionSigningKey(authToken);
  const sig = createHmac('sha256', key)
    .update(`s1:${iatSec}:${expSec}:${mode}:${nonce}`)
    .digest('base64url');
  const value = `s1.${iatSec}.${expSec}.${mode}.${nonce}.${sig}`;
  const cookieName = sessionCookieNameFor(authToken, opts.secure);
  const parts = [
    `${cookieName}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    ...(opts.remember ? [`Max-Age=${PERSISTENT_SESSION_TTL_SEC}`] : []),
    ...(opts.secure ? ['Secure'] : []),
  ];
  return {
    cookieHeader: parts.join('; '),
    cookieName,
    nonce,
    expSec,
    value,
  };
}

export function clearOwnerSessionCookies(authToken: string, secure: boolean): string[] {
  const names = new Set<string>([
    sessionCookieNameFor(authToken, false),
    SESSION_COOKIE_NAME,
  ]);
  if (secure) names.add(HOST_SESSION_COOKIE_NAME);
  return [...names].map((name) => {
    const isHost = name.startsWith('__Host-');
    const parts = [
      `${name}=`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=0',
      ...(secure || isHost ? ['Secure'] : []),
    ];
    return parts.join('; ');
  });
}

export function verifyOwnerSessionValue(
  rawCookieValue: string | null | undefined,
  authToken: string,
  opts?: {
    nowSec?: number;
    revoked?: RevokedSessionStore;
  },
): SessionVerificationResult {
  if (!rawCookieValue || !authToken) return { valid: false };
  const match = SESSION_VALUE_RE.exec(rawCookieValue.trim());
  if (!match) return { valid: false };

  const iatSec = Number(match[1]);
  const expSec = Number(match[2]);
  const mode = match[3] as 'p' | 's';
  const nonce = match[4]!;
  const providedSig = match[5]!;
  const nowSec = opts?.nowSec ?? Math.floor(Date.now() / 1000);

  if (
    !Number.isSafeInteger(iatSec) ||
    !Number.isSafeInteger(expSec) ||
    iatSec > nowSec + 60 ||
    expSec <= nowSec ||
    expSec <= iatSec
  ) {
    return { valid: false };
  }

  const maxTtl = mode === 'p' ? PERSISTENT_SESSION_TTL_SEC : EPHEMERAL_SESSION_TTL_SEC;
  if (expSec - iatSec > maxTtl + 60) {
    return { valid: false };
  }

  if (opts?.revoked?.isRevoked(nonce, nowSec)) {
    return { valid: false };
  }

  const key = deriveSessionSigningKey(authToken);
  const expectedSig = createHmac('sha256', key)
    .update(`s1:${iatSec}:${expSec}:${mode}:${nonce}`)
    .digest('base64url');
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { valid: false };
  }

  return { valid: true, nonce, iatSec, expSec, mode };
}

export function verifyOwnerSessionCookie(
  req: IncomingMessage,
  authToken: string,
  opts?: {
    secure?: boolean;
    nowSec?: number;
    revoked?: RevokedSessionStore;
  },
): SessionVerificationResult {
  // Check __Host- first (on secure requests), then the instance-scoped HTTP cookie.
  const candidates = opts?.secure
    ? [HOST_SESSION_COOKIE_NAME, sessionCookieNameFor(authToken, false)]
    : [sessionCookieNameFor(authToken, false), HOST_SESSION_COOKIE_NAME];
  for (const name of candidates) {
    const raw = extractRequestCookie(req, name);
    if (!raw) continue;
    const verified = verifyOwnerSessionValue(raw, authToken, opts);
    if (verified.valid) return verified;
  }
  return { valid: false };
}

/**
 * Clamps post-login redirects to safe same-origin relative paths (preserving safe `#hash` deep
 * links such as `#comments`), rejecting raw or post-normalization `//` open redirects and `/auth/*` loops.
 */
export function sanitizeNextPath(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (
    !trimmed ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/\\') ||
    /[\x00-\x1f\x7f\\]/.test(trimmed)
  ) {
    return '/';
  }
  try {
    const parsed = new URL(trimmed, 'http://pharos.invalid');
    if (parsed.origin !== 'http://pharos.invalid') return '/';
    if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//')) return '/';
    if (parsed.pathname.startsWith('/auth/')) return '/';
    const safeHash = parsed.hash && !/[\x00-\x1f\x7f\\]/.test(parsed.hash) ? parsed.hash : '';
    return `${parsed.pathname}${parsed.search}${safeHash}`;
  } catch {
    return '/';
  }
}

export function isIframeRequest(req: IncomingMessage): boolean {
  const dest = Array.isArray(req.headers['sec-fetch-dest'])
    ? req.headers['sec-fetch-dest'][0]
    : req.headers['sec-fetch-dest'];
  return typeof dest === 'string' && dest.trim().toLowerCase() === 'iframe';
}

/**
 * True when the request is a top-level browser HTML page navigation (as opposed to an iframe,
 * API call, static asset fetch, curl/script probe, or a request carrying explicit `Authorization`).
 */
export function acceptsHtmlNavigation(req: IncomingMessage, pathname: string): boolean {
  if (req.headers.authorization) return false;
  if (isIframeRequest(req)) return false;
  if (pathname.startsWith('/api/') || pathname.startsWith('/auth/') || pathname === '/mcp') {
    return false;
  }
  if (STATIC_ASSET_EXT_RE.test(pathname)) return false;
  const rawAccept = Array.isArray(req.headers.accept) ? req.headers.accept[0] : req.headers.accept;
  if (typeof rawAccept !== 'string' || !rawAccept) return false;
  return rawAccept
    .split(',')
    .some((part: string) => {
      const [mediaRaw, ...params] = part.split(';');
      const media = mediaRaw?.trim().toLowerCase();
      if (media !== 'text/html' && media !== 'application/xhtml+xml') return false;
      for (const p of params) {
        const kv = p.trim().toLowerCase();
        if (kv.startsWith('q=')) {
          const q = Number(kv.slice(2));
          if (Number.isFinite(q) && q <= 0) return false;
        }
      }
      return true;
    });
}

/**
 * True when an `/api/*` request comes from a browser page/SPA (rather than curl or Node scripts),
 * so 401 responses omit `WWW-Authenticate: Basic` and avoid triggering a native Basic Auth popup.
 */
export function isBrowserApiRequest(req: IncomingMessage): boolean {
  const uiHeader = Array.isArray(req.headers['x-pharos-ui'])
    ? req.headers['x-pharos-ui'][0]
    : req.headers['x-pharos-ui'];
  if (uiHeader === '1') return true;
  const secFetchSite = Array.isArray(req.headers['sec-fetch-site'])
    ? req.headers['sec-fetch-site'][0]
    : req.headers['sec-fetch-site'];
  if (typeof secFetchSite === 'string' && secFetchSite.trim().toLowerCase() === 'same-origin') {
    return true;
  }
  const rawAccept = Array.isArray(req.headers.accept) ? req.headers.accept[0] : req.headers.accept;
  if (typeof rawAccept === 'string' && rawAccept.toLowerCase().includes('text/event-stream')) {
    return true;
  }
  return false;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const INLINE_FAVICON_URI =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="12" y="3" width="8" height="6" fill="#0047ff"/><path d="M13 11h6l2.5 19h-11z" fill="#111111"/><path d="M22 4.5 31 1M22 7h9M22 9.5l9 3.5" fill="none" stroke="#0047ff" stroke-width="2" stroke-linecap="square"/></svg>',
  );

export interface LoginPageRenderOptions {
  envLabel?: string;
  nextPath: string;
  remember?: boolean;
  error?: string;
  notice?: string;
  hasPasskeys: boolean;
  nonce: string;
}

/**
 * Renders the self-contained Swiss-style Pharos Sign-In screen.
 * Works with zero JavaScript via native form POST; progressive-enhancement script wires
 * optional Passkey (Touch ID / Face ID) sign-in, saved theme preference, and key visibility toggle.
 */
export function renderLoginPageHtml(opts: LoginPageRenderOptions): string {
  const safeNext = sanitizeNextPath(opts.nextPath);
  const rememberChecked = opts.remember !== false;
  const titlePrefix = opts.envLabel ? `[${opts.envLabel}] ` : '';
  const envBadgeHtml = opts.envLabel
    ? `<span class="env-badge">${escapeHtml(opts.envLabel)}</span>`
    : '';
  const errorHtml = opts.error
    ? `<div class="banner banner-err" role="alert" data-login-error="">${escapeHtml(opts.error)}</div>`
    : `<div class="banner banner-err" role="alert" data-login-error="" hidden></div>`;
  const noticeHtml = opts.notice
    ? `<div class="banner banner-info" role="status" data-login-notice="">${escapeHtml(opts.notice)}</div>`
    : '';

  const passkeyBlockHtml = opts.hasPasskeys
    ? `
      <div class="pk-block" data-passkey-section="">
        <button type="button" class="btn btn-primary" id="passkey-btn" data-passkey-signin="">
          <svg viewBox="0 0 24 24" class="ico" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4"/>
            <path d="M14 13.12c0 2.38 0 6.38-1 8.88"/>
            <path d="M17.29 21.02c.12-.6.43-2.3.5-3.02"/>
            <path d="M2 12a10 10 0 0 1 18-6"/>
            <path d="M2 16h.01"/>
            <path d="M21.8 16c.2-2 .131-5.354 0-6"/>
            <path d="M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2"/>
            <path d="M8.65 22c.21-.66.45-1.32.57-2"/>
            <path d="M9 6.8a6 6 0 0 1 9 5.2v2"/>
          </svg>
          <span id="passkey-btn-label">Sign in with Passkey</span>
        </button>
        <div class="divider" aria-hidden="true"><span>or use access key</span></div>
      </div>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <link rel="icon" type="image/svg+xml" href="${INLINE_FAVICON_URI}" />
  <title>${escapeHtml(titlePrefix)}Sign in — Pharos</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #ffffff;
      --card: #ffffff;
      --surface-2: #f2f2f2;
      --ink: #111111;
      --mute: #555555;
      --faint: #666666;
      --line: #e5e5e5;
      --line-strong: #cccccc;
      --line-control: #858585;
      --accent: #0047ff;
      --warn: #b54700;
      --warn-soft: #fff1e5;
      --danger: #c4161c;
      --danger-soft: #fdecec;
    }
    html.dark {
      color-scheme: dark;
      --bg: #0a0a0a;
      --card: #111111;
      --surface-2: #1c1c1c;
      --ink: #ededed;
      --mute: #a3a3a3;
      --faint: #939393;
      --line: #2a2a2a;
      --line-strong: #3d3d3d;
      --line-control: #6e6e6e;
      --accent: #6b9bff;
      --warn: #ff9640;
      --warn-soft: #2b1a0c;
      --danger: #ff7070;
      --danger-soft: #2e1414;
    }
    * { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; }
    body {
      background: var(--bg);
      color: var(--ink);
      font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;
      font-size: 13px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
      display: grid;
      place-items: center;
      padding: 24px;
    }
    main {
      width: 100%;
      max-width: 380px;
      background: var(--card);
      border: 1px solid var(--line);
      border-radius: 0;
      padding: 28px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 20px;
    }
    .mark { width: 22px; height: 22px; flex-shrink: 0; }
    .wordmark {
      font-size: 15px;
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    .env-badge {
      font-size: 11px;
      font-weight: 600;
      line-height: 1;
      padding: 3px 6px;
      border-radius: 2px;
      border: 1px solid var(--warn);
      background: var(--warn-soft);
      color: var(--warn);
    }
    h1 {
      margin: 0 0 6px;
      font-size: 20px;
      font-weight: 700;
      letter-spacing: -0.02em;
      line-height: 1.2;
    }
    .sub {
      margin: 0 0 20px;
      color: var(--mute);
    }
    .banner {
      padding: 9px 11px;
      margin-bottom: 16px;
      border-radius: 2px;
      font-size: 12px;
      line-height: 1.45;
    }
    .banner-err {
      border: 1px solid var(--danger);
      background: var(--danger-soft);
      color: var(--danger);
    }
    .banner-info {
      border: 1px solid var(--line-strong);
      background: var(--surface-2);
      color: var(--ink);
    }
    .pk-block { margin-bottom: 16px; }
    .divider {
      display: flex;
      align-items: center;
      gap: 10px;
      margin: 16px 0 0;
      color: var(--faint);
      font-size: 11px;
    }
    .divider::before, .divider::after {
      content: '';
      flex: 1;
      height: 1px;
      background: var(--line);
    }
    label.field-label {
      display: block;
      font-size: 11px;
      font-weight: 600;
      color: var(--mute);
      margin-bottom: 6px;
    }
    .input-wrap {
      position: relative;
      display: flex;
      align-items: center;
    }
    input[type="password"], input[type="text"] {
      width: 100%;
      height: 36px;
      padding: 0 62px 0 10px;
      font-family: inherit;
      font-size: 13px;
      color: var(--ink);
      background: var(--bg);
      border: 1px solid var(--line-control);
      border-radius: 2px;
      outline: none;
    }
    input[type="password"]:focus, input[type="text"]:focus {
      border-color: var(--accent);
    }
    .toggle-vis {
      position: absolute;
      right: 4px;
      height: 28px;
      padding: 0 8px;
      border: 0;
      border-radius: 2px;
      background: transparent;
      color: var(--mute);
      font-family: inherit;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    .toggle-vis:hover { background: var(--surface-2); color: var(--ink); }
    .check-row {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 14px 0 18px;
      cursor: pointer;
      color: var(--ink);
      user-select: none;
    }
    .check-row input {
      width: 14px;
      height: 14px;
      accent-color: var(--accent);
      margin: 0;
      cursor: pointer;
    }
    .btn {
      width: 100%;
      height: 36px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      border-radius: 2px;
      font-family: inherit;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      border: 1px solid transparent;
      transition: opacity 120ms ease;
    }
    .btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .btn-primary {
      background: var(--ink);
      color: var(--bg);
    }
    .btn-primary:hover:not(:disabled) { opacity: 0.9; }
    .btn-secondary {
      background: var(--bg);
      color: var(--ink);
      border-color: var(--line-strong);
    }
    .btn-secondary:hover:not(:disabled) { background: var(--surface-2); }
    .ico { width: 15px; height: 15px; flex-shrink: 0; }
    .foot {
      margin-top: 18px;
      padding-top: 14px;
      border-top: 1px solid var(--line);
      color: var(--faint);
      font-size: 11px;
    }
  </style>
</head>
<body>
  <main>
    <div class="brand">
      <svg viewBox="0 0 32 32" class="mark" aria-hidden="true">
        <rect x="12" y="3" width="8" height="6" fill="var(--accent)" />
        <path d="M13 11h6l2.5 19h-11z" fill="var(--ink)" />
        <path d="M22 4.5 31 1M22 7h9M22 9.5l9 3.5" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="square" />
      </svg>
      <span class="wordmark">Pharos</span>
      ${envBadgeHtml}
    </div>
    <h1>Sign in</h1>
    <p class="sub">${opts.hasPasskeys ? 'Use your passkey or enter your workspace access key.' : 'Enter your workspace access key to continue.'}</p>
    ${noticeHtml}
    ${errorHtml}
    ${passkeyBlockHtml}
    <form method="POST" action="/auth/login" id="login-form" data-login-form="">
      <input type="hidden" name="next" value="${escapeHtml(safeNext)}" />
      <label class="field-label" for="access-key">Access key</label>
      <div class="input-wrap">
        <input
          id="access-key"
          name="accessKey"
          type="password"
          autocomplete="current-password"
          required
          ${opts.hasPasskeys ? '' : 'autofocus'}
          placeholder="Paste your access key"
          data-login-key=""
        />
        <button type="button" class="toggle-vis" id="toggle-vis" aria-label="Show access key">Show</button>
      </div>
      <label class="check-row">
        <input type="checkbox" name="remember" value="1"${rememberChecked ? ' checked' : ''} id="remember-box" data-login-remember="" />
        <span>Stay signed in for 30 days</span>
      </label>
      <button type="submit" class="btn ${opts.hasPasskeys ? 'btn-secondary' : 'btn-primary'}" data-login-submit="">
        Sign in with access key
      </button>
    </form>
    <p class="foot">Agents and MCP clients continue using Bearer tokens on <code>/mcp</code>.</p>
  </main>
  <script nonce="${escapeHtml(opts.nonce)}">
    (function () {
      try {
        if (window.localStorage.getItem('pharos-v2-m1-theme') === 'dark') {
          document.documentElement.classList.add('dark');
        }
      } catch (e) {}
      var input = document.getElementById('access-key');
      var toggle = document.getElementById('toggle-vis');
      var errEl = document.querySelector('[data-login-error]');
      var rememberEl = document.getElementById('remember-box');
      var nextInput = document.querySelector('input[name="next"]');
      if (nextInput && window.location.hash && nextInput.value.indexOf('#') === -1) {
        nextInput.value = nextInput.value + window.location.hash;
      }
      if (toggle && input) {
        toggle.addEventListener('click', function () {
          var showing = input.type === 'text';
          input.type = showing ? 'password' : 'text';
          toggle.textContent = showing ? 'Show' : 'Hide';
          toggle.setAttribute('aria-label', showing ? 'Show access key' : 'Hide access key');
          input.focus();
        });
      }
      function showErr(msg) {
        if (!errEl) return;
        errEl.textContent = msg;
        errEl.hidden = false;
      }
      function b64urlToBuf(str) {
        var pad = '='.repeat((4 - (str.length % 4)) % 4);
        var b64 = (str + pad).replace(/-/g, '+').replace(/_/g, '/');
        var bin = atob(b64);
        var bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return bytes.buffer;
      }
      function bufToB64url(buf) {
        var bytes = new Uint8Array(buf);
        var bin = '';
        for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
      }
      var pkBtn = document.getElementById('passkey-btn');
      var pkLabel = document.getElementById('passkey-btn-label');
      if (pkBtn) {
        if (!window.PublicKeyCredential || !navigator.credentials || !navigator.credentials.get) {
          pkBtn.disabled = true;
          if (pkLabel) pkLabel.textContent = 'Passkeys unavailable in this browser';
        } else {
          pkBtn.addEventListener('click', async function () {
            pkBtn.disabled = true;
            if (pkLabel) pkLabel.textContent = 'Waiting for passkey…';
            if (errEl) errEl.hidden = true;
            try {
              var optRes = await fetch('/auth/passkey/options', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                body: JSON.stringify({})
              });
              var optJson = await optRes.json().catch(function () { return {}; });
              if (!optRes.ok) {
                throw new Error(optJson.error || 'Could not start passkey sign-in.');
              }
              var pubKey = {
                challenge: b64urlToBuf(optJson.options.challenge),
                rpId: optJson.options.rpId,
                timeout: optJson.options.timeout || 60000,
                userVerification: optJson.options.userVerification || 'preferred',
                allowCredentials: (optJson.options.allowCredentials || []).map(function (c) {
                  var item = { type: 'public-key', id: b64urlToBuf(c.id) };
                  if (Array.isArray(c.transports) && c.transports.length) item.transports = c.transports;
                  return item;
                })
              };
              var cred = await navigator.credentials.get({ publicKey: pubKey });
              if (!cred || !cred.response) {
                throw new Error('Passkey sign-in was canceled.');
              }
              var verRes = await fetch('/auth/passkey/verify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                body: JSON.stringify({
                  challengeId: optJson.challengeId,
                  remember: rememberEl ? !!rememberEl.checked : true,
                  next: nextInput ? nextInput.value : '/',
                  credential: {
                    id: cred.id,
                    rawId: bufToB64url(cred.rawId),
                    type: cred.type,
                    response: {
                      clientDataJSON: bufToB64url(cred.response.clientDataJSON),
                      authenticatorData: bufToB64url(cred.response.authenticatorData),
                      signature: bufToB64url(cred.response.signature),
                      userHandle: cred.response.userHandle ? bufToB64url(cred.response.userHandle) : null
                    }
                  }
                })
              });
              var verJson = await verRes.json().catch(function () { return {}; });
              if (!verRes.ok) {
                throw new Error(verJson.error || 'Passkey verification failed.');
              }
              window.location.assign(verJson.redirectTo || '/');
            } catch (err) {
              if (err && err.name === 'NotAllowedError') {
                showErr('Passkey prompt was canceled or timed out. Try again or use your access key.');
              } else {
                showErr((err && err.message) || 'Passkey sign-in failed. Try your access key instead.');
              }
              pkBtn.disabled = false;
              if (pkLabel) pkLabel.textContent = 'Sign in with Passkey';
            }
          });
        }
      }
    })();
  </script>
</body>
</html>`;
}
