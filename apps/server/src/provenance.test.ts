import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { agentMatchesIdentity, type UpsertProgressInput } from '@pharos/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { PharosStore, parseInitialReviewMode } from './db.js';
import { createPharosHttpServer, type PharosHttpServerHandle } from './http.js';
import { startPharosServer } from './index.js';
import { resolvePharosPaths } from './paths.js';
import type { PharosStorePort } from './store-interface.js';
import {
  MAX_PROVENANCE_MCP_BODY_BYTES,
  buildProvenanceCanonical,
  checkProvenanceHeaders,
  computeProvenanceSignatureHex,
  parseProvenanceConfig,
  sha256Hex,
  signProvenanceRequest,
  verifyProvenanceBody,
  type ProvenanceConfig,
} from './provenance.js';

// ── Golden fixture produced by the real Pharos Cloud Edge signer ─────────────
// pharos-cloud/apps/edge-worker/src/crypto.ts `signMcpRequest(secret, { method: 'post',
// pathname: '/mcp?x=1&y=%C3%A9', grantId: 'grt_golden01', agentIdentity: 'claude-web',
// keyId: 'kid_2026', nowMs: 1_800_000_000_123, body })` with secret[i] = i * 7 + 3.
const GOLDEN_SECRET_B64 = 'AwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dw=';
const GOLDEN_KEY_ID = 'kid_2026';
const GOLDEN_NOW_SEC = 1_800_000_000;
const GOLDEN_PATH = '/mcp?x=1&y=%C3%A9';
const GOLDEN_BODY =
  '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"note":"héllo — 世界 ✓"}}';
const GOLDEN_HEADERS: Record<string, string> = {
  'X-Pharos-Grant-Id': 'grt_golden01',
  'X-Pharos-Grant-Agent': 'claude-web',
  'X-Pharos-Key-Id': 'kid_2026',
  'X-Pharos-Timestamp': '1800000000',
  'X-Pharos-Nonce': 'dd37768036eed0428613e0d3de133d1b',
  'X-Pharos-Body-Sha256': '4f0fd2c053e2a371555bbb9c98fee6bd3131b01c7fe49532f630de6dd237a0d4',
  'X-Pharos-Signature': 'v1=7f0a6713362b39ec6f333e0514fed3213b982f9085147c484befb732d20467fb',
};

const CONFIG: ProvenanceConfig = parseProvenanceConfig({
  keyId: GOLDEN_KEY_ID,
  secret: GOLDEN_SECRET_B64,
})!;

const lower = (h: Record<string, string>) =>
  Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'pharos-prov-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

interface Harness {
  store: PharosStore;
  handle: PharosHttpServerHandle;
  url: string;
  clock: { now: number };
  stop: () => Promise<void>;
}

async function startServer(home: string, clock = { now: GOLDEN_NOW_SEC }): Promise<Harness> {
  const store = new PharosStore(home);
  const handle = createPharosHttpServer({
    store,
    provenance: { keyId: GOLDEN_KEY_ID, secret: GOLDEN_SECRET_B64 },
    provenanceNowSec: () => clock.now,
  });
  const { url } = await handle.listen(0, '127.0.0.1');
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await handle.close();
    store.close();
  };
  cleanups.push(close);
  return { store, handle, url, clock, stop: close };
}

const MCP_ACCEPT = 'application/json, text/event-stream';
const listToolsBody = (id = 1) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/list' });

function signed(
  body: string,
  opts: {
    grantId?: string;
    agent?: string;
    nowSec?: number;
    nonce?: string;
    path?: string;
    config?: ProvenanceConfig;
  } = {},
): Record<string, string> {
  return signProvenanceRequest(opts.config ?? CONFIG, {
    method: 'POST',
    pathAndSearch: opts.path ?? '/mcp',
    grantId: opts.grantId ?? 'grt_test',
    agentIdentity: opts.agent ?? 'claude-web',
    nowSec: opts.nowSec ?? GOLDEN_NOW_SEC,
    nonce: opts.nonce ?? randomBytes(16).toString('hex'),
    body: Buffer.from(body, 'utf8'),
  });
}

async function postMcp(
  url: string,
  body: string | Buffer,
  headers: Record<string, string>,
  path = '/mcp',
): Promise<Response> {
  return fetch(`${url}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: MCP_ACCEPT, ...headers },
    body,
  });
}

async function expectProvenanceError(res: Response, status: number, code: string, reason?: string) {
  expect(res.status).toBe(status);
  const json = (await res.json()) as {
    jsonrpc: string;
    error: { code: number; message: string; data: { code: string; reason: string } };
  };
  expect(json.jsonrpc).toBe('2.0');
  expect(json.error.code).toBe(-32001);
  expect(json.error.data.code).toBe(code);
  if (reason) expect(json.error.data.reason).toBe(reason);
  return json;
}

/** MCP client whose fetch signs every POST like the Edge Worker (fresh nonce each time). */
async function grantClient(h: Harness, grantId: string, agent: string): Promise<Client> {
  const signingFetch = async (input: string | URL | Request, init?: RequestInit) => {
    if ((init?.method ?? 'GET').toUpperCase() !== 'POST') return fetch(input, init);
    const body = typeof init?.body === 'string' ? init.body : '';
    const target = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const headers = new Headers(init?.headers);
    for (const [k, v] of Object.entries(
      signed(body, { grantId, agent, nowSec: h.clock.now, path: target.pathname + target.search }),
    )) {
      headers.set(k, v);
    }
    return fetch(input, { ...init, headers });
  };
  const client = new Client({ name: `grant-${grantId}`, version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${h.url}/mcp`), { fetch: signingFetch }),
  );
  cleanups.push(() => client.close());
  return client;
}

type ToolResult = {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
  structuredContent?: { code?: string; error?: string; statusCode?: number };
};

async function upsert(client: Client, args: UpsertProgressInput): Promise<ToolResult> {
  return (await client.callTool({
    name: 'upsert_progress',
    arguments: args as unknown as Record<string, unknown>,
  })) as ToolResult;
}

