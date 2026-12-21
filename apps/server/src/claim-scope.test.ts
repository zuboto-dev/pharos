import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ItemSchema, type PharosErrorCode, type UpsertProgressInput } from '@pharos/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';

type Update = NonNullable<UpsertProgressInput['items']>[number];
const project = { id: 'prj_scope' };
const task = (id: string, fields: Partial<Update> = {}): Update => ({
  id,
  title: 'Check routing',
  kind: 'milestone',
  status: 'open',
  summary: 'Verify assignment and claim',
  ...fields,
});
const conflict = (code: PharosErrorCode) => expect.objectContaining({ statusCode: 409, code });
const cleanups: Array<() => void> = [];

function setup(...items: Update[]) {
  const home = mkdtempSync(join(tmpdir(), 'pharos-claim-scope-'));
  const store = new PharosStore(home);
  cleanups.push(() => {
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
  store.upsertProgress({ project: { ...project, name: 'Routing', summary: 'Test' }, items });
  return {
    store,
    write: (...updates: Update[]) => store.upsertProgress({ project, items: updates }),
    read: (id: string) => store.getProjectSnapshot(project.id).items.find((i) => i.id === id)!,
  };
}

async function withMcpClient(store: PharosStore, run: (client: Client) => Promise<void>) {
  const server = createPharosHttpServer({ store });
  const client = new Client({ name: 'scope-contract', version: '1.0.0' });
  try {
    const { url } = await server.listen(0, '127.0.0.1');
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));
    await run(client);
  } finally {
    await client.close();
    await server.close();
  }
}

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

describe('ready task claim scope', () => {
  it.each([
    ['claude', ['blank', 'direct']],
    ['otopus:claude#7', ['blank', 'orchestrator', 'run', 'vendor']],
    ['otopus:wo_1', ['blank', 'opaque', 'orchestrator']],
  ] as const)('shows exactly the stored assignments %s can claim', (agent, expected) => {
    const { store, write } = setup(
      task('blank', { assignee: null }),
      task('direct', { assignee: 'claude' }),
      task('other', { assignee: 'codex' }),
      task('owner', { assignee: 'owner' }),
      task('orchestrator', { assignee: 'otopus' }),
      task('vendor', { assignee: 'otopus:claude' }),
      task('run', { assignee: 'otopus:claude#7' }),
      task('opaque', { assignee: 'otopus:wo_1' }),
      task('sibling', { assignee: 'otopus:codex#7' }),
    );
    const original = store.listInbox().ready;
    expect(original).toHaveLength(9);
    expect(original.every((row) => row.inActiveStage === false)).toBe(true);
    expect(store.listInbox({ forAgent: agent }).ready).toEqual(original);
    expect(store.listInbox({ forAgent: agent, readyScope: 'all' }).ready).toEqual(original);

    const options = { forAgent: agent, readyScope: 'claimable' } as const;
    const ids = store.listInbox(options).ready.map((row) => row.id);
    expect(ids).toEqual(expected);
    for (const { id } of original) {
      const claim = () => write(task(id, { claim: { agent } }));
      if (ids.includes(id)) claim();
      else expect(claim).toThrow(conflict('ASSIGNEE_MISMATCH'));
    }
    expect(store.listInbox(options).ready).toEqual([]);
  });

  it('rejects a missing identity before reading claimable tasks', () => {
    const { store } = setup(task('blank'));
    expect(() => store.listInbox({ readyScope: 'claimable' })).toThrow(/forAgent/);
    expect(() => store.listInbox({ readyScope: 'claimable', forAgent: '  ' })).toThrow(/forAgent/);
  });
});

