/**
 * Edge provenance verification for `POST /mcp` (Pharos Cloud origin half).
 *
 * The Pharos Cloud Edge Worker signs every MCP request it forwards with a per-tenant
 * HMAC-SHA256 key (`apps/edge-worker/src/crypto.ts` `signMcpRequest`). The origin verifies the
 * signature over the exact raw body bytes before the MCP transport ever sees the body, so a
 * caller that reaches the origin directly (bypassing the Edge) cannot pick its own grant or
 * agent identity.
 *
 * v1 canonical string (no trailing newline), byte-for-byte equal to the Edge signer:
 *   ['v1', METHOD, pathname + search, grantId, agentIdentity, keyId, timestamp, nonce, bodySha256].join('\n')
 *
 * Local OSS mode: when neither `PHAROS_PROVENANCE_KEY_ID` nor `PHAROS_PROVENANCE_SECRET` is set,
 * verification is inactive. Setting only one, or a malformed value, fails closed at startup.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

/** Maximum raw `/mcp` request body accepted while provenance verification is active (256 KiB). */
export const MAX_PROVENANCE_MCP_BODY_BYTES = 262_144;
/** Accepted clock skew between the Edge signer and this origin, in seconds (either direction). */
export const PROVENANCE_MAX_SKEW_SEC = 60;
/** Consumed nonces are remembered until `timestamp + PROVENANCE_NONCE_TTL_SEC`. */
export const PROVENANCE_NONCE_TTL_SEC = 75;

const KEY_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const GRANT_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const AGENT_IDENTITY_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const RESERVED_AGENT_NAMES = new Set(['owner', 'human', 'you', 'pharos']);
const TIMESTAMP_RE = /^[0-9]{1,12}$/;
const NONCE_RE = /^[0-9a-fA-F]{16,128}$/;
const BODY_SHA256_RE = /^[0-9a-f]{64}$/;
const SIGNATURE_RE = /^v1=([0-9a-f]{64})$/;
/** Standard (non-URL-safe) padded base64 of exactly 32 bytes is always 43 chars + one '='. */
const BASE64_32_BYTES_RE = /^[A-Za-z0-9+/]{43}=$/;

export interface ProvenanceConfig {
  keyId: string;
  secret: Buffer;
}

export interface ProvenanceEnvInput {
  keyId?: string | undefined;
  secret?: string | undefined;
}

export interface VerifiedProvenance {
  grantId: string;
  agentIdentity: string;
  keyId: string;
  timestamp: number;
  nonce: string;
}

export type ProvenanceFailureCode =
  | 'PROVENANCE_INVALID'
  | 'PROVENANCE_EXPIRED'
  | 'PROVENANCE_BODY_MISMATCH'
  | 'PROVENANCE_BODY_TOO_LARGE'
  | 'PROVENANCE_REPLAY';

export interface ProvenanceFailure {
  ok: false;
  status: 401 | 413;
  code: ProvenanceFailureCode;
  reason: string;
  message: string;
}

export type ProvenanceHeaderCheck = { ok: true; headers: ProvenanceHeaders } | ProvenanceFailure;

export interface ProvenanceHeaders {
  grantId: string;
  agentIdentity: string;
  keyId: string;
  timestampRaw: string;
  timestamp: number;
  nonce: string;
  bodySha256: string;
  signatureHex: string;
}

/** Same rule as the Edge Worker's `isAgentIdentity` (reserved names rejected case-insensitively). */
export function isProvenanceAgentIdentity(name: string): boolean {
  return AGENT_IDENTITY_RE.test(name) && !RESERVED_AGENT_NAMES.has(name.toLowerCase());
}

/** Strict standard base64 → exactly 32 raw bytes, or null. Rejects URL-safe, unpadded, or whitespace. */
export function decodeProvenanceSecret(raw: string): Buffer | null {
  if (!BASE64_32_BYTES_RE.test(raw)) return null;
  const bytes = Buffer.from(raw, 'base64');
  if (bytes.byteLength !== 32) return null;
  // Round-trip guards against non-canonical trailing bits that Node would silently drop.
  if (bytes.toString('base64') !== raw) return null;
  return bytes;
}

/**
 * Parses provenance configuration. Returns `null` (inactive, local OSS mode) only when neither
 * value is set; throws when exactly one is set or either is malformed (fail closed).
 */
export function parseProvenanceConfig(input: ProvenanceEnvInput): ProvenanceConfig | null {
  const keyIdRaw = input.keyId ?? '';
  const secretRaw = input.secret ?? '';
  const hasKeyId = keyIdRaw.length > 0;
  const hasSecret = secretRaw.length > 0;
  if (!hasKeyId && !hasSecret) return null;
  if (!hasKeyId || !hasSecret) {
    throw new Error(
      'Invalid provenance configuration: PHAROS_PROVENANCE_KEY_ID and PHAROS_PROVENANCE_SECRET must be set together (or both left unset for local mode).',
    );
  }
  if (!KEY_ID_RE.test(keyIdRaw)) {
    throw new Error(
      'Invalid PHAROS_PROVENANCE_KEY_ID: expected 1-128 characters from [A-Za-z0-9_-].',
    );
  }
  const secret = decodeProvenanceSecret(secretRaw);
  if (!secret) {
    throw new Error(
      'Invalid PHAROS_PROVENANCE_SECRET: expected standard padded base64 encoding exactly 32 bytes.',
    );
  }
  return { keyId: keyIdRaw, secret };
}