type Update = NonNullable<UpsertProgressInput['items']>[number];
const project = { id: 'prj_prov' };
const taskBase = (id: string, fields: Partial<Update> = {}): Update => ({
  id,
  title: `Task ${id}`,
  kind: 'action',
  status: 'open',
  summary: 'Build the thing',
  ...fields,
});

function seedTask(store: PharosStore, id: string, fields: Partial<Update> = {}) {
  store.upsertProgress({
    project: { ...project, name: 'Provenance', summary: 'Provenance checks' },
    items: [
      taskBase(id, {
        doneWhen: 'Tests pass',
        assignee: 'quill',
        reviewers: ['ledger', 'codex'],
        ...fields,
      }),
    ],
  });
}

const readItem = (store: PharosStore, id: string) =>
  store.getProjectSnapshot(project.id).items.find((i) => i.id === id)!;

// ── (a) Canonical v1 signature parity with the Edge Worker ───────────────────
describe('v1 canonical signature (Edge parity)', () => {
  it('verifies the golden Edge-signed request with a UTF-8 body and query string', () => {
    const check = checkProvenanceHeaders(CONFIG, lower(GOLDEN_HEADERS), GOLDEN_NOW_SEC);
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    const result = verifyProvenanceBody(CONFIG, check.headers, {
      method: 'POST',
      pathAndSearch: GOLDEN_PATH,
      body: Buffer.from(GOLDEN_BODY, 'utf8'),
    });
    expect(result).toMatchObject({
      ok: true,
      verified: {
        grantId: 'grt_golden01',
        agentIdentity: 'claude-web',
        keyId: 'kid_2026',
        timestamp: GOLDEN_NOW_SEC,
        nonce: 'dd37768036eed0428613e0d3de133d1b',
      },
    });
  });

  it('reproduces the Edge headers byte-for-byte from the same inputs', () => {
    expect(sha256Hex(Buffer.from(GOLDEN_BODY, 'utf8'))).toBe(GOLDEN_HEADERS['X-Pharos-Body-Sha256']);
    const canonical = buildProvenanceCanonical({
      method: 'post',
      pathAndSearch: GOLDEN_PATH,
      grantId: 'grt_golden01',
      agentIdentity: 'claude-web',
      keyId: GOLDEN_KEY_ID,
      timestamp: '1800000000',
      nonce: 'dd37768036eed0428613e0d3de133d1b',
      bodySha256: GOLDEN_HEADERS['X-Pharos-Body-Sha256']!,
    });
    expect(canonical.split('\n')).toHaveLength(9);
    expect(canonical.endsWith('\n')).toBe(false);
    expect(`v1=${computeProvenanceSignatureHex(CONFIG.secret, canonical)}`).toBe(
      GOLDEN_HEADERS['X-Pharos-Signature'],
    );
    expect(
      signProvenanceRequest(CONFIG, {
        method: 'post',
        pathAndSearch: GOLDEN_PATH,
        grantId: 'grt_golden01',
        agentIdentity: 'claude-web',
        nowSec: GOLDEN_NOW_SEC,
        nonce: 'dd37768036eed0428613e0d3de133d1b',
        body: Buffer.from(GOLDEN_BODY, 'utf8'),
      }),
    ).toEqual(GOLDEN_HEADERS);
  });

  it('accepts the golden request over HTTP and rejects the same request replayed', async () => {
    const h = await startServer(tempHome());
    const first = await postMcp(h.url, GOLDEN_BODY, GOLDEN_HEADERS, GOLDEN_PATH);
    expect(first.status).toBe(200);
    await first.text();
    const replay = await postMcp(h.url, GOLDEN_BODY, GOLDEN_HEADERS, GOLDEN_PATH);
    const json = await expectProvenanceError(replay, 401, 'PROVENANCE_REPLAY', 'REPLAYED_NONCE');
    expect(json.error.message).toContain('REPLAYED_NONCE');
  });

  it('rejects a signature made for another path or query string', async () => {
    const h = await startServer(tempHome());
    const res = await postMcp(h.url, GOLDEN_BODY, GOLDEN_HEADERS, '/mcp?x=2&y=%C3%A9');
    await expectProvenanceError(res, 401, 'PROVENANCE_INVALID', 'BAD_SIGNATURE');
  });
});