describe('transactional claim scope', () => {
  it('accepts bare and vendor-routed Otopus tasks, direct aliases and unassigned work', () => {
    const routes = [
      ['otopus', 'otopus:claude#7'],
      ['otopus', 'otopus:codex#2'],
      ['otopus:claude', 'otopus:claude#8'],
      ['otopus:codex#1', 'otopus:codex#3'],
      ['otopus:gemini', 'otopus:antigravity#12'],
      ['Claude Opus', 'claude'],
      [null, 'otopus:wo_1'],
      [null, 'custom-worker'],
    ] as const;
    const { write, read } = setup(
      ...routes.map(([assignee], i) =>
        task(String(i), { assignee, kind: 'action', doneWhen: 'Verified', reviewers: ['QA'] }),
      ),
    );
    for (const [i, [assignee, agent]] of routes.entries()) {
      const id = String(i);
      write(task(id, { kind: 'action', claim: { agent } }));
      const row = read(id);
      expect(row).toMatchObject({ status: 'in_progress', claimedBy: agent, comments: [] });
      expect(row.assignee).toBe(assignee ?? undefined);
    }
  });

  it('checks stored assignment before null, self-assignment or an explicit takeover', () => {
    const { write, read } = setup(
      task('owner', { assignee: 'owner' }),
      task('human', { assignee: 'Alex Rivera' }),
      task('name', { assignee: 'Claude Martin' }),
      task('direct', { assignee: 'claude' }),
      task('orchestrated', { assignee: 'otopus' }),
      task('routed', { assignee: 'otopus:codex' }),
    );
    for (const id of ['owner', 'human', 'name', 'direct', 'orchestrated', 'routed']) {
      const before = read(id);
      const agent = id === 'orchestrated' ? 'claude' : 'otopus:claude#7';
      for (const takeover of [undefined, false, true]) {
        if (takeover && ['direct', 'orchestrated', 'routed'].includes(id)) continue;
        for (const assignee of [undefined, null, agent]) {
          expect(() =>
            write(task(id, { status: 'in_progress', assignee, claim: { agent, takeover } })),
          ).toThrow(conflict('ASSIGNEE_MISMATCH'));
        }
      }
      expect(read(id)).toEqual(before);
    }
    expect(() =>
      write(task('new', { assignee: 'owner', claim: { agent: 'codex', takeover: true } })),
    ).toThrow(conflict('ASSIGNEE_MISMATCH'));
    expect(read('new')).toBeUndefined();
  });

  it.each(['owner', 'Alex Rivera', 'Claude Martin'])(
    'rejects clearing or replacing %s in one call and claiming in a second call',
    (stored) => {
      const { write, read } = setup(task('work', { assignee: stored }));
      const before = read('work');
      for (const assignee of [null, 'codex']) {
        expect(() => write(task('work', { assignee }))).toThrow(conflict('ASSIGNEE_MISMATCH'));
        expect(read('work')).toEqual(before);
        expect(() => write(task('work', { claim: { agent: 'codex' } }))).toThrow(
          conflict('ASSIGNEE_MISMATCH'),
        );
        expect(read('work')).toEqual(before);
      }
    },
  );

  it('allows unchanged human assignments and agent handoffs without a claim', () => {
    const { write, read } = setup(
      task('human', { assignee: 'Alex Rivera' }),
      task('open'),
      task('handoff', { assignee: 'claude' }),
      task('clear', { assignee: 'claude' }),
    );
    write(task('human', { summary: 'Updated' }));
    expect(read('human').assignee).toBe('Alex Rivera');
    write(
      task('human', { assignee: '  ALEX RIVERA  ' }),
      task('open', { assignee: 'codex' }),
      task('handoff', { assignee: 'codex' }),
      task('clear', { assignee: null }),
    );
    expect(read('human').assignee?.toLowerCase()).toBe('alex rivera');
    expect(read('open').assignee).toBe('codex');
    expect(read('handoff')).toMatchObject({ assignee: 'codex', comments: [] });
    expect(read('clear').assignee).toBeUndefined();
  });

  it('protects done and blocked status and prevents a second batch entry from bypassing a guard', () => {
    const { write, read } = setup(
      task('done', { status: 'done' }),
      task('blocked', { status: 'blocked', assignee: 'gemini' }),
      task('routed', { assignee: 'codex' }),
    );
    const claim = { agent: 'otopus:claude#7', takeover: true };
    for (const id of ['done', 'blocked']) {
      const before = read(id);
      expect(() => write(task(id, { status: 'in_progress', assignee: null, claim }))).toThrow(
        conflict('CLAIM_CONFLICT'),
      );
      expect(read(id)).toEqual(before);
    }
    // The first entry is valid on its own, so this exercises the duplicate-item guard.
    expect(() => write(task('routed', { assignee: null }), task('routed', { claim }))).toThrow(
      conflict('CLAIM_CONFLICT'),
    );
    expect(read('routed').assignee).toBe('codex');
  });

  it('requires the exact active run to refresh or release a claim, even with takeover', () => {
    const holder = { agent: 'otopus:claude#7' };
    const { write, read } = setup(task('held', { assignee: 'otopus', claim: holder }));
    const before = read('held');
    for (const agent of ['otopus:claude#8', 'otopus:codex#7', 'claude']) {
      expect(() => write(task('held', { claim: { agent, takeover: true } }))).toThrow(
        conflict('CLAIM_CONFLICT'),
      );
      expect(() => write(task('held', { release: { agent } }))).toThrow(conflict('CLAIM_CONFLICT'));
    }
    write(task('held', { claim: holder }));
    expect(read('held').claimedAt).toBe(before.claimedAt);
    write(task('held', { release: holder }));
    expect(() => write(task('held', { release: holder }))).toThrow(conflict('CLAIM_CONFLICT'));
  });

  it('commits the new assignee and a single quiet audit note together, including across retries', () => {
    const { store, write, read } = setup(
      task('work', { assignee: 'codex' }),
      task('owner', { assignee: 'owner' }),
    );
    const agent = 'otopus:claude#7';
    const claim = { agent, takeover: true };
    const takeover = task('work', { assignee: null, claim });
    const before = read('work');
    expect(() => write(takeover, task('owner', { claim }))).toThrow(conflict('ASSIGNEE_MISMATCH'));
    expect(read('work')).toEqual(before);

    write(takeover);
    const row = ItemSchema.parse(read('work'));
    expect(row).toMatchObject({ assignee: agent, claimedBy: agent, status: 'in_progress' });
    expect(row.comments).toHaveLength(1);
    const note = row.comments![0]!;
    expect(note.author).toBe('Pharos');
    expect(note.body).toMatch(/takeover.*codex.*otopus:claude#7/);
    expect(note.to).toBeUndefined();
    expect(note.requiresAck).toBeFalsy();
    expect(store.listInbox({ forAgent: 'owner' }).notes).toEqual([]);
    expect(store.listInbox().notes).toEqual([]);
    write(takeover);
    expect(read('work')).toMatchObject({
      assignee: agent,
      claimedBy: agent,
      claimedAt: row.claimedAt,
      comments: [note],
    });
    write(task('work', { release: { agent } }));
    expect(read('work').comments).toEqual([note]);
  });

  it('preserves vendor-level reviewer independence and review policy during a takeover', () => {
    const { write, read } = setup(
      task('review', { assignee: 'codex', reviewers: ['Claude'] }),
      task('all', { reviewPolicy: 'all', reviewers: ['Claude', 'Gemini'] }),
    );
    const claim = { agent: 'otopus:claude#7', takeover: true };
    for (const reviewers of [undefined, ['Gemini'], []]) {
      expect(() => write(task('review', { reviewers, claim }))).toThrow(
        conflict('REVIEW_GATE_BLOCKED'),
      );
    }
    expect(read('review')).toMatchObject({
      assignee: 'codex',
      reviewers: ['Claude'],
      comments: [],
    });
    for (const patch of [
      { reviewPolicy: 'any' },
      { reviewers: ['Claude'] },
      { status: 'done', reviewers: ['Claude', 'Gemini', 'Codex'] },
      { status: 'done' },
    ] satisfies Partial<Update>[]) {
      expect(() => write(task('all', patch))).toThrow(conflict('REVIEW_GATE_BLOCKED'));
    }
  });
});

describe('claim and review error contracts', () => {
  it('returns HTTP 409 with the code on stale releases and blocked reviews', async () => {
    const { store } = setup(task('work', { claim: { agent: 'codex' }, reviewers: ['claude'] }));
    const server = createPharosHttpServer({ store });
    try {
      const { url } = await server.listen(0, '127.0.0.1');
      for (const [route, body, code] of [
        ['release', { expectedClaimedBy: 'gemini' }, 'CLAIM_CONFLICT'],
        ['review', { markDone: true }, 'REVIEW_GATE_BLOCKED'],
      ] as const) {
        const response = await fetch(`${url}/api/items/work/${route}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({ error: expect.any(String), code });
      }
    } finally {
      await server.close();
    }
  });

  it('reserves the Pharos audit author over MCP, including normalized aliases', async () => {
    const { store, read } = setup(task('work'));
    await withMcpClient(store, async (client) => {
      const comment = (author: string) => ({ itemId: 'work', author, body: 'Task update' });
      const post = (...authors: string[]) =>
        client.callTool({
          name: 'upsert_progress',
          arguments: { project, comments: authors.map(comment) },
        });
      for (const author of ['Pharos', ' pHaRoS ', 'Ｐｈａｒｏｓ', 'Ph\u200baros', 'Pharos\ufe0f']) {
        const result = await post('codex', author);
        expect(result.isError).toBe(true);
        expect(result.content).toEqual([
          { type: 'text', text: expect.stringContaining('"Pharos" is reserved') },
        ]);
        expect(read('work').comments).toEqual([]);
      }
      expect((await post('Pharos Bot')).isError).toBeFalsy();
      expect(read('work').comments).toMatchObject([{ author: 'Pharos Bot' }]);
    });
  });

  it('advertises seven tools, accepts takeover and returns each code through the MCP SDK', async () => {
    const { store, read } = setup(
      task('work', { assignee: 'codex', reviewers: ['gemini'] }),
      task('owner', { assignee: 'owner' }),
    );
    await withMcpClient(store, async (client) => {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(7);
      const tool = tools.find((t) => t.name === 'upsert_progress')!;
      expect(tool.description).toContain('claim.takeover: true');
      const call = (item: Update) =>
        client.callTool({ name: tool.name, arguments: { project, items: [item] } });
      const claim = { agent: 'otopus:claude#7', takeover: true };
      expect((await call(task('work', { claim }))).isError).toBeFalsy();
      expect(read('work').claimedBy).toBe(claim.agent);
      for (const [item, code, message] of [
        [task('owner', { assignee: null }), 'ASSIGNEE_MISMATCH', 'assigned to "owner"'],
        [task('owner', { claim, assignee: null }), 'ASSIGNEE_MISMATCH', 'assigned to "owner"'],
        [
          task('work', { claim: { agent: 'otopus:claude#8', takeover: true } }),
          'CLAIM_CONFLICT',
          'already claimed by otopus:claude#7',
        ],
        [
          task('work', { status: 'done' }),
          'REVIEW_GATE_BLOCKED',
          'requires at least one listed reviewer to confirm',
        ],
      ] as const) {
        expect(tool.description).toContain(code);
        const result = await call(item);
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toEqual({
          code,
          statusCode: 409,
          error: expect.stringContaining(message),
        });
        expect(result.content).toEqual([
          { type: 'text', text: expect.stringMatching(new RegExp('^\\[' + code + '\\] ')) },
        ]);
      }
    });
  });
});
