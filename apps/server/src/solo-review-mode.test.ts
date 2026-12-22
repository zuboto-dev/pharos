import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  ItemSchema,
  MCP_TOOL_NAMES,
  type PharosErrorCode,
  type UpsertProgressInput,
  type WorkspaceReviewMode,
} from '@pharos/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readAgentConnection, recordAgentConnection } from './agent-connection.js';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';
import type { PharosStorePort } from './store-interface.js';

type Update = NonNullable<UpsertProgressInput['items']>[number];
type Headers = Record<string, string>;

const OWNER_TOKEN = 'owner-secret-token-123';
const MCP_TOKEN = 'mcp-only-secret-token-456';
const REVIEW_MODE = '/api/settings/review-mode';
const project = { id: 'prj_solo' };
const task = (id: string, fields: Partial<Update> = {}): Update => ({
  id,
  title: `Task ${id}`,
  kind: 'action',
  status: 'open',
  summary: 'Review policy check',
  doneWhen: 'Verified',
  ...fields,
});
const refuses = (statusCode: number, code?: PharosErrorCode) =>
  expect.objectContaining({ statusCode, ...(code ? { code } : {}) });
const gate = refuses(409, 'REVIEW_GATE_BLOCKED');
const cleanups: Array<() => void | Promise<void>> = [];

function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'pharos-solo-review-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

function openStore(home = tempHome()): PharosStore {
  const store = new PharosStore(home);
  cleanups.push(() => store.close());
  return store;
}

function setup(mode: WorkspaceReviewMode, ...items: Update[]) {
  const home = tempHome();
  const store = openStore(home);
  if (mode === 'solo') store.setWorkspaceReviewMode('solo');
  store.upsertProgress({ project: { ...project, name: 'Solo review', summary: 'Test' }, items });
  return {
    home,
    store,
    write: (...updates: Update[]) => store.upsertProgress({ project, items: updates }),
    read: (id: string) => store.getProjectSnapshot(project.id).items.find((i) => i.id === id)!,
  };
}

/** Changes the stored row behind a closed store, the way a damaged or older file would look. */
function editStoredMode(home: string, valueJson: string): void {
  const db = new DatabaseSync(join(home, 'pharos.db'));
  try {
    const { changes } = db
      .prepare('UPDATE workspace_settings SET value_json = ? WHERE key = ?')
      .run(valueJson, 'workspace_review_mode');
    expect(changes).toBe(1);
  } finally {
    db.close();
  }
}

async function serve(store: PharosStorePort, withTokens = false): Promise<string> {
  const server = createPharosHttpServer({
    store,
    ...(withTokens
      ? { authToken: OWNER_TOKEN, mcpAuthToken: MCP_TOKEN, authScope: 'all' as const }
      : {}),
  });
  cleanups.push(() => server.close());
  return (await server.listen(0, '127.0.0.1')).url;
}

async function connect(url: string, name: string, token?: string): Promise<Client> {
  const client = new Client({ name, version: '1.0.0' });
  cleanups.push(() => client.close());
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(`${url}/mcp`),
      token ? { requestInit: { headers: { Authorization: `Bearer ${token}` } } } : undefined,
    ),
  );
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as Array<{ text: string }>)[0]!.text;
  return {
    isError: result.isError === true,
    text,
    code: result.structuredContent,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    json: (result.isError ? {} : JSON.parse(text)) as any,
  };
}

/** A tool call whose input the server may refuse outright; either way it must change nothing. */
async function tryCall(client: Client, name: string, args: Record<string, unknown>) {
  await client.callTool({ name, arguments: args }).catch(() => undefined);
}

/** Collects the reasons of the live updates the server sends to an open page. */
async function openEvents(url: string, headers: Headers = {}): Promise<string[]> {
  const controller = new AbortController();
  cleanups.push(() => controller.abort());
  const res = await fetch(`${url}/api/events`, {
    headers: { Accept: 'text/event-stream', ...headers },
    signal: controller.signal,
  });
  expect(res.status).toBe(200);
  const reasons: string[] = [];
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  void (async () => {
    let buffer = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop()!;
        for (const frame of frames) {
          const data = frame.split('\n').find((line) => line.startsWith('data: '));
          if (frame.includes('event: workspace_updated') && data) {
            reasons.push((JSON.parse(data.slice(6)) as { reason: string }).reason);
          }
        }
      }
    } catch {
      // The test closed the stream
    }
  })();
  return reasons;
}

