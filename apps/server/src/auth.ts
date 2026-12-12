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
