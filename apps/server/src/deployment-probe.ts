import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import type { DeploymentStageKey, DeploymentStatus } from '@pharos/schema';
import { parseBooleanEnv } from './auth.js';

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

export interface ProbeIpPolicyOptions {
  /** When true, rejects private RFC 1918, CGNAT/Tailscale/Mesh (100.64/10), ULA, NAT64, and non-global IPs. */
  publicOnly?: boolean;
}

export interface ProbeDeploymentHealthOptions {
  timeoutMs?: number;
  allowInsecureHttp?: boolean;
  maxBodyBytes?: number;
  /** When true, only globally routable public IPs and public DNS names may be probed. */
  publicOnly?: boolean;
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

const PUBLIC_ONLY_BLOCKED_SUFFIXES = [
  '.internal',
  '.local',
  '.lan',
  '.home.arpa',
  '.ts.net',
  '.intranet',
];

function isBlockedIpv4(ip: string, publicOnly = false): boolean {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b, c, d] = parts as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 100 && b === 100 && c === 100 && d === 200) return true; // Alibaba Cloud metadata
  if (a === 168 && b === 63 && c === 129 && d === 16) return true; // Azure platform WireServer
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved + 255.255.255.255/32
  if (publicOnly) {
    if (a === 10) return true; // 10.0.0.0/8 RFC 1918 private
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC 1918 private
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC 1918 private
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / Tailscale / Cloudflare Mesh (100.96/12)
    if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
    if (a === 192 && b === 31 && c === 196) return true; // 192.31.196.0/24 AS112-v4 (RFC 7535)
    if (a === 192 && b === 52 && c === 193) return true; // 192.52.193.0/24 AMT (RFC 7450)
    if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 6to4 relay anycast (deprecated RFC 7526)
    if (a === 192 && b === 175 && c === 48) return true; // 192.175.48.0/24 Direct Delegation AS112 (RFC 7534)
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
    if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  }
  return false;
}

function parseIpv6Hextets(rawIp: string): number[] | null {
  const ip = rawIp.toLowerCase().split('%')[0]!;
  if (!ip) return null;

  let working = ip;
  const lastColon = working.lastIndexOf(':');
  if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
    const ipv4Tail = working.slice(lastColon + 1);
    if (isIP(ipv4Tail) !== 4) return null;
    const octets = ipv4Tail.split('.').map((p) => Number.parseInt(p, 10));
    if (octets.length !== 4 || octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = working.split('::');
  if (halves.length > 2) return null;

  const parseParts = (part: string): number[] | null => {
    if (!part) return [];
    const segs = part.split(':');
    const out: number[] = [];
    for (const seg of segs) {
      if (!/^[0-9a-f]{1,4}$/.test(seg)) return null;
      out.push(Number.parseInt(seg, 16));
    }
    return out;
  };

  if (halves.length === 1) {
    const full = parseParts(halves[0]!);
    return full && full.length === 8 ? full : null;
  }

  const left = parseParts(halves[0]!);
  const right = parseParts(halves[1]!);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function embeddedIpv4FromHextets(hi: number, lo: number): string {
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
}

function isBlockedIpv6(rawIp: string, publicOnly = false): boolean {
  const hextets = parseIpv6Hextets(rawIp);
  if (!hextets) return true;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  // Unspecified (::) and loopback (::1)
  const prefixZero6 = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0;
  if (prefixZero6 && h6 === 0 && (h7 === 0 || h7 === 1)) return true;

  // IPv4-mapped (::ffff:0:0/96)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    return isBlockedIpv4(embeddedIpv4FromHextets(h6, h7), publicOnly);
  }
  // IPv4-translated (::ffff:0:0:0/96)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) {
    return isBlockedIpv4(embeddedIpv4FromHextets(h6, h7), publicOnly);
  }
  // Deprecated IPv4-compatible (::/96)
  if (prefixZero6) {
    return isBlockedIpv4(embeddedIpv4FromHextets(h6, h7), publicOnly);
  }

  // AWS IPv6 IMDS (fd00:ec2::254/128) — blocked in both default and public-only modes
  if (
    h0 === 0xfd00 &&
    h1 === 0x0ec2 &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0 &&
    h5 === 0 &&
    h6 === 0 &&
    h7 === 0x0254
  ) {
    return true;
  }

  // NAT64 well-known prefix (64:ff9b::/96)
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return publicOnly || isBlockedIpv4(embeddedIpv4FromHextets(h6, h7), false);
  }
  // Local-use NAT64 (64:ff9b:1::/48, RFC 8215) supports multiple network-dependent RFC 6052
  // prefix lengths (/48, /56, /64, /96) whose embedded IPv4 offset cannot be disambiguated safely
  // from the address alone; fail closed unconditionally in both modes (just like Teredo).
  if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0x0001) {
    return true;
  }

  // Teredo (2001::/32) — blocked in both default and public-only modes
  if (h0 === 0x2001 && h1 === 0x0000) return true;

  // 6to4 (2002::/16) embeds IPv4 in h1:h2
  if (h0 === 0x2002) {
    return publicOnly || isBlockedIpv4(embeddedIpv4FromHextets(h1, h2), false);
  }

  // Link-local (fe80::/10) and multicast (ff00::/8)
  if ((h0 & 0xffc0) === 0xfe80) return true;
  if ((h0 & 0xff00) === 0xff00) return true;

  if (publicOnly) {
    // Only IPv6 Global Unicast (2000::/3) is publicly routable (rejects ULA fc00::/7, site-local fec0::/10, discard 100::/64, etc.)
    if ((h0 & 0xe000) !== 0x2000) return true;
    // Block IANA IPv6 Special-Purpose non-global / protocol-assignment / documentation ranges within 2000::/3
    if (h0 === 0x2001 && (h1 & 0xfe00) === 0x0000) return true; // 2001::/23 IETF Protocol Assignments (Teredo, PCP/TURN, Benchmarking, AMT, AS112, ORCHID, Drone RID)
    if (h0 === 0x2001 && h1 === 0x0db8) return true; // 2001:db8::/32 Documentation
    if (h0 === 0x2620 && h1 === 0x004f && h2 === 0x8000) return true; // 2620:4f:8000::/48 Direct Delegation AS112
    if (h0 === 0x3fff && (h1 & 0xf000) === 0x0000) return true; // 3fff::/20 Documentation (RFC 9637)
  }
  return false;
}