/** Reads provenance configuration from a process-style environment object. */
export function readProvenanceConfigFromEnv(
  env: Record<string, string | undefined>,
): ProvenanceConfig | null {
  return parseProvenanceConfig({
    keyId: env['PHAROS_PROVENANCE_KEY_ID'],
    secret: env['PHAROS_PROVENANCE_SECRET'],
  });
}

export function sha256Hex(body: Uint8Array): string {
  return createHash('sha256').update(body).digest('hex');
}

/** v1 canonical signing string; identical to the Edge Worker's `signMcpRequest`. */
export function buildProvenanceCanonical(input: {
  method: string;
  pathAndSearch: string;
  grantId: string;
  agentIdentity: string;
  keyId: string;
  timestamp: string;
  nonce: string;
  bodySha256: string;
}): string {
  return [
    'v1',
    input.method.toUpperCase(),
    input.pathAndSearch,
    input.grantId,
    input.agentIdentity,
    input.keyId,
    input.timestamp,
    input.nonce,
    input.bodySha256,
  ].join('\n');
}

export function computeProvenanceSignatureHex(secret: Uint8Array, canonical: string): string {
  return createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
}

/**
 * Signs a request the same way the Edge Worker does. Used by tests and trusted local tooling;
 * the production signer lives in Pharos Cloud.
 */
export function signProvenanceRequest(
  config: ProvenanceConfig,
  input: {
    method: string;
    pathAndSearch: string;
    grantId: string;
    agentIdentity: string;
    nowSec: number;
    nonce: string;
    body: Uint8Array;
  },
): Record<string, string> {
  const timestamp = String(Math.floor(input.nowSec));
  const bodySha256 = sha256Hex(input.body);
  const canonical = buildProvenanceCanonical({
    method: input.method,
    pathAndSearch: input.pathAndSearch,
    grantId: input.grantId,
    agentIdentity: input.agentIdentity,
    keyId: config.keyId,
    timestamp,
    nonce: input.nonce,
    bodySha256,
  });
  return {
    'X-Pharos-Grant-Id': input.grantId,
    'X-Pharos-Grant-Agent': input.agentIdentity,
    'X-Pharos-Key-Id': config.keyId,
    'X-Pharos-Timestamp': timestamp,
    'X-Pharos-Nonce': input.nonce,
    'X-Pharos-Body-Sha256': bodySha256,
    'X-Pharos-Signature': `v1=${computeProvenanceSignatureHex(config.secret, canonical)}`,
  };
}

function fail(
  status: 401 | 413,
  code: ProvenanceFailureCode,
  reason: string,
  message: string,
): ProvenanceFailure {
  return { ok: false, status, code, reason, message };
}

function singleHeader(headers: IncomingHttpHeaders, name: string): string | undefined {
  const raw = headers[name];
  if (Array.isArray(raw)) return raw.length === 1 ? raw[0] : undefined;
  return raw;
}

/** Constant-time string equality over SHA-256 digests (length-independent). */
export function constantTimeStringEquals(a: string, b: string): boolean {
  const da = createHash('sha256').update(a, 'utf8').digest();
  const db = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(da, db);
}

/**
 * Timestamp window check (±`PROVENANCE_MAX_SKEW_SEC`). Run before reading the body and again
 * right before nonce consumption, so a slow body stream cannot outlast the window.
 */
export function checkProvenanceTimestampWindow(
  timestamp: number,
  nowSec: number,
): ProvenanceFailure | null {
  if (!Number.isSafeInteger(timestamp) || Math.abs(timestamp - nowSec) > PROVENANCE_MAX_SKEW_SEC) {
    return fail(
      401,
      'PROVENANCE_EXPIRED',
      timestamp > nowSec ? 'TIMESTAMP_IN_FUTURE' : 'TIMESTAMP_EXPIRED',
      'Unauthorized: request provenance timestamp is outside the accepted window.',
    );
  }
  return null;
}

/**
 * Phase 1 (before reading the body): header presence and formats, key id, and timestamp window.
 */
