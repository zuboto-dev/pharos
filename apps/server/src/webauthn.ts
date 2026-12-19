import {
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify as cryptoVerify,
} from 'node:crypto';
import { isIP } from 'node:net';
import type { IncomingMessage } from 'node:http';
import { isLoopbackHost, parseHostHeader } from './auth.js';

export const WEBAUTHN_CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const MAX_PENDING_WEBAUTHN_CHALLENGES = 128;
export const MAX_REGISTERED_PASSKEYS = 32;

export const COSE_ALG_ES256 = -7;
export const COSE_ALG_EDDSA = -8;
export const COSE_ALG_RS256 = -257;

export const ALLOWED_PASSKEY_TRANSPORTS = new Set([
  'usb',
  'nfc',
  'ble',
  'smart-card',
  'hybrid',
  'internal',
]);

export interface WebAuthnContext {
  rpId: string;
  origin: string;
}

export interface PendingWebAuthnChallenge {
  kind: 'register' | 'login';
  challenge: string;
  rpId: string;
  expectedOrigin: string;
  expiresAtMs: number;
}

export interface VerifiedPasskeyRegistration {
  credentialId: string;
  publicKeySpki: string;
  coseAlg: number;
  signCount: number;
  aaguid: string | null;
  backedUp: boolean;
  transports: string[];
}

export interface VerifiedPasskeyAuthentication {
  credentialId: string;
  newSignCount: number;
  userVerified: boolean;
  backedUp: boolean;
}

export class WebAuthnError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'WebAuthnError';
    this.statusCode = statusCode;
  }
}

export function decodeBase64UrlStrict(raw: string, fieldName: string): Buffer {
  if (typeof raw !== 'string' || !raw || !/^[A-Za-z0-9_-]+$/.test(raw)) {
    throw new WebAuthnError(`Invalid base64url encoding for ${fieldName}.`, 400);
  }
  const buf = Buffer.from(raw, 'base64url');
  if (buf.length === 0) {
    throw new WebAuthnError(`Empty ${fieldName}.`, 400);
  }
  return buf;
}

export function constantTimeBase64UrlEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Derives a stable, opaque 32-byte WebAuthn user handle for the workspace owner
 * without exposing raw PHAROS_AUTH_TOKEN bytes to authenticators.
 */
export function deriveOwnerWebAuthnUserHandle(authToken: string): string {
  return createHmac('sha256', 'pharos:webauthn-owner-handle:v1')
    .update(authToken, 'utf8')
    .digest('base64url');
}

/**
 * Derives a domain-separated binding tag from PHAROS_AUTH_TOKEN stored alongside each passkey
 * so rotating PHAROS_AUTH_TOKEN immediately invalidates previously registered passkeys.
 */
export function deriveOwnerPasskeyBindingTag(authToken: string): string {
  return createHmac('sha256', 'pharos:passkey-owner-binding:v1')
    .update(authToken, 'utf8')
    .digest('hex');
}

export function normalizePasskeyLabel(raw: unknown, fallback = 'Passkey'): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, 60);
}

export function sanitizeTransports(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const lower = item.trim().toLowerCase();
    if (!ALLOWED_PASSKEY_TRANSPORTS.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    out.push(lower);
  }
  return out;
}

/**
 * Derives and validates the WebAuthn Relying Party ID (`rpId`) and `origin` for a request.
 * Per W3C WebAuthn & Secure Contexts, raw IP literals are rejected and non-localhost domains
 * require HTTPS.
 */
