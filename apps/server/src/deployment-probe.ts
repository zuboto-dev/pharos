import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import type { DeploymentStageKey, DeploymentStatus } from '@pharos/schema';

export interface DeploymentProbeOutcome {
  key: DeploymentStageKey;
  healthUrl?: string;
  ok: boolean;
  skipped?: boolean;
  status: DeploymentStatus;
  httpStatus?: number;
  version?: string;
  commitSha?: string;
  note?: string;
  checkedAt: string;
}

export interface ProbeDeploymentHealthOptions {
  timeoutMs?: number;
  allowInsecureHttp?: boolean;
  maxBodyBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_BODY_BYTES = 16_384;

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
]);

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

function isBlockedIpv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().split('%')[0]!;
  if (ip === '::' || ip === '::1') return true;
  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:169.254.169.254)
  if (ip.startsWith('::ffff:')) {
    const tail = ip.slice('::ffff:'.length);
    if (isIP(tail) === 4) return isBlockedIpv4(tail);
    // Hex-encoded IPv4-mapped form (e.g. ::ffff:7f00:1)
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1]!, 16);
      const lo = Number.parseInt(hexMatch[2]!, 16);
      return isBlockedIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
    }
    return true;
  }
  const firstHextet = Number.parseInt(ip.split(':')[0] || '0', 16);
  if (Number.isNaN(firstHextet)) return true;
  if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}

export function isBlockedProbeIp(ip: string): boolean {
  const fam = isIP(ip);
  if (fam === 4) return isBlockedIpv4(ip);
  if (fam === 6) return isBlockedIpv6(ip);
  return true;
}

function isBlockedHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!h) return true;
  if (BLOCKED_HOSTNAMES.has(h)) return true;
  if (h.endsWith('.localhost') || h.endsWith('.localdomain')) return true;
  return false;
}

function cleanStringField(val: unknown, maxLen: number): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > maxLen) return undefined;
  if (/[\r\n\t\x00-\x1f]/.test(trimmed)) return undefined;
  return trimmed;
}

const HEALTHY_STATUS_WORDS = new Set(['ok', 'healthy', 'up', 'pass', 'passed', 'live', 'ready']);
const DEPLOYING_STATUS_WORDS = new Set(['deploying', 'starting', 'building', 'updating', 'migrating']);
const DEGRADED_STATUS_WORDS = new Set(['degraded', 'warn', 'warning', 'partial']);
const DOWN_STATUS_WORDS = new Set(['down', 'error', 'fail', 'failed', 'unhealthy', 'critical']);
const STOPPED_STATUS_WORDS = new Set(['stopped', 'paused', 'offline', 'maintenance']);
const UNKNOWN_STATUS_WORDS = new Set(['unknown', 'pending']);
const POSITIVE_TEXT_BODIES = new Set(['ok', 'healthy', 'pong', 'pass', 'passed', 'up', 'alive', 'ready', 'true']);
const FALSEY_OK_STRINGS = new Set(['false', '0', 'no', 'fail', 'failed', 'down', 'error', 'unhealthy']);
const MAX_PROBE_NOTE_LEN = 280;

