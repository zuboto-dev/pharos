import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';
import { HOST_SESSION_COOKIE_NAME } from './session-auth.js';
import {
  COSE_ALG_EDDSA,
  COSE_ALG_ES256,
  COSE_ALG_RS256,
  WebAuthnChallengeStore,
  WebAuthnError,
  decodeCborPrefix,
  resolveWebAuthnContext,
  verifyPasskeyAuthentication,
  verifyPasskeyRegistration,
} from './webauthn.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── Minimal RFC 8949 CBOR encoder for generating real WebAuthn fixtures ─────

function cborHead(major: number, n: number): Buffer {
  const hi = major << 5;
  if (n < 24) return Buffer.from([hi | n]);
  if (n < 0x100) return Buffer.from([hi | 24, n]);
  if (n < 0x10000) {
    const b = Buffer.alloc(3);
    b[0] = hi | 25;
    b.writeUInt16BE(n, 1);
    return b;
  }
  const b = Buffer.alloc(5);
  b[0] = hi | 26;
  b.writeUInt32BE(n, 1);
  return b;
}

function encodeCbor(val: unknown): Buffer {
  if (typeof val === 'number') {
    if (val >= 0) return cborHead(0, val);
    return cborHead(1, -1 - val);
  }
  if (Buffer.isBuffer(val)) {
    return Buffer.concat([cborHead(2, val.length), val]);
  }
  if (typeof val === 'string') {
    const raw = Buffer.from(val, 'utf8');
    return Buffer.concat([cborHead(3, raw.length), raw]);
  }
  if (typeof val === 'boolean') {
    return Buffer.from([val ? 0xf5 : 0xf4]);
  }
  if (val instanceof Map) {
    const parts: Buffer[] = [cborHead(5, val.size)];
    for (const [k, v] of val.entries()) {
      parts.push(encodeCbor(k), encodeCbor(v));
    }
    return Buffer.concat(parts);
  }
  throw new Error(`Unsupported CBOR test fixture value: ${typeof val}`);
}

interface SyntheticAuthenticator {
  credentialId: string;
  coseAlg: number;
  buildRegistration(opts: {
    challenge: string;
    origin: string;
    rpId: string;
    signCount?: number;
    flags?: number;
    withExtensions?: boolean;
  }): { rawId: string; clientDataJSON: string; attestationObject: string };
  buildAssertion(opts: {
    challenge: string;
    origin: string;
    rpId: string;
    signCount?: number;
    flags?: number;
    crossOrigin?: boolean;
  }): { rawId: string; clientDataJSON: string; authenticatorData: string; signature: string };
}