// ── (b) Rejections ───────────────────────────────────────────────────────────
describe('provenance rejections on POST /mcp', () => {
  it('rejects every missing header', async () => {
    const h = await startServer(tempHome());
    const body = listToolsBody();
    for (const name of Object.keys(GOLDEN_HEADERS)) {
      const headers = signed(body);
      delete headers[name];
      await expectProvenanceError(
        await postMcp(h.url, body, headers),
        401,
        'PROVENANCE_INVALID',
        'MISSING_HEADER',
      );
    }
    // An unsigned request (no headers at all) is refused too.
    await expectProvenanceError(await postMcp(h.url, body, {}), 401, 'PROVENANCE_INVALID');
  });

  it('rejects a wrong key id, a bad signature and malformed fields', async () => {
    const h = await startServer(tempHome());
    const body = listToolsBody();
    const otherKey = parseProvenanceConfig({ keyId: 'kid_other', secret: GOLDEN_SECRET_B64 })!;
    await expectProvenanceError(
      await postMcp(h.url, body, signed(body, { config: otherKey })),
      401,
      'PROVENANCE_INVALID',
      'UNKNOWN_KEY_ID',
    );

    const wrongSecret = parseProvenanceConfig({
      keyId: GOLDEN_KEY_ID,
      secret: randomBytes(32).toString('base64'),
    })!;
    await expectProvenanceError(
      await postMcp(h.url, body, signed(body, { config: wrongSecret })),
      401,
      'PROVENANCE_INVALID',
      'BAD_SIGNATURE',
    );

    const tampered = signed(body);
    const sig = tampered['X-Pharos-Signature']!;
    tampered['X-Pharos-Signature'] = sig.slice(0, -1) + (sig.endsWith('0') ? '1' : '0');
    await expectProvenanceError(
      await postMcp(h.url, body, tampered),
      401,
      'PROVENANCE_INVALID',
      'BAD_SIGNATURE',
    );

    const cases: Array<[string, string, string]> = [
      ['X-Pharos-Signature', `v1=${'A'.repeat(64)}`, 'BAD_SIGNATURE_FORMAT'],
      ['X-Pharos-Nonce', 'xyz', 'BAD_NONCE'],
      ['X-Pharos-Grant-Id', 'grt bad', 'BAD_GRANT_ID'],
      ['X-Pharos-Grant-Agent', '-leading-dash', 'BAD_AGENT_IDENTITY'],
      ['X-Pharos-Timestamp', '1800000000.5', 'BAD_TIMESTAMP'],
      ['X-Pharos-Body-Sha256', 'F'.repeat(64), 'BAD_BODY_SHA256'],
    ];
    for (const [name, value, reason] of cases) {
      await expectProvenanceError(
        await postMcp(h.url, body, { ...signed(body), [name]: value }),
        401,
        'PROVENANCE_INVALID',
        reason,
      );
    }
  });

  it('rejects a body that does not match its signed SHA-256', async () => {
    const h = await startServer(tempHome());
    const headers = signed(listToolsBody(1));
    await expectProvenanceError(
      await postMcp(h.url, listToolsBody(2), headers),
      401,
      'PROVENANCE_BODY_MISMATCH',
    );
  });

  it('returns 413 for bodies over 256 KiB, and accepts a body at the limit through verification', async () => {
    const h = await startServer(tempHome());
    const big = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: { pad: 'x'.repeat(MAX_PROVENANCE_MCP_BODY_BYTES) },
    });
    await expectProvenanceError(
      await postMcp(h.url, big, signed(big)),
      413,
      'PROVENANCE_BODY_TOO_LARGE',
    );

    const prefix = '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"pad":"';
    const suffix = '"}}';
    const exact =
      prefix + 'y'.repeat(MAX_PROVENANCE_MCP_BODY_BYTES - prefix.length - suffix.length) + suffix;
    expect(Buffer.byteLength(exact)).toBe(MAX_PROVENANCE_MCP_BODY_BYTES);
    const res = await postMcp(h.url, exact, signed(exact));
    expect(res.status).not.toBe(401);
    expect(res.status).not.toBe(413);
    await res.text();
  });

  it('rejects timestamps more than 60 seconds in the past or future', async () => {
    const h = await startServer(tempHome());
    const body = listToolsBody();
    await expectProvenanceError(
      await postMcp(h.url, body, signed(body, { nowSec: GOLDEN_NOW_SEC - 61 })),
      401,
      'PROVENANCE_EXPIRED',
      'TIMESTAMP_EXPIRED',
    );
    await expectProvenanceError(
      await postMcp(h.url, body, signed(body, { nowSec: GOLDEN_NOW_SEC + 61 })),
      401,
      'PROVENANCE_EXPIRED',
      'TIMESTAMP_IN_FUTURE',
    );
    for (const skew of [-60, 60]) {
      const ok = await postMcp(h.url, body, signed(body, { nowSec: GOLDEN_NOW_SEC + skew }));
      expect(ok.status).toBe(200);
      await ok.text();
    }
  });

  it('rejects reserved agent identities case-insensitively', async () => {
    const h = await startServer(tempHome());
    const body = listToolsBody();
    for (const agent of ['owner', 'Human', 'YOU', 'Pharos']) {
      await expectProvenanceError(
        await postMcp(h.url, body, signed(body, { agent })),
        401,
        'PROVENANCE_INVALID',
        'RESERVED_AGENT_IDENTITY',
      );
    }
  });

  it('fails closed on partial or malformed configuration and stays off when neither is set', async () => {
    expect(parseProvenanceConfig({})).toBeNull();
    expect(parseProvenanceConfig({ keyId: '', secret: '' })).toBeNull();
    const bad: Array<{ keyId?: string; secret?: string }> = [
      { keyId: GOLDEN_KEY_ID },
      { secret: GOLDEN_SECRET_B64 },
      { keyId: 'bad key', secret: GOLDEN_SECRET_B64 },
      { keyId: 'k'.repeat(129), secret: GOLDEN_SECRET_B64 },
      { keyId: GOLDEN_KEY_ID, secret: GOLDEN_SECRET_B64.replace('=', '') },
      { keyId: GOLDEN_KEY_ID, secret: ` ${GOLDEN_SECRET_B64}` },
      { keyId: GOLDEN_KEY_ID, secret: randomBytes(31).toString('base64') },
      { keyId: GOLDEN_KEY_ID, secret: randomBytes(33).toString('base64') },
      { keyId: GOLDEN_KEY_ID, secret: Buffer.alloc(32, 0xfb).toString('base64url') + '=' },
      // Non-canonical final character (low bits set) decodes to 32 bytes but is not strict base64.
      { keyId: GOLDEN_KEY_ID, secret: `${GOLDEN_SECRET_B64.slice(0, 42)}x=` },
    ];
    for (const input of bad) {
      expect(() => parseProvenanceConfig(input), JSON.stringify(input)).toThrow(
        /PHAROS_PROVENANCE/,
      );
    }

    const home = tempHome();
    const store = new PharosStore(home);
    cleanups.push(() => store.close());
    expect(() => createPharosHttpServer({ store, provenance: { keyId: GOLDEN_KEY_ID } })).toThrow(
      /must be set together/,
    );
    // Same store, but an adapter without the nonce seam.
    const noNonces = Object.create(store) as PharosStorePort;
    Object.defineProperty(noNonces, 'consumeProvenanceNonce', { value: undefined });
    expect(() =>
      createPharosHttpServer({
        store: noNonces,
        provenance: { keyId: GOLDEN_KEY_ID, secret: GOLDEN_SECRET_B64 },
      }),
    ).toThrow(/consumeProvenanceNonce/);

    // Neither set: local mode, an unsigned MCP client works as before.
    const handle = createPharosHttpServer({ store, provenance: {} });
    const { url } = await handle.listen(0, '127.0.0.1');
    cleanups.push(() => handle.close());
    const client = new Client({ name: 'local', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));
    cleanups.push(() => client.close());
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toContain('upsert_progress');
  });

  it('refuses to start the server on a partial provenance configuration before opening the database', async () => {
    const home = tempHome();
    await expect(
      startPharosServer({
        homeDir: home,
        port: 0,
        seed: false,
        registerSignalHandlers: false,
        provenance: { secret: GOLDEN_SECRET_B64 },
        logger: { log: () => undefined, warn: () => undefined },
      }),
    ).rejects.toThrow(/must be set together/);
    expect(existsSync(resolvePharosPaths(home).dbPath)).toBe(false);
  });
});