export function capProbeNote(note: string | undefined): string | undefined {
  if (!note) return undefined;
  const clean = note.replace(/[\r\n\t\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return undefined;
  return clean.length > MAX_PROBE_NOTE_LEN ? `${clean.slice(0, MAX_PROBE_NOTE_LEN - 1)}…` : clean;
}

export function parseHealthBody(
  httpStatus: number,
  bodyText: string,
  opts: { contentType?: string; truncated?: boolean } = {},
): { status: DeploymentStatus; ok: boolean; version?: string; commitSha?: string; note?: string } {
  const trimmed = bodyText.trim();
  const contentType = (opts.contentType ?? '').toLowerCase();
  const expectsJson =
    contentType.includes('json') || trimmed.startsWith('{') || trimmed.startsWith('[');
  let json: Record<string, unknown> | null = null;
  let invalidJson = false;

  if (expectsJson) {
    if (opts.truncated) {
      invalidJson = true;
    } else if (trimmed.length > 0) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          json = parsed as Record<string, unknown>;
        } else {
          invalidJson = true;
        }
      } catch {
        invalidJson = true;
      }
    } else if (contentType.includes('json')) {
      invalidJson = true;
    }
  }

  const version =
    cleanStringField(json?.['version'], 60) ??
    cleanStringField(json?.['appVersion'], 60) ??
    cleanStringField(json?.['release'], 60);
  const commitSha =
    cleanStringField(json?.['commitSha'], 64) ??
    cleanStringField(json?.['commit'], 64) ??
    cleanStringField(json?.['gitSha'], 64) ??
    cleanStringField(json?.['sha'], 64);

  if (httpStatus >= 300 && httpStatus < 400) {
    return { status: 'degraded', ok: false, note: `HTTP ${httpStatus} (redirect not followed)` };
  }
  if (httpStatus >= 500) {
    return {
      status: 'down',
      ok: false,
      ...(version ? { version } : {}),
      ...(commitSha ? { commitSha } : {}),
      note: `HTTP ${httpStatus}`,
    };
  }
  if (httpStatus >= 400) {
    return {
      status: 'degraded',
      ok: false,
      ...(version ? { version } : {}),
      ...(commitSha ? { commitSha } : {}),
      note: `HTTP ${httpStatus}`,
    };
  }

  if (opts.truncated) {
    return {
      status: 'degraded',
      ok: false,
      note: 'Health response exceeded size limit',
    };
  }
  if (invalidJson) {
    return {
      status: 'degraded',
      ok: false,
      note: 'Health endpoint returned malformed JSON',
    };
  }

  // 2xx response — require an explicit positive health signal (never treat arbitrary HTML or {"ok":"false"} as healthy)
  if (json) {
    const rawOk = json['ok'];
    const rawOkStr = typeof rawOk === 'string' ? rawOk.trim().toLowerCase() : '';
    const okIsFalse = rawOk === false || rawOk === 0 || FALSEY_OK_STRINGS.has(rawOkStr);
    const okIsTrue = rawOk === true || rawOk === 1 || rawOkStr === 'true';
    const rawStatus =
      typeof json['status'] === 'string' ? json['status'].trim().toLowerCase() : '';
    if (okIsFalse) {
      if (DEGRADED_STATUS_WORDS.has(rawStatus)) {
        return {
          status: 'degraded',
          ok: false,
          ...(version ? { version } : {}),
          ...(commitSha ? { commitSha } : {}),
          note: capProbeNote(`Health reported ${rawStatus}`),
        };
      }
      if (STOPPED_STATUS_WORDS.has(rawStatus)) {
        return {
          status: 'stopped',
          ok: false,
          ...(version ? { version } : {}),
          ...(commitSha ? { commitSha } : {}),
          note: capProbeNote(`Health reported ${rawStatus}`),
        };
      }
      return {
        status: 'down',
        ok: false,
        ...(version ? { version } : {}),
        ...(commitSha ? { commitSha } : {}),
        note: capProbeNote(rawStatus ? `Health reported ${rawStatus}` : 'Health check returned ok=false'),
      };
    }
    if (DOWN_STATUS_WORDS.has(rawStatus)) {
      return {
        status: 'down',
        ok: false,
        ...(version ? { version } : {}),
        ...(commitSha ? { commitSha } : {}),
        note: capProbeNote(`Health reported ${rawStatus}`),
      };
    }
    if (DEGRADED_STATUS_WORDS.has(rawStatus)) {
      return {
        status: 'degraded',
        ok: false,
        ...(version ? { version } : {}),
        ...(commitSha ? { commitSha } : {}),
        note: capProbeNote(`Health reported ${rawStatus}`),
      };
    }
    if (STOPPED_STATUS_WORDS.has(rawStatus)) {
      return {
        status: 'stopped',
        ok: false,
        ...(version ? { version } : {}),
        ...(commitSha ? { commitSha } : {}),
        note: capProbeNote(`Health reported ${rawStatus}`),
      };
    }
    if (UNKNOWN_STATUS_WORDS.has(rawStatus)) {
      return {
        status: 'unknown',
        ok: false,
        ...(version ? { version } : {}),
        ...(commitSha ? { commitSha } : {}),
        note: capProbeNote(`Health reported ${rawStatus}`),
      };
    }
    if (DEPLOYING_STATUS_WORDS.has(rawStatus)) {
      return {
        status: 'deploying',
        ok: true,
        ...(version ? { version } : {}),
        ...(commitSha ? { commitSha } : {}),
        note: capProbeNote(`Health reported ${rawStatus}`),
      };
    }
    if (HEALTHY_STATUS_WORDS.has(rawStatus) || (okIsTrue && !rawStatus)) {
      return {
        status: 'healthy',
        ok: true,
        ...(version ? { version } : {}),
        ...(commitSha ? { commitSha } : {}),
      };
    }
    return {
      status: 'unknown',
      ok: false,
      ...(version ? { version } : {}),
      ...(commitSha ? { commitSha } : {}),
      note: capProbeNote(
        rawStatus
          ? `Unrecognized health status: ${rawStatus.slice(0, 48)}`
          : 'Health JSON missing ok/status signal',
      ),
    };
  }

  // Non-JSON 2xx response: accept empty 204/200 or explicit plain-text positive tokens, reject HTML / unknown pages
  const lowerBody = trimmed.toLowerCase();
  const looksLikeHtml =
    contentType.includes('text/html') ||
    lowerBody.startsWith('<!doctype') ||
    lowerBody.startsWith('<html') ||
    lowerBody.startsWith('<head') ||
    lowerBody.startsWith('<body');
  if (looksLikeHtml) {
    return {
      status: 'unknown',
      ok: false,
      note: 'Health endpoint returned HTML instead of a health status',
    };
  }
  if (trimmed.length === 0 || POSITIVE_TEXT_BODIES.has(lowerBody)) {
    return {
      status: 'healthy',
      ok: true,
    };
  }
  return {
    status: 'unknown',
    ok: false,
    note: 'Unrecognized non-JSON health response',
  };
}