const FIRST_REPORT = `<!doctype html>
<html>
  <head><style>.pick{color:#2a5c99}</style></head>
  <body>
    <main class="page pharos-editorial">
      <h1>The middle quote covers the full kitchen scope for the lowest total</h1>
      <div class="kpis">
        <div class="kpi ok"><div class="val">3 / 3</div><div class="lab">Quotes compared</div></div>
      </div>
      <section class="sec" data-section="Quote comparison">
        <div class="sec-grid">
          <div class="main">
            <table>
              <thead><tr><th>Contractor</th><th class="num">Total</th></tr></thead>
              <tbody><tr><td class="pick">Harbor Kitchens</td><td class="num">Lowest</td></tr></tbody>
            </table>
          </div>
          <aside class="side">Every quote includes cabinets, counters and labor.</aside>
        </div>
      </section>
    </main>
  </body>
</html>`;

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe('stored workspace review mode', () => {
  it('is strict on a new workspace and on one made before the setting existed', () => {
    const home = tempHome();
    const fresh = openStore(home);
    expect(fresh.getWorkspaceReviewMode()).toEqual({ reviewMode: 'strict', updatedAt: null });
    fresh.upsertProgress({
      project: { ...project, name: 'Older workspace', summary: 'Made before review modes' },
      items: [task('old', { reviewers: ['codex'] })],
    });
    fresh.close();

    // An older file holds projects and tasks but no settings table at all.
    const db = new DatabaseSync(join(home, 'pharos.db'));
    db.exec('DROP TABLE workspace_settings');
    db.close();

    const upgraded = openStore(home);
    expect(upgraded.getWorkspaceReviewMode()).toEqual({ reviewMode: 'strict', updatedAt: null });
    expect(upgraded.getProjectSnapshot(project.id).items).toMatchObject([
      { id: 'old', reviewers: ['codex'] },
    ]);
    expect(() =>
      upgraded.upsertProgress({ project, items: [task('new', { reviewers: ['owner'] })] }),
    ).toThrow(refuses(400));
  });

  it.each([
    ['text that is not JSON', '{not-json'],
    ['an empty value', ''],
    ['null', 'null'],
    ['a bare mode name', '"solo"'],
    ['a list', '["solo"]'],
    ['an unknown mode', '{"reviewMode":"relaxed"}'],
    ['a mode in capitals', '{"reviewMode":"SOLO"}'],
    ['a mode inside a list', '{"reviewMode":["solo"]}'],
    ['a row without the mode', '{"mode":"solo"}'],
  ])('reads %s as strict, and the owner can choose again', (_name, stored) => {
    const home = tempHome();
    const before = openStore(home);
    before.setWorkspaceReviewMode('solo');
    before.close();
    editStoredMode(home, stored);

    const store = openStore(home);
    expect(store.getWorkspaceReviewMode()).toEqual({ reviewMode: 'strict', updatedAt: null });
    expect(() =>
      store.upsertProgress({
        project: { ...project, name: 'Recovered', summary: 'Test' },
        items: [task('new', { reviewers: ['owner'] })],
      }),
    ).toThrow(refuses(400));

    // Choosing Strict again repairs the row; Solo then works as before.
    expect(store.setWorkspaceReviewMode('strict')).toEqual({
      reviewMode: 'strict',
      updatedAt: expect.any(String),
      changed: false,
    });
    expect(store.getWorkspaceReviewMode().updatedAt).toEqual(expect.any(String));
    expect(store.setWorkspaceReviewMode('solo')).toMatchObject({ reviewMode: 'solo', changed: true });
    expect(store.getWorkspaceReviewMode().reviewMode).toBe('solo');
  });

  it('keeps the choice across a restart, a backup and a restore, apart from UI preferences', () => {
    const home = tempHome();
    const store = openStore(home);
    const saved = store.setWorkspaceReviewMode('solo');
    expect(saved).toEqual({ reviewMode: 'solo', updatedAt: expect.any(String), changed: true });
    expect(store.setWorkspaceReviewMode('solo')).toEqual({ ...saved, changed: false });
    const stored = { reviewMode: 'solo', updatedAt: saved.updatedAt };

    // Neither setting can be written through the other.
    expect(store.getUiPreferences()).toMatchObject({ persisted: false, revision: 0 });
    expect(() => store.updateUiPreferences({ reviewMode: 'strict' } as never)).toThrow();
    store.updateUiPreferences({ theme: 'dark' });
    expect(store.getWorkspaceReviewMode()).toEqual(stored);

    const backup = join(tempHome(), 'backup.db');
    store.writeSnapshot(backup);
    store.close();
    expect(openStore(home).getWorkspaceReviewMode()).toEqual(stored);

    // Restored over another workspace that was strict.
    const other = tempHome();
    const strict = openStore(other);
    expect(strict.getWorkspaceReviewMode().reviewMode).toBe('strict');
    strict.close();
    PharosStore.restoreDatabase(backup, other);
    const restored = openStore(other);
    expect(restored.getWorkspaceReviewMode()).toEqual(stored);
    expect(restored.getUiPreferences().preferences.theme).toBe('dark');
  });
});