export function resolveWebAuthnContext(
  req: IncomingMessage,
  opts?: {
    allowedHosts?: readonly string[];
    configuredRpId?: string;
    configuredOrigin?: string;
  },
): { supported: true; context: WebAuthnContext } | { supported: false; reason: string } {
  let origin: string;
  let hostname: string;

  if (opts?.configuredOrigin) {
    try {
      const parsed = new URL(opts.configuredOrigin.trim());
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { supported: false, reason: 'Configured WebAuthn origin must use http or https.' };
      }
      origin = parsed.origin;
      hostname = parsed.hostname.toLowerCase();
    } catch {
      return { supported: false, reason: 'Configured WebAuthn origin is invalid.' };
    }
  } else {
    const rawHost = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
    const parsedHost = parseHostHeader(rawHost);
    if (!parsedHost) {
      return { supported: false, reason: 'Missing or invalid Host header for passkeys.' };
    }
    hostname = parsedHost.hostname.toLowerCase();
    const isTls = Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
    const rawXfp = Array.isArray(req.headers['x-forwarded-proto'])
      ? req.headers['x-forwarded-proto'][0]
      : req.headers['x-forwarded-proto'];
    const xfp = rawXfp?.split(',')[0]?.trim().toLowerCase();
    const trustedHttps =
      isTls ||
      (xfp === 'https' &&
        (!isLoopbackHost(hostname) || (opts?.allowedHosts?.length ?? 0) > 0));
    const proto = trustedHttps ? 'https' : 'http';
    const authority = parsedHost.port ? `${hostname}:${parsedHost.port}` : hostname;
    try {
      // Normalize default ports (:443 on https, :80 on http) to match browser canonical origins.
      origin = new URL(`${proto}://${authority}`).origin;
    } catch {
      return { supported: false, reason: 'Invalid Host header for passkeys.' };
    }
  }

  const strippedHost = hostname.replace(/^\[|\]$/g, '');
  if (isIP(strippedHost) !== 0) {
    return {
      supported: false,
      reason:
        'Passkeys require a hostname (such as localhost or an HTTPS domain like pharos.int.zuboto.com), not a raw IP address.',
    };
  }

  const isLocalhostDomain = hostname === 'localhost' || hostname.endsWith('.localhost');
  if (!origin.startsWith('https://') && !isLocalhostDomain) {
    return {
      supported: false,
      reason: 'Passkeys require HTTPS (or http://localhost for local development).',
    };
  }

  const rpId = (opts?.configuredRpId?.trim().toLowerCase() || hostname).replace(/\.$/, '');
  if (!rpId || isIP(rpId.replace(/^\[|\]$/g, '')) !== 0) {
    return { supported: false, reason: 'Invalid WebAuthn RP ID.' };
  }
  if (hostname !== rpId && !hostname.endsWith(`.${rpId}`)) {
    return {
      supported: false,
      reason: `Configured WebAuthn RP ID "${rpId}" does not match host "${hostname}".`,
    };
  }

  return { supported: true, context: { rpId, origin } };
}

export class WebAuthnChallengeStore {
  private readonly registerPending = new Map<string, PendingWebAuthnChallenge>();
  private readonly loginPending = new Map<string, PendingWebAuthnChallenge>();

  private poolFor(kind: 'register' | 'login'): Map<string, PendingWebAuthnChallenge> {
    return kind === 'register' ? this.registerPending : this.loginPending;
  }

  issue(opts: {
    kind: 'register' | 'login';
    rpId: string;
    expectedOrigin: string;
    nowMs?: number;
  }): { challengeId: string; challenge: string; expiresAtMs: number } {
    const nowMs = opts.nowMs ?? Date.now();
    const pool = this.poolFor(opts.kind);
    const maxPerPool = Math.max(16, Math.floor(MAX_PENDING_WEBAUTHN_CHALLENGES / 2));
    this.prunePool(pool, nowMs);
    while (pool.size >= maxPerPool) {
      const oldest = pool.keys().next().value;
      if (oldest === undefined) break;
      pool.delete(oldest);
    }
    const challengeId = randomBytes(16).toString('base64url');
    const challenge = randomBytes(32).toString('base64url');
    const expiresAtMs = nowMs + WEBAUTHN_CHALLENGE_TTL_MS;
    pool.set(challengeId, {
      kind: opts.kind,
      challenge,
      rpId: opts.rpId,
      expectedOrigin: opts.expectedOrigin,
      expiresAtMs,
    });
    return { challengeId, challenge, expiresAtMs };
  }