// ── (c) Nonce replay and pruning ─────────────────────────────────────────────
describe('nonce replay protection', () => {
  it('rejects a replayed nonce in-process and after the database is closed and reopened', async () => {
    const home = tempHome();
    const body = listToolsBody();
    const headers = signed(body);
    const first = await startServer(home);
    const ok = await postMcp(first.url, body, headers);
    expect(ok.status).toBe(200);
    await ok.text();
    await expectProvenanceError(
      await postMcp(first.url, body, headers),
      401,
      'PROVENANCE_REPLAY',
      'REPLAYED_NONCE',
    );
    await first.stop();

    const second = await startServer(home);
    await expectProvenanceError(
      await postMcp(second.url, body, headers),
      401,
      'PROVENANCE_REPLAY',
      'REPLAYED_NONCE',
    );
    // A different nonce with the same body still works.
    const fresh = await postMcp(second.url, body, signed(body));
    expect(fresh.status).toBe(200);
    await fresh.text();
  });

  it('does not record a nonce from a request that failed verification', async () => {
    const h = await startServer(tempHome());
    const body = listToolsBody();
    const nonce = randomBytes(16).toString('hex');
    const badSig = { ...signed(body, { nonce }), 'X-Pharos-Signature': `v1=${'0'.repeat(64)}` };
    await expectProvenanceError(await postMcp(h.url, body, badSig), 401, 'PROVENANCE_INVALID');
    const good = await postMcp(h.url, body, signed(body, { nonce }));
    expect(good.status).toBe(200);
    await good.text();
  });

  it('prunes expired nonces and lets an expired nonce record be reclaimed', () => {
    const home = tempHome();
    const store = new PharosStore(home);
    cleanups.push(() => store.close());
    const n1 = 'a1'.repeat(16);
    const n2 = 'b2'.repeat(16);
    expect(store.consumeProvenanceNonce(n1, 1_075, 1_000)).toBe(true);
    expect(store.consumeProvenanceNonce(n1, 1_080, 1_005)).toBe(false);
    // Case-insensitive: the same hex nonce in upper case is still a replay.
    expect(store.consumeProvenanceNonce(n1.toUpperCase(), 1_080, 1_005)).toBe(false);
    expect(store.consumeProvenanceNonce(n2, 1_085, 1_010)).toBe(true);

    const countRows = () => {
      const db = new DatabaseSync(store.paths.dbPath, { readOnly: true });
      try {
        return (
          db.prepare('SELECT nonce FROM provenance_nonces ORDER BY nonce').all() as Array<{
            nonce: string;
          }>
        ).map((r) => r.nonce);
      } finally {
        db.close();
      }
    };
    expect(countRows()).toEqual([n1, n2]);

    // Past both expiries: n1 is consumable again and the stale n2 row is pruned.
    expect(store.consumeProvenanceNonce(n1, 2_075, 2_000)).toBe(true);
    expect(countRows()).toEqual([n1]);
    expect(store.consumeProvenanceNonce(n1, 2_080, 2_005)).toBe(false);
  });
});

// ── (d) Grant-bound identity ─────────────────────────────────────────────────
describe('grant-bound agent identity', () => {
  it('rejects claim, comment, confirmReview, createdBy and resolvedBy under another agent name', async () => {
    const h = await startServer(tempHome());
    seedTask(h.store, 'itm_id', { assignee: null, reviewers: ['codex'] });
    const client = await grantClient(h, 'grt_cw', 'claude-web');

    const attempts: UpsertProgressInput[] = [
      { project, items: [taskBase('itm_id', { claim: { agent: 'codex' } })] },
      { project, comments: [{ itemId: 'itm_id', author: 'codex', body: 'Looks good' }] },
      { project, items: [taskBase('itm_id', { confirmReview: { reviewer: 'codex' } })] },
      { project, items: [taskBase('itm_new', { doneWhen: 'x', reviewers: ['codex'], createdBy: 'codex' })] },
      { project, resolveComments: [{ commentId: 'cmt_none', resolvedBy: 'codex' }] },
    ];
    for (const args of attempts) {
      const res = await upsert(client, args);
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(res.structuredContent).toMatchObject({
        code: 'PROVENANCE_IDENTITY_MISMATCH',
        statusCode: 403,
      });
    }
    expect(readItem(h.store, 'itm_id').claimedBy).toBeUndefined();

    // Own identity (any case) works.
    const ok = await upsert(client, {
      project,
      items: [taskBase('itm_id', { claim: { agent: 'Claude-Web' } })],
      comments: [{ itemId: 'itm_id', author: 'claude-web', body: 'Starting' }],
    });
    expect(ok.isError).toBeFalsy();
    expect(readItem(h.store, 'itm_id').claimedBy).toBe('Claude-Web');
  });
});