describe('a second agent', () => {
  it.each(['solo', 'strict'] as const)(
    'never changes a %s workspace by connecting, listing projects or writing progress',
    async (mode) => {
      const other = mode === 'solo' ? 'strict' : 'solo';
      const { home, store } = setup(mode);
      const before = store.getWorkspaceReviewMode();
      const url = await serve(store);

      const first = await connect(url, 'claude-web');
      recordAgentConnection(home, 'codex-stdio');
      const second = await connect(url, 'codex');
      expect(readAgentConnection(home).client).toBe('codex');
      for (const client of [first, second]) {
        expect((await call(client, 'list_projects')).json.workspaceReviewMode).toBe(mode);
      }

      // The second agent asks for the other mode in its tool input, then works a task of its own.
      await tryCall(second, 'list_projects', { workspaceReviewMode: other, reviewMode: other });
      await tryCall(second, 'upsert_progress', {
        project: { ...project, reviewMode: other },
        workspaceReviewMode: other,
        reviewMode: other,
      });
      const written = await call(second, 'upsert_progress', {
        project,
        items: [
          task('second', {
            assignee: 'codex',
            reviewers: ['claude-web'],
            claim: { agent: 'codex' },
          }),
        ],
      });
      expect(written.isError).toBe(false);

      expect(store.getWorkspaceReviewMode()).toEqual(before);
      expect((await call(first, 'list_projects')).json.workspaceReviewMode).toBe(mode);
      // The rule in force is the same as before the second agent arrived.
      const ownerOnly = await call(first, 'upsert_progress', {
        project,
        items: [task('owner_only', { reviewers: ['owner'] })],
      });
      expect(ownerOnly.isError).toBe(mode === 'strict');
    },
  );
});