  /**
   * Single-use atomic consumption: deletes the challenge synchronously before returning so
   * concurrent or repeated replays fail closed. Also deletes any cross-pool match so a wrong-kind
   * probe cannot preserve the challenge for retry.
   */
  consume(
    challengeId: string,
    expectedKind: 'register' | 'login',
    nowMs = Date.now(),
  ): PendingWebAuthnChallenge | null {
    if (typeof challengeId !== 'string' || !challengeId.trim()) return null;
    const expectedPool = this.poolFor(expectedKind);
    const otherPool = this.poolFor(expectedKind === 'register' ? 'login' : 'register');
    const entry = expectedPool.get(challengeId);
    if (!entry) {
      otherPool.delete(challengeId);
      return null;
    }
    expectedPool.delete(challengeId);
    if (entry.expiresAtMs <= nowMs) {
      return null;
    }
    return entry;
  }

  private prunePool(pool: Map<string, PendingWebAuthnChallenge>, nowMs: number): void {
    for (const [id, entry] of pool) {
      if (entry.expiresAtMs <= nowMs) pool.delete(id);
    }
  }
}

// ── Minimal, strict, bounded RFC 8949 CBOR decoder for WebAuthn ─────────────

const MAX_CBOR_DEPTH = 12;
const MAX_CBOR_COLLECTION = 256;

interface CborDecodeResult {
  value: unknown;
  offset: number;
}

function readCborUint(buf: Buffer, offset: number, ai: number): { num: number; next: number } {
  if (ai < 24) return { num: ai, next: offset };
  if (ai === 24) {
    if (offset + 1 > buf.length) throw new WebAuthnError('Truncated CBOR uint8.', 400);
    return { num: buf.readUInt8(offset), next: offset + 1 };
  }
  if (ai === 25) {
    if (offset + 2 > buf.length) throw new WebAuthnError('Truncated CBOR uint16.', 400);
    return { num: buf.readUInt16BE(offset), next: offset + 2 };
  }
  if (ai === 26) {
    if (offset + 4 > buf.length) throw new WebAuthnError('Truncated CBOR uint32.', 400);
    return { num: buf.readUInt32BE(offset), next: offset + 4 };
  }
  if (ai === 27) {
    if (offset + 8 > buf.length) throw new WebAuthnError('Truncated CBOR uint64.', 400);
    const big = buf.readBigUInt64BE(offset);
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new WebAuthnError('CBOR integer exceeds safe range.', 400);
    }
    return { num: Number(big), next: offset + 8 };
  }
  throw new WebAuthnError(`Unsupported CBOR additional info: ${ai}.`, 400);
}

export function decodeCborPrefix(buf: Buffer, startOffset = 0, depth = 0): CborDecodeResult {
  if (depth > MAX_CBOR_DEPTH) {
    throw new WebAuthnError('CBOR nesting depth exceeded.', 400);
  }
  if (startOffset >= buf.length) {
    throw new WebAuthnError('Unexpected end of CBOR payload.', 400);
  }
  const initial = buf[startOffset]!;
  const major = initial >> 5;
  const ai = initial & 0x1f;
  const offset = startOffset + 1;

  if (major === 0) {
    const { num, next } = readCborUint(buf, offset, ai);
    return { value: num, offset: next };
  }
  if (major === 1) {
    const { num, next } = readCborUint(buf, offset, ai);
    return { value: -1 - num, offset: next };
  }
  if (major === 2) {
    const { num: len, next } = readCborUint(buf, offset, ai);
    if (next + len > buf.length) throw new WebAuthnError('Truncated CBOR byte string.', 400);
    return { value: Buffer.from(buf.subarray(next, next + len)), offset: next + len };
  }
  if (major === 3) {
    const { num: len, next } = readCborUint(buf, offset, ai);
    if (next + len > buf.length) throw new WebAuthnError('Truncated CBOR text string.', 400);
    return { value: buf.subarray(next, next + len).toString('utf8'), offset: next + len };
  }
  if (major === 4) {
    const { num: len, next } = readCborUint(buf, offset, ai);
    if (len > MAX_CBOR_COLLECTION) throw new WebAuthnError('CBOR array too large.', 400);
    let cursor = next;
    const arr: unknown[] = [];
    for (let i = 0; i < len; i += 1) {
      const item = decodeCborPrefix(buf, cursor, depth + 1);
      arr.push(item.value);
      cursor = item.offset;
    }
    return { value: arr, offset: cursor };
  }
  if (major === 5) {
    const { num: len, next } = readCborUint(buf, offset, ai);
    if (len > MAX_CBOR_COLLECTION) throw new WebAuthnError('CBOR map too large.', 400);
    let cursor = next;
    const map = new Map<string | number, unknown>();
    for (let i = 0; i < len; i += 1) {
      const k = decodeCborPrefix(buf, cursor, depth + 1);
      cursor = k.offset;
      if (typeof k.value !== 'string' && typeof k.value !== 'number') {
        throw new WebAuthnError('Unsupported CBOR map key type.', 400);
      }
      if (map.has(k.value)) {
        throw new WebAuthnError('Duplicate CBOR map key.', 400);
      }
      const v = decodeCborPrefix(buf, cursor, depth + 1);
      cursor = v.offset;
      map.set(k.value, v.value);
    }
    return { value: map, offset: cursor };
  }
  if (major === 7) {
    if (ai === 20) return { value: false, offset };
    if (ai === 21) return { value: true, offset };
    if (ai === 22) return { value: null, offset };
    if (ai === 23) return { value: undefined, offset };
    throw new WebAuthnError(`Unsupported CBOR simple value: ${ai}.`, 400);
  }
  throw new WebAuthnError(`Unsupported CBOR major type: ${major}.`, 400);
}