function createSyntheticAuthenticator(alg: 'ES256' | 'EdDSA' | 'RS256'): SyntheticAuthenticator {
  const credIdBytes = randomBytes(32);
  const credentialId = credIdBytes.toString('base64url');
  let privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'];
  let coseMap: Map<number, unknown>;
  let coseAlg: number;

  if (alg === 'ES256') {
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    privateKey = pair.privateKey;
    const jwk = pair.publicKey.export({ format: 'jwk' }) as { x: string; y: string };
    coseAlg = COSE_ALG_ES256;
    coseMap = new Map<number, unknown>([
      [1, 2],
      [3, COSE_ALG_ES256],
      [-1, 1],
      [-2, Buffer.from(jwk.x, 'base64url')],
      [-3, Buffer.from(jwk.y, 'base64url')],
    ]);
  } else if (alg === 'EdDSA') {
    const pair = generateKeyPairSync('ed25519');
    privateKey = pair.privateKey;
    const jwk = pair.publicKey.export({ format: 'jwk' }) as { x: string };
    coseAlg = COSE_ALG_EDDSA;
    coseMap = new Map<number, unknown>([
      [1, 1],
      [3, COSE_ALG_EDDSA],
      [-1, 6],
      [-2, Buffer.from(jwk.x, 'base64url')],
    ]);
  } else {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    privateKey = pair.privateKey;
    const jwk = pair.publicKey.export({ format: 'jwk' }) as { n: string; e: string };
    coseAlg = COSE_ALG_RS256;
    coseMap = new Map<number, unknown>([
      [1, 3],
      [3, COSE_ALG_RS256],
      [-1, Buffer.from(jwk.n, 'base64url')],
      [-2, Buffer.from(jwk.e, 'base64url')],
    ]);
  }

  return {
    credentialId,
    coseAlg,
    buildRegistration({ challenge, origin, rpId, signCount = 0, flags = 0x55, withExtensions = false }) {
      const rpIdHash = createHash('sha256').update(rpId, 'utf8').digest();
      const effectiveFlags = withExtensions ? flags | 0x80 : flags;
      const scBuf = Buffer.alloc(4);
      scBuf.writeUInt32BE(signCount, 0);
      const aaguid = Buffer.from('0102030405060708090a0b0c0d0e0f10', 'hex');
      const lenBuf = Buffer.alloc(2);
      lenBuf.writeUInt16BE(credIdBytes.length, 0);
      const coseBytes = encodeCbor(coseMap);
      const extBytes = withExtensions
        ? encodeCbor(new Map<string, unknown>([['credProps', new Map<string, unknown>([['rk', true]])]]))
        : Buffer.alloc(0);
      const authData = Buffer.concat([
        rpIdHash,
        Buffer.from([effectiveFlags]),
        scBuf,
        aaguid,
        lenBuf,
        credIdBytes,
        coseBytes,
        extBytes,
      ]);
      const attObj = encodeCbor(
        new Map<string, unknown>([
          ['fmt', 'none'],
          ['attStmt', new Map()],
          ['authData', authData],
        ]),
      );
      const clientData = Buffer.from(
        JSON.stringify({ type: 'webauthn.create', challenge, origin, crossOrigin: false }),
        'utf8',
      );
      return {
        rawId: credentialId,
        clientDataJSON: clientData.toString('base64url'),
        attestationObject: attObj.toString('base64url'),
      };
    },
    buildAssertion({ challenge, origin, rpId, signCount = 0, flags = 0x15, crossOrigin = false }) {
      const rpIdHash = createHash('sha256').update(rpId, 'utf8').digest();
      const scBuf = Buffer.alloc(4);
      scBuf.writeUInt32BE(signCount, 0);
      const authData = Buffer.concat([rpIdHash, Buffer.from([flags]), scBuf]);
      const clientData = Buffer.from(
        JSON.stringify({ type: 'webauthn.get', challenge, origin, crossOrigin }),
        'utf8',
      );
      const clientDataHash = createHash('sha256').update(clientData).digest();
      const signed = Buffer.concat([authData, clientDataHash]);
      let sig: Buffer;
      if (alg === 'ES256') {
        sig = cryptoSign('sha256', signed, { key: privateKey, dsaEncoding: 'der' });
      } else if (alg === 'EdDSA') {
        sig = cryptoSign(null, signed, privateKey);
      } else {
        sig = cryptoSign('sha256', signed, privateKey);
      }
      return {
        rawId: credentialId,
        clientDataJSON: clientData.toString('base64url'),
        authenticatorData: authData.toString('base64url'),
        signature: sig.toString('base64url'),
      };
    },
  };
}