// ── (e) Cross-grant self-review defense ──────────────────────────────────────
describe('cross-grant self-review defense', () => {
  it('blocks the grant that claimed and edited a task from confirming it under a new name', async () => {
    // Guard: the names must not already match by the name-based identity rules.
    expect(agentMatchesIdentity('quill', 'ledger')).toBe(false);
    const h = await startServer(tempHome());
    seedTask(h.store, 'itm_x');

    const asQuill = await grantClient(h, 'grt_1', 'quill');
    expect((await upsert(asQuill, { project, items: [taskBase('itm_x', { claim: { agent: 'quill' } })] })).isError).toBeFalsy();
    expect(
      (await upsert(asQuill, { project, items: [taskBase('itm_x', { status: 'in_progress', outcomes: ['Draft ready'] })] })).isError,
    ).toBeFalsy();

    // The Edge now signs the same grant as "ledger" (a listed reviewer).
    const renamed = await grantClient(h, 'grt_1', 'ledger');
    const blocked = await upsert(renamed, {
      project,
      items: [taskBase('itm_x', { status: 'in_progress', confirmReview: { reviewer: 'ledger' } })],
    });
    expect(blocked.isError).toBe(true);
    expect(blocked.structuredContent?.code).toBe('REVIEW_GATE_BLOCKED');
    expect(blocked.content[0]!.text).toMatch(/grant that claimed or last changed/);
    expect(readItem(h.store, 'itm_x').reviewConfirmations).toBeUndefined();

    // A distinct grant may confirm.
    const codex = await grantClient(h, 'grt_2', 'codex');
    const allowed = await upsert(codex, {
      project,
      items: [taskBase('itm_x', { status: 'in_progress', confirmReview: { reviewer: 'codex' } })],
    });
    expect(allowed.isError).toBeFalsy();
    expect(readItem(h.store, 'itm_x').reviewConfirmations?.map((c) => c.reviewer)).toEqual(['codex']);
  });

  it('blocks a grant that last changed a task (without claiming it) from confirming it', async () => {
    const h = await startServer(tempHome());
    seedTask(h.store, 'itm_y', { assignee: null });
    const editor = await grantClient(h, 'grt_3', 'scribe');
    expect(
      (await upsert(editor, { project, items: [taskBase('itm_y', { status: 'in_progress' })] })).isError,
    ).toBeFalsy();
    const renamed = await grantClient(h, 'grt_3', 'ledger');
    const blocked = await upsert(renamed, {
      project,
      items: [taskBase('itm_y', { status: 'in_progress', confirmReview: { reviewer: 'ledger' } })],
    });
    expect(blocked.structuredContent?.code).toBe('REVIEW_GATE_BLOCKED');
    expect(blocked.content[0]!.text).toMatch(/grant that claimed or last changed/);
  });

  it('keeps the claiming grant blocked after it releases the task', () => {
    const home = tempHome();
    const store = new PharosStore(home);
    cleanups.push(() => store.close());
    seedTask(store, 'itm_r');
    const w = (u: Partial<Update>, grantId: string) =>
      store.upsertProgress({ project, items: [taskBase('itm_r', u)] }, { grantId });
    w({ claim: { agent: 'quill' } }, 'grt_w');
    w({ status: 'in_progress', release: { agent: 'quill' } }, 'grt_w');
    // Someone else touches it afterwards, so last-mutated is no longer grt_w.
    w({ status: 'in_progress' }, 'grt_other');
    expect(() =>
      w({ status: 'in_progress', confirmReview: { reviewer: 'ledger' } }, 'grt_w'),
    ).toThrow(/grant that claimed or last changed/);
  });
});