describe('GET and PUT /api/settings/review-mode', () => {
  it('changes only for the owner, from Pharos Settings, and tells open pages', async () => {
    const store = openStore();
    const url = await serve(store, true);
    const owner = { Authorization: `Bearer ${OWNER_TOKEN}` };
    const agent = { Authorization: `Bearer ${MCP_TOKEN}` };
    const ui = { 'X-Pharos-UI': '1' };
    const get = (headers: Headers = {}) => fetch(url + REVIEW_MODE, { headers });
    const put = (headers: Headers, body: unknown = { reviewMode: 'solo' }) =>
      fetch(url + REVIEW_MODE, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });

    expect(await (await get(owner)).json()).toEqual({
      reviewMode: 'strict',
      writable: true,
      updatedAt: null,
    });

    // No sign-in, an agent's MCP token, no Settings header, or another site: all refused.
    for (const [response, status] of [
      [get(), 401],
      [put(ui), 401],
      [get(agent), 403],
      [put({ ...agent, ...ui, Origin: url }), 403],
      [put(owner), 403],
      [put({ ...owner, 'X-Pharos-UI': '0' }), 403],
      [put({ ...owner, ...ui, Origin: 'https://evil.example' }), 403],
      [put({ ...owner, ...ui, 'Sec-Fetch-Site': 'cross-site' }), 403],
    ] as const) {
      expect((await response).status).toBe(status);
    }
    expect(await (await put({ ...owner, Origin: url })).json()).toEqual({
      error: expect.stringContaining('missing X-Pharos-UI: 1 header'),
    });
    for (const body of [{ reviewMode: 'relaxed' }, { reviewMode: 'solo', force: true }, {}]) {
      expect((await put({ ...owner, ...ui }, body)).status).toBe(400);
    }
    expect(store.getWorkspaceReviewMode()).toEqual({ reviewMode: 'strict', updatedAt: null });

    // The owner's access key, sent the way the Settings page sends it.
    const reasons = await openEvents(url, owner);
    const changes = () => reasons.filter((reason) => reason === 'review_mode_updated');
    const saved = await put({ ...owner, ...ui, Origin: url });
    expect(saved.status).toBe(200);
    const solo = { reviewMode: 'solo', writable: true, updatedAt: expect.any(String) };
    expect(await saved.json()).toEqual({ ...solo, changed: true });
    expect(await (await get(owner)).json()).toEqual(solo);
    await vi.waitFor(() => expect(changes()).toHaveLength(1));

    // Choosing the same mode again writes nothing and sends no update.
    expect(await (await put({ ...owner, ...ui })).json()).toEqual({ ...solo, changed: false });

    // The owner signed in through the browser: the session works, but only with the header.
    const login = await fetch(`${url}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ accessKey: OWNER_TOKEN }),
    });
    expect(login.status).toBe(200);
    const session = { Cookie: login.headers.getSetCookie()[0]!.split(';')[0]!, Origin: url };
    expect((await put(session, { reviewMode: 'strict' })).status).toBe(403);
    expect(store.getWorkspaceReviewMode().reviewMode).toBe('solo');
    const back = await put({ ...session, ...ui }, { reviewMode: 'strict' });
    expect(await back.json()).toMatchObject({ reviewMode: 'strict', changed: true });
    await vi.waitFor(() => expect(changes()).toHaveLength(2));
    expect(store.getWorkspaceReviewMode().reviewMode).toBe('strict');
  });

  it.each([
    ['no review-mode methods', ['getWorkspaceReviewMode', 'setWorkspaceReviewMode'], 'strict'],
    ['only the read method', ['setWorkspaceReviewMode'], 'solo'],
  ] as const)('is read-only on a custom store with %s', async (_name, omitted, shown) => {
    const real = openStore();
    if (shown === 'solo') real.setWorkspaceReviewMode('solo');
    const custom = new Proxy(real as PharosStorePort, {
      get(target, prop, receiver) {
        if ((omitted as readonly PropertyKey[]).includes(prop)) return undefined;
        const value: unknown = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const url = await serve(custom);

    expect(await (await fetch(url + REVIEW_MODE)).json()).toEqual({
      reviewMode: shown,
      writable: false,
      updatedAt: shown === 'solo' ? expect.any(String) : null,
    });
    const write = await fetch(url + REVIEW_MODE, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Pharos-UI': '1', Origin: url },
      body: JSON.stringify({ reviewMode: shown === 'solo' ? 'strict' : 'solo' }),
    });
    expect(write.status).toBe(501);
    expect(real.getWorkspaceReviewMode().reviewMode).toBe(shown);
    const client = await connect(url, 'claude-web');
    expect((await call(client, 'list_projects')).json.workspaceReviewMode).toBe(shown);
  });
});

describe('upsert_progress review rules', () => {
  it('strict still refuses owner-only and empty reviewers', () => {
    const { write, read } = setup(
      'strict',
      task('held', { reviewers: ['codex'] }),
      task('mile', { kind: 'milestone' }),
    );
    for (const reviewers of [['owner'], [], undefined, null]) {
      expect(() => write(task('new', { reviewers }))).toThrow(refuses(400));
      expect(() => write(task('mile', { reviewers }))).toThrow(refuses(400));
    }
    // The refusal tells a lone assistant what the owner can do about it.
    expect(() => write(task('new', { reviewers: ['owner'] }))).toThrow(
      /Strict review mode; only the owner can switch Review policy to Solo in Pharos Settings/,
    );
    for (const reviewers of [['owner'], [], null]) {
      expect(() => write(task('held', { reviewers }))).toThrow(gate);
    }
    expect(read('new')).toBeUndefined();
    expect(read('mile').kind).toBe('milestone');
    expect(read('held').reviewers).toEqual(['codex']);
  });

  it('solo accepts the owner alone on new, converted and updated action tasks', () => {
    const { write, read } = setup(
      'solo',
      task('held', { reviewers: ['codex'] }),
      task('mile', { kind: 'milestone' }),
    );
    write(task('new', { assignee: 'claude-web', reviewers: ['owner'] }));
    write(task('mile', { reviewers: ['owner'] }));
    write(task('held', { reviewers: ['owner'] }));
    for (const id of ['new', 'mile', 'held']) {
      expect(ItemSchema.parse(read(id))).toMatchObject({
        kind: 'action',
        status: 'open',
        reviewers: ['owner'],
      });
    }
    // An agent reviewer beside the owner is still accepted.
    write(task('both', { reviewers: ['owner', 'codex'] }));
    expect(read('both').reviewers).toEqual(['owner', 'codex']);
  });

  it('solo still refuses empty reviewers, owner lookalikes, self-review and an agent confirming as the owner', async () => {
    const { store, write, read } = setup(
      'solo',
      task('work', { assignee: 'claude-web', reviewers: ['owner'] }),
      task('mile', { kind: 'milestone' }),
    );
    for (const reviewers of [[], undefined, null]) {
      expect(() => write(task('new', { reviewers }))).toThrow(refuses(400));
      expect(() => write(task('mile', { reviewers }))).toThrow(refuses(400));
    }
    expect(() => write(task('new', { reviewers: [] }))).toThrow(/reviewers cannot be empty/);
    for (const reviewers of [[], null]) {
      expect(() => write(task('work', { reviewers }))).toThrow(gate);
    }
    expect(() => write(task('work', { reviewer: null }))).toThrow(gate);
    for (const alias of ['you', 'You', 'ｏｗｎｅｒ', 'own\u200ber', 'owner\ufe0f']) {
      expect(() => write(task('new', { reviewers: [alias] }))).toThrow(/spoofed owner alias/);
      expect(() => write(task('work', { reviewers: [alias] }))).toThrow(refuses(400));
    }
    expect(() => write(task('new', { assignee: 'owner', reviewers: ['owner'] }))).toThrow(gate);
    expect(read('new')).toBeUndefined();
    expect(read('mile').kind).toBe('milestone');
    expect(read('work').reviewers).toEqual(['owner']);

    // The assistant holds the task. It cannot confirm as the owner or finish before the owner does.
    write(task('work', { claim: { agent: 'claude-web' } }));
    expect(() => write(task('work', { confirmReview: { reviewer: 'owner' } }))).toThrow(
      refuses(400),
    );
    expect(() => write(task('work', { confirmReview: { reviewer: 'claude-web' } }))).toThrow(gate);
    expect(() => write(task('work', { status: 'done' }))).toThrow(gate);

    const client = await connect(await serve(store), 'claude-web');
    const send = (fields: Partial<Update>) =>
      call(client, 'upsert_progress', {
        project,
        items: [task('work', { status: 'in_progress', ...fields })],
      });
    for (const reviewer of ['owner', 'Owner', 'you', 'ｏｗｎｅｒ']) {
      const asOwner = await send({ confirmReview: { reviewer } });
      expect(asOwner.isError).toBe(true);
      expect(asOwner.text).toBe(
        'Owner review confirmations can only be recorded or withdrawn by the owner in Pharos.',
      );
    }
    expect((await send({ status: 'done' })).code).toEqual({
      code: 'REVIEW_GATE_BLOCKED',
      statusCode: 409,
      error: expect.stringContaining('requires at least one listed reviewer to confirm'),
    });
    expect(read('work')).toMatchObject({ status: 'in_progress', claimedBy: 'claude-web' });
    expect(read('work').reviewConfirmations ?? []).toEqual([]);

    store.reviewItem('work', { action: 'confirm' });
    expect((await send({ status: 'done' })).isError).toBe(false);
    expect(read('work')).toMatchObject({
      status: 'done',
      reviewConfirmations: [{ reviewer: 'owner' }],
    });
  });

  it('switching solo to strict keeps stored tasks readable and holds new and updated ones to strict', () => {
    const { store, write, read } = setup(
      'solo',
      task('open', { assignee: 'claude-web', reviewers: ['owner'] }),
      task('finished', { reviewers: ['owner'] }),
      task('mile', { kind: 'milestone' }),
    );
    store.reviewItem('finished', { action: 'confirm' });
    write(task('finished', { status: 'done', outcomes: ['Shipped'] }));
    const before = { open: read('open'), finished: read('finished') };

    expect(store.setWorkspaceReviewMode('strict')).toMatchObject({
      reviewMode: 'strict',
      changed: true,
    });

    // Stored owner-only tasks read as they were, and an ordinary update still goes through.
    expect(read('open')).toEqual(before.open);
    expect(read('finished')).toEqual(before.finished);
    expect(ItemSchema.parse(read('finished'))).toMatchObject({
      status: 'done',
      reviewers: ['owner'],
      reviewConfirmations: [{ reviewer: 'owner' }],
    });
    write(task('open', { summary: 'Halfway', claim: { agent: 'claude-web' } }));
    expect(read('open')).toMatchObject({
      status: 'in_progress',
      claimedBy: 'claude-web',
      reviewers: ['owner'],
      summary: 'Halfway',
    });

    // New, converted and re-sent reviewer lists follow strict again.
    expect(() => write(task('new', { reviewers: ['owner'] }))).toThrow(refuses(400));
    expect(() => write(task('mile', { reviewers: ['owner'] }))).toThrow(refuses(400));
    for (const reviewers of [['owner'], []]) {
      expect(() => write(task('open', { reviewers }))).toThrow(gate);
    }
    expect(read('new')).toBeUndefined();
    expect(read('mile').kind).toBe('milestone');

    // The stored task still finishes the way it was set up: the owner confirms, then done.
    expect(() => write(task('open', { status: 'done' }))).toThrow(gate);
    store.reviewItem('open', { action: 'confirm' });
    write(task('open', { status: 'done' }));
    expect(read('open')).toMatchObject({ status: 'done', reviewers: ['owner'] });
    write(task('new', { reviewers: ['owner', 'codex'] }));
    expect(read('new').reviewers).toEqual(['owner', 'codex']);
  });
});

describe('first project with one web assistant, unaided', () => {
  it('goes from a new server to a first report and an owner-confirmed done task', async () => {
    const home = tempHome();
    const store = openStore(home);
    const url = await serve(store, true);
    const owner = {
      Authorization: `Bearer ${OWNER_TOKEN}`,
      'Content-Type': 'application/json',
      'X-Pharos-UI': '1',
      Origin: url,
    };
    const ownerSends = (method: string, path: string, body: unknown) =>
      fetch(url + path, { method, headers: owner, body: JSON.stringify(body) });

    // 1. The owner chooses Solo in Settings.
    const chosen = await ownerSends('PUT', REVIEW_MODE, { reviewMode: 'solo' });
    expect(await chosen.json()).toMatchObject({ reviewMode: 'solo', changed: true });

    // 2. One web assistant connects. All it has is the eight tools and what they tell it.
    const client = await connect(url, 'claude-web', MCP_TOKEN);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([...MCP_TOOL_NAMES].sort());
    expect(tools).toHaveLength(8);
    expect(client.getInstructions()).toContain(
      "when list_projects returns workspaceReviewMode 'solo'",
    );
    const describes = (name: string) => tools.find((tool) => tool.name === name)!.description;
    expect(describes('list_projects')).toContain('workspaceReviewMode ("strict" | "solo")');
    expect(describes('upsert_progress')).toContain('reviewers: ["owner"] is accepted');
    expect((await call(client, 'list_projects')).json).toEqual({
      count: 0,
      workspaceReviewMode: 'solo',
      projects: [],
    });
    // Its token reads the mode through the tool but cannot reach the owner's setting.
    const asAgent = { ...owner, Authorization: `Bearer ${MCP_TOKEN}` };
    const attempt = await fetch(url + REVIEW_MODE, {
      method: 'PUT',
      headers: asAgent,
      body: JSON.stringify({ reviewMode: 'strict' }),
    });
    expect(attempt.status).toBe(403);

    // 3. A project, a stage and a first action task that the owner reviews.
    const made = await call(client, 'upsert_progress', {
      project: { name: 'Kitchen remodel', summary: 'Plan and price the kitchen remodel' },
      stages: [
        {
          id: 'stg_plan',
          title: 'Planning',
          order: 0,
          status: 'active',
          summary: 'Collect quotes and choose a contractor',
        },
      ],
      items: [
        task('itm_quotes', {
          stageId: 'stg_plan',
          title: 'Compare three contractor quotes',
          assignee: 'claude-web',
          createdBy: 'claude-web',
          reviewers: ['owner'],
          doneWhen: 'A comparison report is published',
        }),
      ],
    });
    expect(made.isError).toBe(false);
    const projectId = made.json.project.id as string;
    expect(made.json).toMatchObject({ stageIds: ['stg_plan'], itemIds: ['itm_quotes'] });

    // 4. Its first visual report passes every quality check.
    const published = await call(client, 'publish_document', {
      projectId,
      topic: 'Quotes',
      title: 'Contractor quote comparison',
      summary: 'Three quotes side by side',
      takeaway: 'The middle quote covers the full scope for the lowest total.',
      certainty: 'confirmed',
      relatedItemIds: ['itm_quotes'],
      html: FIRST_REPORT,
    });
    expect(published.isError).toBe(false);
    expect(published.json.qualityWarnings).toEqual([]);
    expect(published.json.revisionNeeded).toBeUndefined();
    const page = await fetch(url + published.json.document.reportUrl, {
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('data-pharos-editorial="1"');

    // 5. It claims the task and works it, and cannot finish or confirm in the owner's place.
    const work = (fields: Partial<Update>) =>
      call(client, 'upsert_progress', {
        project: { id: projectId },
        items: [
          task('itm_quotes', {
            title: 'Compare three contractor quotes',
            status: 'in_progress',
            ...fields,
          }),
        ],
      });
    expect((await work({ claim: { agent: 'claude-web' } })).isError).toBe(false);
    expect((await work({ status: 'done' })).code).toMatchObject({
      code: 'REVIEW_GATE_BLOCKED',
      statusCode: 409,
    });
    expect((await work({ confirmReview: { reviewer: 'owner' } })).isError).toBe(true);

    // 6. The owner presses Confirm review.
    const confirmed = await ownerSends('POST', '/api/items/itm_quotes/review', {
      action: 'confirm',
    });
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toMatchObject({
      projectId,
      item: { status: 'in_progress', reviewConfirmations: [{ reviewer: 'owner' }] },
      reviewGate: { satisfied: true },
    });

    // 7. The task completes.
    const done = await work({ status: 'done', outcomes: ['Comparison report published'] });
    expect(done.isError).toBe(false);
    const snapshot = (await call(client, 'project_snapshot', { projectId })).json;
    expect(snapshot.items).toMatchObject([
      {
        id: 'itm_quotes',
        stageId: 'stg_plan',
        status: 'done',
        assignee: 'claude-web',
        reviewers: ['owner'],
        reviewConfirmations: [{ reviewer: 'owner' }],
        outcomes: ['Comparison report published'],
      },
    ]);
    expect(snapshot.items[0].claimedBy).toBeUndefined();
    expect(snapshot.documents).toMatchObject([{ title: 'Contractor quote comparison' }]);
    expect(store.getWorkspaceReviewMode().reviewMode).toBe('solo');
    expect(readAgentConnection(home).client).toBe('claude-web');
  });
});