function rawHttp(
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

describe('WebAuthn cryptographic registration & authentication verifier', () => {
  for (const alg of ['ES256', 'EdDSA', 'RS256'] as const) {
    it(`verifies real ${alg} passkey registration (including extensions) and assertion signatures`, () => {
      const authn = createSyntheticAuthenticator(alg);
      const rpId = 'pharos.int.zuboto.com';
      const origin = `https://${rpId}`;
      const regChallenge = randomBytes(32).toString('base64url');

      const regPayload = authn.buildRegistration({
        challenge: regChallenge,
        origin,
        rpId,
        signCount: 0,
        withExtensions: true,
      });
      const registered = verifyPasskeyRegistration({
        expectedChallenge: regChallenge,
        expectedOrigin: origin,
        expectedRpId: rpId,
        rawId: regPayload.rawId,
        clientDataJSON: regPayload.clientDataJSON,
        attestationObject: regPayload.attestationObject,
        transports: ['internal', 'hybrid', 'invalid-transport'],
      });
      expect(registered.credentialId).toBe(authn.credentialId);
      expect(registered.coseAlg).toBe(authn.coseAlg);
      expect(registered.backedUp).toBe(true);
      expect(registered.aaguid).toBe('01020304-0506-0708-090a-0b0c0d0e0f10');
      expect(registered.transports).toEqual(['internal', 'hybrid']);

      // Synced passkeys (signCount 0 -> 0) succeed
      const loginChallenge1 = randomBytes(32).toString('base64url');
      const assert1 = authn.buildAssertion({
        challenge: loginChallenge1,
        origin,
        rpId,
        signCount: 0,
      });
      const verified1 = verifyPasskeyAuthentication({
        expectedChallenge: loginChallenge1,
        expectedOrigin: origin,
        expectedRpId: rpId,
        storedCredential: {
          credentialId: registered.credentialId,
          publicKeySpki: registered.publicKeySpki,
          coseAlg: registered.coseAlg,
          signCount: 0,
        },
        ...assert1,
      });
      expect(verified1.newSignCount).toBe(0);
      expect(verified1.userVerified).toBe(true);

      // Hardware counter advancing (1 -> 2) succeeds; replay (2 -> 2) fails closed
      const loginChallenge2 = randomBytes(32).toString('base64url');
      const assert2 = authn.buildAssertion({
        challenge: loginChallenge2,
        origin,
        rpId,
        signCount: 2,
      });
      expect(
        verifyPasskeyAuthentication({
          expectedChallenge: loginChallenge2,
          expectedOrigin: origin,
          expectedRpId: rpId,
          storedCredential: {
            credentialId: registered.credentialId,
            publicKeySpki: registered.publicKeySpki,
            coseAlg: registered.coseAlg,
            signCount: 1,
          },
          ...assert2,
        }).newSignCount,
      ).toBe(2);

      expect(() =>
        verifyPasskeyAuthentication({
          expectedChallenge: loginChallenge2,
          expectedOrigin: origin,
          expectedRpId: rpId,
          storedCredential: {
            credentialId: registered.credentialId,
            publicKeySpki: registered.publicKeySpki,
            coseAlg: registered.coseAlg,
            signCount: 2,
          },
          ...assert2,
        }),
      ).toThrow(WebAuthnError);
    });
  }

  it('rejects wrong origin, wrong rpId, crossOrigin, tampered signatures, missing UP, and replayed challenges', () => {
    const authn = createSyntheticAuthenticator('ES256');
    const rpId = 'pharos.int.zuboto.com';
    const origin = `https://${rpId}`;
    const challenge = randomBytes(32).toString('base64url');

    const reg = authn.buildRegistration({ challenge, origin, rpId });
    const stored = verifyPasskeyRegistration({
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRpId: rpId,
      ...reg,
    });

    // Wrong origin
    const badOrigin = authn.buildAssertion({ challenge, origin: 'https://evil.example', rpId });
    expect(() =>
      verifyPasskeyAuthentication({
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRpId: rpId,
        storedCredential: stored,
        ...badOrigin,
      }),
    ).toThrow(/origin mismatch/i);

    // Wrong rpId
    const badRp = authn.buildAssertion({ challenge, origin, rpId: 'evil.example' });
    expect(() =>
      verifyPasskeyAuthentication({
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRpId: rpId,
        storedCredential: stored,
        ...badRp,
      }),
    ).toThrow(/RP ID hash mismatch/i);

    // Cross-origin ceremony
    const crossOrig = authn.buildAssertion({ challenge, origin, rpId, crossOrigin: true });
    expect(() =>
      verifyPasskeyAuthentication({
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRpId: rpId,
        storedCredential: stored,
        ...crossOrig,
      }),
    ).toThrow(/Cross-origin/i);

    // Missing User Present (UP) flag
    const noUp = authn.buildAssertion({ challenge, origin, rpId, flags: 0x00 });
    expect(() =>
      verifyPasskeyAuthentication({
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRpId: rpId,
        storedCredential: stored,
        ...noUp,
      }),
    ).toThrow(/user presence/i);

    // Tampered signature byte
    const good = authn.buildAssertion({ challenge, origin, rpId });
    const sigBuf = Buffer.from(good.signature, 'base64url');
    sigBuf[sigBuf.length - 1] = sigBuf[sigBuf.length - 1]! ^ 0xff;
    expect(() =>
      verifyPasskeyAuthentication({
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRpId: rpId,
        storedCredential: stored,
        ...good,
        signature: sigBuf.toString('base64url'),
      }),
    ).toThrow(/signature verification failed/i);

    // Single-use challenge store & isolated register vs login pools
    const challenges = new WebAuthnChallengeStore();
    const issued = challenges.issue({ kind: 'login', rpId, expectedOrigin: origin, nowMs: 1000 });
    expect(challenges.consume(issued.challengeId, 'register', 2000)).toBeNull();
    // Consuming with wrong kind already invalidated it so it cannot be retried
    expect(challenges.consume(issued.challengeId, 'login', 2000)).toBeNull();

    const issued2 = challenges.issue({ kind: 'login', rpId, expectedOrigin: origin, nowMs: 1000 });
    expect(challenges.consume(issued2.challengeId, 'login', 2000)?.challenge).toBe(issued2.challenge);
    expect(challenges.consume(issued2.challengeId, 'login', 2001)).toBeNull();

    // Flooding login challenges must never evict an active registration challenge
    const regCh = challenges.issue({ kind: 'register', rpId, expectedOrigin: origin, nowMs: 1000 });
    for (let i = 0; i < 100; i += 1) {
      challenges.issue({ kind: 'login', rpId, expectedOrigin: origin, nowMs: 1000 + i });
    }
    expect(challenges.consume(regCh.challengeId, 'register', 2000)?.challenge).toBe(regCh.challenge);
  });

  it('rejects malformed CBOR (duplicate keys, trailing bytes, ED without data, truncation, depth, tags, indefinite lengths) and normalizes :443 origins', () => {
    // Duplicate CBOR map key {1: 1, 1: 2}
    expect(() => decodeCborPrefix(Buffer.from([0xa2, 0x01, 0x01, 0x01, 0x02]))).toThrow(/Duplicate CBOR/i);
    // Truncated byte string
    expect(() => decodeCborPrefix(Buffer.from([0x44, 0x01, 0x02]))).toThrow(/Truncated CBOR/i);
    // Indefinite-length array (0x9f ... 0xff)
    expect(() => decodeCborPrefix(Buffer.from([0x9f, 0x01, 0xff]))).toThrow(/Unsupported CBOR/i);
    // Unsupported CBOR tag (major type 6, e.g. 0xc1)
    expect(() => decodeCborPrefix(Buffer.from([0xc1, 0x00]))).toThrow(/Unsupported CBOR major type/i);
    // Excessive nesting depth (> 12 nested arrays)
    const deep = Buffer.concat([Buffer.alloc(16, 0x81), Buffer.from([0x00])]);
    expect(() => decodeCborPrefix(deep)).toThrow(/nesting depth/i);

    // ED flag set with zero trailing extension bytes must fail closed
    const authn = createSyntheticAuthenticator('ES256');
    const rpId = 'pharos.int.zuboto.com';
    const origin = `https://${rpId}`;
    const challenge = randomBytes(32).toString('base64url');
    const badEd = authn.buildRegistration({
      challenge,
      origin,
      rpId,
      flags: 0x55 | 0x80,
      withExtensions: false,
    });
    expect(() =>
      verifyPasskeyRegistration({
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRpId: rpId,
        ...badEd,
      }),
    ).toThrow(/ED flag/i);

    // Default port :443 on HTTPS host normalizes to canonical browser origin without :443
    const resolved = resolveWebAuthnContext(
      {
        headers: { host: 'pharos.int.zuboto.com:443', 'x-forwarded-proto': 'https' },
        socket: {},
      } as unknown as import('node:http').IncomingMessage,
      { allowedHosts: ['pharos.int.zuboto.com:443'] },
    );
    expect(resolved.supported).toBe(true);
    if (resolved.supported) {
      expect(resolved.context.origin).toBe('https://pharos.int.zuboto.com');
      expect(resolved.context.rpId).toBe('pharos.int.zuboto.com');
    }
  });
});

describe('Passkey WebAuthn HTTP endpoints & end-to-end login lifecycle', () => {
  it('registers, lists, renames, signs in with a passkey, enforces single-use & MCP/cloud isolation, and revokes cleanly', async () => {
    const home = makeTempDir('pharos-passkey-e2e-');
    const store = new PharosStore(home);
    const ownerToken = 'owner-passkey-secret';
    const mcpToken = 'mcp-passkey-secret';
    const rpId = 'pharos.int.zuboto.com';
    const origin = `https://${rpId}`;

    const handle = createPharosHttpServer({
      store,
      authToken: ownerToken,
      mcpAuthToken: mcpToken,
      authScope: 'all',
      allowedHosts: ['127.0.0.1', rpId],
    });

    const httpsHeaders = (extra?: Record<string, string>) => ({
      Host: rpId,
      Origin: origin,
      'X-Forwarded-Proto': 'https',
      ...extra,
    });

    const authn2 = createSyntheticAuthenticator('ES256');
    try {
      const { url } = await handle.listen(0, '127.0.0.1');

      // 1. Raw IP host reports passkeys unsupported cleanly (no 500)
      const ipPasskeys = await rawHttp(url, {
        method: 'GET',
        path: '/api/auth/passkeys',
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      expect(ipPasskeys.status).toBe(200);
      const ipJson = JSON.parse(ipPasskeys.body) as Record<string, unknown>;
      expect(ipJson['supported']).toBe(false);
      expect(String(ipJson['reason'])).toContain('hostname');

      // 2. MCP token receives 403 on owner passkey management endpoints
      const mcpList = await rawHttp(url, {
        method: 'GET',
        path: '/api/auth/passkeys',
        headers: httpsHeaders({ Authorization: `Bearer ${mcpToken}` }),
      });
      expect(mcpList.status).toBe(403);

      // 3. Sign in with Access Key to obtain owner cookie
      const loginRes = await rawHttp(url, {
        method: 'POST',
        path: '/auth/login',
        headers: httpsHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ accessKey: ownerToken, remember: true }),
      });
      expect(loginRes.status).toBe(200);
      const rawCookie = Array.isArray(loginRes.headers['set-cookie'])
        ? loginRes.headers['set-cookie'][0]!
        : String(loginRes.headers['set-cookie'] ?? '');
      expect(rawCookie).toContain(`${HOST_SESSION_COOKIE_NAME}=`);
      const ownerCookie = rawCookie.split(';')[0]!;

      // 4. Register requires accessKey confirmation; missing/wrong key returns 401
      const badStepUp = await rawHttp(url, {
        method: 'POST',
        path: '/api/auth/passkeys/register/options',
        headers: httpsHeaders({ Cookie: ownerCookie, 'Content-Type': 'application/json' }),
        body: JSON.stringify({ accessKey: 'wrong-key' }),
      });
      expect(badStepUp.status).toBe(401);

      // Null JSON body returns 400 (never 500 TypeError)
      const nullBodyVerify = await rawHttp(url, {
        method: 'POST',
        path: '/auth/passkey/verify',
        headers: httpsHeaders({ 'Content-Type': 'application/json' }),
        body: 'null',
      });
      expect(nullBodyVerify.status).toBe(400);

      // Oversized > 64 KiB body on /auth/passkey/verify returns 413
      const hugeBody = await rawHttp(url, {
        method: 'POST',
        path: '/auth/passkey/verify',
        headers: httpsHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ pad: 'a'.repeat(70 * 1024) }),
      });
      expect(hugeBody.status).toBe(413);

      // Register a real ES256 passkey via /api/auth/passkeys/register/options + verify
      const regOptRes = await rawHttp(url, {
        method: 'POST',
        path: '/api/auth/passkeys/register/options',
        headers: httpsHeaders({ Cookie: ownerCookie, 'Content-Type': 'application/json' }),
        body: JSON.stringify({ accessKey: ownerToken }),
      });
      expect(regOptRes.status).toBe(200);
      const regOpt = JSON.parse(regOptRes.body) as {
        challengeId: string;
        options: { challenge: string; rp: { id: string } };
      };
      expect(regOpt.options.rp.id).toBe(rpId);

      const authn = createSyntheticAuthenticator('ES256');
      const regPayload = authn.buildRegistration({
        challenge: regOpt.options.challenge,
        origin,
        rpId,
        signCount: 1,
      });
      const regVerifyRes = await rawHttp(url, {
        method: 'POST',
        path: '/api/auth/passkeys/register/verify',
        headers: httpsHeaders({ Cookie: ownerCookie, 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          challengeId: regOpt.challengeId,
          label: 'MacBook Pro Touch ID',
          credential: {
            id: regPayload.rawId,
            rawId: regPayload.rawId,
            type: 'public-key',
            response: {
              clientDataJSON: regPayload.clientDataJSON,
              attestationObject: regPayload.attestationObject,
              transports: ['internal'],
            },
          },
        }),
      });
      expect(regVerifyRes.status).toBe(201);
      const createdJson = JSON.parse(regVerifyRes.body) as { passkey: Record<string, unknown> };
      expect(createdJson.passkey['label']).toBe('MacBook Pro Touch ID');
      expect(createdJson.passkey['publicKeySpki']).toBeUndefined();
      const passkeyId = String(createdJson.passkey['id']);

      // Replaying registration challengeId fails closed
      const replayReg = await rawHttp(url, {
        method: 'POST',
        path: '/api/auth/passkeys/register/verify',
        headers: httpsHeaders({ Cookie: ownerCookie, 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          challengeId: regOpt.challengeId,
          label: 'Replay',
          credential: { id: regPayload.rawId, rawId: regPayload.rawId, response: regPayload },
        }),
      });
      expect(replayReg.status).toBe(400);

      // 5. Rename passkey
      const renameRes = await rawHttp(url, {
        method: 'PATCH',
        path: `/api/auth/passkeys/${encodeURIComponent(passkeyId)}`,
        headers: httpsHeaders({ Cookie: ownerCookie, 'Content-Type': 'application/json' }),
        body: JSON.stringify({ label: 'Office Mac Touch ID' }),
      });
      expect(renameRes.status).toBe(200);
      expect(JSON.parse(renameRes.body).passkey.label).toBe('Office Mac Touch ID');

      // 6. Sign out and confirm /auth/login now renders the Passkey button
      const logoutRes = await rawHttp(url, {
        method: 'POST',
        path: '/auth/logout',
        headers: httpsHeaders({ Cookie: ownerCookie, Accept: 'application/json' }),
      });
      expect(logoutRes.status).toBe(200);

      const loginPage = await rawHttp(url, {
        method: 'GET',
        path: '/auth/login',
        headers: httpsHeaders({ Accept: 'text/html' }),
      });
      expect(loginPage.status).toBe(200);
      expect(loginPage.body).toContain('Sign in with Passkey');

      // 7. Sign in with Passkey (/auth/passkey/options -> /auth/passkey/verify)
      const assertOptRes = await rawHttp(url, {
        method: 'POST',
        path: '/auth/passkey/options',
        headers: httpsHeaders({ 'Content-Type': 'application/json' }),
        body: '{}',
      });
      expect(assertOptRes.status).toBe(200);
      const assertOpt = JSON.parse(assertOptRes.body) as {
        challengeId: string;
        options: { challenge: string; allowCredentials: Array<{ id: string }> };
      };
      expect(assertOpt.options.allowCredentials[0]?.id).toBe(authn.credentialId);

      const assertion = authn.buildAssertion({
        challenge: assertOpt.options.challenge,
        origin,
        rpId,
        signCount: 2,
      });
      const assertVerifyRes = await rawHttp(url, {
        method: 'POST',
        path: '/auth/passkey/verify',
        headers: httpsHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          challengeId: assertOpt.challengeId,
          remember: true,
          next: '/projects/alpha#comments',
          credential: {
            id: assertion.rawId,
            rawId: assertion.rawId,
            type: 'public-key',
            response: {
              clientDataJSON: assertion.clientDataJSON,
              authenticatorData: assertion.authenticatorData,
              signature: assertion.signature,
            },
          },
        }),
      });
      expect(assertVerifyRes.status).toBe(200);
      const assertJson = JSON.parse(assertVerifyRes.body) as { ok: boolean; redirectTo: string };
      expect(assertJson.ok).toBe(true);
      expect(assertJson.redirectTo).toBe('/projects/alpha#comments');

      const pkCookieRaw = Array.isArray(assertVerifyRes.headers['set-cookie'])
        ? assertVerifyRes.headers['set-cookie'][0]!
        : String(assertVerifyRes.headers['set-cookie'] ?? '');
      expect(pkCookieRaw).toContain(`${HOST_SESSION_COOKIE_NAME}=`);
      const pkCookie = pkCookieRaw.split(';')[0]!;

      // Passkey cookie authorizes /api/workspace and records lastUsedAt, while /mcp STILL rejects it
      const wsWithPk = await rawHttp(url, {
        method: 'GET',
        path: '/api/workspace',
        headers: httpsHeaders({ Cookie: pkCookie }),
      });
      expect(wsWithPk.status).toBe(200);

      const listAfter = await rawHttp(url, {
        method: 'GET',
        path: '/api/auth/passkeys',
        headers: httpsHeaders({ Cookie: pkCookie }),
      });
      const listed = JSON.parse(listAfter.body) as { passkeys: Array<{ lastUsedAt: string | null }> };
      expect(listed.passkeys[0]?.lastUsedAt).toBeTruthy();

      const mcpWithPkCookie = await rawHttp(url, {
        method: 'POST',
        path: '/mcp',
        headers: httpsHeaders({
          Cookie: pkCookie,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        }),
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(mcpWithPkCookie.status).toBe(401);

      // 8. Delete passkey and verify Access Key recovery still works
      const delRes = await rawHttp(url, {
        method: 'DELETE',
        path: `/api/auth/passkeys/${encodeURIComponent(passkeyId)}`,
        headers: httpsHeaders({ Cookie: pkCookie }),
      });
      expect(delRes.status).toBe(200);

      const noPkOpt = await rawHttp(url, {
        method: 'POST',
        path: '/auth/passkey/options',
        headers: httpsHeaders({ 'Content-Type': 'application/json' }),
        body: '{}',
      });
      expect(noPkOpt.status).toBe(404);

      // 8b. Re-register a passkey, then rotate PHAROS_AUTH_TOKEN: old passkey MUST be invalidated!
      const reg2Opt = JSON.parse(
        (
          await rawHttp(url, {
            method: 'POST',
            path: '/api/auth/passkeys/register/options',
            headers: httpsHeaders({ Cookie: pkCookie, 'Content-Type': 'application/json' }),
            body: JSON.stringify({ accessKey: ownerToken }),
          })
        ).body,
      ) as { challengeId: string; options: { challenge: string } };
      const reg2Payload = authn2.buildRegistration({
        challenge: reg2Opt.options.challenge,
        origin,
        rpId,
      });
      const reg2Res = await rawHttp(url, {
        method: 'POST',
        path: '/api/auth/passkeys/register/verify',
        headers: httpsHeaders({ Cookie: pkCookie, 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          challengeId: reg2Opt.challengeId,
          label: 'Pre-Rotation Key',
          credential: {
            id: reg2Payload.rawId,
            rawId: reg2Payload.rawId,
            type: 'public-key',
            response: reg2Payload,
          },
        }),
      });
      expect(reg2Res.status).toBe(201);
    } finally {
      await handle.close();
    }

    // 8c. Restart server with rotated PHAROS_AUTH_TOKEN: old passkeys MUST NOT appear or authenticate
    const rotatedHandle = createPharosHttpServer({
      store,
      authToken: 'rotated-new-owner-secret',
      authScope: 'all',
      allowedHosts: ['127.0.0.1', rpId],
    });
    try {
      const { url } = await rotatedHandle.listen(0, '127.0.0.1');
      const loginAfterRotate = await rawHttp(url, {
        method: 'GET',
        path: '/auth/login',
        headers: httpsHeaders({ Accept: 'text/html' }),
      });
      expect(loginAfterRotate.status).toBe(200);
      expect(loginAfterRotate.body).not.toContain('data-passkey-signin');

      const optAfterRotate = await rawHttp(url, {
        method: 'POST',
        path: '/auth/passkey/options',
        headers: httpsHeaders({ 'Content-Type': 'application/json' }),
        body: '{}',
      });
      expect(optAfterRotate.status).toBe(404);

      // Register a NEW passkey under the rotated token, then attempt to authenticate with the OLD pre-rotation credential -> MUST return 401!
      const rotLogin = await rawHttp(url, {
        method: 'POST',
        path: '/auth/login',
        headers: httpsHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ accessKey: 'rotated-new-owner-secret', remember: true }),
      });
      const rotCookie = String(
        Array.isArray(rotLogin.headers['set-cookie'])
          ? rotLogin.headers['set-cookie'][0]
          : rotLogin.headers['set-cookie'],
      ).split(';')[0]!;
      const newRegOpt = JSON.parse(
        (
          await rawHttp(url, {
            method: 'POST',
            path: '/api/auth/passkeys/register/options',
            headers: httpsHeaders({ Cookie: rotCookie, 'Content-Type': 'application/json' }),
            body: JSON.stringify({ accessKey: 'rotated-new-owner-secret' }),
          })
        ).body,
      ) as { challengeId: string; options: { challenge: string } };
      const authnNew = createSyntheticAuthenticator('ES256');
      const newRegPayload = authnNew.buildRegistration({
        challenge: newRegOpt.options.challenge,
        origin,
        rpId,
      });
      expect(
        (
          await rawHttp(url, {
            method: 'POST',
            path: '/api/auth/passkeys/register/verify',
            headers: httpsHeaders({ Cookie: rotCookie, 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              challengeId: newRegOpt.challengeId,
              label: 'Post-Rotation Key',
              credential: {
                id: newRegPayload.rawId,
                rawId: newRegPayload.rawId,
                type: 'public-key',
                response: newRegPayload,
              },
            }),
          })
        ).status,
      ).toBe(201);

      // Request login options under rotated token -> only authnNew is listed, and asserting with old authn2 fails 401
      const rotAssertOpt = JSON.parse(
        (
          await rawHttp(url, {
            method: 'POST',
            path: '/auth/passkey/options',
            headers: httpsHeaders({ 'Content-Type': 'application/json' }),
            body: '{}',
          })
        ).body,
      ) as { challengeId: string; options: { challenge: string; allowCredentials: Array<{ id: string }> } };
      expect(rotAssertOpt.options.allowCredentials.map((c) => c.id)).toEqual([authnNew.credentialId]);
      const staleAssertion = authn2.buildAssertion({
        challenge: rotAssertOpt.options.challenge,
        origin,
        rpId,
      });
      const staleVerify = await rawHttp(url, {
        method: 'POST',
        path: '/auth/passkey/verify',
        headers: httpsHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          challengeId: rotAssertOpt.challengeId,
          credential: {
            id: staleAssertion.rawId,
            rawId: staleAssertion.rawId,
            type: 'public-key',
            response: staleAssertion,
          },
        }),
      });
      expect(staleVerify.status).toBe(401);
    } finally {
      await rotatedHandle.close();
    }

    // 9. Cloud mode disables all passkey endpoints
    const cloudSrv = createPharosHttpServer({
      store,
      authToken: ownerToken,
      mcpAuthToken: mcpToken,
      authScope: 'all',
      cloudMode: true,
    });
    try {
      const { url } = await cloudSrv.listen(0, '127.0.0.1');
      expect((await rawHttp(url, { method: 'POST', path: '/auth/passkey/options' })).status).toBe(404);
      expect(
        (
          await rawHttp(url, {
            method: 'GET',
            path: '/api/auth/passkeys',
            headers: { Authorization: `Bearer ${ownerToken}` },
          })
        ).status,
      ).toBe(404);
    } finally {
      await cloudSrv.close();
      store.close();
    }
  });

  it('isolates Access Key sign-in from failing passkey storage and keeps logout revocation retryable', async () => {
    const home = makeTempDir('pharos-passkey-resilience-');
    const baseStore = new PharosStore(home);
    const ownerToken = 'owner-resilient-key';
    let failNextRevoke = true;
    let listPasskeysCalls = 0;
    const resilientStore = new Proxy(baseStore, {
      get(target, prop, receiver) {
        if (prop === 'listPasskeys') {
          return () => {
            listPasskeysCalls += 1;
            throw new Error('passkey storage unavailable');
          };
        }
        if (prop === 'revokeSessionNonce') {
          return (nonce: string, expSec: number) => {
            if (failNextRevoke) {
              failNextRevoke = false;
              throw new Error('transient db lock');
            }
            return target.revokeSessionNonce(nonce, expSec);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    const rpId = 'pharos.int.zuboto.com';
    const handle = createPharosHttpServer({
      store: resilientStore,
      authToken: ownerToken,
      authScope: 'all',
      allowedHosts: ['127.0.0.1', rpId],
    });
    let cookie = '';
    try {
      const { url } = await handle.listen(0, '127.0.0.1');

      // Access Key sign-in works cleanly even when WebAuthn is supported and listPasskeys throws
      const getLogin = await rawHttp(url, {
        method: 'GET',
        path: '/auth/login',
        headers: { Host: rpId, 'X-Forwarded-Proto': 'https', Accept: 'text/html' },
      });
      expect(getLogin.status).toBe(200);
      expect(listPasskeysCalls).toBeGreaterThan(0);

      // /auth/passkey/options rejects null JSON body with 400 and >64 KiB body with 413
      const nullOpt = await rawHttp(url, {
        method: 'POST',
        path: '/auth/passkey/options',
        headers: {
          Host: rpId,
          Origin: `https://${rpId}`,
          'X-Forwarded-Proto': 'https',
          'Content-Type': 'application/json',
        },
        body: 'null',
      });
      expect(nullOpt.status).toBe(400);
      const hugeOpt = await rawHttp(url, {
        method: 'POST',
        path: '/auth/passkey/options',
        headers: {
          Host: rpId,
          Origin: `https://${rpId}`,
          'X-Forwarded-Proto': 'https',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ pad: 'a'.repeat(70 * 1024) }),
      });
      expect(hugeOpt.status).toBe(413);

      const postLogin = await rawHttp(url, {
        method: 'POST',
        path: '/auth/login',
        headers: {
          Host: rpId,
          Origin: `https://${rpId}`,
          'X-Forwarded-Proto': 'https',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ accessKey: ownerToken, remember: true }),
      });
      expect(postLogin.status).toBe(200);
      const rawCookie = Array.isArray(postLogin.headers['set-cookie'])
        ? postLogin.headers['set-cookie'][0]!
        : String(postLogin.headers['set-cookie'] ?? '');
      cookie = rawCookie.split(';')[0]!;

      // Attempt 1 logout fails transiently (500)
      const logout1 = await rawHttp(url, {
        method: 'POST',
        path: '/auth/logout',
        headers: {
          Host: rpId,
          Origin: `https://${rpId}`,
          'X-Forwarded-Proto': 'https',
          Cookie: cookie,
          Accept: 'application/json',
        },
      });
      expect(logout1.status).toBe(500);

      // Retry logout succeeds AND durably persists revocation into SQLite
      const logout2 = await rawHttp(url, {
        method: 'POST',
        path: '/auth/logout',
        headers: {
          Host: rpId,
          Origin: `https://${rpId}`,
          'X-Forwarded-Proto': 'https',
          Cookie: cookie,
          Accept: 'application/json',
        },
      });
      expect(logout2.status).toBe(200);
    } finally {
      await handle.close();
    }

    // Restart server: retried logout MUST remain durably revoked
    const restarted = createPharosHttpServer({
      store: baseStore,
      authToken: ownerToken,
      authScope: 'all',
    });
    try {
      const { url } = await restarted.listen(0, '127.0.0.1');
      const replay = await fetch(`${url}/api/workspace`, {
        headers: { Cookie: cookie, 'X-Pharos-UI': '1' },
      });
      expect(replay.status).toBe(401);
    } finally {
      await restarted.close();
      baseStore.close();
    }
  });
});