// ── (f) Revision-bound confirmReview ─────────────────────────────────────────
describe('revision-bound review confirmation', () => {
  function setup(id: string) {
    const home = tempHome();
    const store = new PharosStore(home);
    cleanups.push(() => store.close());
    seedTask(store, id);
    const write = (u: Partial<Update>, grantId: string) =>
      store.upsertProgress({ project, items: [taskBase(id, u)] }, { grantId });
    write({ claim: { agent: 'quill' } }, 'grt_worker');
    write({ status: 'in_progress', confirmReview: { reviewer: 'codex' } }, 'grt_reviewer');
    const rawConfirmations = () => {
      const db = new DatabaseSync(store.paths.dbPath, { readOnly: true });
      try {
        const row = db
          .prepare('SELECT review_confirmations_json, review_spec_version FROM items WHERE id = ?')
          .get(id) as { review_confirmations_json: string | null; review_spec_version: number };
        return {
          version: row.review_spec_version,
          list: JSON.parse(row.review_confirmations_json ?? '[]') as Array<Record<string, unknown>>,
        };
      } finally {
        db.close();
      }
    };
    return { store, write, rawConfirmations };
  }

  it('lets the assignee mark done with a new summary and outcomes after confirmation', () => {
    const { store, write, rawConfirmations } = setup('itm_f1');
    expect(rawConfirmations().list).toEqual([
      expect.objectContaining({ reviewer: 'codex', grantId: 'grt_reviewer', specVersion: 1 }),
    ]);
    write(
      { status: 'done', summary: 'Completed after codex review', outcomes: ['Shipped'] },
      'grt_worker',
    );
    const item = readItem(store, 'itm_f1');
    expect(item.status).toBe('done');
    expect(item.outcomes).toEqual(['Shipped']);
    // Server-only metadata survives the done write and never reaches public reads.
    expect(rawConfirmations().list).toEqual([
      expect.objectContaining({ reviewer: 'codex', grantId: 'grt_reviewer', specVersion: 1 }),
    ]);
    expect(item.reviewConfirmations?.[0]).not.toHaveProperty('grantId');
    expect(item.reviewConfirmations?.[0]).not.toHaveProperty('specVersion');
  });

  it('invalidates a confirmation when doneWhen changes, until it is confirmed again', () => {
    const { store, write, rawConfirmations } = setup('itm_f2');
    write({ status: 'in_progress', doneWhen: 'Tests pass and docs updated' }, 'grt_worker');
    expect(rawConfirmations()).toEqual({ version: 2, list: [] });
    expect(readItem(store, 'itm_f2').reviewConfirmations).toBeUndefined();
    expect(() => write({ status: 'done', outcomes: ['Shipped'] }, 'grt_worker')).toThrow(
      /REVIEW_GATE_BLOCKED|requires at least one listed reviewer/,
    );
    write({ status: 'in_progress', confirmReview: { reviewer: 'codex' } }, 'grt_reviewer');
    expect(rawConfirmations().list).toEqual([
      expect.objectContaining({ reviewer: 'codex', specVersion: 2 }),
    ]);
    write({ status: 'done', outcomes: ['Shipped'] }, 'grt_worker');
    expect(readItem(store, 'itm_f2').status).toBe('done');
  });

  it('invalidates a confirmation when the summary changes on an open task', () => {
    const { write } = setup('itm_f3');
    write({ status: 'in_progress', summary: 'Build a different thing' }, 'grt_worker');
    expect(() => write({ status: 'done', summary: 'Built it' }, 'grt_worker')).toThrow(
      /requires at least one listed reviewer/,
    );
  });

  it('blocks marking done in the same call that changes doneWhen', () => {
    const { store, write } = setup('itm_f4');
    expect(() =>
      write({ status: 'done', doneWhen: 'Anything goes', outcomes: ['Shipped'] }, 'grt_worker'),
    ).toThrow(/requires at least one listed reviewer/);
    expect(readItem(store, 'itm_f4').status).toBe('in_progress');
  });

  it('bumps the version when a done task is reopened', () => {
    const { store, write, rawConfirmations } = setup('itm_f5');
    write({ status: 'done', outcomes: ['Shipped'] }, 'grt_worker');
    write({ status: 'in_progress' }, 'grt_worker');
    expect(rawConfirmations()).toEqual({ version: 2, list: [] });
    expect(() => write({ status: 'done' }, 'grt_worker')).toThrow(
      /requires at least one listed reviewer/,
    );
    expect(readItem(store, 'itm_f5').status).toBe('in_progress');
  });

  it('does not treat stored whitespace around doneWhen as a change', () => {
    const home = tempHome();
    const store = new PharosStore(home);
    cleanups.push(() => store.close());
    seedTask(store, 'itm_ws');
    const raw = new DatabaseSync(store.paths.dbPath);
    try {
      raw.prepare("UPDATE items SET done_when = ' Tests pass ' WHERE id = 'itm_ws'").run();
    } finally {
      raw.close();
    }
    const write = (u: Partial<Update>, grantId: string) =>
      store.upsertProgress({ project, items: [taskBase('itm_ws', u)] }, { grantId });
    write({ claim: { agent: 'quill' } }, 'grt_worker');
    write({ status: 'in_progress', confirmReview: { reviewer: 'codex' } }, 'grt_reviewer');
    write({ status: 'done', outcomes: ['Shipped'] }, 'grt_worker');
    expect(readItem(store, 'itm_ws').status).toBe('done');
  });

  it('runs the normal confirm-then-done flow end to end over signed MCP', async () => {
    const h = await startServer(tempHome());
    seedTask(h.store, 'itm_f6');
    const worker = await grantClient(h, 'grt_w6', 'quill');
    const reviewer = await grantClient(h, 'grt_r6', 'codex');
    expect((await upsert(worker, { project, items: [taskBase('itm_f6', { claim: { agent: 'quill' } })] })).isError).toBeFalsy();
    expect(
      (await upsert(reviewer, { project, items: [taskBase('itm_f6', { status: 'in_progress', confirmReview: { reviewer: 'codex' } })] })).isError,
    ).toBeFalsy();
    const done = await upsert(worker, {
      project,
      items: [taskBase('itm_f6', { status: 'done', summary: 'Done after review', outcomes: ['Merged'], release: { agent: 'quill' } })],
    });
    expect(done.isError).toBeFalsy();
    expect(readItem(h.store, 'itm_f6')).toMatchObject({ status: 'done', outcomes: ['Merged'] });
  });
});