function coseMapToSpki(coseMap: Map<string | number, unknown>): {
  publicKeySpki: string;
  coseAlg: number;
} {
  const kty = coseMap.get(1);
  const alg = coseMap.get(3);

  // ES256: EC2 + P-256
  if (kty === 2 && alg === COSE_ALG_ES256) {
    const crv = coseMap.get(-1);
    const x = coseMap.get(-2);
    const y = coseMap.get(-3);
    if (crv !== 1 || !Buffer.isBuffer(x) || !Buffer.isBuffer(y) || x.length !== 32 || y.length !== 32) {
      throw new WebAuthnError('Invalid ES256 COSE public key parameters.', 400);
    }
    try {
      const key = createPublicKey({
        key: {
          kty: 'EC',
          crv: 'P-256',
          x: x.toString('base64url'),
          y: y.toString('base64url'),
        },
        format: 'jwk',
      });
      return {
        publicKeySpki: key.export({ type: 'spki', format: 'der' }).toString('base64'),
        coseAlg: COSE_ALG_ES256,
      };
    } catch {
      throw new WebAuthnError('Invalid ES256 public key point.', 400);
    }
  }

  // EdDSA: OKP + Ed25519
  if (kty === 1 && alg === COSE_ALG_EDDSA) {
    const crv = coseMap.get(-1);
    const x = coseMap.get(-2);
    if (crv !== 6 || !Buffer.isBuffer(x) || x.length !== 32) {
      throw new WebAuthnError('Invalid Ed25519 COSE public key parameters.', 400);
    }
    try {
      const key = createPublicKey({
        key: {
          kty: 'OKP',
          crv: 'Ed25519',
          x: x.toString('base64url'),
        },
        format: 'jwk',
      });
      return {
        publicKeySpki: key.export({ type: 'spki', format: 'der' }).toString('base64'),
        coseAlg: COSE_ALG_EDDSA,
      };
    } catch {
      throw new WebAuthnError('Invalid Ed25519 public key.', 400);
    }
  }

  // RS256: RSA (>= 2048-bit modulus)
  if (kty === 3 && alg === COSE_ALG_RS256) {
    const n = coseMap.get(-1);
    const e = coseMap.get(-2);
    if (!Buffer.isBuffer(n) || !Buffer.isBuffer(e) || n.length < 256 || e.length < 1 || e.length > 8) {
      throw new WebAuthnError('Invalid RS256 COSE public key parameters (minimum 2048-bit key required).', 400);
    }
    try {
      const key = createPublicKey({
        key: {
          kty: 'RSA',
          n: n.toString('base64url'),
          e: e.toString('base64url'),
        },
        format: 'jwk',
      });
      return {
        publicKeySpki: key.export({ type: 'spki', format: 'der' }).toString('base64'),
        coseAlg: COSE_ALG_RS256,
      };
    } catch {
      throw new WebAuthnError('Invalid RS256 public key.', 400);
    }
  }

  throw new WebAuthnError(
    `Unsupported passkey algorithm (kty=${String(kty)}, alg=${String(alg)}). Supported: ES256, EdDSA, RS256.`,
    400,
  );
}

