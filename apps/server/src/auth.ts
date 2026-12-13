import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export type PharosAuthScope = 'all' | 'mcp';

export interface PharosAuthContext {
  pathname: string;
  method: string;
  isMcp: boolean;
  isHealth: boolean;
}

export type PharosAuthHook = (
  req: IncomingMessage,
  ctx: PharosAuthContext,
) => boolean | Promise<boolean>;

export function parseAuthScope(raw: string | undefined): PharosAuthScope {
  const trimmed = raw?.trim().toLowerCase();
  if (!trimmed || trimmed === 'all') return 'all';
  if (trimmed === 'mcp') return 'mcp';
  throw new Error(`Invalid PHAROS_AUTH_SCOPE "${raw}": expected "all" (default) or "mcp".`);
}

export function normalizeEnvLabel(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, 32);
}

export function normalizeCommitSha(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/[\r\n\t]+/g, '').trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, 64);
}

export function parseReportFrameAncestors(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '[::1]'
  );
}

export interface ParsedHostHeader {
  hostname: string;
  port: string | null;
}

const IPV6_HOST_RE = /^\[([0-9a-fA-F:]+)\](?::(\d{1,5}))?$/;
const NAME_OR_IPV4_HOST_RE = /^([a-zA-Z0-9.-]+)(?::(\d{1,5}))?$/;

/**
 * Strictly parses an HTTP `Host` header (or configured host entry) into `{ hostname, port }`.
 * Rejects control characters, whitespace, credentials, slashes, paths, and out-of-range ports.
 */
export function parseHostHeader(raw: string | undefined): ParsedHostHeader | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\s/\\@?#\x00-\x1f\x7f]/.test(trimmed)) return null;

  const ipv6 = IPV6_HOST_RE.exec(trimmed);
  if (ipv6) {
    const port = ipv6[2] ?? null;
    if (port !== null) {
      const n = Number(port);
      if (!Number.isInteger(n) || n < 1 || n > 65535) return null;
    }
    return { hostname: `[${ipv6[1]!.toLowerCase()}]`, port };
  }

  const m = NAME_OR_IPV4_HOST_RE.exec(trimmed);
  if (!m) return null;
  const rawName = m[1]!.toLowerCase().replace(/\.$/, '');
  if (!rawName || rawName.includes('..') || rawName.startsWith('.')) return null;
  const port = m[2] ?? null;
  if (port !== null) {
    const n = Number(port);
    if (!Number.isInteger(n) || n < 1 || n > 65535) return null;
  }
  return { hostname: rawName, port };
}

export function parseAllowedHosts(raw: string | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/[\s,]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const parsed = parseHostHeader(trimmed);
    if (!parsed) {
      throw new Error(
        `Invalid PHAROS_ALLOWED_HOSTS entry "${trimmed}": expected hostname[:port] without scheme or path.`,
      );
    }
    const normalized = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

/**
 * Returns true when an HTTP `Host` header matches loopback (`127.0.0.1`, `localhost`, `[::1]`)
 * or one of the explicitly allowlisted hosts (matching port if specified on the allowlist entry).
 */
export function isAllowedHostHeader(
  rawHost: string | undefined,
  allowedHosts: readonly string[],
): boolean {
  const parsed = parseHostHeader(rawHost);
  if (!parsed) return false;
  if (isLoopbackHost(parsed.hostname)) return true;

  for (const entry of allowedHosts) {
    const allowed = parseHostHeader(entry);
    if (!allowed) continue;
    if (parsed.hostname !== allowed.hostname) continue;
    if (allowed.port !== null && parsed.port !== allowed.port) continue;
    return true;
  }
  return false;
}

const STRICT_ORIGIN_RE = /^https?:\/\/(?:[a-zA-Z0-9.-]+|\[[0-9a-fA-F:]+\])(?::(\d{1,5}))?$/;

export function normalizeAllowedOrigin(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  const match = STRICT_ORIGIN_RE.exec(trimmed);
  if (!match) {
    throw new Error(
      `Invalid allowed origin "${raw}": expected explicit http(s)://host[:port] origin without wildcards or paths.`,
    );
  }
  if (match[1]) {
    const port = Number(match[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid port in allowed origin "${raw}".`);
    }
  }
  return new URL(trimmed).origin;
}

export function parseAllowedOrigins(raw: string | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/[\s,]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const origin = normalizeAllowedOrigin(trimmed);
    if (!seen.has(origin)) {
      seen.add(origin);
      out.push(origin);
    }
  }
  return out;
}

/**
 * Enforces fail-closed startup/bind rules for non-loopback network listeners:
 * - Refuses non-loopback bind without authentication unless `allowUnauthenticatedLan` is set.
 * - Refuses `authScope="mcp"` on non-loopback bind unless `allowUnauthenticatedLan` is set,
 *   because UI, REST API (`/api/workspace`, `/api/events`, `/api/backup`), and reports would be
 *   directly reachable without built-in authentication.
 */
export function assertSafeNetworkBindConfig(opts: {
  host: string;
  authEnabled: boolean;
  authScope: PharosAuthScope;
  hasCustomAuth?: boolean;
  allowUnauthenticatedLan?: boolean;
}): void {
  if (isLoopbackHost(opts.host) || opts.allowUnauthenticatedLan) {
    return;
  }
  if (!opts.authEnabled) {
    throw new Error(
      `Refusing to bind non-loopback host "${opts.host}" without PHAROS_AUTH_TOKEN. Set PHAROS_AUTH_TOKEN, bind to a loopback address (127.0.0.1), or explicitly set PHAROS_ALLOW_UNAUTHENTICATED_LAN=1 if an isolated upstream proxy enforces authentication.`,
    );
  }
  if (!opts.hasCustomAuth && opts.authScope === 'mcp') {
    throw new Error(
      `Refusing to bind non-loopback host "${opts.host}" with PHAROS_AUTH_SCOPE="mcp" because UI, REST API (/api/workspace, /api/events, /api/backup), and reports would be exposed without built-in authentication. Bind to 127.0.0.1 behind an SSO reverse proxy, use PHAROS_AUTH_SCOPE="all", or explicitly set PHAROS_ALLOW_UNAUTHENTICATED_LAN=1 on an isolated private network.`,
    );
  }
}

/**
 * Constant-time token comparison via SHA-256 digests so mismatched token lengths
 * never leak timing information or throw RangeError.
 */
export function constantTimeTokenEquals(candidate: string, expected: string): boolean {
  const a = createHash('sha256').update(candidate, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

export function extractBearerToken(headerValue: string | undefined): string | null {
  if (!headerValue) return null;
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  if (!match) return null;
  const token = match[1]!.trim();
  return token.length > 0 ? token : null;
}

export function extractBasicPassword(headerValue: string | undefined): string | null {
  if (!headerValue) return null;
  const match = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(headerValue.trim());
  if (!match) return null;
  const decoded = Buffer.from(match[1]!, 'base64').toString('utf8');
  const sep = decoded.indexOf(':');
  if (sep < 0) return null;
  const password = decoded.slice(sep + 1);
  return password.length > 0 ? password : null;
}

export function verifyTokenAuth(
  req: IncomingMessage,
  expectedToken: string,
  allowBasic: boolean,
): boolean {
  const rawHeader = req.headers.authorization;
  const header = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const bearer = extractBearerToken(header);
  if (bearer !== null) {
    return constantTimeTokenEquals(bearer, expectedToken);
  }
  if (allowBasic) {
    const basicPassword = extractBasicPassword(header);
    if (basicPassword !== null) {
      return constantTimeTokenEquals(basicPassword, expectedToken);
    }
  }
  return false;
}