export function checkProvenanceHeaders(
  config: ProvenanceConfig,
  headers: IncomingHttpHeaders,
  nowSec: number,
): ProvenanceHeaderCheck {
  const grantId = singleHeader(headers, 'x-pharos-grant-id');
  const agentIdentity = singleHeader(headers, 'x-pharos-grant-agent');
  const keyId = singleHeader(headers, 'x-pharos-key-id');
  const timestampRaw = singleHeader(headers, 'x-pharos-timestamp');
  const nonce = singleHeader(headers, 'x-pharos-nonce');
  const bodySha256 = singleHeader(headers, 'x-pharos-body-sha256');
  const signature = singleHeader(headers, 'x-pharos-signature');
  const invalid = (reason: string) =>
    fail(401, 'PROVENANCE_INVALID', reason, 'Unauthorized: missing or invalid request provenance.');

  if (
    grantId === undefined ||
    agentIdentity === undefined ||
    keyId === undefined ||
    timestampRaw === undefined ||
    nonce === undefined ||
    bodySha256 === undefined ||
    signature === undefined
  ) {
    return invalid('MISSING_HEADER');
  }
  if (!GRANT_ID_RE.test(grantId)) return invalid('BAD_GRANT_ID');
  if (!AGENT_IDENTITY_RE.test(agentIdentity)) return invalid('BAD_AGENT_IDENTITY');
  if (RESERVED_AGENT_NAMES.has(agentIdentity.toLowerCase())) {
    return invalid('RESERVED_AGENT_IDENTITY');
  }
  if (!KEY_ID_RE.test(keyId) || !constantTimeStringEquals(keyId, config.keyId)) {
    return invalid('UNKNOWN_KEY_ID');
  }
  if (!TIMESTAMP_RE.test(timestampRaw)) return invalid('BAD_TIMESTAMP');
  if (!NONCE_RE.test(nonce)) return invalid('BAD_NONCE');
  if (!BODY_SHA256_RE.test(bodySha256)) return invalid('BAD_BODY_SHA256');
  const sigMatch = SIGNATURE_RE.exec(signature);
  if (!sigMatch) return invalid('BAD_SIGNATURE_FORMAT');

  const timestamp = Number(timestampRaw);
  const windowFailure = checkProvenanceTimestampWindow(timestamp, nowSec);
  if (windowFailure) return windowFailure;

  return {
    ok: true,
    headers: {
      grantId,
      agentIdentity,
      keyId,
      timestampRaw,
      timestamp,
      nonce,
      bodySha256,
      signatureHex: sigMatch[1]!,
    },
  };
}

/**
 * Phase 2 (after reading the exact raw body): body hash and HMAC signature.
 * Nonce consumption is a separate, later step so unauthenticated junk never reaches storage.
 */
export function verifyProvenanceBody(
  config: ProvenanceConfig,
  headers: ProvenanceHeaders,
  request: { method: string; pathAndSearch: string; body: Uint8Array },
): { ok: true; verified: VerifiedProvenance } | ProvenanceFailure {
  const actualBodySha = sha256Hex(request.body);
  if (
    !timingSafeEqual(Buffer.from(actualBodySha, 'utf8'), Buffer.from(headers.bodySha256, 'utf8'))
  ) {
    return fail(
      401,
      'PROVENANCE_BODY_MISMATCH',
      'BODY_SHA256_MISMATCH',
      'Unauthorized: request body does not match its signed digest.',
    );
  }
  const canonical = buildProvenanceCanonical({
    method: request.method,
    pathAndSearch: request.pathAndSearch,
    grantId: headers.grantId,
    agentIdentity: headers.agentIdentity,
    keyId: headers.keyId,
    timestamp: headers.timestampRaw,
    nonce: headers.nonce,
    bodySha256: headers.bodySha256,
  });
  const expected = Buffer.from(computeProvenanceSignatureHex(config.secret, canonical), 'hex');
  const provided = Buffer.from(headers.signatureHex, 'hex');
  if (expected.byteLength !== provided.byteLength || !timingSafeEqual(expected, provided)) {
    return fail(
      401,
      'PROVENANCE_INVALID',
      'BAD_SIGNATURE',
      'Unauthorized: missing or invalid request provenance.',
    );
  }
  return {
    ok: true,
    verified: {
      grantId: headers.grantId,
      agentIdentity: headers.agentIdentity,
      keyId: headers.keyId,
      timestamp: headers.timestamp,
      nonce: headers.nonce.toLowerCase(),
    },
  };
}

export function provenanceReplayFailure(): ProvenanceFailure {
  return fail(
    401,
    'PROVENANCE_REPLAY',
    'REPLAYED_NONCE',
    'Unauthorized: REPLAYED_NONCE (this signed request was already used).',
  );
}

export function provenanceBodyTooLargeFailure(): ProvenanceFailure {
  return fail(
    413,
    'PROVENANCE_BODY_TOO_LARGE',
    'BODY_TOO_LARGE',
    `Payload Too Large: /mcp request bodies are limited to ${MAX_PROVENANCE_MCP_BODY_BYTES} bytes.`,
  );
}

/** JSON-RPC 2.0 error envelope for provenance failures. */
export function provenanceErrorBody(failure: ProvenanceFailure): unknown {
  return {
    jsonrpc: '2.0',
    error: {
      code: -32001,
      message: failure.message,
      data: { code: failure.code, reason: failure.reason },
    },
    id: null,
  };
}