/**
 * SSRF-hardened live health-URL probe for remote deployment stages:
 * - Enforces HTTPS by default (no credentials, no redirects, 5s timeout, 16 KB cap)
 * - Pre-resolves DNS and blocks loopback, unspecified, link-local/cloud-metadata, and multicast IPs
 * - Pins the validated IP into the socket lookup to prevent DNS-rebinding TOCTOU
 */
export async function probeDeploymentHealthUrl(
  healthUrl: string,
  options: ProbeDeploymentHealthOptions = {},
): Promise<Omit<DeploymentProbeOutcome, 'key'>> {
  const checkedAt = new Date().toISOString();
  const timeoutMs = Math.max(500, Math.min(15_000, options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const maxBodyBytes = Math.max(1024, Math.min(65_536, options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES));
  const allowInsecureHttp =
    options.allowInsecureHttp ?? process.env['PHAROS_ALLOW_INSECURE_PROBES'] === '1';

  let parsed: URL;
  try {
    parsed = new URL(healthUrl.trim());
  } catch {
    return { healthUrl, ok: false, status: 'unknown', note: 'Invalid health URL', checkedAt };
  }

  if (parsed.username || parsed.password) {
    return {
      healthUrl,
      ok: false,
      status: 'unknown',
      note: 'Health URL must not contain credentials',
      checkedAt,
    };
  }
  if (parsed.protocol !== 'https:' && !(allowInsecureHttp && parsed.protocol === 'http:')) {
    return {
      healthUrl,
      ok: false,
      status: 'unknown',
      note: 'Remote health URL must use https://',
      checkedAt,
    };
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (isBlockedHostname(host)) {
    return {
      healthUrl,
      ok: false,
      status: 'unknown',
      note: 'Probe blocked for loopback/metadata host',
      checkedAt,
    };
  }

  // Absolute wall-clock deadline covering DNS resolution, TLS/socket connect, and full body read
  const deadlineMs = Date.now() + timeoutMs;

  // Validate literal IP or resolve DNS and verify EVERY returned IP before connecting
  let pinnedIp: string;
  let pinnedFamily: 4 | 6;
  const literalFam = isIP(host);
  if (literalFam === 4 || literalFam === 6) {
    if (isBlockedProbeIp(host)) {
      return {
        healthUrl,
        ok: false,
        status: 'unknown',
        note: 'Probe blocked for loopback/link-local/metadata IP',
        checkedAt,
      };
    }
    pinnedIp = host;
    pinnedFamily = literalFam;
  } else {
    let records: Array<{ address: string; family: number }>;
    let dnsTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const dnsRemaining = Math.max(100, deadlineMs - Date.now());
      records = await Promise.race([
        dnsLookup(host, { all: true, verbatim: true }),
        new Promise<never>((_resolve, reject) => {
          dnsTimer = setTimeout(() => reject(new Error('DNS_TIMEOUT')), dnsRemaining);
        }),
      ]);
    } catch (err) {
      const isTimeout = err instanceof Error && err.message === 'DNS_TIMEOUT';
      return {
        healthUrl,
        ok: false,
        status: 'down',
        note: isTimeout ? `Timed out (${timeoutMs}ms)` : 'DNS resolution failed',
        checkedAt,
      };
    } finally {
      if (dnsTimer) clearTimeout(dnsTimer);
    }
    if (records.length === 0) {
      return { healthUrl, ok: false, status: 'down', note: 'Host did not resolve', checkedAt };
    }
    for (const rec of records) {
      if (isBlockedProbeIp(rec.address)) {
        return {
          healthUrl,
          ok: false,
          status: 'unknown',
          note: 'Probe blocked: host resolved to restricted IP range',
          checkedAt,
        };
      }
    }
    pinnedIp = records[0]!.address;
    pinnedFamily = records[0]!.family === 6 ? 6 : 4;
  }

  const remainingMs = deadlineMs - Date.now();
  if (remainingMs <= 0) {
    return {
      healthUrl,
      ok: false,
      status: 'down',
      note: `Timed out (${timeoutMs}ms)`,
      checkedAt,
    };
  }

  const transport = parsed.protocol === 'https:' ? https : http;
  return new Promise<Omit<DeploymentProbeOutcome, 'key'>>((resolvePromise) => {
    let settled = false;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (outcome: Omit<DeploymentProbeOutcome, 'key'>) => {
      if (settled) return;
      settled = true;
      if (deadlineTimer) clearTimeout(deadlineTimer);
      resolvePromise({
        ...outcome,
        ...(outcome.note ? { note: capProbeNote(outcome.note) } : {}),
      });
    };

    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: host,
        port: parsed.port ? Number.parseInt(parsed.port, 10) : undefined,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers: {
          Accept: 'application/json, text/plain;q=0.5',
          'User-Agent': 'Pharos-Health-Probe/1.0',
          Host: parsed.host,
        },
        timeout: remainingMs,
        ...(parsed.protocol === 'https:' ? { servername: literalFam === 0 ? host : undefined } : {}),
        // Pin DNS resolution strictly to the validated IP (eliminates DNS-rebinding TOCTOU)
        lookup: ((_hostname: string, opts: unknown, cb: unknown) => {
          const callback = (typeof opts === 'function' ? opts : cb) as (
            err: Error | null,
            addr: string | Array<{ address: string; family: number }>,
            family?: number,
          ) => void;
          const wantsAll =
            typeof opts === 'object' && opts !== null && Boolean((opts as { all?: boolean }).all);
          if (wantsAll) {
            callback(null, [{ address: pinnedIp, family: pinnedFamily }]);
          } else {
            callback(null, pinnedIp, pinnedFamily);
          }
        }) as typeof http.request extends (opts: infer O, ...rest: never[]) => unknown
          ? O extends { lookup?: infer L }
            ? L
            : never
          : never,
      },
      (res) => {
        const httpStatus = res.statusCode ?? 0;
        const contentType = Array.isArray(res.headers['content-type'])
          ? res.headers['content-type'].join('; ')
          : String(res.headers['content-type'] ?? '');
        const chunks: Buffer[] = [];
        let total = 0;
        let truncated = false;
        let completed = false;
        res.on('data', (chunk: Buffer) => {
          const remaining = maxBodyBytes - total;
          if (remaining > 0) {
            if (chunk.byteLength > remaining) {
              chunks.push(chunk.subarray(0, remaining));
              total += remaining;
              truncated = true;
              res.destroy();
              return;
            }
            chunks.push(chunk);
            total += chunk.byteLength;
          } else {
            truncated = true;
            res.destroy();
          }
        });
        res.on('end', () => {
          completed = true;
          const body = Buffer.concat(chunks).toString('utf8');
          const parsedBody = parseHealthBody(httpStatus, body, { contentType, truncated });
          finish({
            healthUrl,
            httpStatus,
            checkedAt,
            ...parsedBody,
          });
        });
        res.on('close', () => {
          if (!settled) {
            if (truncated) {
              const body = Buffer.concat(chunks).toString('utf8');
              const parsedBody = parseHealthBody(httpStatus, body, {
                contentType,
                truncated: true,
              });
              finish({
                healthUrl,
                httpStatus,
                checkedAt,
                ...parsedBody,
              });
              return;
            }
            if (!completed) {
              finish({
                healthUrl,
                httpStatus,
                ok: false,
                status: 'degraded',
                note: 'Health response interrupted before completion',
                checkedAt,
              });
            }
          }
        });
        res.on('error', () => {
          finish({ healthUrl, ok: false, status: 'down', note: 'Response stream error', checkedAt });
        });
      },
    );

    deadlineTimer = setTimeout(() => {
      req.destroy();
      finish({ healthUrl, ok: false, status: 'down', note: `Timed out (${timeoutMs}ms)`, checkedAt });
    }, remainingMs);

    req.on('timeout', () => {
      req.destroy();
      finish({ healthUrl, ok: false, status: 'down', note: `Timed out (${timeoutMs}ms)`, checkedAt });
    });
    req.on('error', (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      finish({
        healthUrl,
        ok: false,
        status: 'down',
        note: code ? `Connection failed (${code})` : 'Connection failed',
        checkedAt,
      });
    });
    req.end();
  });
}