// ── (h) Review-gate hardening (independent review follow-ups) ────────────────
describe('review gate hardening', () => {
  function storeWith(id: string, fields: Partial<Update> = {}) {
    const home = tempHome();
    const store = new PharosStore(home);
    cleanups.push(() => store.close());
    seedTask(store, id, fields);
    const write = (u: Partial<Update>, grantId: string) =>
      store.upsertProgress({ project, items: [taskBase(id, u)] }, { grantId });
    return { store, write };
  }

  it("keeps reviewer #1's approval under reviewPolicy 'all' when reviewer #2 sends a different summary", () => {
    const { store, write } = storeWith('itm_h1', { reviewPolicy: 'all' });
    write({ claim: { agent: 'quill' } }, 'grt_worker');
    write({ status: 'in_progress', confirmReview: { reviewer: 'ledger' } }, 'grt_ledger');
    write(
      {
        status: 'in_progress',
        summary: 'Reviewed: looks right to me',
        confirmReview: { reviewer: 'codex' },
      },
      'grt_codex',
    );
    const item = readItem(store, 'itm_h1');
    expect(item.reviewConfirmations?.map((c) => c.reviewer).sort()).toEqual(['codex', 'ledger']);
    // The reviewer's summary is not written over the task's summary.
    expect(item.summary).toBe('Build the thing');
    write({ status: 'done', outcomes: ['Shipped'] }, 'grt_worker');
    expect(readItem(store, 'itm_h1').status).toBe('done');
  });

  it('rejects confirmReview in the same call that changes doneWhen, outcomes or title', () => {
    const { store, write } = storeWith('itm_h2');
    write({ claim: { agent: 'quill' } }, 'grt_worker');
    const mixed: Array<Partial<Update>> = [
      { doneWhen: 'Anything goes' },
      { outcomes: ['Approved by me'] },
      { title: 'Renamed task' },
    ];
    for (const extra of mixed) {
      let err: unknown;
      try {
        write({ status: 'in_progress', confirmReview: { reviewer: 'codex' }, ...extra }, 'grt_rev');
      } catch (e) {
        err = e;
      }
      expect(err, JSON.stringify(extra)).toMatchObject({ code: 'REVIEW_GATE_BLOCKED' });
      expect(String((err as Error).message)).toMatch(/same call as confirmReview/);
    }
    const item = readItem(store, 'itm_h2');
    expect(item.reviewConfirmations).toBeUndefined();
    expect(item.doneWhen).toBe('Tests pass');
  });

  it('rejects confirmReview in the same call that reopens a done task', () => {
    const { store, write } = storeWith('itm_h2b');
    write({ claim: { agent: 'quill' } }, 'grt_worker');
    write({ status: 'in_progress', confirmReview: { reviewer: 'codex' } }, 'grt_rev');
    write({ status: 'done', outcomes: ['Shipped'] }, 'grt_worker');
    expect(() =>
      write({ status: 'in_progress', confirmReview: { reviewer: 'ledger' } }, 'grt_rev2'),
    ).toThrow(/same call as confirmReview/);
    expect(readItem(store, 'itm_h2b').status).toBe('done');
  });

  it('blocks changing doneWhen on a done task under its earlier approval', () => {
    const { store, write } = storeWith('itm_h3');
    write({ claim: { agent: 'quill' } }, 'grt_worker');
    write({ status: 'in_progress', confirmReview: { reviewer: 'codex' } }, 'grt_rev');
    write({ status: 'done', outcomes: ['Shipped'] }, 'grt_worker');
    let err: unknown;
    try {
      write({ status: 'done', doneWhen: 'Anything goes' }, 'grt_worker');
    } catch (e) {
      err = e;
    }
    expect(err).toMatchObject({ code: 'REVIEW_GATE_BLOCKED' });
    expect(String((err as Error).message)).toMatch(/Cannot change doneWhen on done task/);
    const item = readItem(store, 'itm_h3');
    expect(item.doneWhen).toBe('Tests pass');
    expect(item.status).toBe('done');
    // Reopening, changing doneWhen and re-confirming is the supported path; the old approval is gone.
    write({ status: 'in_progress', doneWhen: 'Tests pass and docs updated' }, 'grt_worker');
    expect(readItem(store, 'itm_h3').reviewConfirmations).toBeUndefined();
    expect(() => write({ status: 'done' }, 'grt_worker')).toThrow(/requires at least one listed reviewer/);
  });

  it('rejects one grant confirming two reviewer slots under a new name', async () => {
    const h = await startServer(tempHome());
    seedTask(h.store, 'itm_h4', { reviewers: ['claude', 'codex'], reviewPolicy: 'all' });
    const worker = await grantClient(h, 'grt_1', 'quill');
    expect((await upsert(worker, { project, items: [taskBase('itm_h4', { claim: { agent: 'quill' } })] })).isError).toBeFalsy();

    const asClaude = await grantClient(h, 'grt_2', 'claude');
    expect(
      (await upsert(asClaude, { project, items: [taskBase('itm_h4', { status: 'in_progress', confirmReview: { reviewer: 'claude' } })] })).isError,
    ).toBeFalsy();

    // The Edge now signs grt_2 as "codex".
    const asCodex = await grantClient(h, 'grt_2', 'codex');
    const blocked = await upsert(asCodex, {
      project,
      items: [taskBase('itm_h4', { status: 'in_progress', confirmReview: { reviewer: 'codex' } })],
    });
    expect(blocked.isError).toBe(true);
    expect(blocked.structuredContent?.code).toBe('REVIEW_GATE_BLOCKED');
    expect(blocked.content[0]!.text).toMatch(/already confirmed another reviewer slot/);
    expect(readItem(h.store, 'itm_h4').reviewConfirmations?.map((c) => c.reviewer)).toEqual(['claude']);
    const notDone = await upsert(worker, { project, items: [taskBase('itm_h4', { status: 'done' })] });
    expect(notDone.structuredContent?.code).toBe('REVIEW_GATE_BLOCKED');

    // A distinct grant fills the second slot.
    const realCodex = await grantClient(h, 'grt_3', 'codex');
    expect(
      (await upsert(realCodex, { project, items: [taskBase('itm_h4', { status: 'in_progress', confirmReview: { reviewer: 'codex' } })] })).isError,
    ).toBeFalsy();
    expect((await upsert(worker, { project, items: [taskBase('itm_h4', { status: 'done' })] })).isError).toBeFalsy();
  });

  it('rejects a request whose slow body outlasts the timestamp window, without consuming its nonce', async () => {
    const h = await startServer(tempHome());
    const body = listToolsBody(7);
    const headers = signed(body, { nowSec: GOLDEN_NOW_SEC });
    const target = new URL(`${h.url}/mcp`);
    const slow = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = httpRequest(
        {
          host: target.hostname,
          port: target.port,
          path: '/mcp',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: MCP_ACCEPT,
            'Content-Length': String(Buffer.byteLength(body)),
            ...headers,
          },
        },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (c: string) => (text += c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
        },
      );
      req.on('error', reject);
      const half = Math.floor(body.length / 2);
      req.write(body.slice(0, half));
      // The header check has passed; the clock moves past the window before the body finishes.
      setTimeout(() => {
        h.clock.now = GOLDEN_NOW_SEC + 61;
        req.end(body.slice(half));
      }, 100);
    });
    expect(slow.status).toBe(401);
    const json = JSON.parse(slow.text) as { error: { data: { code: string; reason: string } } };
    expect(json.error.data).toEqual({ code: 'PROVENANCE_EXPIRED', reason: 'TIMESTAMP_EXPIRED' });

    // The nonce was not recorded: the same signed request succeeds inside the window.
    h.clock.now = GOLDEN_NOW_SEC;
    const retry = await postMcp(h.url, body, headers);
    expect(retry.status).toBe(200);
    await retry.text();
  });

  it('rejects release.agent and revokeReview.reviewer under another agent name', async () => {
    const h = await startServer(tempHome());
    seedTask(h.store, 'itm_h6', { assignee: null, reviewers: ['codex'] });
    const quill = await grantClient(h, 'grt_q', 'quill');
    expect((await upsert(quill, { project, items: [taskBase('itm_h6', { claim: { agent: 'quill' } })] })).isError).toBeFalsy();
    const codex = await grantClient(h, 'grt_c', 'codex');
    expect(
      (await upsert(codex, { project, items: [taskBase('itm_h6', { status: 'in_progress', confirmReview: { reviewer: 'codex' } })] })).isError,
    ).toBeFalsy();

    const other = await grantClient(h, 'grt_o', 'scribe');
    for (const extra of [
      { status: 'in_progress', release: { agent: 'quill' } },
      { status: 'in_progress', revokeReview: { reviewer: 'codex' } },
    ] as Array<Partial<Update>>) {
      const res = await upsert(other, { project, items: [taskBase('itm_h6', extra)] });
      expect(res.isError, JSON.stringify(extra)).toBe(true);
      expect(res.structuredContent).toMatchObject({
        code: 'PROVENANCE_IDENTITY_MISMATCH',
        statusCode: 403,
      });
    }
    const item = readItem(h.store, 'itm_h6');
    expect(item.claimedBy).toBe('quill');
    expect(item.reviewConfirmations?.map((c) => c.reviewer)).toEqual(['codex']);
  });

  it('rejects a batch combining confirmReview with another update for the same task', () => {
    const store = new PharosStore(tempHome());
    cleanups.push(() => store.close());
    seedTask(store, 'itm_h7', { reviewers: ['codex'] });

    // Confirm first, then edit & close in the same batch -> must fail atomically
    expect(() =>
      store.upsertProgress(
        {
          project,
          items: [
            taskBase('itm_h7', { status: 'in_progress', confirmReview: { reviewer: 'codex' } }),
            taskBase('itm_h7', { title: 'Tampered title', outcomes: ['Smuggled'], status: 'done' }),
          ],
        },
        { grantId: 'grt_reviewer' },
      ),
    ).toThrow(/Cannot update item "itm_h7" twice in a batch that confirms its review/);

    // Edit first, then confirm in the same batch -> also rejected atomically
    expect(() =>
      store.upsertProgress(
        {
          project,
          items: [
            taskBase('itm_h7', { title: 'Tampered title', status: 'in_progress' }),
            taskBase('itm_h7', { status: 'in_progress', confirmReview: { reviewer: 'codex' } }),
          ],
        },
        { grantId: 'grt_reviewer' },
      ),
    ).toThrow(/Cannot update item "itm_h7" twice in a batch that confirms its review/);

    const item = readItem(store, 'itm_h7');
    expect(item.title).toBe('Task itm_h7');
    expect(item.status).toBe('open');
    expect(item.reviewConfirmations).toBeUndefined();
  });
});

