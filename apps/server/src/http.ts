import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  buildCalendarIcs,
  buildReportCspHeader,
  collectCalendarEvents,
  extractBoardBlockFromHtml,
  extractReportSectionTitles,
  DEFAULT_UI_PREFERENCES,
  DEFAULT_WORKSPACE_REVIEW_MODE,
  FrictionEventInputSchema,
  getDeploymentStageDef,
  isProbeableDeploymentScope,
  hashReportHtml,
  isValidIanaTimeZone,
  ListInboxInputSchema,
  MCP_TOOL_NAMES,
  areCommitShasEquivalent,
  PatchProjectDeploymentsInputSchema,
  prepareReportForDisplay,
  ProbeProjectDeploymentsInputSchema,
  ReviewItemInputSchema,
  UpdateDocumentMetadataInputSchema,
  UpdateMentionGroupsInputSchema,
  UpdateUiPreferencesInputSchema,
  ResolveTidySuggestionsInputSchema,
  UpdateWorkspaceReviewModeInputSchema,
  type CalendarEventKind,
  type DeploymentStageKey,
  type PharosDocument,
  type UpsertDeploymentEnvironmentInput,
  type WorkspaceData,
} from '@pharos/schema';
import { ZodError } from 'zod';
import {
  assertSafeNetworkBindConfig,
  constantTimeTokenEquals,
  isAllowedHostHeader,
  isLoopbackHost,
  normalizeAllowedOrigin,
  normalizeCommitSha,
  normalizeEnvLabel,
  parseAllowedHosts,
  parseAllowedOrigins,
  parseBooleanEnv,
  parseHostHeader,
  parseMaxUploadBytes,
  validateAuthTokenConfig,
  verifyTokenAuth,
  type PharosActorRole,
  type PharosAuthContext,
  type PharosAuthHook,
  type PharosAuthScope,
} from './auth.js';
import {
  acceptsHtmlNavigation,
  AuthRateLimiter,
  clearOwnerSessionCookies,
  extractClientRateLimitKey,
  isBrowserApiRequest,
  isIframeRequest,
  mintOwnerSessionCookie,
  renderLoginPageHtml,
  RevokedSessionStore,
  sanitizeNextPath,
  verifyOwnerSessionCookie,
} from './session-auth.js';
import {
  PharosStoreError,
  type PasskeyRecord,
  type PasskeySummary,
  type PharosStorePort,
  type StorageHealthSummary,
} from './store-interface.js';
import {
  COSE_ALG_EDDSA,
  COSE_ALG_ES256,
  COSE_ALG_RS256,
  MAX_REGISTERED_PASSKEYS,
  WebAuthnChallengeStore,
  WebAuthnError,
  deriveOwnerPasskeyBindingTag,
  deriveOwnerWebAuthnUserHandle,
  normalizePasskeyLabel,
  resolveWebAuthnContext,
  verifyPasskeyAuthentication,
  verifyPasskeyRegistration,
} from './webauthn.js';
import {
  LocalReportUploadStore,
  MAX_REPORT_UPLOAD_BYTES,
  readReportUploadStream,
  type ReportUploadStore,
} from './report-uploads.js';
import { SseHub } from './events.js';
import {
  initializeClientName,
  readAgentConnection,
  recordAgentConnection,
  type AgentConnection,
} from './agent-connection.js';
import { createPharosMcpServer } from './mcp.js';
import {
  MAX_PROVENANCE_MCP_BODY_BYTES,
  PROVENANCE_NONCE_TTL_SEC,
  checkProvenanceHeaders,
  checkProvenanceTimestampWindow,
  parseProvenanceConfig,
  provenanceBodyTooLargeFailure,
  provenanceErrorBody,
  provenanceReplayFailure,
  readProvenanceConfigFromEnv,
  verifyProvenanceBody,
  type ProvenanceConfig,
  type ProvenanceEnvInput,
  type ProvenanceFailure,
  type VerifiedProvenance,
} from './provenance.js';
import {
  capProbeNote,
  probeDeploymentHealthUrl,
  type DeploymentProbeOutcome,
  type ProbeDeploymentHealthOptions,
} from './deployment-probe.js';
import {
  classifyFileDeliveryPolicy,
  isSafeReportMediaMime,
  openRegularFileReadOnlyNoFollow,
  parseImportRoots,
} from './paths.js';
import { parseSearchQueryParams } from './search.js';
import {
  inspectLocalAgentSetup,
  runSetupCommand,
  SUPPORTED_AGENT_CLIENTS,
  type SupportedAgentClient,
} from './setup.js';

const MAX_JSON_BODY_BYTES = 35 * 1024 * 1024; // Supports 25 MB base64 file uploads
const MAX_BINARY_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB raw binary stream uploads (e.g. MP4/WebM)

type ParsedByteRange =
  | { kind: 'range'; start: number; end: number }
  | { kind: 'unsatisfiable' }
  | null;

/**
 * Parses a single RFC 9110 HTTP byte range header (e.g. "bytes=0-1023", "bytes=512-", "bytes=-500").
 * Multi-range headers fall back to null (full 200 response per RFC 9110 §14.1.2).
 */
function parseSingleByteRange(header: string | undefined, size: number): ParsedByteRange {
  if (!header) return null;
  const trimmed = header.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) return null;
  const spec = trimmed.slice(6).trim();
  if (!spec || spec.includes(',')) return null;
  const dash = spec.indexOf('-');
  if (dash < 0) return null;
  if (size <= 0) return { kind: 'unsatisfiable' };

  const startStr = spec.slice(0, dash).trim();
  const endStr = spec.slice(dash + 1).trim();

  if (startStr === '') {
    if (!/^\d+$/.test(endStr)) return { kind: 'unsatisfiable' };
    const suffix = Number(endStr);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: 'unsatisfiable' };
    const start = Math.max(0, size - suffix);
    return { kind: 'range', start, end: size - 1 };
  }

  if (!/^\d+$/.test(startStr)) return { kind: 'unsatisfiable' };
  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start >= size) return { kind: 'unsatisfiable' };

  if (endStr === '') {
    return { kind: 'range', start, end: size - 1 };
  }
  if (!/^\d+$/.test(endStr)) return { kind: 'unsatisfiable' };
  const rawEnd = Number(endStr);
  if (!Number.isSafeInteger(rawEnd) || rawEnd < start) return { kind: 'unsatisfiable' };
  return { kind: 'range', start, end: Math.min(rawEnd, size - 1) };
}
const __serverDir = dirname(fileURLToPath(import.meta.url));

export function readServerPackageVersion(): string {
  try {
    const pkgPath = resolve(__serverDir, '../package.json');
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.trim()) {
      return parsed.version.trim();
    }
  } catch {
    // Fall back when bundled without adjacent package.json
  }
  return '0.4.0';
}

export interface PharosServerOptions {
  store: PharosStorePort;
  staticDir?: string;
  /** Optional shared secret protecting /mcp (Bearer) and, when authScope is "all", UI/API routes (Bearer or Basic). */
  authToken?: string;
  /** Optional separate Bearer secret exclusively for /mcp (rejected with 403 on owner UI/REST routes). */
  mcpAuthToken?: string;
  /** Which routes built-in authToken guards: "all" (default) or "mcp" (for deployments behind SSO reverse proxies). */
  authScope?: PharosAuthScope;
  /** Optional custom authentication hook; when provided, overrides built-in authToken checks. */
  authenticate?: PharosAuthHook;
  /** Cloud deployment mode: disables host-local setup, probes, DB snapshots, sourcePath imports, and host-path health output; restricts MCP ask_decision to open cards only. */
  cloudMode?: boolean;
  /** When true, deployment health probes reject RFC 1918, CGNAT/Tailscale/Mesh, ULA, NAT64, and non-public hosts. */
  probePublicOnly?: boolean;
  /** Maximum binary upload size in bytes for PUT /api/files/:id/content (default 100 MiB, bounded 1 KiB..100 MiB). */
  maxUploadBytes?: number;
  /** When true, disables PUT /api/documents/:id/fields writes (403). */
  disableReportFields?: boolean;
  /** Optional environment label (e.g. "staging", "dev") surfaced on /api/health and prefixed onto served HTML <title>. */
  envLabel?: string;
  /** Optional version override surfaced on /api/health (defaults to @pharos/server package.json version). */
  version?: string;
  /** Optional build commit SHA surfaced on /api/health. */
  commitSha?: string;
  /** Optional extra http(s)://host[:port] origins allowed in `/reports/:docId` CSP frame-ancestors. */
  reportFrameAncestors?: readonly string[];
  /** Optional explicit allowlist of HTTP Host values (hostname[:port]) beyond loopback. */
  allowedHosts?: readonly string[];
  /** Optional explicit allowlist of cross-origin http(s)://host[:port] Origins allowed for mutations. */
  allowedOrigins?: readonly string[];
  /** Optional allowlist of server-local directories from which network `sourcePath` imports are allowed. */
  importRoots?: readonly string[];
  /** Explicit opt-in allowing non-loopback binds without full built-in auth (`PHAROS_ALLOW_UNAUTHENTICATED_LAN=1`). */
  allowUnauthenticatedLan?: boolean;
  /** Explicit opt-in to read client IPs from X-Forwarded-For for auth rate limiting behind a trusted reverse proxy (`PHAROS_TRUST_PROXY=1`). */
  trustProxy?: boolean;
  /** Optional explicit WebAuthn Relying Party ID override (`PHAROS_WEBAUTHN_RP_ID`). */
  webauthnRpId?: string;
  /** Optional explicit WebAuthn Origin override (`PHAROS_WEBAUTHN_ORIGIN`). */
  webauthnOrigin?: string;
  /** Optional custom deployment health probe implementation (defaults to SSRF-hardened HTTPS probe). */
  probeDeploymentHealth?: (
    healthUrl: string,
    opts?: ProbeDeploymentHealthOptions,
  ) => Promise<Omit<DeploymentProbeOutcome, 'key'>>;
  /** Optional custom ephemeral staging store for large report HTML uploads (defaults to LocalReportUploadStore). */
  reportUploadStore?: ReportUploadStore;
  /**
   * Edge provenance key (`PHAROS_PROVENANCE_KEY_ID` + base64 `PHAROS_PROVENANCE_SECRET`). When
   * omitted, read from the environment; `null` disables it explicitly. Both unset = inactive
   * (local mode); one set or malformed = server creation throws.
   */
  provenance?: ProvenanceEnvInput | null;
  /** Clock override (Unix seconds) for provenance timestamp checks; tests only. */
  provenanceNowSec?: () => number;
}

export interface PharosHttpServerHandle {
  server: Server;
  sseHub: SseHub;
  listen: (port?: number, host?: string) => Promise<{ port: number; host: string; url: string }>;
  close: () => Promise<void>;
}

const STATIC_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

const COMPRESSIBLE_STATIC_EXTS = new Set(['.html', '.js', '.css', '.svg', '.json']);
const MIN_GZIP_BYTES = 1024;
const gzipAsync = promisify(gzip);

/** Vite-hashed immutable assets under `/assets/<name>-<hash>.<ext>`. */
const HASHED_STATIC_ASSET_RE = /^assets\/.+-[A-Za-z0-9_-]{6,}\.[a-z0-9]+$/i;
const MAX_STATIC_CACHE_ENTRIES = 32;
const MAX_STATIC_CACHE_BYTES = 24 * 1024 * 1024;
const MAX_SINGLE_CACHED_ASSET_BYTES = 8 * 1024 * 1024;

interface StaticAssetCacheEntry {
  mtimeMs: number;
  size: number;
  etag: string;
  raw: Buffer;
  gzip?: Buffer;
}

const staticAssetCache = new Map<string, StaticAssetCacheEntry>();
let staticAssetCacheBytes = 0;

function entryByteSize(entry: StaticAssetCacheEntry): number {
  return entry.raw.byteLength + (entry.gzip?.byteLength ?? 0);
}

function evictStaticCacheEntry(key: string): void {
  const existing = staticAssetCache.get(key);
  if (!existing) return;
  staticAssetCache.delete(key);
  staticAssetCacheBytes = Math.max(0, staticAssetCacheBytes - entryByteSize(existing));
}

function setStaticCacheEntry(key: string, entry: StaticAssetCacheEntry): void {
  evictStaticCacheEntry(key);
  const incomingBytes = entryByteSize(entry);
  if (incomingBytes > MAX_STATIC_CACHE_BYTES) return;
  while (
    staticAssetCache.size >= MAX_STATIC_CACHE_ENTRIES ||
    staticAssetCacheBytes + incomingBytes > MAX_STATIC_CACHE_BYTES
  ) {
    const oldestKey = staticAssetCache.keys().next().value;
    if (oldestKey === undefined) break;
    evictStaticCacheEntry(oldestKey);
  }
  staticAssetCache.set(key, entry);
  staticAssetCacheBytes += incomingBytes;
}

function getOrLoadCachedStaticAsset(
  candidate: string,
  stat: { mtimeMs: number; size: number },
): StaticAssetCacheEntry | null {
  if (stat.size > MAX_SINGLE_CACHED_ASSET_BYTES) return null;
  const hit = staticAssetCache.get(candidate);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
    // Refresh LRU order
    staticAssetCache.delete(candidate);
    staticAssetCache.set(candidate, hit);
    return hit;
  }
  const raw = readFileSync(candidate);
  const etag = `"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
  const entry: StaticAssetCacheEntry = { mtimeMs: stat.mtimeMs, size: stat.size, etag, raw };
  setStaticCacheEntry(candidate, entry);
  return entry;
}

function ifNoneMatchSatisfied(req: IncomingMessage, etag: string): boolean {
  const raw = req.headers['if-none-match'];
  const header = Array.isArray(raw) ? raw.join(',') : raw;
  if (!header) return false;
  return header
    .split(',')
    .map((part) => part.trim())
    .some((token) => token === '*' || token === etag || token === `W/${etag}`);
}

/** RFC 9110 §12.5.3 negotiation for gzip (explicit gzip/x-gzip takes precedence over `*`). */
function acceptsGzip(req: IncomingMessage | undefined): boolean {
  const raw = req?.headers['accept-encoding'];
  const value = Array.isArray(raw) ? raw.join(',') : raw;
  if (!value) return false;
  let explicitGzipQ: number | null = null;
  let wildcardQ: number | null = null;
  for (const part of value.split(',')) {
    const [codingRaw, ...params] = part.split(';');
    const coding = codingRaw?.trim().toLowerCase();
    if (!coding) continue;
    let q = 1;
    for (const p of params) {
      const m = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(p);
      if (m) {
        q = Number(m[1]);
        break;
      }
    }
    if (!Number.isFinite(q) || q < 0) continue;
    if (coding === 'gzip' || coding === 'x-gzip') {
      explicitGzipQ = explicitGzipQ === null ? q : Math.max(explicitGzipQ, q);
    } else if (coding === '*') {
      wildcardQ = wildcardQ === null ? q : Math.max(wildcardQ, q);
    }
  }
  if (explicitGzipQ !== null) return explicitGzipQ > 0;
  return wildcardQ !== null && wildcardQ > 0;
}

async function sendBodyMaybeGzip(
  req: IncomingMessage | undefined,
  res: ServerResponse,
  status: number,
  headers: Record<string, string>,
  payload: string | Buffer,
): Promise<void> {
  const isHead = req?.method === 'HEAD';
  const rawBuf = typeof payload === 'string' ? Buffer.from(payload, 'utf-8') : payload;
  if (rawBuf.byteLength >= MIN_GZIP_BYTES) {
    const nextHeaders: Record<string, string> = { ...headers, Vary: 'Accept-Encoding' };
    if (acceptsGzip(req)) {
      const gz = await gzipAsync(rawBuf, { level: 6 });
      if (res.writableEnded || res.destroyed) return;
      nextHeaders['Content-Encoding'] = 'gzip';
      nextHeaders['Content-Length'] = String(gz.byteLength);
      res.writeHead(status, nextHeaders);
      res.end(isHead ? undefined : gz);
      return;
    }
    nextHeaders['Content-Length'] = String(rawBuf.byteLength);
    res.writeHead(status, nextHeaders);
    res.end(isHead ? undefined : rawBuf);
    return;
  }
  res.writeHead(status, { ...headers, 'Content-Length': String(rawBuf.byteLength) });
  res.end(isHead ? undefined : rawBuf);
}

function slimWorkspaceFallback(ws: WorkspaceData): WorkspaceData {
  let changed = false;
  const documents: PharosDocument[] = ws.documents.map((doc) => {
    if (doc.htmlOmitted) return doc;
    if (!doc.html) return doc;
    const boardBlock = extractBoardBlockFromHtml(doc.html);
    const hasBoard = doc.kind === 'board' || boardBlock !== null;
    changed = true;
    return {
      ...doc,
      html: '',
      htmlOmitted: true,
      htmlHash: doc.htmlHash ?? hashReportHtml(doc.html),
      sectionTitles: doc.sectionTitles ?? extractReportSectionTitles(doc.html),
      ...(hasBoard ? { hasBoard: true } : {}),
      ...(boardBlock ? { boardJson: boardBlock } : {}),
    };
  });
  return changed ? { ...ws, documents } : ws;
}

function sendJson(res: ServerResponse, status: number, body: unknown, req?: IncomingMessage): Promise<void> {
  const payload = JSON.stringify(body);
  return sendBodyMaybeGzip(
    req,
    res,
    status,
    {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
    payload,
  );
}

function sendError(res: ServerResponse, err: unknown, redactUnexpected = false): void {
  if (err instanceof PharosStoreError) {
    const msg = redactUnexpected && err.statusCode >= 500 ? 'Internal server error' : err.message;
    sendJson(res, err.statusCode, { error: msg, ...(err.code ? { code: err.code } : {}) });
    return;
  }
  if (err instanceof WebAuthnError) {
    sendJson(res, err.statusCode, { error: err.message });
    return;
  }
  if (err instanceof ZodError) {
    sendJson(res, 400, {
      error: 'Validation failed',
      issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
    return;
  }
  if (err instanceof URIError) {
    sendJson(res, 400, { error: 'Invalid percent-encoding in URL path' });
    return;
  }
  const msg = redactUnexpected
    ? 'Internal server error'
    : err instanceof Error
      ? err.message
      : 'Internal server error';
  sendJson(res, 500, { error: msg });
}

function isJsonMediaType(header: string | string[] | undefined): boolean {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return false;
  const mediaType = (raw.split(';')[0] ?? '').trim().toLowerCase();
  return mediaType === 'application/json';
}

function assertJsonContentType(req: IncomingMessage): void {
  if (!isJsonMediaType(req.headers['content-type'])) {
    throw new PharosStoreError(
      'Unsupported Media Type: expected Content-Type: application/json',
      415,
    );
  }
}

function assertEmptyOrJsonContentType(req: IncomingMessage): void {
  if (req.headers['content-type'] !== undefined) {
    assertJsonContentType(req);
    return;
  }
  const transferEncoding = req.headers['transfer-encoding'];
  const contentLength = Array.isArray(req.headers['content-length'])
    ? req.headers['content-length'][0]
    : req.headers['content-length'];
  if (transferEncoding !== undefined || (contentLength !== undefined && contentLength.trim() !== '0')) {
    throw new PharosStoreError(
      'Unsupported Media Type: expected Content-Type: application/json',
      415,
    );
  }
}

function isStateChangingMethod(method: string): boolean {
  return method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
}

function parseStrictOrigin(rawOrigin: string): string | null {
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username !== '' || parsed.password !== '') return null;
    if (parsed.origin !== trimmed) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function isOriginMatchingRequestHost(req: IncomingMessage, origin: string): boolean {
  const rawHost = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
  const parsedHost = parseHostHeader(rawHost);
  if (!parsedHost) return false;
  const hostAuthority = parsedHost.port
    ? `${parsedHost.hostname}:${parsedHost.port}`
    : parsedHost.hostname;

  try {
    if (new URL(`http://${hostAuthority}`).origin === origin) {
      return true;
    }
    const isTls = Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
    const rawProto = Array.isArray(req.headers['x-forwarded-proto'])
      ? req.headers['x-forwarded-proto'][0]
      : req.headers['x-forwarded-proto'];
    const forwardedProto = rawProto?.split(',')[0]?.trim().toLowerCase();
    if ((isTls || forwardedProto === 'https') && new URL(`https://${hostAuthority}`).origin === origin) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

const MAX_LOGIN_BODY_BYTES = 16 * 1024;

function isFormUrlEncodedMediaType(header: string | string[] | undefined): boolean {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return false;
  const mediaType = (raw.split(';')[0] ?? '').trim().toLowerCase();
  return mediaType === 'application/x-www-form-urlencoded';
}

function wantsJsonResponse(req: IncomingMessage): boolean {
  if (isJsonMediaType(req.headers['content-type'])) return true;
  const rawAccept = Array.isArray(req.headers.accept) ? req.headers.accept[0] : req.headers.accept;
  if (!rawAccept) return false;
  const lower = rawAccept.toLowerCase();
  return lower.includes('application/json') && !lower.includes('text/html');
}