function formatAaguid(bytes: Buffer): string | null {
  if (bytes.length !== 16) return null;
  const hex = bytes.toString('hex');
  if (hex === '00000000000000000000000000000000') return null;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function verifyClientDataJson(
  clientDataBytes: Buffer,
  expected: {
    type: 'webauthn.create' | 'webauthn.get';
    challenge: string;
    origin: string;
  },
): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(clientDataBytes.toString('utf8'));
  } catch {
    throw new WebAuthnError('Malformed WebAuthn clientDataJSON.', 400);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new WebAuthnError('Invalid WebAuthn clientDataJSON object.', 400);
  }
  const obj = parsed as Record<string, unknown>;
  if (obj['type'] !== expected.type) {
    throw new WebAuthnError(`Unexpected WebAuthn ceremony type "${String(obj['type'])}".`, 400);
  }
  if (
    typeof obj['challenge'] !== 'string' ||
    !constantTimeBase64UrlEquals(obj['challenge'], expected.challenge)
  ) {
    throw new WebAuthnError('WebAuthn challenge mismatch.', 400);
  }
  if (obj['origin'] !== expected.origin) {
    throw new WebAuthnError('WebAuthn origin mismatch.', 400);
  }
  if (obj['crossOrigin'] === true) {
    throw new WebAuthnError('Cross-origin WebAuthn ceremonies are not allowed.', 400);
  }
}

function verifyRpIdHash(authData: Buffer, expectedRpId: string): void {
  const actualHash = authData.subarray(0, 32);
  const expectedHash = createHash('sha256').update(expectedRpId, 'utf8').digest();
  if (!timingSafeEqual(actualHash, expectedHash)) {
    throw new WebAuthnError('WebAuthn RP ID hash mismatch.', 400);
  }
}

export function verifyPasskeyRegistration(input: {
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRpId: string;
  rawId?: string;
  clientDataJSON: string;
  attestationObject: string;
  transports?: unknown;
}): VerifiedPasskeyRegistration {
  const clientDataBytes = decodeBase64UrlStrict(input.clientDataJSON, 'clientDataJSON');
  verifyClientDataJson(clientDataBytes, {
    type: 'webauthn.create',
    challenge: input.expectedChallenge,
    origin: input.expectedOrigin,
  });

  const attBytes = decodeBase64UrlStrict(input.attestationObject, 'attestationObject');
  const decoded = decodeCborPrefix(attBytes, 0, 0);
  if (decoded.offset !== attBytes.length || !(decoded.value instanceof Map)) {
    throw new WebAuthnError('Invalid WebAuthn attestationObject CBOR structure.', 400);
  }
  const authData = decoded.value.get('authData');
  if (!Buffer.isBuffer(authData) || authData.length < 55) {
    throw new WebAuthnError('Invalid or truncated WebAuthn authenticatorData.', 400);
  }

  verifyRpIdHash(authData, input.expectedRpId);

  const flags = authData[32]!;
  const userPresent = Boolean(flags & 0x01);
  const attestedDataIncluded = Boolean(flags & 0x40);
  const extensionsIncluded = Boolean(flags & 0x80);
  const backedUp = Boolean(flags & 0x10);
  if (!userPresent) {
    throw new WebAuthnError('Authenticator did not confirm user presence.', 400);
  }
  if (!attestedDataIncluded) {
    throw new WebAuthnError('Registration authenticatorData is missing attested credential data.', 400);
  }

  const signCount = authData.readUInt32BE(33);
  const aaguid = formatAaguid(authData.subarray(37, 53));
  const credIdLen = authData.readUInt16BE(53);
  if (credIdLen < 1 || credIdLen > 1023 || 55 + credIdLen >= authData.length) {
    throw new WebAuthnError('Invalid attested credential ID length.', 400);
  }
  const credIdBytes = authData.subarray(55, 55 + credIdLen);
  const credentialId = credIdBytes.toString('base64url');
  if (input.rawId && !constantTimeBase64UrlEquals(credentialId, input.rawId)) {
    throw new WebAuthnError('Credential ID mismatch between rawId and attestedCredentialData.', 400);
  }

  const coseStart = 55 + credIdLen;
  const coseDecoded = decodeCborPrefix(authData, coseStart, 0);
  if (!(coseDecoded.value instanceof Map)) {
    throw new WebAuthnError('Invalid COSE public key map in authenticatorData.', 400);
  }
  if (coseDecoded.offset !== authData.length) {
    if (!extensionsIncluded) {
      throw new WebAuthnError('Unexpected trailing bytes after COSE public key.', 400);
    }
    // Validate that trailing extension bytes decode cleanly as a CBOR map with no leftover bytes
    const extDecoded = decodeCborPrefix(authData, coseDecoded.offset, 0);
    if (!(extDecoded.value instanceof Map) || extDecoded.offset !== authData.length) {
      throw new WebAuthnError('Malformed WebAuthn extension data in authenticatorData.', 400);
    }
  } else if (extensionsIncluded) {
    throw new WebAuthnError('Authenticator set ED flag without trailing extension CBOR map.', 400);
  }

  const { publicKeySpki, coseAlg } = coseMapToSpki(coseDecoded.value);
  return {
    credentialId,
    publicKeySpki,
    coseAlg,
    signCount,
    aaguid,
    backedUp,
    transports: sanitizeTransports(input.transports),
  };
}