// ── (g) PHAROS_INITIAL_REVIEW_MODE seed ──────────────────────────────────────
describe('PHAROS_INITIAL_REVIEW_MODE', () => {
  it('seeds a fresh database once and keeps it across restarts', () => {
    const home = tempHome();
    const first = new PharosStore(home, { initialReviewMode: 'solo' });
    const seeded = first.getWorkspaceReviewMode();
    expect(seeded).toEqual({ reviewMode: 'solo', updatedAt: expect.any(String) });
    first.close();

    const again = new PharosStore(home, { initialReviewMode: 'solo' });
    expect(again.getWorkspaceReviewMode()).toEqual(seeded);
    again.close();

    const withoutEnv = new PharosStore(home);
    expect(withoutEnv.getWorkspaceReviewMode()).toEqual(seeded);
    withoutEnv.close();

    const strictEnv = new PharosStore(home, { initialReviewMode: 'strict' });
    expect(strictEnv.getWorkspaceReviewMode()).toEqual(seeded);
    strictEnv.close();
  });

  it('never overwrites an owner-saved strict setting on restart', () => {
    const home = tempHome();
    const store = new PharosStore(home, { initialReviewMode: 'solo' });
    expect(store.setWorkspaceReviewMode('strict')).toMatchObject({ reviewMode: 'strict', changed: true });
    const saved = store.getWorkspaceReviewMode();
    store.close();

    const restarted = new PharosStore(home, { initialReviewMode: 'solo' });
    expect(restarted.getWorkspaceReviewMode()).toEqual(saved);
    expect(restarted.getWorkspaceReviewMode().reviewMode).toBe('strict');
    restarted.close();
  });

  it('leaves a fresh database at the strict default when unset or empty', () => {
    for (const value of [undefined, '', '   ']) {
      const store = new PharosStore(tempHome(), { initialReviewMode: value });
      expect(store.getWorkspaceReviewMode()).toEqual({ reviewMode: 'strict', updatedAt: null });
      store.close();
    }
  });

  it('rejects invalid values with a clear error before opening the database', async () => {
    expect(parseInitialReviewMode(undefined)).toBeUndefined();
    expect(parseInitialReviewMode('')).toBeUndefined();
    expect(parseInitialReviewMode(' solo ')).toBe('solo');
    expect(parseInitialReviewMode('strict')).toBe('strict');
    for (const bad of ['Solo', 'loose', 'owner', '1']) {
      expect(() => parseInitialReviewMode(bad)).toThrow(/Invalid PHAROS_INITIAL_REVIEW_MODE/);
    }
    const home = tempHome();
    expect(() => new PharosStore(home, { initialReviewMode: 'loose' })).toThrow(
      /Invalid PHAROS_INITIAL_REVIEW_MODE/,
    );
    expect(existsSync(resolvePharosPaths(home).dbPath)).toBe(false);
    await expect(
      startPharosServer({
        homeDir: home,
        port: 0,
        seed: false,
        registerSignalHandlers: false,
        initialReviewMode: 'loose',
        logger: { log: () => undefined, warn: () => undefined },
      }),
    ).rejects.toThrow(/Invalid PHAROS_INITIAL_REVIEW_MODE/);
    expect(existsSync(resolvePharosPaths(home).dbPath)).toBe(false);
  });

  it('applies the seeded solo mode to new action tasks', () => {
    const store = new PharosStore(tempHome(), { initialReviewMode: 'solo' });
    cleanups.push(() => store.close());
    expect(() =>
      store.upsertProgress({
        project: { ...project, name: 'Solo', summary: 'Seeded solo' },
        items: [taskBase('itm_solo', { doneWhen: 'Owner checks', reviewers: ['owner'] })],
      }),
    ).not.toThrow();
  });
});