async function readLoginBody(
  req: IncomingMessage,
): Promise<{ accessKey: string; remember: boolean; next: string }> {
  const isJson = isJsonMediaType(req.headers['content-type']);
  const isForm = isFormUrlEncodedMediaType(req.headers['content-type']);
  if (!isJson && !isForm) {
    throw new PharosStoreError(
      'Unsupported Media Type: expected application/x-www-form-urlencoded or application/json',
      415,
    );
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    total += buf.byteLength;
    if (total > MAX_LOGIN_BODY_BYTES) {
      throw new PharosStoreError('Request payload too large', 413);
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf-8');
  if (isJson) {
    let parsed: unknown;
    try {
      parsed = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      throw new PharosStoreError('Malformed JSON body', 400);
    }
    const obj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    return {
      accessKey: typeof obj['accessKey'] === 'string' ? obj['accessKey'] : '',
      remember: obj['remember'] === undefined ? true : Boolean(obj['remember']),
      next: typeof obj['next'] === 'string' ? obj['next'] : '/',
    };
  }
  const params = new URLSearchParams(raw);
  const rawRemember = params.get('remember');
  return {
    accessKey: params.get('accessKey') ?? '',
    remember: rawRemember === '1' || rawRemember === 'true' || rawRemember === 'on',
    next: params.get('next') ?? '/',
  };
}

const MAX_PASSKEY_JSON_BODY_BYTES = 64 * 1024;

async function readJsonBody(
  req: IncomingMessage,
  opts?: { requireJsonContentType?: boolean; maxBytes?: number },
): Promise<unknown> {
  if (opts?.requireJsonContentType !== false) {
    assertJsonContentType(req);
  }
  const limit = opts?.maxBytes ?? MAX_JSON_BODY_BYTES;
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    total += buf.byteLength;
    if (total > limit) {
      throw new PharosStoreError('Request payload too large', 413);
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf-8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new PharosStoreError('Malformed JSON body', 400);
  }
}

async function readJsonObjectBody(
  req: IncomingMessage,
  opts?: { requireJsonContentType?: boolean; maxBytes?: number },
): Promise<Record<string, unknown>> {
  const parsed = await readJsonBody(req, opts);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new PharosStoreError('Expected JSON object body', 400);
  }
  return parsed as Record<string, unknown>;
}

/** pharos-backup-YYYY-MM-DD-HHMM.db, in the server's local time. */
export function backupFileName(at: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `pharos-backup-${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}.db`;
}

function formatContentDisposition(name: string, disposition: 'inline' | 'attachment'): string {
  const asciiFallback =
    name
      .replace(/["\\\r\n]/g, '_')
      .replace(/[^\x20-\x7e]/g, '_')
      .replace(/_+/g, '_')
      .trim() || 'file';
  if (asciiFallback === name) {
    return `${disposition}; filename="${asciiFallback}"`;
  }
  const utf8Encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${utf8Encoded}`;
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function serveHtmlIndex(
  indexHtmlPath: string,
  meta: {
    envLabel?: string;
    version?: string;
    commitSha?: string;
    browserSignIn?: boolean;
    sessionCookie?: boolean;
  },
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const { envLabel, version, commitSha, browserSignIn, sessionCookie } = meta;
  const headers = {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "frame-src 'self'",
    'X-Frame-Options': 'SAMEORIGIN',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-cache',
  };
  let html = readFileSync(indexHtmlPath, 'utf-8');
  if (envLabel) {
    const safePrefix = `[${escapeHtmlText(envLabel)}] `;
    html = html.replace(
      /<title>([^<]*)<\/title>/i,
      (_match, inner: string) =>
        inner.startsWith(safePrefix)
          ? `<title>${inner}</title>`
          : `<title>${safePrefix}${inner}</title>`,
    );
  }
  const attrs: string[] = [];
  if (version) attrs.push(`data-version="${escapeHtmlText(version)}"`);
  if (commitSha) attrs.push(`data-commit="${escapeHtmlText(commitSha)}"`);
  if (envLabel) attrs.push(`data-env="${escapeHtmlText(envLabel)}"`);
  if (browserSignIn) attrs.push('data-browser-signin="1"');
  if (sessionCookie) attrs.push('data-session-cookie="1"');
  if (attrs.length > 0) {
    const tag = `    <meta name="pharos-build" ${attrs.join(' ')} />\n  </head>`;
    html = html.replace(/<\/head>/i, tag);
  }
  await sendBodyMaybeGzip(req, res, 200, headers, html);
}

async function tryServeStatic(
  staticDir: string,
  pathname: string,
  meta: {
    envLabel?: string;
    version?: string;
    commitSha?: string;
    browserSignIn?: boolean;
    sessionCookie?: boolean;
  },
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  if (!existsSync(staticDir)) return false;
  const root = resolve(staticDir);
  const relReq = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const candidate = resolve(root, relReq);
  const rel = relative(root, candidate);

  if (!rel.startsWith('..') && existsSync(candidate)) {
    const stat = statSync(candidate);
    if (!stat.isFile()) return false;
    if (rel === 'index.html') {
      await serveHtmlIndex(candidate, meta, req, res);
      return true;
    }
    const ext = extname(candidate).toLowerCase();
    const relPosix = rel.replaceAll('\\', '/');
    const isHashedAsset = HASHED_STATIC_ASSET_RE.test(relPosix);
    const headers: Record<string, string> = {
      'Content-Type': STATIC_MIME[ext] ?? 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
    };
    if (isHashedAsset) {
      headers['Cache-Control'] = 'public, max-age=31536000, immutable';
    } else if (relPosix === 'favicon.svg') {
      headers['Cache-Control'] = 'no-cache';
    }
    if (COMPRESSIBLE_STATIC_EXTS.has(ext)) {
      const cached = getOrLoadCachedStaticAsset(candidate, stat);
      if (cached) {
        headers.ETag = cached.etag;
        if (ifNoneMatchSatisfied(req, cached.etag)) {
          res.writeHead(304, {
            ...headers,
            ...(cached.raw.byteLength >= MIN_GZIP_BYTES ? { Vary: 'Accept-Encoding' } : {}),
          });
          res.end();
          return true;
        }
        const isHead = req.method === 'HEAD';
        if (cached.raw.byteLength >= MIN_GZIP_BYTES) {
          headers.Vary = 'Accept-Encoding';
          if (acceptsGzip(req)) {
            if (!cached.gzip) {
              const gz = await gzipAsync(cached.raw, { level: 6 });
              if (res.writableEnded || res.destroyed) return true;
              if (staticAssetCache.get(candidate) === cached && !cached.gzip) {
                cached.gzip = gz;
                staticAssetCacheBytes += gz.byteLength;
                // Keep total cache strictly within MAX_STATIC_CACHE_BYTES (evicting other entries first,
                // then this entry if its combined raw+gzip alone exceeds the cap).
                for (const key of [...staticAssetCache.keys()]) {
                  if (staticAssetCacheBytes <= MAX_STATIC_CACHE_BYTES) break;
                  if (key === candidate) continue;
                  evictStaticCacheEntry(key);
                }
                if (staticAssetCacheBytes > MAX_STATIC_CACHE_BYTES) {
                  evictStaticCacheEntry(candidate);
                }
              }
              headers['Content-Encoding'] = 'gzip';
              headers['Content-Length'] = String(gz.byteLength);
              res.writeHead(200, headers);
              res.end(isHead ? undefined : gz);
              return true;
            }
            headers['Content-Encoding'] = 'gzip';
            headers['Content-Length'] = String(cached.gzip.byteLength);
            res.writeHead(200, headers);
            res.end(isHead ? undefined : cached.gzip);
            return true;
          }
        }
        headers['Content-Length'] = String(cached.raw.byteLength);
        res.writeHead(200, headers);
        res.end(isHead ? undefined : cached.raw);
        return true;
      }
      const content = readFileSync(candidate);
      await sendBodyMaybeGzip(req, res, 200, headers, content);
    } else {
      const content = readFileSync(candidate);
      const isHead = req.method === 'HEAD';
      const total = content.byteLength;
      headers['Accept-Ranges'] = 'bytes';
      // RFC 9110 §14.2 & §13.1.5: HEAD must ignore Range, and without validators an If-Range
      // cannot match so we fall back to sending the full 200 representation.
      const hasIfRange = req.headers['if-range'] !== undefined;
      const rangeHeader =
        !isHead && !hasIfRange && typeof req.headers.range === 'string'
          ? req.headers.range.trim()
          : '';
      const rangeMatch = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
      if (rangeMatch && total > 0 && (rangeMatch[1] !== '' || rangeMatch[2] !== '')) {
        let start: number;
        let end: number;
        if (rangeMatch[1] === '') {
          const suffix = Number(rangeMatch[2]);
          start = Math.max(0, total - suffix);
          end = total - 1;
        } else {
          start = Number(rangeMatch[1]);
          end = rangeMatch[2] === '' ? total - 1 : Math.min(total - 1, Number(rangeMatch[2]));
        }
        if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
          res.writeHead(416, {
            'Content-Range': `bytes */${total}`,
            'Accept-Ranges': 'bytes',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end();
          return true;
        }
        const slice = content.subarray(start, end + 1);
        headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
        headers['Content-Length'] = String(slice.byteLength);
        res.writeHead(206, headers);
        res.end(slice);
      } else {
        headers['Content-Length'] = String(total);
        res.writeHead(200, headers);
        res.end(isHead ? undefined : content);
      }
    }
    return true;
  }

  // SPA client-side route fallback
  const indexHtml = join(root, 'index.html');
  if (existsSync(indexHtml)) {
    await serveHtmlIndex(indexHtml, meta, req, res);
    return true;
  }

  return false;
}

const REPORT_MEDIA_GRANT_TTL_SEC = 24 * 60 * 60;
const MAX_REPORT_MEDIA_GRANTS_PER_DOC = 256;
const REPORT_MEDIA_TOKEN_RE = /^(\d{9,12})\.([A-Za-z0-9_-]{32,64})$/;
const FILE_UPLOAD_GRANT_TTL_SEC = 5 * 60;
const MAX_PENDING_UPLOAD_GRANTS = 500;
const FILE_UPLOAD_TOKEN_RE = /^(\d{9,12})\.([A-Za-z0-9_-]{12,32})\.([A-Za-z0-9_-]{32,64})$/;
const REPORT_MEDIA_PATH_RE =
  /^\/api\/files\/([A-Za-z0-9_%-]+)\/content(\?[^#\s"'<>]*)?(#[^\s"'<>]*)?$/;

function decodeHtmlAttrUrl(raw: string): string {
  return raw
    .replace(/&amp;/gi, '&')
    .replace(/&#0*38;/g, '&')
    .replace(/&#x0*26;/gi, '&');
}

function parseReportMediaFilePath(
  rawUrl: string,
): { fileId: string; encodedId: string; query: string; hash: string } | null {
  const m = REPORT_MEDIA_PATH_RE.exec(rawUrl.trim());
  if (!m) return null;
  try {
    const fileId = decodeURIComponent(m[1]!).trim();
    if (!/^[A-Za-z0-9_-]{2,80}$/.test(fileId)) return null;
    return { fileId, encodedId: m[1]!, query: m[2] ?? '', hash: m[3] ?? '' };
  } catch {
    return null;
  }
}

type RawReportHtmlTag = 'script' | 'style' | 'textarea' | 'title';

type ReportHtmlToken =
  | { kind: 'comment'; start: number; end: number }
  | {
      kind: 'raw';
      tagName: RawReportHtmlTag;
      start: number;
      openEnd: number;
      closeStart: number;
      end: number;
    }
  | { kind: 'open'; tagName: string; start: number; end: number; selfClosing: boolean }
  | { kind: 'close'; tagName: string; start: number; end: number };

function findRawTagClose(
  html: string,
  tagName: RawReportHtmlTag,
  from: number,
): { closeStart: number; end: number } {
  const len = html.length;
  const tagLen = tagName.length;
  let search = from;
  while (search < len) {
    const idx = html.indexOf('</', search);
    if (idx === -1) break;
    const afterSlash = idx + 2;
    const nameEnd = afterSlash + tagLen;
    if (nameEnd < len && html.slice(afterSlash, nameEnd).toLowerCase() === tagName) {
      const delim = html.charCodeAt(nameEnd);
      if (isAsciiWhitespace(delim) || delim === 47 || delim === 62) {
        const gt = html.indexOf('>', nameEnd);
        if (gt === -1) return { closeStart: len, end: len };
        return { closeStart: idx, end: gt + 1 };
      }
    }
    search = idx + 2;
  }
  return { closeStart: len, end: len };
}

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function isAsciiAlpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

/**
 * Character-level HTML5 open-tag scanner that parses tag names (delimited by whitespace, `/`, or `>`)
 * and quoted/unquoted attributes accurately, distinguishing genuine standalone self-closing `/>`
 * from an unquoted attribute ending in `/` such as `<script data-base=/clips/>`.
 * Returns `'not-a-tag'` in O(1) when `<` is not followed by ASCII alpha, or `'eof'` when an open
 * tag / quoted attribute reaches EOF unclosed so the caller stops immediately in O(n) worst-case.
 */
function scanHtmlOpenTag(
  html: string,
  start: number,
): { tagName: string; end: number; selfClosing: boolean } | 'not-a-tag' | 'eof' {
  const len = html.length;
  let i = start + 1;
  if (i >= len || !isAsciiAlpha(html.charCodeAt(i))) return 'not-a-tag';
  const nameStart = i;
  i += 1;
  while (i < len) {
    const c = html.charCodeAt(i);
    if (isAsciiWhitespace(c) || c === 47 || c === 62) break; // '/', '>'
    i += 1;
  }
  const tagName = html.slice(nameStart, i).toLowerCase();

  while (i < len) {
    while (i < len && isAsciiWhitespace(html.charCodeAt(i))) i += 1;
    if (i >= len) return 'eof';
    const ch = html[i]!;
    if (ch === '>') return { tagName, end: i + 1, selfClosing: false };
    if (ch === '/') {
      if (i + 1 < len && html[i + 1] === '>') {
        return { tagName, end: i + 2, selfClosing: true };
      }
      i += 1;
      continue;
    }
    // Attribute name
    while (i < len) {
      const c = html.charCodeAt(i);
      if (isAsciiWhitespace(c) || c === 61 || c === 62 || c === 47) break; // '=', '>', '/'
      i += 1;
    }
    while (i < len && isAsciiWhitespace(html.charCodeAt(i))) i += 1;
    if (i < len && html[i] === '=') {
      i += 1;
      while (i < len && isAsciiWhitespace(html.charCodeAt(i))) i += 1;
      if (i < len && (html[i] === '"' || html[i] === "'")) {
        const quote = html[i]!;
        i += 1;
        const closeQuote = html.indexOf(quote, i);
        if (closeQuote === -1) return 'eof';
        i = closeQuote + 1;
      } else {
        // Unquoted attribute value ends only at ASCII whitespace or '>' (never '/').
        while (i < len) {
          const c = html.charCodeAt(i);
          if (isAsciiWhitespace(c) || c === 62) break;
          i += 1;
        }
      }
    }
  }
  return 'eof';
}

/**
 * Linear O(n) HTML5 + foreign-content (`<svg>`/`<math>`) token iterator shared by report media
 * collection, URL grant signing, and WebVTT CORS patching.
 */
function forEachReportHtmlToken(html: string, visit: (token: ReportHtmlToken) => void): void {
  const len = html.length;
  let pos = 0;
  let foreignDepth = 0;

  while (pos < len) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) break;
    if (lt + 1 >= len) break;

    const next = html[lt + 1]!;
    if (next === '!') {
      if (html.startsWith('<!--', lt)) {
        const endIdx = html.indexOf('-->', lt + 4);
        const end = endIdx === -1 ? len : endIdx + 3;
        visit({ kind: 'comment', start: lt, end });
        pos = end;
        continue;
      }
      if (html.startsWith('<![CDATA[', lt)) {
        const endIdx = html.indexOf(']]>', lt + 9);
        const end = endIdx === -1 ? len : endIdx + 3;
        visit({ kind: 'comment', start: lt, end });
        pos = end;
        continue;
      }
      const gt = html.indexOf('>', lt + 2);
      const end = gt === -1 ? len : gt + 1;
      visit({ kind: 'comment', start: lt, end });
      pos = end;
      continue;
    }

    if (next === '?') {
      const gt = html.indexOf('>', lt + 2);
      const end = gt === -1 ? len : gt + 1;
      visit({ kind: 'comment', start: lt, end });
      pos = end;
      continue;
    }

    if (next === '/') {
      let i = lt + 2;
      if (i < len && isAsciiAlpha(html.charCodeAt(i))) {
        const nameStart = i;
        i += 1;
        while (i < len) {
          const c = html.charCodeAt(i);
          if (isAsciiWhitespace(c) || c === 47 || c === 62) break;
          i += 1;
        }
        const tagName = html.slice(nameStart, i).toLowerCase();
        const gt = html.indexOf('>', i);
        if (gt === -1) break;
        if ((tagName === 'svg' || tagName === 'math') && foreignDepth > 0) {
          foreignDepth -= 1;
        }
        visit({ kind: 'close', tagName, start: lt, end: gt + 1 });
        pos = gt + 1;
        continue;
      }
      pos = lt + 1;
      continue;
    }

    const open = scanHtmlOpenTag(html, lt);
    if (open === 'eof') break;
    if (open === 'not-a-tag') {
      pos = lt + 1;
      continue;
    }

    const { tagName, end, selfClosing } = open;
    if (tagName === 'svg' || tagName === 'math') {
      if (!selfClosing) foreignDepth += 1;
      visit({ kind: 'open', tagName, start: lt, end, selfClosing });
      pos = end;
      continue;
    }

    if (
      tagName === 'script' ||
      tagName === 'style' ||
      tagName === 'textarea' ||
      tagName === 'title'
    ) {
      if (foreignDepth > 0 && selfClosing) {
        visit({ kind: 'open', tagName, start: lt, end, selfClosing: true });
        pos = end;
        continue;
      }
      const { closeStart, end: blockEnd } = findRawTagClose(html, tagName, end);
      visit({ kind: 'raw', tagName, start: lt, openEnd: end, closeStart, end: blockEnd });
      pos = blockEnd;
      continue;
    }

    visit({ kind: 'open', tagName, start: lt, end, selfClosing });
    pos = end;
  }
}

interface InertContainerDepths {
  template: number;
  pre: number;
  code: number;
}

function trackInertContainer(
  kind: 'open' | 'close',
  tagName: string,
  depths: InertContainerDepths,
): boolean {
  // HTML5 non-void elements (`template`, `pre`, `code`) are never self-closing.
  if (tagName === 'template' || tagName === 'pre' || tagName === 'code') {
    if (kind === 'open') {
      depths[tagName] += 1;
    } else if (depths[tagName] > 0) {
      depths[tagName] -= 1;
    }
    return true;
  }
  return depths.template > 0 || depths.pre > 0 || depths.code > 0;
}

/**
 * Rewrites verified same-project safe media URLs (`/api/files/<id>/content`) in HTML media
 * attributes (`src`, `poster`, `data-mo-poster`, `data-audio-src`, `data-poster-src`, `data-src`)
 * and non-bridge `<script>` string literals to attach short-lived HMAC-signed grants (`?mt=`),
 * preserving any existing benign query params (e.g. `?v=2&amp;mode=x`) and `#t=` fragments, and adds
 * `crossorigin="anonymous"` on `<video>`/`<audio>` tags containing `<track>` captions so
 * opaque-origin sandboxed report iframes play authenticated media & WebVTT subtitles without
 * relaxing `sandbox="allow-scripts"`.
 */
function rewriteReportHtmlMediaGrants(
  html: string,
  grantByFileId: ReadonlyMap<string, string>,
): string {
  if (grantByFileId.size === 0) return html;

  const signUrl = (rawUrl: string, isHtmlAttr: boolean): string | null => {
    const normalizedRaw = isHtmlAttr ? decodeHtmlAttrUrl(rawUrl) : rawUrl;
    const parsed = parseReportMediaFilePath(normalizedRaw);
    if (!parsed) return null;
    const token = grantByFileId.get(parsed.fileId);
    if (!token) return null;
    const params = new URLSearchParams(parsed.query ? parsed.query.slice(1) : '');
    params.set('mt', token);
    const signed = `/api/files/${encodeURIComponent(parsed.fileId)}/content?${params.toString()}${parsed.hash}`;
    return isHtmlAttr ? signed.replace(/&/g, '&amp;') : signed;
  };

  const ATTR_RE =
    /\b(src|poster|data-mo-poster|data-pharos-poster|data-pharos-poster-mobile|data-impulse-poster|data-impulse-poster-mobile|data-audio-src|data-poster-src|data-src)(\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi;
  const SCRIPT_LITERAL_RE =
    /("\/api\/files\/[A-Za-z0-9_%-]+\/content(?:\?[^#"\\]*)?(?:#[^"\\]*)?"|'\/api\/files\/[A-Za-z0-9_%-]+\/content(?:\?[^#'\\]*)?(?:#[^'\\]*)?')/g;
  const NON_EXEC_SCRIPT_TYPE_RE =
    /\btype\s*=\s*(?:"(?!text\/javascript\b|application\/javascript\b|module\b)[^"]+"|'(?!text\/javascript\b|application\/javascript\b|module\b)[^']+')/i;

  const parts: string[] = [];
  const depths: InertContainerDepths = { template: 0, pre: 0, code: 0 };
  const mediaStack: Array<{
    tag: 'video' | 'audio';
    partIdx: number;
    hasTrack: boolean;
    hasCrossorigin: boolean;
  }> = [];
  const mediaCounts: Record<'video' | 'audio', number> = { video: 0, audio: 0 };
  const patchCrossorigin = (frame: {
    partIdx: number;
    hasTrack: boolean;
    hasCrossorigin: boolean;
  }) => {
    if (!frame.hasTrack || frame.hasCrossorigin) return;
    const orig = parts[frame.partIdx]!;
    parts[frame.partIdx] = `${orig.slice(0, -1)} crossorigin="anonymous">`;
  };

  let cursor = 0;
  forEachReportHtmlToken(html, (token) => {
    if (token.start > cursor) parts.push(html.slice(cursor, token.start));
    const tok = html.slice(token.start, token.end);
    const partIdx = parts.length;
    parts.push(tok);
    cursor = token.end;

    if (token.kind === 'comment') return;

    if (token.kind === 'raw') {
      if (token.tagName !== 'script') return;
      if (depths.template > 0 || depths.pre > 0 || depths.code > 0) return;
      const openTag = html.slice(token.start, token.openEnd);
      if (
        /data-pharos-(?:bridge|media-runtime)\s*=\s*["']?1["']?/i.test(openTag) ||
        NON_EXEC_SCRIPT_TYPE_RE.test(openTag)
      ) {
        return;
      }
      if (token.closeStart <= token.openEnd) return;
      const body = html.slice(token.openEnd, token.closeStart);
      if (!body.includes('/api/files/')) return;
      const nextBody = body.replace(SCRIPT_LITERAL_RE, (lit) => {
        const quote = lit[0]!;
        const inner = lit.slice(1, -1);
        const signed = signUrl(inner, false);
        return signed ? `${quote}${signed}${quote}` : lit;
      });
      parts[partIdx] = `${openTag}${nextBody}${html.slice(token.closeStart, token.end)}`;
      return;
    }

    if (trackInertContainer(token.kind, token.tagName, depths)) return;

    if (token.kind === 'open') {
      if (tok.includes('/api/files/')) {
        parts[partIdx] = tok.replace(
          ATTR_RE,
          (full, attrName: string, eq: string, dq: string | undefined, sq: string | undefined) => {
            const val = dq !== undefined ? dq : (sq ?? '');
            const quote = dq !== undefined ? '"' : "'";
            const signed = signUrl(val, true);
            return signed ? `${attrName}${eq}${quote}${signed}${quote}` : full;
          },
        );
      }

      if (token.tagName === 'video' || token.tagName === 'audio') {
        mediaStack.push({
          tag: token.tagName,
          partIdx,
          hasTrack: false,
          hasCrossorigin: /\bcrossorigin\b/i.test(tok),
        });
        mediaCounts[token.tagName] += 1;
        return;
      }

      if (mediaStack.length > 0 && token.tagName === 'track') {
        mediaStack[mediaStack.length - 1]!.hasTrack = true;
      }
      return;
    }

    if (token.tagName === 'video' || token.tagName === 'audio') {
      if (mediaCounts[token.tagName] > 0) {
        // Amortized O(1): every pushed frame is popped at most once across the entire document.
        while (mediaStack.length > 0) {
          const frame = mediaStack.pop()!;
          mediaCounts[frame.tag] -= 1;
          patchCrossorigin(frame);
          if (frame.tag === token.tagName) break;
        }
      }
    }
  });

  if (cursor < html.length) parts.push(html.slice(cursor));
  while (mediaStack.length > 0) {
    patchCrossorigin(mediaStack.pop()!);
  }

  return parts.join('');
}

function collectCandidateReportMediaFileIds(html: string): string[] {
  if (!html.includes('/api/files/')) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (rawUrl: string, isHtmlAttr: boolean) => {
    if (out.length >= MAX_REPORT_MEDIA_GRANTS_PER_DOC) return;
    const parsed = parseReportMediaFilePath(isHtmlAttr ? decodeHtmlAttrUrl(rawUrl) : rawUrl);
    if (!parsed || seen.has(parsed.fileId)) return;
    seen.add(parsed.fileId);
    out.push(parsed.fileId);
  };

  const depths: InertContainerDepths = { template: 0, pre: 0, code: 0 };
  const ATTR_RE =
    /\b(?:src|poster|data-mo-poster|data-pharos-poster|data-pharos-poster-mobile|data-impulse-poster|data-impulse-poster-mobile|data-audio-src|data-poster-src|data-src)\s*=\s*(?:"([^"]*\/api\/files\/[^"]*)"|'([^']*\/api\/files\/[^']*)')/gi;
  const SCRIPT_LITERAL_RE =
    /(?:"(\/api\/files\/[A-Za-z0-9_%-]+\/content(?:\?[^#"\\]*)?(?:#[^"\\]*)?)"|'(\/api\/files\/[A-Za-z0-9_%-]+\/content(?:\?[^#'\\]*)?(?:#[^'\\]*)?)')/g;
  const NON_EXEC_SCRIPT_TYPE_RE =
    /\btype\s*=\s*(?:"(?!text\/javascript\b|application\/javascript\b|module\b)[^"]+"|'(?!text\/javascript\b|application\/javascript\b|module\b)[^']+')/i;

  forEachReportHtmlToken(html, (token) => {
    if (token.kind === 'comment') return;

    if (token.kind === 'raw') {
      if (token.tagName !== 'script') return;
      if (depths.template > 0 || depths.pre > 0 || depths.code > 0) return;
      const openTag = html.slice(token.start, token.openEnd);
      if (
        /data-pharos-(?:bridge|media-runtime)\s*=\s*["']?1["']?/i.test(openTag) ||
        NON_EXEC_SCRIPT_TYPE_RE.test(openTag)
      ) {
        return;
      }
      if (token.closeStart <= token.openEnd) return;
      const body = html.slice(token.openEnd, token.closeStart);
      if (!body.includes('/api/files/')) return;
      SCRIPT_LITERAL_RE.lastIndex = 0;
      let sm: RegExpExecArray | null;
      while ((sm = SCRIPT_LITERAL_RE.exec(body)) !== null) {
        add(sm[1] ?? sm[2] ?? '', false);
      }
      return;
    }

    if (trackInertContainer(token.kind, token.tagName, depths)) return;
    if (token.kind !== 'open') return;
    const segment = html.slice(token.start, token.end);
    if (!segment.includes('/api/files/')) return;
    ATTR_RE.lastIndex = 0;
    let am: RegExpExecArray | null;
    while ((am = ATTR_RE.exec(segment)) !== null) {
      add(am[1] ?? am[2] ?? '', true);
    }
  });

  return out;
}

export function createPharosHttpServer(options: PharosServerOptions): PharosHttpServerHandle {
  const { store, staticDir } = options;
  const normalizedAuthToken = options.authToken?.trim() || undefined;
  const normalizedMcpAuthToken = options.mcpAuthToken?.trim() || undefined;
  const authScope: PharosAuthScope = options.authScope ?? 'all';
  const customAuth = options.authenticate;
  const cloudMode = options.cloudMode ?? parseBooleanEnv(process.env['PHAROS_CLOUD_MODE']);
  const provenanceConfig: ProvenanceConfig | null =
    options.provenance === null
      ? null
      : options.provenance !== undefined
        ? parseProvenanceConfig(options.provenance)
        : readProvenanceConfigFromEnv(process.env);
  if (provenanceConfig && typeof store.consumeProvenanceNonce !== 'function') {
    throw new Error(
      'Edge provenance is configured but this storage adapter cannot record nonces (consumeProvenanceNonce); refusing to start.',
    );
  }
  const provenanceNowSec = options.provenanceNowSec ?? (() => Math.floor(Date.now() / 1000));
  validateAuthTokenConfig({
    authToken: normalizedAuthToken,
    mcpAuthToken: normalizedMcpAuthToken,
    authScope,
    hasCustomAuth: Boolean(customAuth),
    cloudMode,
  });
  const authEnabled = Boolean(normalizedAuthToken || normalizedMcpAuthToken || customAuth);
  const builtInBrowserAuthEnabled = Boolean(
    !customAuth && !cloudMode && authScope === 'all' && normalizedAuthToken,
  );
  const revokedSessions = new RevokedSessionStore();
  const serverPreferencesEpoch = randomBytes(8).toString('hex');
  const authRateLimiter = new AuthRateLimiter();
  const passkeyOptionsLimiter = new AuthRateLimiter({ maxFailures: 30, windowMs: 5 * 60 * 1000 });
  const webauthnChallenges = new WebAuthnChallengeStore();
  const currentOwnerPasskeyTag = normalizedAuthToken
    ? deriveOwnerPasskeyBindingTag(normalizedAuthToken)
    : '';
  const configuredWebAuthnRpId =
    (options.webauthnRpId ?? process.env['PHAROS_WEBAUTHN_RP_ID'])?.trim() || undefined;
  const configuredWebAuthnOrigin =
    (options.webauthnOrigin ?? process.env['PHAROS_WEBAUTHN_ORIGIN'])?.trim() || undefined;
  const passkeyStoreReady = Boolean(
    builtInBrowserAuthEnabled &&
      store.listPasskeys &&
      store.getPasskeyByCredentialId &&
      store.createPasskey &&
      store.updatePasskeyUsage &&
      store.renamePasskey &&
      store.deletePasskey,
  );

  function isPasskeyBoundToCurrentOwnerKey(pk: PasskeyRecord): boolean {
    if (!currentOwnerPasskeyTag || !pk.ownerKeyHash) return false;
    return constantTimeTokenEquals(pk.ownerKeyHash, currentOwnerPasskeyTag);
  }

  async function listActivePasskeys(): Promise<PasskeyRecord[]> {
    if (!passkeyStoreReady) return [];
    const all = await store.listPasskeys!();
    return all.filter(isPasskeyBoundToCurrentOwnerKey);
  }

  async function listActivePasskeysSafe(): Promise<PasskeyRecord[]> {
    try {
      return await listActivePasskeys();
    } catch {
      return [];
    }
  }

  function toPasskeySummary(pk: PasskeyRecord): PasskeySummary {
    return {
      id: pk.id,
      label: pk.label,
      coseAlg: pk.coseAlg,
      transports: pk.transports,
      backedUp: pk.backedUp,
      createdAt: pk.createdAt,
      lastUsedAt: pk.lastUsedAt,
    };
  }

  function resolveReqWebAuthn(req: IncomingMessage) {
    return resolveWebAuthnContext(req, {
      allowedHosts,
      ...(configuredWebAuthnRpId ? { configuredRpId: configuredWebAuthnRpId } : {}),
      ...(configuredWebAuthnOrigin ? { configuredOrigin: configuredWebAuthnOrigin } : {}),
    });
  }
  const probePublicOnly =
    options.probePublicOnly ??
    (cloudMode || parseBooleanEnv(process.env['PHAROS_PROBE_PUBLIC_ONLY']));
  const maxBinaryUploadBytes = parseMaxUploadBytes(
    options.maxUploadBytes ?? process.env['PHAROS_MAX_UPLOAD_BYTES'],
    MAX_BINARY_UPLOAD_BYTES,
    MAX_BINARY_UPLOAD_BYTES,
  );
  const disableReportFields =
    options.disableReportFields ?? parseBooleanEnv(process.env['PHAROS_DISABLE_REPORT_FIELDS']);
  const envLabel = normalizeEnvLabel(options.envLabel);
  const commitSha = normalizeCommitSha(options.commitSha);
  const version = options.version?.trim() || readServerPackageVersion();
  // Validate configured reportFrameAncestors eagerly at server startup so invalid origins fail fast.
  buildReportCspHeader(options.reportFrameAncestors);
  const signingSeed = normalizedAuthToken ?? normalizedMcpAuthToken ?? 'pharos-local';
  const mediaGrantKey = createHmac('sha256', randomBytes(32))
    .update(signingSeed)
    .update('pharos-report-media-v1')
    .digest();
  const uploadGrantKey = createHmac('sha256', randomBytes(32))
    .update(signingSeed)
    .update('pharos-file-upload-v1')
    .digest();
  const pendingUploadGrants = new Map<
    string,
    { fileId: string; projectId: string; expSec: number }
  >();
  const ownsReportUploadStore = !options.reportUploadStore;
  const reportUploadStore: ReportUploadStore =
    options.reportUploadStore ??
    new LocalReportUploadStore({
      ...(store.paths?.homeDir
        ? { stagingDir: join(store.paths.homeDir, 'tmp', 'report-uploads') }
        : {}),
      ...(normalizedAuthToken || normalizedMcpAuthToken
        ? { signingSecret: normalizedAuthToken ?? normalizedMcpAuthToken }
        : {}),
    });
  const allowedHosts =
    options.allowedHosts !== undefined
      ? parseAllowedHosts(options.allowedHosts.join(','))
      : parseAllowedHosts(process.env['PHAROS_ALLOWED_HOSTS']);
  const explicitAllowedOrigins = new Set(
    options.allowedOrigins !== undefined
      ? options.allowedOrigins.map((entry) => normalizeAllowedOrigin(entry))
      : parseAllowedOrigins(process.env['PHAROS_ALLOWED_ORIGINS']),
  );
  const configuredImportRoots =
    options.importRoots !== undefined
      ? [...options.importRoots]
      : parseImportRoots(process.env['PHAROS_IMPORT_ROOTS']);
  const importRoots = cloudMode ? [] : configuredImportRoots;
  const allowNetworkSourcePath = cloudMode ? false : importRoots.length > 0;
  const allowUnauthenticatedLan =
    options.allowUnauthenticatedLan ?? process.env['PHAROS_ALLOW_UNAUTHENTICATED_LAN'] === '1';
  const trustProxy =
    options.trustProxy ?? parseBooleanEnv(process.env['PHAROS_TRUST_PROXY']);
  let boundHost = '127.0.0.1';
  let boundPort = 4310;
  const sseHub = new SseHub(store);

  function mintReportMediaToken(fileId: string, projectId: string, expSec: number): string {
    const payload = `v1:${fileId}:${projectId}:${expSec}`;
    const sig = createHmac('sha256', mediaGrantKey).update(payload).digest('base64url');
    return `${expSec}.${sig}`;
  }

  function verifyReportMediaToken(
    rawToken: string,
    fileId: string,
    projectId: string,
    nowSec: number,
  ): boolean {
    const match = REPORT_MEDIA_TOKEN_RE.exec(rawToken.trim());
    if (!match) return false;
    const expSec = Number(match[1]);
    if (
      !Number.isSafeInteger(expSec) ||
      expSec <= nowSec ||
      expSec > nowSec + REPORT_MEDIA_GRANT_TTL_SEC + 60
    ) {
      return false;
    }
    const providedSig = match[2]!;
    const expectedSig = createHmac('sha256', mediaGrantKey)
      .update(`v1:${fileId}:${projectId}:${expSec}`)
      .digest('base64url');
    const a = Buffer.from(providedSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  function pruneExpiredUploadGrants(nowSec: number): void {
    for (const [nonce, entry] of pendingUploadGrants.entries()) {
      if (entry.expSec <= nowSec) pendingUploadGrants.delete(nonce);
    }
  }

  function revokeUploadGrantsForFile(fileId: string): void {
    for (const [nonce, entry] of pendingUploadGrants.entries()) {
      if (entry.fileId === fileId) pendingUploadGrants.delete(nonce);
    }
  }

  function revokeUploadGrantsForProject(projectId: string): void {
    for (const [nonce, entry] of pendingUploadGrants.entries()) {
      if (entry.projectId === projectId) pendingUploadGrants.delete(nonce);
    }
  }

  function mintFileUploadToken(
    fileId: string,
    projectId: string,
    nowSec: number,
  ): { token: string; expiresAt: string } | null {
    pruneExpiredUploadGrants(nowSec);
    // Re-attaching the same file replaces its previous unused upload token rather than growing the table.
    revokeUploadGrantsForFile(fileId);
    if (pendingUploadGrants.size >= MAX_PENDING_UPLOAD_GRANTS) {
      // Never silently invalidate another file's unexpired upload URL before its advertised uploadExpiresAt.
      return null;
    }
    const expSec = nowSec + FILE_UPLOAD_GRANT_TTL_SEC;
    const nonce = randomBytes(12).toString('base64url');
    const payload = `u1:${fileId}:${projectId}:${expSec}:${nonce}`;
    const sig = createHmac('sha256', uploadGrantKey).update(payload).digest('base64url');
    pendingUploadGrants.set(nonce, { fileId, projectId, expSec });
    return {
      token: `${expSec}.${nonce}.${sig}`,
      expiresAt: new Date(expSec * 1000).toISOString(),
    };
  }

  function verifyAndConsumeFileUploadToken(
    rawToken: string,
    fileId: string,
    nowSec: number,
  ): { fileId: string; projectId: string } | null {
    const match = FILE_UPLOAD_TOKEN_RE.exec(rawToken.trim());
    if (!match) return null;
    const expSec = Number(match[1]);
    const nonce = match[2]!;
    const providedSig = match[3]!;
    const entry = pendingUploadGrants.get(nonce);
    if (!entry) return null;
    if (entry.expSec <= nowSec) {
      pendingUploadGrants.delete(nonce);
      return null;
    }
    if (
      !Number.isSafeInteger(expSec) ||
      expSec <= nowSec ||
      expSec > nowSec + FILE_UPLOAD_GRANT_TTL_SEC + 60 ||
      entry.fileId !== fileId ||
      entry.expSec !== expSec
    ) {
      return null;
    }
    const expectedSig = createHmac('sha256', uploadGrantKey)
      .update(`u1:${fileId}:${entry.projectId}:${expSec}:${nonce}`)
      .digest('base64url');
    const a = Buffer.from(providedSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return null;
    }
    // Single-use: consume synchronously before any async I/O so concurrent replays cannot race.
    pendingUploadGrants.delete(nonce);
    return { fileId: entry.fileId, projectId: entry.projectId };
  }

  function resolveReportMediaOrigin(req: IncomingMessage): string | undefined {
    const rawHost = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
    const parsedHost = parseHostHeader(rawHost);
    if (!parsedHost) return undefined;
    const isTls = Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
    const rawXfp = Array.isArray(req.headers['x-forwarded-proto'])
      ? req.headers['x-forwarded-proto'][0]
      : req.headers['x-forwarded-proto'];
    const xfp = rawXfp?.split(',')[0]?.trim().toLowerCase();
    const proto =
      isTls || (xfp === 'https' && (!isLoopbackHost(parsedHost.hostname) || allowedHosts.length > 0))
        ? 'https'
        : 'http';
    const hostAuthority = parsedHost.port
      ? `${parsedHost.hostname}:${parsedHost.port}`
      : parsedHost.hostname;
    return `${proto}://${hostAuthority}`;
  }

  async function signReportMediaForDoc(
    framedHtml: string,
    docId: string,
    knownProjectId?: string,
  ): Promise<string> {
    const candidateIds = collectCandidateReportMediaFileIds(framedHtml);
    if (candidateIds.length === 0) return framedHtml;
    let docProjectId = knownProjectId;
    if (!docProjectId && store.getDocument) {
      try {
        docProjectId = (await store.getDocument(docId)).projectId;
      } catch {
        docProjectId = undefined;
      }
    }
    if (!docProjectId) return framedHtml;

    const expSec = Math.floor(Date.now() / 1000) + REPORT_MEDIA_GRANT_TTL_SEC;
    const grants = new Map<string, string>();
    for (const fid of candidateIds) {
      try {
        const desc = store.getStoredFileDescriptor
          ? await store.getStoredFileDescriptor(fid)
          : await Promise.resolve(store.getStoredFileContent(fid)).then((c) => ({
              file: c.file,
              mimeType: c.mimeType,
              rawMimeType: c.rawMimeType,
            }));
        if (!desc.file.hasContent) continue;
        if (desc.file.projectId !== docProjectId) continue;
        if (!isSafeReportMediaMime(desc.file.name, desc.mimeType, desc.rawMimeType)) continue;
        grants.set(fid, mintReportMediaToken(fid, docProjectId, expSec));
      } catch {
        // Ignore missing/unreadable references so report rendering stays resilient
      }
    }
    return rewriteReportHtmlMediaGrants(framedHtml, grants);
  }

  function isLoopbackLocalSetupAllowed(req: IncomingMessage): boolean {
    if (cloudMode) return false;
    if (!isLoopbackHost(boundHost)) return false;
    // Never write unauthenticated localhost configs when auth or custom allowedHosts are active
    if (authEnabled || allowedHosts.length > 0) return false;
    if (process.env['PHAROS_DISABLE_LOCAL_SETUP'] === '1') return false;
    if (req.headers['x-forwarded-for'] || req.headers['x-forwarded-host'] || req.headers['forwarded']) {
      return false;
    }
    const remote = req.socket?.remoteAddress ?? '';
    return remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  }
  const hasCustomAgentConnection = Boolean(
    store.readAgentConnection && store.recordAgentConnection,
  );
  let fallbackAgentConnection: AgentConnection = { lastConnectedAt: null, client: null };

  function isSecureRequest(req: IncomingMessage): boolean {
    const isTls = Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
    if (isTls) return true;
    const rawHost = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
    const parsedHost = parseHostHeader(rawHost);
    const rawXfp = Array.isArray(req.headers['x-forwarded-proto'])
      ? req.headers['x-forwarded-proto'][0]
      : req.headers['x-forwarded-proto'];
    const xfp = rawXfp?.split(',')[0]?.trim().toLowerCase();
    return (
      xfp === 'https' &&
      (!parsedHost || !isLoopbackHost(parsedHost.hostname) || allowedHosts.length > 0)
    );
  }

  function sendLoginHtml(
    req: IncomingMessage,
    res: ServerResponse,
    statusCode: number,
    opts: {
      nextPath: string;
      remember?: boolean;
      error?: string;
      notice?: string;
      hasPasskeys: boolean;
    },
    extraHeaders?: Record<string, string>,
  ): void {
    const nonce = randomBytes(16).toString('base64url');
    const html = renderLoginPageHtml({
      ...(envLabel ? { envLabel } : {}),
      nextPath: opts.nextPath,
      ...(opts.remember !== undefined ? { remember: opts.remember } : {}),
      ...(opts.error ? { error: opts.error } : {}),
      ...(opts.notice ? { notice: opts.notice } : {}),
      hasPasskeys: opts.hasPasskeys,
      nonce,
    });
    const body = Buffer.from(html, 'utf8');
    res.writeHead(statusCode, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': String(body.length),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy':
        `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
      ...extraHeaders,
    });
    if ((req.method ?? 'GET').toUpperCase() === 'HEAD') {
      res.end();
      return;
    }
    res.end(body);
  }

  async function isNonceRevoked(nonce: string, nowSec: number): Promise<boolean> {
    if (revokedSessions.isRevoked(nonce, nowSec)) return true;
    if (store.isSessionNonceRevoked) {
      return Boolean(await store.isSessionNonceRevoked(nonce, nowSec));
    }
    return false;
  }

  async function persistRevokedNonce(nonce: string, expSec: number): Promise<void> {
    if (store.revokeSessionNonce) {
      await store.revokeSessionNonce(nonce, expSec);
    }
    revokedSessions.revoke(nonce, expSec);
  }

  async function resolveRequestAuth(
    req: IncomingMessage,
    ctx: PharosAuthContext,
  ): Promise<{
    authorized: boolean;
    actorRole?: PharosActorRole;
    authMethod?: 'cookie' | 'header' | 'custom' | 'none';
    sessionNonce?: string;
    sessionExpSec?: number;
  }> {
    if (!authEnabled) {
      return { authorized: true, actorRole: ctx.isMcp ? 'mcp' : 'owner', authMethod: 'none' };
    }
    if (customAuth) {
      const raw = await customAuth(req, ctx);
      if (typeof raw === 'boolean') {
        return {
          authorized: raw,
          actorRole: raw ? (ctx.isMcp ? 'mcp' : 'owner') : undefined,
          authMethod: raw ? 'custom' : undefined,
        };
      }
      if (!raw || typeof raw !== 'object') {
        return { authorized: false };
      }
      if (typeof raw.authorized !== 'boolean' || !raw.authorized) {
        return { authorized: false };
      }
      if (raw.actorRole !== undefined && raw.actorRole !== 'owner' && raw.actorRole !== 'mcp') {
        // Fail closed on unrecognized or mis-cased actor roles returned by a custom hook.
        return { authorized: false };
      }
      return {
        authorized: true,
        actorRole: raw.actorRole ?? (ctx.isMcp ? 'mcp' : 'owner'),
        authMethod: 'custom',
      };
    }
    if (ctx.isMcp) {
      // Never accept browser session cookies on /mcp; MCP remains strictly Bearer-only.
      const expectedMcpToken = normalizedMcpAuthToken ?? normalizedAuthToken;
      if (!expectedMcpToken) return { authorized: true, actorRole: 'mcp', authMethod: 'none' };
      const ok = verifyTokenAuth(req, expectedMcpToken, false);
      return { authorized: ok, actorRole: ok ? 'mcp' : undefined, authMethod: ok ? 'header' : undefined };
    }
    if (normalizedMcpAuthToken && verifyTokenAuth(req, normalizedMcpAuthToken, true)) {
      return { authorized: true, actorRole: 'mcp', authMethod: 'header' };
    }
    if (authScope === 'mcp') {
      return { authorized: true, actorRole: 'owner', authMethod: 'none' };
    }
    if (!normalizedAuthToken) {
      return { authorized: false };
    }
    if (verifyTokenAuth(req, normalizedAuthToken, true)) {
      return { authorized: true, actorRole: 'owner', authMethod: 'header' };
    }
    if (builtInBrowserAuthEnabled) {
      const nowSec = Math.floor(Date.now() / 1000);
      const session = verifyOwnerSessionCookie(req, normalizedAuthToken, {
        secure: isSecureRequest(req),
        nowSec,
        revoked: revokedSessions,
      });
      if (session.valid && !(await isNonceRevoked(session.nonce, nowSec))) {
        return {
          authorized: true,
          actorRole: 'owner',
          authMethod: 'cookie',
          sessionNonce: session.nonce,
          sessionExpSec: session.expSec,
        };
      }
    }
    return { authorized: false };
  }

  function sendUnauthorized(
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    url: URL,
    isMcp: boolean,
  ): void {
    if (isMcp) {
      res.writeHead(401, {
        'Content-Type': 'application/json; charset=utf-8',
        'WWW-Authenticate': 'Bearer realm="Pharos MCP"',
        'Cache-Control': 'no-store',
      });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          error: {
            code: -32001,
            message: normalizedMcpAuthToken
              ? 'Unauthorized: provide Authorization: Bearer <PHAROS_MCP_AUTH_TOKEN>'
              : 'Unauthorized: provide Authorization: Bearer <PHAROS_AUTH_TOKEN>',
          },
          id: null,
        }),
      );
      return;
    }
    const reqMethod = (req.method ?? 'GET').toUpperCase();
    if (
      builtInBrowserAuthEnabled &&
      (reqMethod === 'GET' || reqMethod === 'HEAD') &&
      acceptsHtmlNavigation(req, pathname)
    ) {
      const nextTarget = sanitizeNextPath(`${pathname}${url.search}`);
      const location =
        nextTarget === '/' ? '/auth/login' : `/auth/login?next=${encodeURIComponent(nextTarget)}`;
      res.writeHead(302, {
        Location: location,
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'same-origin',
      });
      res.end();
      return;
    }
    if (pathname.startsWith('/api/')) {
      const browserApi = builtInBrowserAuthEnabled && isBrowserApiRequest(req);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...(browserApi ? {} : { 'WWW-Authenticate': 'Basic realm="Pharos", charset="UTF-8"' }),
      };
      res.writeHead(401, headers);
      res.end(
        JSON.stringify(
          browserApi ? { error: 'Unauthorized', loginUrl: '/auth/login' } : { error: 'Unauthorized' },
        ),
      );
      return;
    }
    const suppressBasicChallenge =
      builtInBrowserAuthEnabled && (isIframeRequest(req) || isBrowserApiRequest(req));
    res.writeHead(401, {
      ...(suppressBasicChallenge
        ? {}
        : { 'WWW-Authenticate': 'Basic realm="Pharos", charset="UTF-8"' }),
      'Cache-Control': 'no-store',
      'Content-Type': 'text/plain; charset=utf-8',
    });
    res.end('Unauthorized');
  }

  function sendForbidden(res: ServerResponse, isMcp: boolean, message: string): void {
    if (isMcp) {
      res.writeHead(403, {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          error: { code: -32003, message },
          id: null,
        }),
      );
      return;
    }
    sendJson(res, 403, { error: message });
  }

  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      if (!res.headersSent) {
        sendError(res, err, cloudMode);
      } else {
        res.end();
      }
    });
  });

  function sendProvenanceFailure(res: ServerResponse, failure: ProvenanceFailure): void {
    res.writeHead(failure.status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(failure.status === 413 ? { Connection: 'close' } : {}),
    });
    res.end(JSON.stringify(provenanceErrorBody(failure)));
  }

  /**
   * Reads the raw `/mcp` body (<= 256 KiB) and verifies Edge provenance in order: header formats,
   * key id, timestamp window, body size and digest, HMAC signature, then single-use nonce.
   */
  async function readProvenanceVerifiedMcpBody(
    req: IncomingMessage,
    method: string,
    pathAndSearch: string,
  ): Promise<
    { ok: true; body: unknown; provenance: VerifiedProvenance } | ProvenanceFailure
  > {
    const config = provenanceConfig!;
    const nowSec = provenanceNowSec();
    const headerCheck = checkProvenanceHeaders(config, req.headers, nowSec);
    if (!headerCheck.ok) return headerCheck;

    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_PROVENANCE_MCP_BODY_BYTES) {
      return provenanceBodyTooLargeFailure();
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
      total += buf.byteLength;
      if (total > MAX_PROVENANCE_MCP_BODY_BYTES) return provenanceBodyTooLargeFailure();
      chunks.push(buf);
    }
    const raw = Buffer.concat(chunks);

    const verified = verifyProvenanceBody(config, headerCheck.headers, {
      method,
      pathAndSearch,
      body: raw,
    });
    if (!verified.ok) return verified;

    // Re-check the window with a fresh clock: a slow body stream must not outlast it.
    const consumeNowSec = provenanceNowSec();
    const staleFailure = checkProvenanceTimestampWindow(verified.verified.timestamp, consumeNowSec);
    if (staleFailure) return staleFailure;
    const consumed = await store.consumeProvenanceNonce!(
      verified.verified.nonce,
      verified.verified.timestamp + PROVENANCE_NONCE_TTL_SEC,
      consumeNowSec,
    );
    if (!consumed) return provenanceReplayFailure();

    const text = raw.toString('utf-8').trim();
    let body: unknown = {};
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        throw new PharosStoreError('Malformed JSON body', 400);
      }
    }
    return { ok: true, body, provenance: verified.verified };
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = url.pathname;
    const isMcp = pathname === '/mcp';
    const isHealth = pathname === '/api/health' && method === 'GET';
    const authCtx: PharosAuthContext = { pathname, method, isMcp, isHealth };

    // ── H2: DNS Rebinding Guard (Host header validation) ────────────────────
    // Base Host enforcement on whether THIS route requires built-in auth (under authScope='mcp',
    // UI/API routes remain unauthenticated locally and must still reject untrusted Host headers).
    const routeAuthRequired =
      Boolean(customAuth) ||
      (isMcp && Boolean(normalizedMcpAuthToken || normalizedAuthToken)) ||
      (!isMcp && authScope === 'all' && Boolean(normalizedAuthToken));
    const enforceHostCheck =
      allowedHosts.length > 0 || (!routeAuthRequired && isLoopbackHost(boundHost));
    if (enforceHostCheck) {
      const rawHost = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
      if (!isAllowedHostHeader(rawHost, allowedHosts)) {
        sendForbidden(
          res,
          isMcp,
          'Forbidden: untrusted Host header rejected (configure PHAROS_ALLOWED_HOSTS if accessing via a custom hostname).',
        );
        return;
      }
    }

    // ── H2: CSRF Guard (Origin & Sec-Fetch-Site on state-changing routes) ───
    if (
      isStateChangingMethod(method) &&
      (isMcp || pathname.startsWith('/api/') || pathname.startsWith('/auth/'))
    ) {
      const rawOrigin = Array.isArray(req.headers.origin)
        ? req.headers.origin[0]
        : req.headers.origin;
      const parsedOrigin = rawOrigin !== undefined ? parseStrictOrigin(rawOrigin) : null;

      const rawSecFetchSite = Array.isArray(req.headers['sec-fetch-site'])
        ? req.headers['sec-fetch-site'][0]
        : req.headers['sec-fetch-site'];
      const secFetchSite = rawSecFetchSite?.trim().toLowerCase();
      if (
        secFetchSite === 'cross-site' &&
        !(parsedOrigin && explicitAllowedOrigins.has(parsedOrigin))
      ) {
        sendForbidden(res, isMcp, 'Forbidden: cross-site state-changing request rejected.');
        return;
      }

      if (rawOrigin !== undefined) {
        if (
          !parsedOrigin ||
          (!explicitAllowedOrigins.has(parsedOrigin) &&
            !isOriginMatchingRequestHost(req, parsedOrigin))
        ) {
          sendForbidden(res, isMcp, 'Forbidden: cross-origin state-changing request rejected.');
          return;
        }
      }
    }

    const fileContentRouteMatch =
      (method === 'GET' || method === 'HEAD')
        ? pathname.match(/^\/api\/files\/([^/]+)\/content$/)
        : null;
    let verifiedMediaGrantFileId: string | null = null;
    if (fileContentRouteMatch) {
      const rawMt = url.searchParams.get('mt');
      if (rawMt && REPORT_MEDIA_TOKEN_RE.test(rawMt.trim())) {
        try {
          const candidateFid = decodeURIComponent(fileContentRouteMatch[1]!);
          const desc = store.getStoredFileDescriptor
            ? await store.getStoredFileDescriptor(candidateFid)
            : await Promise.resolve(store.getStoredFileContent(candidateFid)).then((c) => ({
                file: c.file,
                mimeType: c.mimeType,
                rawMimeType: c.rawMimeType,
              }));
          const nowSec = Math.floor(Date.now() / 1000);
          if (
            desc.file.hasContent &&
            isSafeReportMediaMime(desc.file.name, desc.mimeType, desc.rawMimeType) &&
            verifyReportMediaToken(rawMt, candidateFid, desc.file.projectId, nowSec)
          ) {
            verifiedMediaGrantFileId = candidateFid;
          }
        } catch {
          verifiedMediaGrantFileId = null;
        }
      }
    }

    const fileUploadRouteMatch =
      method === 'PUT' ? pathname.match(/^\/api\/files\/([^/]+)\/content$/) : null;
    let verifiedUploadGrant: { fileId: string; projectId: string } | null = null;
    if (fileUploadRouteMatch && authEnabled) {
      const utValues = url.searchParams.getAll('ut');
      if (utValues.length > 0) {
        const rawUt = utValues.length === 1 ? utValues[0] : null;
        if (rawUt) {
          try {
            const candidateFid = decodeURIComponent(fileUploadRouteMatch[1]!);
            const nowSec = Math.floor(Date.now() / 1000);
            verifiedUploadGrant = verifyAndConsumeFileUploadToken(rawUt, candidateFid, nowSec);
          } catch {
            verifiedUploadGrant = null;
          }
        }
        // Fail closed on expired, replayed, mismatched, or malformed ?ut= tokens so they never
        // fall through to authScope="mcp" or ambient proxy auth.
        if (!verifiedUploadGrant) {
          sendUnauthorized(req, res, pathname, url, false);
          return;
        }
      }
    }

    // ── Built-in Owner Browser Sign-In & Sign-Out (/auth/login, /auth/logout) ─
    if (pathname === '/auth/login') {
      if (!authEnabled && method === 'GET') {
        res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      if (!builtInBrowserAuthEnabled || !normalizedAuthToken) {
        sendJson(res, 404, { error: 'Built-in browser sign-in is not enabled on this server.' });
        return;
      }
      const webauthnCtx = passkeyStoreReady ? resolveReqWebAuthn(req) : { supported: false as const, reason: '' };
      const hasPasskeys =
        passkeyStoreReady && webauthnCtx.supported
          ? (await listActivePasskeysSafe()).length > 0
          : false;
      if (method === 'GET' || method === 'HEAD') {
        const nextPath = sanitizeNextPath(url.searchParams.get('next'));
        const existingAuth = await resolveRequestAuth(req, authCtx);
        if (existingAuth.authorized && existingAuth.actorRole === 'owner') {
          res.writeHead(302, { Location: nextPath, 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        const notice =
          url.searchParams.get('signedOut') === '1' ? 'You have been signed out.' : undefined;
        sendLoginHtml(req, res, 200, { nextPath, ...(notice ? { notice } : {}), hasPasskeys });
        return;
      }
      if (method === 'POST') {
        const payload = await readLoginBody(req);
        const nextPath = sanitizeNextPath(payload.next);
        const jsonMode = wantsJsonResponse(req);
        const clientKey = extractClientRateLimitKey(req, trustProxy);
        const limit = authRateLimiter.check(clientKey);
        if (!limit.allowed) {
          const msg = `Too many failed sign-in attempts. Wait ${limit.retryAfterSec} seconds and try again.`;
          if (jsonMode) {
            res.writeHead(429, {
              'Content-Type': 'application/json; charset=utf-8',
              'Retry-After': String(limit.retryAfterSec),
              'Cache-Control': 'no-store',
            });
            res.end(JSON.stringify({ error: msg, retryAfterSec: limit.retryAfterSec }));
            return;
          }
          sendLoginHtml(
            req,
            res,
            429,
            { nextPath, remember: payload.remember, error: msg, hasPasskeys },
            { 'Retry-After': String(limit.retryAfterSec) },
          );
          return;
        }
        const candidate = payload.accessKey.trim();
        if (!candidate || !constantTimeTokenEquals(candidate, normalizedAuthToken)) {
          authRateLimiter.recordFailure(clientKey);
          const msg = 'Invalid access key. Check your token and try again.';
          if (jsonMode) {
            sendJson(res, 401, { error: msg });
            return;
          }
          sendLoginHtml(req, res, 401, {
            nextPath,
            remember: payload.remember,
            error: msg,
            hasPasskeys,
          });
          return;
        }
        authRateLimiter.reset(clientKey);
        const minted = mintOwnerSessionCookie(normalizedAuthToken, {
          remember: payload.remember,
          secure: isSecureRequest(req),
        });
        if (jsonMode) {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Set-Cookie': minted.cookieHeader,
          });
          res.end(JSON.stringify({ ok: true, redirectTo: nextPath }));
          return;
        }
        res.writeHead(303, {
          Location: nextPath,
          'Cache-Control': 'no-store',
          'Set-Cookie': minted.cookieHeader,
        });
        res.end();
        return;
      }
      res.writeHead(405, {
        Allow: 'GET, POST',
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({ error: 'Method not allowed; use GET or POST /auth/login' }));
      return;
    }

    if (pathname === '/auth/logout') {
      if (!builtInBrowserAuthEnabled || !normalizedAuthToken) {
        sendJson(res, 404, { error: 'Built-in browser sign-in is not enabled on this server.' });
        return;
      }
      if (method !== 'POST') {
        res.writeHead(405, {
          Allow: 'POST',
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify({ error: 'Method not allowed; use POST /auth/logout' }));
        return;
      }
      const secure = isSecureRequest(req);
      // Do not skip in-memory-revoked cookies here so retries after a transient persistence failure
      // stay idempotent and complete durable revocation + SSE cleanup.
      const existing = verifyOwnerSessionCookie(req, normalizedAuthToken, {
        secure,
      });
      if (existing.valid) {
        await persistRevokedNonce(existing.nonce, existing.expSec);
        sseHub.disconnectSession(existing.nonce);
      }
      const clearCookies = clearOwnerSessionCookies(normalizedAuthToken, secure);
      if (wantsJsonResponse(req)) {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Set-Cookie': clearCookies,
        });
        res.end(JSON.stringify({ ok: true, redirectTo: '/auth/login?signedOut=1' }));
        return;
      }
      res.writeHead(303, {
        Location: '/auth/login?signedOut=1',
        'Cache-Control': 'no-store',
        'Set-Cookie': clearCookies,
      });
      res.end();
      return;
    }

    // ── Public Pre-Login WebAuthn Passkey Assertion Routes ──────────────────
    if (pathname === '/auth/passkey/options') {
      if (!passkeyStoreReady || !normalizedAuthToken) {
        sendJson(res, 404, { error: 'Passkey sign-in is not enabled on this server.' });
        return;
      }
      if (method !== 'POST') {
        res.writeHead(405, {
          Allow: 'POST',
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify({ error: 'Method not allowed; use POST /auth/passkey/options' }));
        return;
      }
      const clientKey = extractClientRateLimitKey(req, trustProxy);
      const optLimit = passkeyOptionsLimiter.check(clientKey);
      if (!optLimit.allowed) {
        res.writeHead(429, {
          'Content-Type': 'application/json; charset=utf-8',
          'Retry-After': String(optLimit.retryAfterSec),
          'Cache-Control': 'no-store',
        });
        res.end(
          JSON.stringify({
            error: `Too many passkey requests. Wait ${optLimit.retryAfterSec} seconds and try again.`,
            retryAfterSec: optLimit.retryAfterSec,
          }),
        );
        return;
      }
      const limit = authRateLimiter.check(clientKey);
      if (!limit.allowed) {
        res.writeHead(429, {
          'Content-Type': 'application/json; charset=utf-8',
          'Retry-After': String(limit.retryAfterSec),
          'Cache-Control': 'no-store',
        });
        res.end(
          JSON.stringify({
            error: `Too many failed sign-in attempts. Wait ${limit.retryAfterSec} seconds and try again.`,
            retryAfterSec: limit.retryAfterSec,
          }),
        );
        return;
      }
      passkeyOptionsLimiter.recordFailure(clientKey);
      await readJsonObjectBody(req, {
        requireJsonContentType: false,
        maxBytes: MAX_PASSKEY_JSON_BODY_BYTES,
      });
      const ctx = resolveReqWebAuthn(req);
      if (!ctx.supported) {
        sendJson(res, 400, { error: ctx.reason });
        return;
      }
      const passkeys = await listActivePasskeys();
      if (passkeys.length === 0) {
        sendJson(res, 404, { error: 'No passkeys are registered for this workspace.' });
        return;
      }
      const issued = webauthnChallenges.issue({
        kind: 'login',
        rpId: ctx.context.rpId,
        expectedOrigin: ctx.context.origin,
      });
      sendJson(res, 200, {
        challengeId: issued.challengeId,
        options: {
          challenge: issued.challenge,
          rpId: ctx.context.rpId,
          timeout: 60_000,
          userVerification: 'preferred',
          allowCredentials: passkeys.map((pk) => ({
            type: 'public-key' as const,
            id: pk.credentialId,
            ...(pk.transports.length > 0 ? { transports: pk.transports } : {}),
          })),
        },
      });
      return;
    }

    if (pathname === '/auth/passkey/verify') {
      if (!passkeyStoreReady || !normalizedAuthToken) {
        sendJson(res, 404, { error: 'Passkey sign-in is not enabled on this server.' });
        return;
      }
      if (method !== 'POST') {
        res.writeHead(405, {
          Allow: 'POST',
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify({ error: 'Method not allowed; use POST /auth/passkey/verify' }));
        return;
      }
      const clientKey = extractClientRateLimitKey(req, trustProxy);
      const limit = authRateLimiter.check(clientKey);
      if (!limit.allowed) {
        res.writeHead(429, {
          'Content-Type': 'application/json; charset=utf-8',
          'Retry-After': String(limit.retryAfterSec),
          'Cache-Control': 'no-store',
        });
        res.end(
          JSON.stringify({
            error: `Too many failed sign-in attempts. Wait ${limit.retryAfterSec} seconds and try again.`,
            retryAfterSec: limit.retryAfterSec,
          }),
        );
        return;
      }
      let rawBody: Record<string, unknown>;
      try {
        rawBody = await readJsonObjectBody(req, { maxBytes: MAX_PASSKEY_JSON_BODY_BYTES });
      } catch (err) {
        authRateLimiter.recordFailure(clientKey);
        throw err;
      }
      const challengeId = typeof rawBody['challengeId'] === 'string' ? rawBody['challengeId'] : '';
      const remember = rawBody['remember'] === undefined ? true : Boolean(rawBody['remember']);
      const nextPath = sanitizeNextPath(typeof rawBody['next'] === 'string' ? rawBody['next'] : '/');
      const cred =
        rawBody['credential'] && typeof rawBody['credential'] === 'object'
          ? (rawBody['credential'] as Record<string, unknown>)
          : null;
      const resp =
        cred?.['response'] && typeof cred['response'] === 'object'
          ? (cred['response'] as Record<string, unknown>)
          : null;

      const consumed = webauthnChallenges.consume(challengeId, 'login');
      if (!consumed) {
        authRateLimiter.recordFailure(clientKey);
        sendJson(res, 401, {
          error: 'Passkey sign-in challenge expired or invalid. Please try again.',
        });
        return;
      }

      const rawId = typeof cred?.['rawId'] === 'string' ? cred['rawId'] : '';
      const credId = rawId || (typeof cred?.['id'] === 'string' ? cred['id'] : '');
      const clientDataJSON =
        typeof resp?.['clientDataJSON'] === 'string' ? resp['clientDataJSON'] : '';
      const authenticatorData =
        typeof resp?.['authenticatorData'] === 'string' ? resp['authenticatorData'] : '';
      const signature = typeof resp?.['signature'] === 'string' ? resp['signature'] : '';

      if (!credId || !clientDataJSON || !authenticatorData || !signature) {
        authRateLimiter.recordFailure(clientKey);
        sendJson(res, 400, { error: 'Incomplete WebAuthn assertion payload.' });
        return;
      }

      const stored = await store.getPasskeyByCredentialId!(credId);
      if (!stored || !isPasskeyBoundToCurrentOwnerKey(stored)) {
        authRateLimiter.recordFailure(clientKey);
        sendJson(res, 401, { error: 'Passkey not recognized for this workspace.' });
        return;
      }

      let verified;
      try {
        verified = verifyPasskeyAuthentication({
          expectedChallenge: consumed.challenge,
          expectedOrigin: consumed.expectedOrigin,
          expectedRpId: consumed.rpId,
          storedCredential: stored,
          rawId: credId,
          clientDataJSON,
          authenticatorData,
          signature,
        });
      } catch (err) {
        authRateLimiter.recordFailure(clientKey);
        if (err instanceof WebAuthnError) {
          sendJson(res, err.statusCode, { error: err.message });
          return;
        }
        throw err;
      }

      await store.updatePasskeyUsage!(
        stored.id,
        verified.newSignCount,
        new Date().toISOString(),
        verified.backedUp,
      );
      authRateLimiter.reset(clientKey);
      passkeyOptionsLimiter.reset(clientKey);
      const minted = mintOwnerSessionCookie(normalizedAuthToken, {
        remember,
        secure: isSecureRequest(req),
      });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Set-Cookie': minted.cookieHeader,
      });
      res.end(JSON.stringify({ ok: true, redirectTo: nextPath }));
      return;
    }

    // ── Dedicated signed PUT route for staged large report HTML uploads ─────
    const reportUploadRouteMatch = pathname.match(/^\/api\/report-uploads\/([^/]+)$/);
    if (reportUploadRouteMatch && method === 'PUT') {
      const utValues = url.searchParams.getAll('ut');
      const rawUt = utValues.length === 1 ? utValues[0] : null;
      if (!rawUt) {
        sendUnauthorized(req, res, pathname, url, false);
        return;
      }
      let uploadId: string;
      try {
        uploadId = decodeURIComponent(reportUploadRouteMatch[1]!);
      } catch {
        sendUnauthorized(req, res, pathname, url, false);
        return;
      }
      const rawContentType = Array.isArray(req.headers['content-type'])
        ? req.headers['content-type'][0]
        : req.headers['content-type'];
      const rawContentLengthHeader = Array.isArray(req.headers['content-length'])
        ? req.headers['content-length'][0]
        : req.headers['content-length'];
      let parsedContentLength: number | undefined;
      if (rawContentLengthHeader !== undefined && rawContentLengthHeader.trim() !== '') {
        if (!/^\d+$/.test(rawContentLengthHeader.trim())) {
          throw new PharosStoreError('Invalid Content-Length header.', 400);
        }
        parsedContentLength = Number(rawContentLengthHeader.trim());
      }
      let disconnectedEarly = req.destroyed || req.readableAborted;
      const markDisconnected = () => {
        if (!req.readableEnded) disconnectedEarly = true;
      };
      req.once('aborted', markDisconnected);
      req.once('close', markDisconnected);

      const lease = await reportUploadStore.verifyAndBeginUpload({
        uploadId,
        token: rawUt,
        ...(rawContentType !== undefined ? { contentType: rawContentType } : {}),
        ...(parsedContentLength !== undefined ? { contentLength: parsedContentLength } : {}),
      });
      req.removeListener('aborted', markDisconnected);
      req.removeListener('close', markDisconnected);

      if (disconnectedEarly) {
        await reportUploadStore.abortUpload(lease);
        throw new PharosStoreError('Upload stream closed before completion.', 400);
      }

      try {
        const rawBytes = await readReportUploadStream(req, {
          expectedByteLength: lease.byteLength,
          maxBytes: MAX_REPORT_UPLOAD_BYTES,
        });
        const completed = await reportUploadStore.completeUpload(lease, rawBytes);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(
          JSON.stringify({
            status: 'uploaded',
            htmlUploadId: completed.uploadId,
            byteLength: completed.byteLength,
            sha256: completed.sha256,
            published: false,
          }),
        );
        return;
      } catch (err) {
        await reportUploadStore.abortUpload(lease);
        throw err;
      }
    }

    let authenticatedMethod: 'cookie' | 'header' | 'custom' | 'none' = 'none';
    let authenticatedSessionNonce: string | undefined;
    let authenticatedSessionExpSec: number | undefined;
    if (!isHealth && !verifiedMediaGrantFileId && !verifiedUploadGrant) {
      const authResult = await resolveRequestAuth(req, authCtx);
      if (!authResult.authorized) {
        sendUnauthorized(req, res, pathname, url, isMcp);
        return;
      }
      if (!isMcp && authResult.actorRole !== 'owner') {
        sendForbidden(
          res,
          false,
          'Forbidden: MCP credentials are restricted to /mcp and cannot access owner UI or REST routes.',
        );
        return;
      }
      authenticatedMethod = authResult.authMethod ?? 'none';
      authenticatedSessionNonce = authResult.sessionNonce;
      authenticatedSessionExpSec = authResult.sessionExpSec;
    }

    if (reportUploadRouteMatch) {
      res.writeHead(405, {
        Allow: 'PUT',
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({ error: 'Method not allowed; use PUT /api/report-uploads/:uploadId?ut=...' }));
      return;
    }

    // ── MCP Streamable HTTP endpoint (/mcp) ─────────────────────────────────
    if (isMcp) {
      if (method !== 'POST') {
        res.writeHead(405, { Allow: 'POST', 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            error: { code: -32000, message: 'Method not allowed; use POST /mcp' },
            id: null,
          }),
        );
        return;
      }

      if (req.headers['content-type'] !== undefined && !isJsonMediaType(req.headers['content-type'])) {
        sendJson(res, 415, {
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: 'Unsupported Media Type: expected Content-Type: application/json',
          },
          id: null,
        });
        return;
      }

      let body: unknown;
      let verifiedProvenance: VerifiedProvenance | undefined;
      if (provenanceConfig) {
        // Verify the Edge signature over the exact raw bytes before anything reads the body.
        const verified = await readProvenanceVerifiedMcpBody(req, method, `${url.pathname}${url.search}`);
        if (!verified.ok) {
          sendProvenanceFailure(res, verified);
          return;
        }
        body = verified.body;
        verifiedProvenance = verified.provenance;
      } else {
        body = await readJsonBody(req, { requireJsonContentType: false });
      }
      assertJsonContentType(req);
      const connectingClient = initializeClientName(body);
      if (connectingClient !== undefined) {
        if (hasCustomAgentConnection && store.recordAgentConnection) {
          try {
            await store.recordAgentConnection(connectingClient);
          } catch {
            // Best-effort tracking; never fail MCP initialize on connection-log write error
          }
        } else if (store.paths?.homeDir) {
          recordAgentConnection(store.paths.homeDir, connectingClient);
        } else {
          fallbackAgentConnection = {
            lastConnectedAt: new Date().toISOString(),
            client: connectingClient,
          };
        }
        sseHub.broadcast('agent_connected');
      }
      const mcpOrigin = resolveReportMediaOrigin(req);
      const mcpServer = createPharosMcpServer(
        store,
        (reason, meta) => {
          sseHub.broadcast(reason, meta);
        },
        {
          allowSourcePath: allowNetworkSourcePath,
          importRoots,
          cloudMode,
          maxUploadBytes: maxBinaryUploadBytes,
          disableReportFields,
          ...(verifiedProvenance
            ? {
                provenance: {
                  grantId: verifiedProvenance.grantId,
                  agentIdentity: verifiedProvenance.agentIdentity,
                },
              }
            : {}),
          ...(store.writeStoredFileContent
            ? {
                mintFileUploadUrl: ({ id, projectId }) => {
                  const path = `/api/files/${encodeURIComponent(id)}/content`;
                  const base = mcpOrigin ? `${mcpOrigin}${path}` : path;
                  if (!authEnabled || (!cloudMode && authScope === 'mcp' && !customAuth)) {
                    return { uploadUrl: base, uploadAuthMode: 'none' as const };
                  }
                  const minted = mintFileUploadToken(
                    id,
                    projectId,
                    Math.floor(Date.now() / 1000),
                  );
                  if (!minted) {
                    return {
                      uploadUrl: null,
                      uploadAuthMode: 'unavailable' as const,
                      uploadError:
                        'Too many pending signed uploads are active right now; retry attach_file shortly.',
                    };
                  }
                  return {
                    uploadUrl: `${base}?ut=${minted.token}`,
                    uploadExpiresAt: minted.expiresAt,
                    uploadAuthMode: 'signed_url' as const,
                  };
                },
              }
            : {}),
          ...(typeof store.inspectPublishTarget === 'function' &&
          typeof store.publishDocumentWithPrecondition === 'function'
            ? {
                reportUploads: {
                  store: reportUploadStore,
                  buildUploadUrl: (uploadId, token) => {
                    const path = `/api/report-uploads/${encodeURIComponent(uploadId)}?ut=${encodeURIComponent(token)}`;
                    return mcpOrigin ? `${mcpOrigin}${path}` : path;
                  },
                },
              }
            : {}),
        },
      );
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });
      res.on('close', () => {
        void transport.close();
        void mcpServer.close();
      });
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, body);
      return;
    }

    // Shared framed HTML responder for both live `/reports/:docId` and historical `/reports/:docId/revisions/:revNum`
    const sendFramedReportHtml = async (
      docId: string,
      docProjectId: string | undefined,
      title: string,
      html: string,
    ): Promise<void> => {
      const mediaOrigin = resolveReportMediaOrigin(req);
      const reportCspHeader = buildReportCspHeader(options.reportFrameAncestors, mediaOrigin);
      const displayHtml = prepareReportForDisplay(html, title, {
        ...(mediaOrigin ? { mediaOrigin } : {}),
      });
      const framedHtml = await signReportMediaForDoc(displayHtml, docId, docProjectId);
      await sendBodyMaybeGzip(
        req,
        res,
        200,
        {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': reportCspHeader,
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Cache-Control': 'no-store',
        },
        framedHtml,
      );
    };

    // ── Sandboxed CSP Visual Report Revision Route (/reports/:docId/revisions/:revNum) ──
    const reportRevisionMatch = pathname.match(/^\/reports\/([^/]+)\/revisions\/([^/]+)$/);
    if (reportRevisionMatch && method === 'GET') {
      if (!store.getDocumentRevisionHtml) {
        sendJson(res, 501, {
          error: 'Report revision history is not supported by this storage adapter',
        });
        return;
      }
      let docId: string;
      try {
        docId = decodeURIComponent(reportRevisionMatch[1]!);
      } catch {
        throw new PharosStoreError('Invalid percent-encoding in document ID', 400);
      }
      const rawRev = reportRevisionMatch[2]!.trim();
      if (!/^\d+$/.test(rawRev)) {
        throw new PharosStoreError('Revision number must be a positive integer', 400);
      }
      const revNum = Number.parseInt(rawRev, 10);
      if (!Number.isSafeInteger(revNum) || revNum < 1) {
        throw new PharosStoreError('Revision number must be a positive integer', 400);
      }
      const { title, html, projectId } = await store.getDocumentRevisionHtml(docId, revNum);
      await sendFramedReportHtml(docId, projectId, title, html);
      return;
    }

    // ── Sandboxed CSP Visual Report Route (/reports/:docId) ─────────────────
    const reportMatch = pathname.match(/^\/reports\/([^/]+)$/);
    if (reportMatch && method === 'GET') {
      let docId: string;
      try {
        docId = decodeURIComponent(reportMatch[1]!);
      } catch {
        throw new PharosStoreError('Invalid percent-encoding in document ID', 400);
      }
      // Bind live iframe loads to an exact revision when `?rev=<n>` is provided so a
      // concurrent publish cannot apply an older revision diff onto newer HTML.
      const rawRevParam = url.searchParams.get('rev');
      let title: string;
      let html: string;
      let docProjectId: string | undefined;
      if (rawRevParam !== null && rawRevParam.trim() !== '') {
        if (!/^\d+$/.test(rawRevParam.trim())) {
          throw new PharosStoreError('rev must be a positive integer', 400);
        }
        const revNum = Number.parseInt(rawRevParam.trim(), 10);
        if (!Number.isSafeInteger(revNum) || revNum < 1) {
          throw new PharosStoreError('rev must be a positive integer', 400);
        }
        if (!store.getDocumentRevisionHtml) {
          sendJson(res, 501, {
            error: 'Report revision history is not supported by this storage adapter',
          });
          return;
        }
        // Never silently substitute latest HTML when an explicit revision is missing/pruned
        const snap = await store.getDocumentRevisionHtml(docId, revNum);
        title = snap.title;
        html = snap.html;
        docProjectId = snap.projectId;
      } else {
        const latest = await store.getDocumentHtml(docId);
        title = latest.title;
        html = latest.html;
        docProjectId = latest.projectId;
      }
      await sendFramedReportHtml(docId, docProjectId, title, html);
      return;
    }

    // ── Health & Live SSE ───────────────────────────────────────────────────
    if (isHealth) {
      let healthOwnerAuthorized = false;
      try {
        const authResult = await resolveRequestAuth(req, authCtx);
        healthOwnerAuthorized = authResult.authorized && authResult.actorRole === 'owner';
      } catch {
        // Keep liveness checks healthy (200 redacted) even if a custom auth hook throws
        healthOwnerAuthorized = false;
      }
      const baseHealth = {
        ok: true,
        version,
        ...(commitSha ? { commitSha } : {}),
        ...(envLabel ? { envLabel } : {}),
        ...(cloudMode ? { cloudMode: true } : {}),
        authRequired: authEnabled,
        ...(authEnabled && !customAuth ? { authScope } : {}),
        ...(builtInBrowserAuthEnabled ? { browserSignIn: true } : {}),
        mcpEndpoint: '/mcp',
        toolCount: MCP_TOOL_NAMES.length,
      };
      if (!healthOwnerAuthorized) {
        sendJson(res, 200, baseHealth);
        return;
      }
      // Where the workspace lives and its saved copies, for the Settings page (read only)
      let storageHealth: StorageHealthSummary | undefined;
      if (store.getStorageHealth) {
        try {
          storageHealth = await store.getStorageHealth();
        } catch {
          // Keep health probe green even if storage metadata is temporarily unavailable
        }
      }

      const paths = cloudMode ? undefined : store.paths;
      const homeDir = cloudMode ? undefined : (storageHealth?.homeDir ?? paths?.homeDir);
      const dbPath = cloudMode ? undefined : (storageHealth?.dbPath ?? paths?.dbPath);
      const filesDir = cloudMode ? undefined : (storageHealth?.filesDir ?? paths?.filesDir);
      const backupsDir = cloudMode ? undefined : (storageHealth?.backupsDir ?? paths?.backupsDir);

      let backupCount: number | undefined = cloudMode ? undefined : storageHealth?.backups?.count;
      let latestBackupAt: string | null | undefined = cloudMode
        ? undefined
        : storageHealth?.backups?.latestAt;
      if (!cloudMode && backupCount === undefined && store.listBackups) {
        backupCount = 0;
        latestBackupAt = null;
        try {
          const backups = await store.listBackups();
          backupCount = backups.length;
          if (backups[0]) {
            try {
              latestBackupAt = statSync(backups[0]).mtime.toISOString();
            } catch {
              latestBackupAt = null;
            }
          }
        } catch {
          // A folder that cannot be read shows as no saved copies
        }
      }

      sendJson(res, 200, {
        ...baseHealth,
        ...(storageHealth?.backend ? { storageBackend: storageHealth.backend } : {}),
        ...(homeDir ? { homeDir } : {}),
        ...(dbPath ? { dbPath } : {}),
        ...(filesDir ? { filesDir } : {}),
        ...(backupsDir ? { backupsDir } : {}),
        ...(backupCount !== undefined
          ? { backupCount, latestBackupAt: latestBackupAt ?? null }
          : {}),
        tools: MCP_TOOL_NAMES,
        sseClients: sseHub.clientCount,
      });
      return;
    }

    if (pathname === '/api/auth/session' && method === 'GET') {
      const webauthnCtx = passkeyStoreReady ? resolveReqWebAuthn(req) : null;
      const passkeyCount = passkeyStoreReady ? (await listActivePasskeysSafe()).length : 0;
      sendJson(res, 200, {
        authRequired: authEnabled,
        browserSignIn: builtInBrowserAuthEnabled,
        authenticatedVia: authenticatedMethod,
        passkeysSupported: Boolean(passkeyStoreReady && webauthnCtx?.supported),
        passkeyCount,
      });
      return;
    }

    // ── Owner-Authenticated Passkey Management (/api/auth/passkeys*) ────────
    if (pathname === '/api/auth/passkeys' && method === 'GET') {
      if (!passkeyStoreReady) {
        sendJson(res, 404, { error: 'Passkeys are not enabled on this server.' });
        return;
      }
      const ctx = resolveReqWebAuthn(req);
      const passkeys = (await listActivePasskeys()).map(toPasskeySummary);
      sendJson(res, 200, {
        supported: ctx.supported,
        ...(ctx.supported ? { rpId: ctx.context.rpId } : { reason: ctx.reason }),
        passkeys,
      });
      return;
    }

    if (pathname === '/api/auth/passkeys/register/options' && method === 'POST') {
      if (!passkeyStoreReady || !normalizedAuthToken) {
        sendJson(res, 404, { error: 'Passkeys are not enabled on this server.' });
        return;
      }
      const clientKey = extractClientRateLimitKey(req, trustProxy);
      const limit = authRateLimiter.check(clientKey);
      if (!limit.allowed) {
        res.writeHead(429, {
          'Content-Type': 'application/json; charset=utf-8',
          'Retry-After': String(limit.retryAfterSec),
          'Cache-Control': 'no-store',
        });
        res.end(
          JSON.stringify({
            error: `Too many failed attempts. Wait ${limit.retryAfterSec} seconds and try again.`,
            retryAfterSec: limit.retryAfterSec,
          }),
        );
        return;
      }
      const rawBody = await readJsonObjectBody(req, { maxBytes: MAX_PASSKEY_JSON_BODY_BYTES });
      const suppliedKey = typeof rawBody['accessKey'] === 'string' ? rawBody['accessKey'].trim() : '';
      if (!suppliedKey || !constantTimeTokenEquals(suppliedKey, normalizedAuthToken)) {
        authRateLimiter.recordFailure(clientKey);
        sendJson(res, 401, {
          error: 'Confirm your workspace access key to register a new passkey.',
        });
        return;
      }
      authRateLimiter.reset(clientKey);
      const ctx = resolveReqWebAuthn(req);
      if (!ctx.supported) {
        sendJson(res, 400, { error: ctx.reason });
        return;
      }
      const existing = await listActivePasskeys();
      if (existing.length >= MAX_REGISTERED_PASSKEYS) {
        sendJson(res, 409, {
          error: `Maximum of ${MAX_REGISTERED_PASSKEYS} passkeys reached. Remove an old passkey first.`,
        });
        return;
      }
      const issued = webauthnChallenges.issue({
        kind: 'register',
        rpId: ctx.context.rpId,
        expectedOrigin: ctx.context.origin,
      });
      sendJson(res, 200, {
        challengeId: issued.challengeId,
        options: {
          challenge: issued.challenge,
          rp: { id: ctx.context.rpId, name: 'Pharos' },
          user: {
            id: deriveOwnerWebAuthnUserHandle(normalizedAuthToken),
            name: 'owner',
            displayName: 'Pharos Owner',
          },
          pubKeyCredParams: [
            { type: 'public-key' as const, alg: COSE_ALG_ES256 },
            { type: 'public-key' as const, alg: COSE_ALG_EDDSA },
            { type: 'public-key' as const, alg: COSE_ALG_RS256 },
          ],
          timeout: 60_000,
          attestation: 'none' as const,
          authenticatorSelection: {
            residentKey: 'preferred' as const,
            userVerification: 'preferred' as const,
          },
          excludeCredentials: existing.map((pk) => ({
            type: 'public-key' as const,
            id: pk.credentialId,
            ...(pk.transports.length > 0 ? { transports: pk.transports } : {}),
          })),
        },
      });
      return;
    }

    if (pathname === '/api/auth/passkeys/register/verify' && method === 'POST') {
      if (!passkeyStoreReady || !normalizedAuthToken) {
        sendJson(res, 404, { error: 'Passkeys are not enabled on this server.' });
        return;
      }
      const rawBody = await readJsonObjectBody(req, { maxBytes: MAX_PASSKEY_JSON_BODY_BYTES });
      const challengeId = typeof rawBody['challengeId'] === 'string' ? rawBody['challengeId'] : '';
      const label = normalizePasskeyLabel(rawBody['label'], 'Passkey');
      const cred =
        rawBody['credential'] && typeof rawBody['credential'] === 'object'
          ? (rawBody['credential'] as Record<string, unknown>)
          : null;
      const resp =
        cred?.['response'] && typeof cred['response'] === 'object'
          ? (cred['response'] as Record<string, unknown>)
          : null;

      const consumed = webauthnChallenges.consume(challengeId, 'register');
      if (!consumed) {
        sendJson(res, 400, {
          error: 'Passkey registration challenge expired or invalid. Please try again.',
        });
        return;
      }

      const existing = await listActivePasskeys();
      if (existing.length >= MAX_REGISTERED_PASSKEYS) {
        sendJson(res, 409, {
          error: `Maximum of ${MAX_REGISTERED_PASSKEYS} passkeys reached. Remove an old passkey first.`,
        });
        return;
      }

      const rawId = typeof cred?.['rawId'] === 'string' ? cred['rawId'] : undefined;
      const clientDataJSON =
        typeof resp?.['clientDataJSON'] === 'string' ? resp['clientDataJSON'] : '';
      const attestationObject =
        typeof resp?.['attestationObject'] === 'string' ? resp['attestationObject'] : '';
      if (!clientDataJSON || !attestationObject) {
        sendJson(res, 400, { error: 'Incomplete WebAuthn registration payload.' });
        return;
      }

      const verified = verifyPasskeyRegistration({
        expectedChallenge: consumed.challenge,
        expectedOrigin: consumed.expectedOrigin,
        expectedRpId: consumed.rpId,
        ...(rawId ? { rawId } : {}),
        clientDataJSON,
        attestationObject,
        transports: resp?.['transports'],
      });
      const created = await store.createPasskey!({
        credentialId: verified.credentialId,
        label,
        publicKeySpki: verified.publicKeySpki,
        coseAlg: verified.coseAlg,
        signCount: verified.signCount,
        transports: verified.transports,
        aaguid: verified.aaguid,
        backedUp: verified.backedUp,
        ownerKeyHash: currentOwnerPasskeyTag,
      });
      sendJson(res, 201, { passkey: toPasskeySummary(created) });
      return;
    }

    const passkeyIdMatch = pathname.match(/^\/api\/auth\/passkeys\/([^/]+)$/);
    if (passkeyIdMatch && method === 'PATCH') {
      if (!passkeyStoreReady) {
        sendJson(res, 404, { error: 'Passkeys are not enabled on this server.' });
        return;
      }
      const passkeyId = decodeURIComponent(passkeyIdMatch[1]!);
      const rawBody = await readJsonObjectBody(req, { maxBytes: MAX_PASSKEY_JSON_BODY_BYTES });
      const label = normalizePasskeyLabel(rawBody['label'], '');
      if (!label) {
        sendJson(res, 400, { error: 'Passkey label cannot be empty.' });
        return;
      }
      const updated = await store.renamePasskey!(passkeyId, label);
      sendJson(res, 200, { passkey: toPasskeySummary(updated) });
      return;
    }

    if (passkeyIdMatch && method === 'DELETE') {
      if (!passkeyStoreReady) {
        sendJson(res, 404, { error: 'Passkeys are not enabled on this server.' });
        return;
      }
      const passkeyId = decodeURIComponent(passkeyIdMatch[1]!);
      const deleted = await store.deletePasskey!(passkeyId);
      sendJson(res, 200, deleted);
      return;
    }

    if (pathname === '/api/agent-connection' && method === 'GET') {
      if (hasCustomAgentConnection && store.readAgentConnection) {
        try {
          sendJson(res, 200, await store.readAgentConnection());
        } catch {
          sendJson(res, 200, { lastConnectedAt: null, client: null });
        }
        return;
      }
      if (store.paths?.homeDir) {
        sendJson(res, 200, readAgentConnection(store.paths.homeDir));
        return;
      }
      sendJson(res, 200, fallbackAgentConnection);
      return;
    }

    if (pathname === '/api/local-agents' && method === 'GET') {
      if (!isLoopbackLocalSetupAllowed(req)) {
        sendJson(res, 200, { available: false, detected: [], configured: [], hooks: {} });
        return;
      }
      const summary = inspectLocalAgentSetup();
      sendJson(res, 200, { available: true, ...summary });
      return;
    }

    if (pathname === '/api/local-agents/connect' && method === 'POST') {
      if (!isLoopbackLocalSetupAllowed(req)) {
        sendJson(res, 403, {
          error: 'Local agent auto-connect is only available on loopback local Pharos instances.',
        });
        return;
      }
      assertEmptyOrJsonContentType(req);
      const rawBody = (await readJsonBody(req)) as { agents?: unknown };
      let requestedAgents: SupportedAgentClient[] | undefined;
      if (rawBody?.agents !== undefined) {
        if (!Array.isArray(rawBody.agents)) {
          sendJson(res, 400, { error: 'agents must be an array of supported client names.' });
          return;
        }
        if (rawBody.agents.length === 0) {
          sendJson(res, 400, { error: 'agents cannot be empty.' });
          return;
        }
        const allowed = new Set<string>(SUPPORTED_AGENT_CLIENTS);
        const invalid = rawBody.agents.filter((a) => typeof a !== 'string' || !allowed.has(a));
        if (invalid.length > 0) {
          sendJson(res, 400, { error: `Unsupported agent client(s): ${invalid.join(', ')}` });
          return;
        }
        requestedAgents = [...new Set(rawBody.agents as SupportedAgentClient[])];
      }
      const before = inspectLocalAgentSetup();
      const detectedSet = new Set(before.detected);
      const configuredSet = new Set(before.configured);
      // Only wire detected, unconfigured clients so undetected clients are never scaffolded and
      // existing remote/custom MCP URLs are never clobbered.
      const targetClients = (requestedAgents ?? before.detected).filter(
        (c) => detectedSet.has(c) && !configuredSet.has(c),
      );
      if (targetClients.length === 0) {
        sendJson(res, 200, {
          ok: true,
          available: true,
          connected: [],
          ...before,
        });
        return;
      }
      const hostForUrl = boundHost.includes(':') ? `[${boundHost}]` : boundHost;
      const localMcpUrl = `http://${hostForUrl}:${boundPort}/mcp`;
      const result = runSetupCommand({
        agents: targetClients,
        url: localMcpUrl,
        writeOut: () => undefined,
      });
      const summary = inspectLocalAgentSetup();
      sendJson(res, 200, {
        ok: true,
        available: true,
        connected: result.targetClients,
        ...summary,
      });
      return;
    }

    if (pathname === '/api/events' && method === 'GET') {
      sseHub.attach(res, {
        ...(authenticatedSessionNonce ? { sessionNonce: authenticatedSessionNonce } : {}),
        ...(authenticatedSessionExpSec !== undefined
          ? { expiresAtSec: authenticatedSessionExpSec }
          : {}),
      });
      return;
    }

    // ── Workspace Snapshot (slim by default; pass ?includeHtml=1 or ?slim=0 for full HTML) ──
    if (pathname === '/api/workspace' && method === 'GET') {
      const includeHtmlParam = url.searchParams.get('includeHtml');
      const slimParam = url.searchParams.get('slim');
      const wantFullHtml =
        includeHtmlParam === '1' ||
        includeHtmlParam === 'true' ||
        slimParam === '0' ||
        slimParam === 'false';
      const slim = !wantFullHtml;
      const rawWs = await store.getWorkspace(slim ? { slim: true } : undefined);
      const slimmed = slim ? slimWorkspaceFallback(rawWs) : rawWs;
      // Withhold revisionNumber when the storage adapter omits getDocumentRevisionHtml so the web
      // reader loads `/reports/:docId` directly instead of requesting `?rev=<n>` (which returns 501).
      const payload = store.getDocumentRevisionHtml
        ? slimmed
        : {
            ...slimmed,
            documents: slimmed.documents.map(({ revisionNumber: _r, lastViewedRevision: _lvr, ...rest }) => rest),
          };
      await sendJson(res, 200, payload, req);
      return;
    }

    // ── Report Revisions & Structural Diff (HTTP-only, never MCP) ───────────
    const docRevisionsMatch = pathname.match(/^\/api\/documents\/([^/]+)\/revisions$/);
    if (docRevisionsMatch && method === 'GET') {
      if (!store.listDocumentRevisions) {
        sendJson(res, 501, {
          error: 'Report revision history is not supported by this storage adapter',
        });
        return;
      }
      let docId: string;
      try {
        docId = decodeURIComponent(docRevisionsMatch[1]!);
      } catch {
        throw new PharosStoreError('Invalid percent-encoding in document ID', 400);
      }
      await sendJson(res, 200, await store.listDocumentRevisions(docId), req);
      return;
    }

    const docDiffMatch = pathname.match(/^\/api\/documents\/([^/]+)\/diff$/);
    if (docDiffMatch && method === 'GET') {
      if (!store.getDocumentRevisionDiff) {
        sendJson(res, 501, {
          error: 'Report revision diff is not supported by this storage adapter',
        });
        return;
      }
      let docId: string;
      try {
        docId = decodeURIComponent(docDiffMatch[1]!);
      } catch {
        throw new PharosStoreError('Invalid percent-encoding in document ID', 400);
      }
      const parseRevParam = (name: string): number | undefined => {
        const raw = url.searchParams.get(name);
        if (raw === null || raw.trim() === '') return undefined;
        if (!/^\d+$/.test(raw.trim())) {
          throw new PharosStoreError(`${name} must be a positive integer`, 400);
        }
        const parsed = Number.parseInt(raw.trim(), 10);
        if (!Number.isSafeInteger(parsed) || parsed < 1) {
          throw new PharosStoreError(`${name} must be a positive integer`, 400);
        }
        return parsed;
      };
      const fromRevision = parseRevParam('from');
      const toRevision = parseRevParam('to');
      const allowFallback = url.searchParams.get('fallback') === '1';
      await sendJson(
        res,
        200,
        await store.getDocumentRevisionDiff(docId, {
          ...(fromRevision !== undefined ? { fromRevision } : {}),
          ...(toRevision !== undefined ? { toRevision } : {}),
          ...(allowFallback ? { allowFallback: true } : {}),
        }),
        req,
      );
      return;
    }

    // ── Single Document Fetch (on-demand full HTML + metadata) ──────────────
    const docGetMatch = pathname.match(/^\/api\/documents\/([^/]+)$/);
    if (docGetMatch && method === 'GET') {
      const docId = decodeURIComponent(docGetMatch[1]!);
      let document: PharosDocument;
      if (store.getDocument) {
        document = await store.getDocument(docId);
      } else {
        const ws = await store.getWorkspace();
        const found = ws.documents.find((d) => d.id === docId);
        if (!found) {
          throw new PharosStoreError(`Document not found: ${docId}`, 404);
        }
        const html = found.html || (await store.getDocumentHtml(docId)).html;
        const boardBlock = extractBoardBlockFromHtml(html);
        const hasBoard = found.kind === 'board' || boardBlock !== null;
        document = {
          ...found,
          html,
          htmlOmitted: undefined,
          htmlHash: found.htmlHash ?? hashReportHtml(html),
          sectionTitles: found.sectionTitles ?? extractReportSectionTitles(html),
          ...(hasBoard ? { hasBoard: true } : {}),
          ...(boardBlock ? { boardJson: boardBlock } : {}),
        };
      }
      const safeDocument = store.getDocumentRevisionHtml
        ? document
        : (({ revisionNumber: _r, lastViewedRevision: _lvr, ...rest }) => rest)(document);
      await sendJson(res, 200, { document: safeDocument }, req);
      return;
    }

    // ── Item Comments ───────────────────────────────────────────────────────
    const itemCommentMatch = pathname.match(/^\/api\/items\/([^/]+)\/comments$/);
    if (itemCommentMatch && method === 'POST') {
      const itemId = decodeURIComponent(itemCommentMatch[1]!);
      const body = await readJsonBody(req);
      const { comment, projectId } = await store.addItemComment(itemId, body as never, 'owner');
      sseHub.broadcast('item_comment_created', { projectId, entityId: comment.id });
      sendJson(res, 201, { comment });
      return;
    }

    const docCommentMatch = pathname.match(/^\/api\/documents\/([^/]+)\/comments$/);
    if (docCommentMatch && method === 'POST') {
      const docId = decodeURIComponent(docCommentMatch[1]!);
      const body = await readJsonBody(req);
      const { comment, projectId } = await store.addDocumentComment(docId, body as never, 'owner');
      sseHub.broadcast('document_comment_created', { projectId, entityId: comment.id });
      sendJson(res, 201, { comment });
      return;
    }

    const decisionCommentMatch = pathname.match(/^\/api\/decisions\/([^/]+)\/comments$/);
    if (decisionCommentMatch && method === 'POST') {
      const decisionId = decodeURIComponent(decisionCommentMatch[1]!);
      const body = await readJsonBody(req);
      const { comment, projectId } = await store.addDecisionComment(
        decisionId,
        body as never,
        'owner',
      );
      sseHub.broadcast('decision_comment_created', { projectId, entityId: comment.id });
      sendJson(res, 201, { comment });
      return;
    }

    const resolveCommentMatch = pathname.match(/^\/api\/comments\/([^/]+)\/resolve$/);
    if (resolveCommentMatch && method === 'POST') {
      let commentId: string;
      try {
        commentId = decodeURIComponent(resolveCommentMatch[1]!);
      } catch {
        throw new PharosStoreError('Invalid percent-encoding in comment ID', 400);
      }
      const body = await readJsonBody(req);
      const resolved = await store.resolveComment(commentId, body as never, 'owner');
      sseHub.broadcast('comment_resolved', {
        projectId: resolved.projectId,
        entityId: resolved.commentId,
      });
      sendJson(res, 200, { resolved });
      return;
    }

    const updateCommentMatch = pathname.match(/^\/api\/comments\/([^/]+)$/);
    if (updateCommentMatch && method === 'PATCH') {
      if (!store.updateComment) {
        sendJson(res, 501, {
          error: 'Comment editing is not supported by this storage adapter',
        });
        return;
      }
      let commentId: string;
      try {
        commentId = decodeURIComponent(updateCommentMatch[1]!);
      } catch {
        throw new PharosStoreError('Invalid percent-encoding in comment ID', 400);
      }
      assertEmptyOrJsonContentType(req);
      const body = await readJsonBody(req);
      const updated = await store.updateComment(commentId, body as never, 'owner');
      sseHub.broadcast('comment_updated', {
        projectId: updated.projectId,
        entityId: updated.commentId,
      });
      sendJson(res, 200, { updated });
      return;
    }

    // ── Inbox Query (requests, decisions, ready tasks, addressed notes) ─────
    if (pathname === '/api/inbox' && method === 'GET') {
      const options = ListInboxInputSchema.parse({
        projectId: url.searchParams.get('projectId') || undefined,
        forAgent: url.searchParams.get('forAgent') || undefined,
        readyScope: url.searchParams.get('readyScope') ?? undefined,
        includeResolved: url.searchParams.get('includeResolved') === 'true',
      });
      await sendJson(res, 200, await store.listInbox(options), req);
      return;
    }

    // ── Cross-Project Global Full-Text Search (REST API only) ───────────────
    if (pathname === '/api/search' && method === 'GET') {
      if (!store.searchWorkspace) {
        sendJson(res, 501, {
          error: 'Workspace search is not supported by this storage adapter',
        });
        return;
      }
      const parsed = parseSearchQueryParams(url.searchParams);
      if (!parsed.ok) {
        throw new PharosStoreError(parsed.error, 400);
      }
      await sendJson(res, 200, await store.searchWorkspace(parsed.value), req);
      return;
    }

    // ── Report Requests ─────────────────────────────────────────────────────
    if (pathname === '/api/requests' && method === 'POST') {
      const body = await readJsonBody(req);
      const created = await store.createRequest(body as never);
      sseHub.broadcast('request_created', { projectId: created.projectId, entityId: created.id });
      sendJson(res, 201, { request: created });
      return;
    }

    const reqIdMatch = pathname.match(/^\/api\/requests\/([^/]+)$/);
    if (reqIdMatch && method === 'DELETE') {
      const requestId = decodeURIComponent(reqIdMatch[1]!);
      const dismissed = await store.dismissRequest(requestId);
      sseHub.broadcast('request_dismissed', {
        projectId: dismissed.projectId,
        entityId: dismissed.id,
      });
      sendJson(res, 200, { request: dismissed });
      return;
    }

    // ── Decisions ───────────────────────────────────────────────────────────
    const decActionMatch = pathname.match(
      /^\/api\/decisions\/([^/]+)\/(answer|defer|decline|reopen)$/,
    );
    if (decActionMatch && method === 'POST') {
      const decisionId = decodeURIComponent(decActionMatch[1]!);
      const action = decActionMatch[2]!;
      const body = await readJsonBody(req);
      const updated =
        action === 'answer'
          ? await store.answerDecision(decisionId, body as never)
          : action === 'defer'
            ? await store.deferDecision(decisionId, body as never)
            : action === 'decline'
              ? await store.declineDecision(decisionId, body as never)
              : await store.reopenDecision(decisionId);
      sseHub.broadcast(`decision_${action}`, {
        projectId: updated.projectId,
        entityId: updated.id,
      });
      sendJson(res, 200, { decision: updated });
      return;
    }

    // ── Project CRUD, Sidebar Reorder & Custom Sections ─────────────────────
    if (pathname === '/api/projects' && method === 'POST') {
      const body = await readJsonBody(req);
      const created = await store.createProject(body as never);
      sseHub.broadcast('project_created', { projectId: created.id, entityId: created.id });
      sendJson(res, 201, { project: created });
      return;
    }

    if (pathname === '/api/projects/reorder' && method === 'POST') {
      const body = await readJsonBody(req);
      const result = await store.reorderSidebar(body as never);
      sseHub.broadcast('projects_reordered');
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/sections/rename' && method === 'POST') {
      const body = await readJsonBody(req);
      const result = await store.renameSection(body as never);
      sseHub.broadcast('section_renamed');
      sendJson(res, 200, result);
      return;
    }

    const sectionDeleteMatch = pathname.match(/^\/api\/sections\/([^/]+)$/);
    if (sectionDeleteMatch && method === 'DELETE') {
      let sectionName: string;
      try {
        sectionName = decodeURIComponent(sectionDeleteMatch[1]!);
      } catch {
        throw new PharosStoreError('Invalid percent-encoding in section name', 400);
      }
      const result = await store.deleteSection(sectionName);
      sseHub.broadcast('section_deleted');
      sendJson(res, 200, result);
      return;
    }

    const projectIdMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (projectIdMatch && method === 'GET') {
      let projectId: string;
      try {
        projectId = decodeURIComponent(projectIdMatch[1]!);
      } catch {
        throw new PharosStoreError('Invalid percent-encoding in project ID', 400);
      }
      const snapshot = await store.getProjectSnapshot(projectId);
      await sendJson(res, 200, snapshot, req);
      return;
    }
    if (projectIdMatch && method === 'PATCH') {
      const projectId = decodeURIComponent(projectIdMatch[1]!);
      const body = await readJsonBody(req);
      const updated = await store.updateProject(projectId, body as never);
      sseHub.broadcast('project_updated', { projectId: updated.id, entityId: updated.id });
      sendJson(res, 200, { project: updated });
      return;
    }

    if (projectIdMatch && method === 'DELETE') {
      const projectId = decodeURIComponent(projectIdMatch[1]!);
      const deleted = await store.deleteProject(projectId);
      revokeUploadGrantsForProject(deleted.deletedProjectId);
      try {
        await reportUploadStore.revokeForProject(deleted.deletedProjectId);
      } catch {
        // Authoritative project deletion already committed; best-effort staging cleanup
      }
      sseHub.broadcast('project_deleted', {
        projectId: deleted.deletedProjectId,
        entityId: deleted.deletedProjectId,
      });
      sendJson(res, 200, deleted);
      return;
    }

    // ── Project Appearance & Parent Subproject Link ─────────────────────────
    const projectAppearanceMatch = pathname.match(/^\/api\/projects\/([^/]+)\/appearance$/);
    if (projectAppearanceMatch && method === 'PATCH') {
      const projectId = decodeURIComponent(projectAppearanceMatch[1]!);
      const body = await readJsonBody(req);
      const updated = await store.updateProjectAppearance(projectId, body as never);
      sseHub.broadcast('project_appearance_updated', {
        projectId: updated.id,
        entityId: updated.id,
      });
      sendJson(res, 200, { project: updated });
      return;
    }

    // ── Project Deployment Stages (owner updates + remote health probe) ─────
    const projectDeploymentsMatch = pathname.match(/^\/api\/projects\/([^/]+)\/deployments$/);
    if (projectDeploymentsMatch && method === 'PATCH') {
      if (!store.upsertProjectDeployments) {
        sendJson(res, 501, {
          error: 'Project deployments are not supported by this storage adapter',
        });
        return;
      }
      const projectId = decodeURIComponent(projectDeploymentsMatch[1]!);
      const body = await readJsonBody(req);
      const parsed = PatchProjectDeploymentsInputSchema.parse(body);
      const result = await store.upsertProjectDeployments(projectId, parsed.deployments, 'owner');
      sseHub.broadcast('project_deployments_updated', {
        projectId: result.projectId,
        entityId: result.projectId,
      });
      sendJson(res, 200, result);
      return;
    }

    const projectDeploymentsProbeMatch = pathname.match(
      /^\/api\/projects\/([^/]+)\/deployments\/probe$/,
    );
    if (projectDeploymentsProbeMatch && method === 'POST') {
      if (cloudMode) {
        sendForbidden(res, false, 'Deployment health probing is disabled in cloud mode.');
        return;
      }
      if (!store.upsertProjectDeployments) {
        sendJson(res, 501, {
          error: 'Project deployment probing is not supported by this storage adapter',
        });
        return;
      }
      assertEmptyOrJsonContentType(req);
      const rawBody = await readJsonBody(req, { requireJsonContentType: false });
      const parsed = ProbeProjectDeploymentsInputSchema.parse(rawBody ?? {});
      const projectId = decodeURIComponent(projectDeploymentsProbeMatch[1]!);
      const snapshot = await store.getProjectSnapshot(projectId);
      const currentDeps = snapshot.project.deployments ?? [];
      const byKey = new Map(currentDeps.map((d) => [d.key, d]));

      const requestedKeys: DeploymentStageKey[] = parsed.keys
        ? [...new Set(parsed.keys)]
        : currentDeps
            .filter(
              (d) =>
                d.status !== 'not_configured' &&
                d.status !== 'planned' &&
                isProbeableDeploymentScope(getDeploymentStageDef(d.key).scope) &&
                Boolean(d.healthUrl),
            )
            .map((d) => d.key);

      const probeFn = options.probeDeploymentHealth ?? probeDeploymentHealthUrl;
      const now = new Date().toISOString();
      const results: DeploymentProbeOutcome[] = [];
      const toProbe: Array<{ key: DeploymentStageKey; healthUrl: string; prev: (typeof currentDeps)[number] }> = [];

      for (const key of requestedKeys) {
        const def = getDeploymentStageDef(key);
        const existing = byKey.get(key);
        if (!isProbeableDeploymentScope(def.scope)) {
          results.push({
            key,
            ok: false,
            skipped: true,
            status: existing?.status ?? 'not_configured',
            note: 'Local stages are reported by local agents or edited manually',
            checkedAt: now,
          });
          continue;
        }
        if (!existing || existing.status === 'not_configured' || existing.status === 'planned') {
          results.push({
            key,
            ok: false,
            skipped: true,
            status: existing?.status ?? 'not_configured',
            note: existing?.status === 'planned' ? 'Stage is planned for the future' : 'Stage is not configured',
            checkedAt: now,
          });
          continue;
        }
        if (!existing.healthUrl) {
          results.push({
            key,
            ok: false,
            skipped: true,
            status: existing?.status ?? 'not_configured',
            note: 'No remote health URL configured',
            checkedAt: now,
          });
          continue;
        }
        toProbe.push({ key, healthUrl: existing.healthUrl, prev: existing });
      }

      const settled = await Promise.allSettled(
        toProbe.map(async ({ key, healthUrl, prev }) => {
          const outcome = await probeFn(healthUrl, { publicOnly: probePublicOnly });
          return { key, prev, outcome: { key, ...outcome } as DeploymentProbeOutcome };
        }),
      );

      const patches: UpsertDeploymentEnvironmentInput[] = [];
      const guards: Partial<
        Record<
          DeploymentStageKey,
          { expectedUpdatedAt: string | null; expectedHealthUrl: string | null; requireNewerCheckedAt: boolean }
        >
      > = {};
      for (let i = 0; i < settled.length; i += 1) {
        const entry = settled[i]!;
        const target = toProbe[i]!;
        const outcome: DeploymentProbeOutcome =
          entry.status === 'fulfilled'
            ? entry.value.outcome
            : {
                key: target.key,
                healthUrl: target.healthUrl,
                ok: false,
                status: 'down',
                note: 'Health check failed unexpectedly',
                checkedAt: new Date().toISOString(),
              };
        const prev = target.prev;
        results.push(outcome);

        const versionChangedWithoutSha =
          Boolean(outcome.version) &&
          outcome.version !== prev.version &&
          !outcome.commitSha &&
          Boolean(prev.commitSha);
        const shaChangedWithoutVersion =
          Boolean(outcome.commitSha) &&
          !areCommitShasEquivalent(outcome.commitSha, prev.commitSha) &&
          !outcome.version &&
          Boolean(prev.version);

        patches.push({
          key: target.key,
          status: outcome.status,
          ...(outcome.version
            ? { version: outcome.version }
            : shaChangedWithoutVersion
              ? { version: null }
              : {}),
          ...(outcome.commitSha
            ? { commitSha: outcome.commitSha }
            : versionChangedWithoutSha
              ? { commitSha: null }
              : {}),
          // Always store probe diagnostics in probeNote (capped <= 280 chars) — never touch owner note
          probeNote: capProbeNote(outcome.note) ?? null,
          checkedAt: outcome.checkedAt,
          updatedBy: 'health-probe',
        });
        guards[target.key] = {
          expectedUpdatedAt: prev.updatedAt ?? null,
          expectedHealthUrl: prev.healthUrl ?? null,
          requireNewerCheckedAt: true,
        };
      }

      let deployments = currentDeps;
      if (patches.length > 0) {
        const updated = await store.upsertProjectDeployments(snapshot.project.id, patches, {
          defaultUpdatedBy: 'health-probe',
          guards,
        });
        deployments = updated.deployments;
        const skippedSet = new Set(updated.skippedKeys ?? []);
        if (skippedSet.size > 0) {
          for (let i = 0; i < results.length; i += 1) {
            const r = results[i]!;
            if (skippedSet.has(r.key)) {
              results[i] = {
                ...r,
                ok: false,
                skipped: true,
                note: 'Superseded by a newer update',
              };
            }
          }
        }
        if (skippedSet.size < patches.length) {
          sseHub.broadcast('project_deployments_updated', {
            projectId: updated.projectId,
            entityId: updated.projectId,
          });
        }
      }

      sendJson(res, 200, {
        projectId: snapshot.project.id,
        deployments,
        results,
      });
      return;
    }

    const projectParentMatch = pathname.match(/^\/api\/projects\/([^/]+)\/parent$/);
    if (projectParentMatch && method === 'PATCH') {
      const projectId = decodeURIComponent(projectParentMatch[1]!);
      const body = await readJsonBody(req);
      const updated = await store.updateProjectParent(projectId, body as never);
      sseHub.broadcast('project_parent_updated', {
        projectId: updated.id,
        entityId: updated.id,
      });
      sendJson(res, 200, { project: updated });
      return;
    }

    // ── Seen / Last-Viewed Tracking (gap_07) ────────────────────────────────
    const projectSeenMatch = pathname.match(/^\/api\/projects\/([^/]+)\/seen$/);
    if (projectSeenMatch && method === 'POST') {
      assertEmptyOrJsonContentType(req);
      const projectId = decodeURIComponent(projectSeenMatch[1]!);
      sendJson(res, 200, await store.markProjectViewed(projectId));
      return;
    }

    const docSeenMatch = pathname.match(/^\/api\/documents\/([^/]+)\/seen$/);
    if (docSeenMatch && method === 'POST') {
      assertEmptyOrJsonContentType(req);
      const body = await readJsonBody(req, { requireJsonContentType: false });
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        throw new PharosStoreError('Invalid seen payload: expected JSON object', 400);
      }
      const record = body as Record<string, unknown>;
      const keys = Object.keys(record);
      if (keys.some((k) => k !== 'revisionNumber')) {
        throw new PharosStoreError('Invalid seen payload: unexpected properties', 400);
      }
      let revisionNumber: number | undefined;
      if ('revisionNumber' in record && record.revisionNumber !== undefined) {
        if (
          typeof record.revisionNumber !== 'number' ||
          !Number.isInteger(record.revisionNumber) ||
          record.revisionNumber < 1
        ) {
          throw new PharosStoreError('revisionNumber must be a positive integer', 400);
        }
        revisionNumber = record.revisionNumber;
      }
      const docId = decodeURIComponent(docSeenMatch[1]!);
      sendJson(res, 200, await store.markDocumentViewed(docId, revisionNumber));
      return;
    }

    // Owner "Mark unread": DELETE the seen state so the report shows as never opened again.
    if (docSeenMatch && method === 'DELETE') {
      assertEmptyOrJsonContentType(req);
      if (!store.markDocumentUnread) {
        sendJson(res, 501, { error: 'Mark unread is not supported by this storage adapter' });
        return;
      }
      const docId = decodeURIComponent(docSeenMatch[1]!);
      const result = await store.markDocumentUnread(docId);
      sseHub.broadcast('document_read_state_updated', {
        projectId: result.projectId,
        entityId: result.documentId,
      });
      sendJson(res, 200, result);
      return;
    }

    // ── Document Form Field Values ──────────────────────────────────────────
    const docFieldsMatch = pathname.match(/^\/api\/documents\/([^/]+)\/fields$/);
    if (docFieldsMatch && method === 'PUT') {
      if (disableReportFields) {
        sendForbidden(res, false, 'Report form field writes are disabled on this deployment.');
        return;
      }
      const docId = decodeURIComponent(docFieldsMatch[1]!);
      const body = await readJsonBody(req);
      const result = await store.updateDocumentFields(docId, body as never, 'owner');
      sseHub.broadcast('document_fields_updated', {
        projectId: result.projectId,
        entityId: result.documentId,
      });
      sendJson(res, 200, {
        documentId: result.documentId,
        fieldValues: result.fieldValues,
        updatedAt: result.updatedAt,
      });
      return;
    }

    // ── Documents Pin Toggle (optional explicit { pinned: boolean } for idempotent bulk updates) ──
    const pinMatch = pathname.match(/^\/api\/documents\/([^/]+)\/pin$/);
    if (pinMatch && method === 'POST') {
      assertEmptyOrJsonContentType(req);
      const body = await readJsonBody(req, { requireJsonContentType: false });
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        throw new PharosStoreError('Invalid pin payload: expected JSON object', 400);
      }
      const record = body as Record<string, unknown>;
      const keys = Object.keys(record);
      if (keys.some((k) => k !== 'pinned')) {
        throw new PharosStoreError('Invalid pin payload: unexpected properties', 400);
      }
      let explicitPinned: boolean | undefined;
      if ('pinned' in record) {
        if (typeof record.pinned !== 'boolean') {
          throw new PharosStoreError('pinned must be a boolean', 400);
        }
        explicitPinned = record.pinned;
      }
      const docId = decodeURIComponent(pinMatch[1]!);
      const updated = await store.togglePinDocument(docId, explicitPinned);
      sseHub.broadcast('document_pin_toggled', {
        projectId: updated.projectId,
        entityId: updated.id,
      });
      const { html: _html, ...meta } = updated;
      sendJson(res, 200, { document: meta });
      return;
    }

    // ── Local File Attachments & Source Map ─────────────────────────────────
    if (pathname === '/api/files' && method === 'POST') {
      const body = await readJsonBody(req);
      if (
        body &&
        typeof body === 'object' &&
        typeof (body as { sourcePath?: unknown }).sourcePath === 'string' &&
        (body as { sourcePath: string }).sourcePath.trim().length > 0 &&
        !allowNetworkSourcePath
      ) {
        throw new PharosStoreError(
          'Server-local sourcePath imports are disabled over HTTP/MCP network transports by default. Upload bytes with contentText, contentBase64, or PUT /api/files/:id/content (or configure PHAROS_IMPORT_ROOTS on the server), or register a metadata-only pointer via location and locationType.',
          400,
        );
      }
      const file = await store.attachFile(body as never, {
        allowSourcePath: allowNetworkSourcePath,
        importRoots,
        maxBytes: maxBinaryUploadBytes,
      });
      sseHub.broadcast('file_attached', { projectId: file.projectId, entityId: file.id });
      sendJson(res, 201, {
        file,
        contentUrl: file.hasContent ? `/api/files/${file.id}/content` : null,
      });
      return;
    }

    const filePatchMatch = pathname.match(/^\/api\/files\/([^/]+)$/);
    if (filePatchMatch && method === 'PATCH') {
      const fileId = decodeURIComponent(filePatchMatch[1]!);
      const body = await readJsonBody(req);
      const { file, projectId } = await store.updateFileLocation(fileId, body as never);
      sseHub.broadcast('file_updated', { projectId, entityId: file.id });
      sendJson(res, 200, {
        file,
        contentUrl: file.hasContent ? `/api/files/${file.id}/content` : null,
      });
      return;
    }

    if (filePatchMatch && method === 'DELETE') {
      if (!store.deleteFile) {
        sendJson(res, 501, {
          error: 'File deletion is not supported by this storage adapter',
        });
        return;
      }
      if (url.searchParams.get('confirm') !== '1') {
        throw new PharosStoreError('Delete needs the owner to confirm first (confirm=1)', 428);
      }
      const fileId = decodeURIComponent(filePatchMatch[1]!);
      const deleted = await store.deleteFile(fileId);
      revokeUploadGrantsForFile(deleted.deletedFileId);
      sseHub.broadcast('file_deleted', {
        projectId: deleted.projectId,
        entityId: deleted.deletedFileId,
      });
      sendJson(res, 200, deleted);
      return;
    }

    const fileContentMatch = pathname.match(/^\/api\/files\/([^/]+)\/content$/);
    if (fileContentMatch && method === 'PUT') {
      if (!store.writeStoredFileContent) {
        sendJson(res, 501, {
          error: 'Direct binary file upload is not supported by this storage adapter',
        });
        return;
      }
      const fileId = decodeURIComponent(fileContentMatch[1]!);
      if (verifiedUploadGrant && verifiedUploadGrant.fileId !== fileId) {
        sendUnauthorized(req, res, pathname, url, isMcp);
        return;
      }
      const rawContentType =
        typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : undefined;
      const { file, projectId } = await store.writeStoredFileContent(fileId, req, {
        ...(rawContentType ? { mimeType: rawContentType } : {}),
        maxBytes: maxBinaryUploadBytes,
      });
      sseHub.broadcast('file_updated', { projectId, entityId: file.id });
      sendJson(res, 200, {
        file,
        contentUrl: file.hasContent ? `/api/files/${file.id}/content` : null,
      });
      return;
    }

    if (fileContentMatch && (method === 'GET' || method === 'HEAD')) {
      const fileId = decodeURIComponent(fileContentMatch[1]!);
      if (verifiedUploadGrant && verifiedUploadGrant.fileId !== fileId) {
        sendUnauthorized(req, res, pathname, url, isMcp);
        return;
      }
      const resolvedDesc: {
        file: { name: string };
        mimeType: string;
        rawMimeType?: string;
        sizeBytes: number;
        absPath?: string;
        buffer?: Buffer;
      } = store.getStoredFileDescriptor
        ? await store.getStoredFileDescriptor(fileId)
        : await Promise.resolve(store.getStoredFileContent(fileId)).then((c) => ({
            file: c.file,
            mimeType: c.mimeType,
            ...(c.rawMimeType ? { rawMimeType: c.rawMimeType } : {}),
            sizeBytes: c.buffer.byteLength,
            buffer: c.buffer,
          }));

      // M1: Open and verify regular non-symlink file once via O_NOFOLLOW|O_NONBLOCK, then consume that exact fd.
      let openedFd: number | null = null;
      let totalSize = resolvedDesc.sizeBytes;
      const closeOpenedFd = () => {
        if (openedFd !== null) {
          const toClose = openedFd;
          openedFd = null;
          try {
            closeSync(toClose);
          } catch {
            // Ignore close failure
          }
        }
      };

      if (resolvedDesc.absPath) {
        try {
          const opened = openRegularFileReadOnlyNoFollow(resolvedDesc.absPath, store.paths?.filesDir);
          openedFd = opened.fd;
          totalSize = opened.size;
        } catch (err) {
          const code = (err as NodeJS.ErrnoException | undefined)?.code;
          if (code === 'ENOENT') {
            throw new PharosStoreError(
              `Stored file missing on disk for "${resolvedDesc.file.name}"`,
              404,
            );
          }
          if (
            code === 'ELOOP' ||
            code === 'ENOTREG' ||
            (err instanceof Error && /Invalid storage path/i.test(err.message))
          ) {
            throw new PharosStoreError(
              `Refusing to serve non-regular or symlinked file for "${resolvedDesc.file.name}"`,
              403,
            );
          }
          throw err;
        }
      }

      try {
        const rangeHeader =
          typeof req.headers['range'] === 'string' ? req.headers['range'] : undefined;
        const parsedRange = parseSingleByteRange(rangeHeader, totalSize);

        if (parsedRange?.kind === 'unsatisfiable') {
          closeOpenedFd();
          res.writeHead(416, {
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes */${totalSize}`,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, no-cache',
          });
          res.end();
          return;
        }

        const deliveryPolicy = classifyFileDeliveryPolicy(
          resolvedDesc.file.name,
          resolvedDesc.mimeType,
          resolvedDesc.rawMimeType,
        );
        const isVerifiedGrant = verifiedMediaGrantFileId === fileId;
        const baseHeaders: Record<string, string> = {
          'Content-Type': resolvedDesc.mimeType,
          'Accept-Ranges': 'bytes',
          'Content-Disposition': formatContentDisposition(
            resolvedDesc.file.name,
            deliveryPolicy.disposition,
          ),
          'Content-Security-Policy': deliveryPolicy.csp,
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Cache-Control': isVerifiedGrant ? 'private, no-store' : 'private, no-cache',
          ...(isVerifiedGrant
            ? {
                'Access-Control-Allow-Origin': '*',
                'Cross-Origin-Resource-Policy': 'cross-origin',
                Vary: 'Origin',
              }
            : {}),
        };

        const isPartial = parsedRange?.kind === 'range';
        const start = isPartial ? parsedRange.start : 0;
        const end = isPartial ? parsedRange.end : Math.max(0, totalSize - 1);
        const length = totalSize === 0 ? 0 : end - start + 1;

        if (isPartial) {
          baseHeaders['Content-Range'] = `bytes ${start}-${end}/${totalSize}`;
        }
        baseHeaders['Content-Length'] = String(length);
        res.writeHead(isPartial ? 206 : 200, baseHeaders);

        if (method === 'HEAD' || length === 0) {
          closeOpenedFd();
          res.end();
          return;
        }

        if (openedFd !== null) {
          const fdToStream = openedFd;
          openedFd = null; // Ownership transferred to createReadStream (autoClose: true)
          const stream = createReadStream('', { fd: fdToStream, start, end, autoClose: true });
          stream.on('error', () => {
            if (!res.headersSent) res.writeHead(500);
            res.destroy();
          });
          res.on('close', () => {
            stream.destroy();
          });
          stream.pipe(res);
          return;
        }

        const buf = resolvedDesc.buffer!;
        res.end(isPartial ? buf.subarray(start, end + 1) : buf);
        return;
      } catch (err) {
        closeOpenedFd();
        throw err;
      }
    }

    // ── Owner edits and deletion of reports and tasks (HTTP only) ──
    // A delete runs only with ?confirm=1: the web app sends it after the owner said yes.
    const ownerDocMatch = pathname.match(/^\/api\/documents\/([^/]+)$/);
    const ownerItemMatch = pathname.match(/^\/api\/items\/([^/]+)$/);
    if ((ownerDocMatch || ownerItemMatch) && (method === 'PATCH' || method === 'DELETE')) {
      const id = decodeURIComponent((ownerDocMatch ?? ownerItemMatch)![1]!);
      const isDoc = Boolean(ownerDocMatch);
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const patch = isDoc ? UpdateDocumentMetadataInputSchema.parse(body) : undefined;
        const updated = patch
          ? await store.renameDocument(id, patch)
          : await store.renameItem(id, body as never);
        const reason = !patch
          ? 'item_renamed'
          : patch.title
            ? 'document_renamed'
            : 'document_metadata_updated';
        sseHub.broadcast(reason, { projectId: updated.projectId, entityId: updated.id });
        sendJson(res, 200, updated);
        return;
      }
      if (url.searchParams.get('confirm') !== '1') {
        throw new PharosStoreError('Delete needs the owner to confirm first (confirm=1)', 428);
      }
      if (isDoc) {
        const deleted = await store.deleteDocument(id);
        try {
          await reportUploadStore.revokeForDocument(deleted.deletedDocumentId);
        } catch {
          // Authoritative document deletion already committed; best-effort staging cleanup
        }
        sseHub.broadcast('document_deleted', {
          projectId: deleted.projectId,
          entityId: deleted.deletedDocumentId,
        });
        sendJson(res, 200, deleted);
      } else {
        const deleted = await store.deleteItem(id);
        sseHub.broadcast('item_deleted', {
          projectId: deleted.projectId,
          entityId: deleted.deletedItemId,
        });
        sendJson(res, 200, deleted);
      }
      return;
    }

    // ── Owner stale-claim force release (HTTP only, never an MCP tool) ──────
    const releaseClaimMatch = pathname.match(/^\/api\/items\/([^/]+)\/release$/);
    if (releaseClaimMatch && method === 'POST') {
      if (!store.forceReleaseItemClaim) {
        sendJson(res, 501, {
          error: 'Force-releasing claims is not supported by this storage adapter',
        });
        return;
      }
      assertEmptyOrJsonContentType(req);
      let id: string;
      try {
        id = decodeURIComponent(releaseClaimMatch[1]!);
      } catch {
        throw new PharosStoreError('Invalid percent-encoding in item ID', 400);
      }
      const body = await readJsonBody(req, { requireJsonContentType: false });
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        throw new PharosStoreError('Invalid release payload: expected JSON object', 400);
      }
      const record = body as Record<string, unknown>;
      const allowedKeys = new Set(['reopenIfInProgress', 'expectedClaimedBy', 'expectedClaimedAt']);
      if (Object.keys(record).some((k) => !allowedKeys.has(k))) {
        throw new PharosStoreError('Invalid release payload: unexpected properties', 400);
      }
      let reopenIfInProgress: boolean | undefined;
      if ('reopenIfInProgress' in record && record.reopenIfInProgress !== undefined) {
        if (typeof record.reopenIfInProgress !== 'boolean') {
          throw new PharosStoreError('reopenIfInProgress must be a boolean', 400);
        }
        reopenIfInProgress = record.reopenIfInProgress;
      }
      let expectedClaimedBy: string | undefined;
      if ('expectedClaimedBy' in record && record.expectedClaimedBy !== undefined) {
        if (typeof record.expectedClaimedBy !== 'string' || !record.expectedClaimedBy.trim()) {
          throw new PharosStoreError('expectedClaimedBy must be a non-empty string', 400);
        }
        expectedClaimedBy = record.expectedClaimedBy;
      }
      let expectedClaimedAt: string | undefined;
      if ('expectedClaimedAt' in record && record.expectedClaimedAt !== undefined) {
        if (typeof record.expectedClaimedAt !== 'string' || !record.expectedClaimedAt.trim()) {
          throw new PharosStoreError('expectedClaimedAt must be a non-empty string', 400);
        }
        expectedClaimedAt = record.expectedClaimedAt;
      }
      const releaseOpts = {
        ...(reopenIfInProgress !== undefined ? { reopenIfInProgress } : {}),
        ...(expectedClaimedBy !== undefined ? { expectedClaimedBy } : {}),
        ...(expectedClaimedAt !== undefined ? { expectedClaimedAt } : {}),
      };
      const result = await store.forceReleaseItemClaim(
        id,
        Object.keys(releaseOpts).length > 0 ? releaseOpts : undefined,
      );
      if (result.released) {
        sseHub.broadcast('item_claim_released', {
          projectId: result.projectId,
          entityId: result.id,
        });
      }
      sendJson(res, 200, result);
      return;
    }

    // ── Owner task review confirmation & policy toggle (HTTP only, never MCP) ─
    const reviewItemMatch = pathname.match(/^\/api\/items\/([^/]+)\/review$/);
    if (reviewItemMatch && method === 'POST') {
      if (!store.reviewItem) {
        sendJson(res, 501, {
          error: 'Task review confirmation is not supported by this storage adapter',
        });
        return;
      }
      assertEmptyOrJsonContentType(req);
      let id: string;
      try {
        id = decodeURIComponent(reviewItemMatch[1]!);
      } catch {
        throw new PharosStoreError('Invalid percent-encoding in item ID', 400);
      }
      const body = await readJsonBody(req);
      const parsed = ReviewItemInputSchema.parse(body);
      const result = await store.reviewItem(id, parsed);
      sseHub.broadcast('item_reviewed', {
        projectId: result.projectId,
        entityId: result.item.id,
      });
      sendJson(res, 200, result);
      return;
    }

    // ── Owner archive of reports and tasks, and topic rename (HTTP only) ────
    const archiveMatch = pathname.match(/^\/api\/(documents|items)\/([^/]+)\/archive$/);
    if (archiveMatch && method === 'POST') {
      const kind = archiveMatch[1] === 'documents' ? 'document' : 'item';
      const id = decodeURIComponent(archiveMatch[2]!);
      const body = await readJsonBody(req);
      const result = await store.setArchived(kind, id, body as never);
      sseHub.broadcast(kind === 'document' ? 'document_archived' : 'item_archived', {
        projectId: result.projectId,
        entityId: result.id,
      });
      sendJson(res, 200, result);
      return;
    }

    // ── Owner answer to agents' tidy suggestions (HTTP only, never MCP) ────
    if (pathname === '/api/tidy-suggestions' && method === 'POST') {
      // Same guard as the review policy: only the Pharos page sends this header.
      const rawUiHeader = req.headers['x-pharos-ui'];
      const uiHeader = Array.isArray(rawUiHeader) ? rawUiHeader[0] : rawUiHeader;
      if (uiHeader?.trim() !== '1') {
        sendJson(res, 403, {
          error:
            'Forbidden: suggestions can only be answered in Pharos (missing X-Pharos-UI: 1 header).',
        });
        return;
      }
      if (!store.resolveTidySuggestions) {
        sendJson(res, 501, { error: 'Tidy suggestions are not supported by this storage adapter' });
        return;
      }
      assertEmptyOrJsonContentType(req);
      const body = await readJsonBody(req);
      const result = await store.resolveTidySuggestions(
        ResolveTidySuggestionsInputSchema.parse(body),
      );
      for (const projectId of result.projectIds) {
        sseHub.broadcast('tidy_suggestions_resolved', { projectId, entityId: projectId });
      }
      sendJson(res, 200, result);
      return;
    }

    const topicRenameMatch = pathname.match(/^\/api\/projects\/([^/]+)\/topics\/rename$/);
    if (topicRenameMatch && method === 'POST') {
      const projectId = decodeURIComponent(topicRenameMatch[1]!);
      const body = await readJsonBody(req);
      const result = await store.renameTopic(projectId, body as never);
      sseHub.broadcast('topic_renamed', {
        projectId: result.projectId,
        entityId: result.projectId,
      });
      sendJson(res, 200, result);
      return;
    }

    // ── Local Zero-PII Observational Friction Ledger (HTTP-only, never MCP) ─
    // ── Custom @group mention settings (HTTP only, never MCP) ───────────────
    if (pathname === '/api/settings/mention-groups' && method === 'GET') {
      const groups = store.getMentionGroups ? await store.getMentionGroups() : [];
      sendJson(res, 200, { groups });
      return;
    }
    if (pathname === '/api/settings/mention-groups' && method === 'PUT') {
      if (!store.saveMentionGroups) {
        sendJson(res, 501, {
          error: 'Custom mention groups are not supported by this storage adapter',
        });
        return;
      }
      assertEmptyOrJsonContentType(req);
      const body = await readJsonBody(req);
      const parsed = UpdateMentionGroupsInputSchema.parse(body);
      const groups = await store.saveMentionGroups(parsed);
      sseHub.broadcast('mention_groups_updated');
      sendJson(res, 200, { groups });
      return;
    }

    // ── Workspace UI preferences (HTTP-only, never MCP) ────────────────────
    if (pathname === '/api/settings/preferences' && method === 'GET') {
      const result = store.getUiPreferences
        ? await store.getUiPreferences()
        : {
            preferences: DEFAULT_UI_PREFERENCES,
            persisted: false,
            revision: 0,
            epoch: serverPreferencesEpoch,
          };
      sendJson(res, 200, {
        ...result,
        epoch: result.epoch ?? serverPreferencesEpoch,
        writable: Boolean(store.updateUiPreferences),
      });
      return;
    }
    if (pathname === '/api/settings/preferences' && method === 'PUT') {
      if (!store.updateUiPreferences) {
        sendJson(res, 501, {
          error: 'Workspace UI preferences are not supported by this storage adapter',
        });
        return;
      }
      assertEmptyOrJsonContentType(req);
      const body = await readJsonBody(req, { maxBytes: 16 * 1024 });
      const parsed = UpdateUiPreferencesInputSchema.parse(body);
      const ifAbsentParam = url.searchParams.get('ifAbsent');
      const ifAbsent = ifAbsentParam === '1' || ifAbsentParam === 'true';
      const saved = await store.updateUiPreferences(
        parsed,
        ifAbsent ? { ifAbsent: true } : undefined,
      );
      if (saved.changed) {
        sseHub.broadcast('preferences_updated');
      }
      sendJson(res, 200, {
        preferences: saved.preferences,
        persisted: saved.persisted,
        revision: saved.revision,
        epoch: saved.epoch ?? serverPreferencesEpoch,
        changed: saved.changed,
      });
      return;
    }

    // ── Workspace review policy: strict | solo (owner-only, HTTP-only, never MCP) ──
    // Same guards as PUT /api/settings/preferences: MCP credentials were refused above for every
    // non-/mcp route, and the Origin / Sec-Fetch-Site check already ran for this state change.
    if (pathname === '/api/settings/review-mode' && method === 'GET') {
      const current = store.getWorkspaceReviewMode
        ? await store.getWorkspaceReviewMode()
        : { reviewMode: DEFAULT_WORKSPACE_REVIEW_MODE, updatedAt: null };
      sendJson(res, 200, {
        reviewMode: current.reviewMode,
        writable: Boolean(store.getWorkspaceReviewMode && store.setWorkspaceReviewMode),
        updatedAt: current.updatedAt,
      });
      return;
    }
    if (pathname === '/api/settings/review-mode' && method === 'PUT') {
      // One more guard than preferences: this write loosens or tightens review for every task, so
      // it must carry the header only the Pharos Settings page sends. An HTML form or another
      // site's script cannot add a custom header without a preflight this server never grants.
      const rawUiHeader = req.headers['x-pharos-ui'];
      const uiHeader = Array.isArray(rawUiHeader) ? rawUiHeader[0] : rawUiHeader;
      if (uiHeader?.trim() !== '1') {
        sendJson(res, 403, {
          error:
            'Forbidden: the review policy can only be changed from Pharos Settings (missing X-Pharos-UI: 1 header).',
        });
        return;
      }
      if (!store.getWorkspaceReviewMode || !store.setWorkspaceReviewMode) {
        sendJson(res, 501, {
          error: 'Workspace review mode is not supported by this storage adapter',
        });
        return;
      }
      assertEmptyOrJsonContentType(req);
      const body = await readJsonBody(req, { maxBytes: 16 * 1024 });
      const parsed = UpdateWorkspaceReviewModeInputSchema.parse(body);
      const saved = await store.setWorkspaceReviewMode(parsed.reviewMode);
      if (saved.changed) {
        sseHub.broadcast('review_mode_updated');
      }
      sendJson(res, 200, {
        reviewMode: saved.reviewMode,
        writable: true,
        updatedAt: saved.updatedAt,
        changed: saved.changed,
      });
      return;
    }

    if (pathname === '/api/friction' && method === 'POST') {
      const body = await readJsonBody(req);
      const parsed = FrictionEventInputSchema.parse(body);
      if (!store.recordFrictionEvent) {
        res.writeHead(204, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      const record = await store.recordFrictionEvent(parsed);
      sendJson(res, 201, record);
      return;
    }

    if (pathname === '/api/friction/summary' && method === 'GET') {
      if (!store.getFrictionSummary) {
        sendJson(res, 501, {
          error: 'Local friction ledger is not supported by this storage adapter',
        });
        return;
      }
      const rawDays = url.searchParams.get('days');
      if (rawDays !== null && !/^\d+$/.test(rawDays.trim())) {
        throw new PharosStoreError('days must be an integer between 1 and 30', 400);
      }
      const days = rawDays !== null ? Number.parseInt(rawDays.trim(), 10) : 7;
      if (days < 1 || days > 30) {
        throw new PharosStoreError('days must be an integer between 1 and 30', 400);
      }
      const summary = await store.getFrictionSummary(days);
      sendJson(res, 200, summary);
      return;
    }

    // ── Optional RFC 5545 Calendar Feed (.ics export for Calendar plugin) ───
    if (pathname === '/api/calendar.ics' && method === 'GET') {
      const projectIdParam = url.searchParams.get('projectId')?.trim() || undefined;
      const includeDoneParam = url.searchParams.get('includeDone')?.trim();
      const includeDone = includeDoneParam === '1' || includeDoneParam === 'true';
      const includeSamplesParam = url.searchParams.get('includeSamples')?.trim();
      const includeSamples = !(includeSamplesParam === '0' || includeSamplesParam === 'false');
      const tzParam = url.searchParams.get('tz')?.trim() || undefined;
      if (tzParam && !isValidIanaTimeZone(tzParam)) {
        throw new PharosStoreError('Invalid tz parameter (expected an IANA time zone name)', 400);
      }
      const kindParam = url.searchParams.get('kinds')?.trim();
      let kinds: CalendarEventKind[] | undefined;
      if (kindParam) {
        const allowed = new Set<CalendarEventKind>(['task', 'stage', 'decision']);
        const parsedKinds = kindParam
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
        for (const k of parsedKinds) {
          if (!allowed.has(k as CalendarEventKind)) {
            throw new PharosStoreError('kinds must contain only task, stage, or decision', 400);
          }
        }
        if (parsedKinds.length > 0) kinds = parsedKinds as CalendarEventKind[];
      }

      const workspace = await store.getWorkspace({ slim: true, includeMeta: false });
      if (projectIdParam && !workspace.projects.some((p) => p.id === projectIdParam)) {
        throw new PharosStoreError(`Project not found: ${projectIdParam}`, 404);
      }
      const selectedProject = projectIdParam
        ? workspace.projects.find((p) => p.id === projectIdParam)
        : undefined;
      const events = collectCalendarEvents(workspace, {
        ...(projectIdParam ? { projectId: projectIdParam } : {}),
        includeDone,
        includeSamples,
        ...(kinds ? { kinds } : {}),
        ...(tzParam ? { timeZone: tzParam } : {}),
      });
      const ics = buildCalendarIcs(events, {
        calendarName: selectedProject ? `Pharos — ${selectedProject.name}` : 'Pharos Calendar',
      });
      const safeFilename = selectedProject
        ? `pharos-${selectedProject.slug.replace(/[^a-z0-9_-]/gi, '') || 'calendar'}.ics`
        : 'pharos-calendar.ics';
      const payload = Buffer.from(ics, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': `attachment; filename="${safeFilename}"`,
        'Content-Length': String(payload.length),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(payload);
      return;
    }

    // ── Workspace backup download: one consistent copy of the database ──────
    if (pathname === '/api/backup' && method === 'GET') {
      if (cloudMode) {
        sendForbidden(res, false, 'Database snapshot downloads are disabled in cloud mode.');
        return;
      }
      if (!store.writeSnapshot) {
        sendJson(res, 501, {
          error: 'Database snapshot download is not supported by this storage adapter',
        });
        return;
      }
      const dir = mkdtempSync(join(tmpdir(), 'pharos-backup-'));
      const tmpPath = join(dir, 'pharos.db');
      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          // Ignore temp cleanup failure
        }
      };
      let size: number;
      try {
        await store.writeSnapshot(tmpPath);
        size = statSync(tmpPath).size;
      } catch (err) {
        cleanup();
        throw err;
      }
      res.writeHead(200, {
        'Content-Type': 'application/vnd.sqlite3',
        'Content-Length': String(size),
        'Content-Disposition': `attachment; filename="${backupFileName(new Date())}"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      });
      const stream = createReadStream(tmpPath);
      stream.on('close', cleanup);
      stream.on('error', () => {
        cleanup();
        res.destroy();
      });
      res.on('close', () => {
        stream.destroy();
        cleanup();
      });
      stream.pipe(res);
      return;
    }

    // ── Static Desktop Web App (Production) ─────────────────────────────────
    if (staticDir && (method === 'GET' || method === 'HEAD') && !pathname.startsWith('/api/')) {
      if (
        await tryServeStatic(
          staticDir,
          pathname,
          {
            envLabel,
            version,
            commitSha,
            browserSignIn: builtInBrowserAuthEnabled,
            sessionCookie: builtInBrowserAuthEnabled && authenticatedMethod === 'cookie',
          },
          req,
          res,
        )
      )
        return;
    }

    sendJson(res, 404, { error: `Not found: ${method} ${pathname}` });
  }

  return {
    server,
    sseHub,
    listen(port = 4310, host = '127.0.0.1') {
      try {
        assertSafeNetworkBindConfig({
          host,
          authEnabled,
          authScope,
          hasCustomAuth: Boolean(customAuth),
          allowUnauthenticatedLan,
        });
      } catch (err) {
        return Promise.reject(err);
      }
      boundHost = host;
      return new Promise((resolveListen, rejectListen) => {
        server.once('error', rejectListen);
        server.listen(port, host, () => {
          server.removeListener('error', rejectListen);
          const addr = server.address();
          const actualPort = typeof addr === 'object' && addr ? addr.port : port;
          boundPort = actualPort;
          resolveListen({
            port: actualPort,
            host,
            url: `http://${host}:${actualPort}`,
          });
        });
      });
    },
    async close() {
      sseHub.close();
      if (ownsReportUploadStore) {
        await reportUploadStore.close();
      }
      return new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => (err ? rejectClose(err) : resolveClose()));
      });
    },
  };
}