export function verifyPasskeyAuthentication(input: {
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRpId: string;
  storedCredential: {
    credentialId: string;
    publicKeySpki: string;
    coseAlg: number;
    signCount: number;
  };
  rawId?: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}): VerifiedPasskeyAuthentication {
  if (input.rawId && !constantTimeBase64UrlEquals(input.rawId, input.storedCredential.credentialId)) {
    throw new WebAuthnError('Credential ID mismatch.', 401);
  }

  const clientDataBytes = decodeBase64UrlStrict(input.clientDataJSON, 'clientDataJSON');
  verifyClientDataJson(clientDataBytes, {
    type: 'webauthn.get',
    challenge: input.expectedChallenge,
    origin: input.expectedOrigin,
  });

  const authData = decodeBase64UrlStrict(input.authenticatorData, 'authenticatorData');
  if (authData.length < 37) {
    throw new WebAuthnError('Invalid or truncated authenticatorData.', 401);
  }
  verifyRpIdHash(authData, input.expectedRpId);

  const flags = authData[32]!;
  const userPresent = Boolean(flags & 0x01);
  const userVerified = Boolean(flags & 0x04);
  const backedUp = Boolean(flags & 0x10);
  if (!userPresent) {
    throw new WebAuthnError('Authenticator did not confirm user presence.', 401);
  }

  const signCount = authData.readUInt32BE(33);
  if (
    (input.storedCredential.signCount > 0 || signCount > 0) &&
    signCount <= input.storedCredential.signCount
  ) {
    throw new WebAuthnError(
      'Passkey signature counter did not advance (possible cloned authenticator). Sign in with your access key and review passkeys in Settings.',
      401,
    );
  }

  const signatureBytes = decodeBase64UrlStrict(input.signature, 'signature');
  const clientDataHash = createHash('sha256').update(clientDataBytes).digest();
  const signedData = Buffer.concat([authData, clientDataHash]);
  const key = createPublicKey({
    key: Buffer.from(input.storedCredential.publicKeySpki, 'base64'),
    format: 'der',
    type: 'spki',
  });

  let sigOk = false;
  if (input.storedCredential.coseAlg === COSE_ALG_ES256) {
    sigOk = cryptoVerify('sha256', signedData, { key, dsaEncoding: 'der' }, signatureBytes);
  } else if (input.storedCredential.coseAlg === COSE_ALG_RS256) {
    sigOk = cryptoVerify('sha256', signedData, key, signatureBytes);
  } else if (input.storedCredential.coseAlg === COSE_ALG_EDDSA) {
    sigOk = cryptoVerify(null, signedData, key, signatureBytes);
  } else {
    throw new WebAuthnError('Unsupported stored passkey algorithm.', 401);
  }

  if (!sigOk) {
    throw new WebAuthnError('Passkey cryptographic signature verification failed.', 401);
  }

  return {
    credentialId: input.storedCredential.credentialId,
    newSignCount: signCount,
    userVerified,
    backedUp,
  };
}