export function isBlockedProbeIp(ip: string, options?: ProbeIpPolicyOptions): boolean {
  const publicOnly = Boolean(options?.publicOnly);
  const fam = isIP(ip);
  if (fam === 4) return isBlockedIpv4(ip, publicOnly);
  if (fam === 6) return isBlockedIpv6(ip, publicOnly);
  return true;
}

function isBlockedHostname(hostname: string, publicOnly = false): boolean {
  const h = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!h) return true;
  if (BLOCKED_HOSTNAMES.has(h)) return true;
  if (h.endsWith('.localhost') || h.endsWith('.localdomain')) return true;
  if (publicOnly) {
    if (isIP(h) === 0 && !h.includes('.')) return true; // Single-label internal service names (e.g. Docker DNS)
    if (PUBLIC_ONLY_BLOCKED_SUFFIXES.some((suffix) => h.endsWith(suffix))) return true;
  }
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
  const publicOnly =
    options.publicOnly ??
    (parseBooleanEnv(process.env['PHAROS_PROBE_PUBLIC_ONLY']) ||
      parseBooleanEnv(process.env['PHAROS_CLOUD_MODE']));
  const allowInsecureHttp = publicOnly
    ? false
    : (options.allowInsecureHttp ?? process.env['PHAROS_ALLOW_INSECURE_PROBES'] === '1');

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
  if (isBlockedHostname(host, publicOnly)) {
    return {
      healthUrl,
      ok: false,
      status: 'unknown',
      note: publicOnly
        ? 'Probe blocked for loopback/private/internal host'
        : 'Probe blocked for loopback/metadata host',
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
    if (isBlockedProbeIp(host, { publicOnly })) {
      return {
        healthUrl,
        ok: false,
        status: 'unknown',
        note: publicOnly
          ? 'Probe blocked for non-public IP range'
          : 'Probe blocked for loopback/link-local/metadata IP',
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
      if (isBlockedProbeIp(rec.address, { publicOnly })) {
        return {
          healthUrl,
          ok: false,
          status: 'unknown',
          note: publicOnly
            ? 'Probe blocked: host resolved to non-public IP range'
            : 'Probe blocked: host resolved to restricted IP range',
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
