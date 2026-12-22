import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { MCP_TOOL_NAMES, type UpsertProgressInput } from '@pharos/schema';
import { describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';
import type { InboxResult } from './store-interface.js';

type Query = Record<string, string | boolean>;
type Update = NonNullable<UpsertProgressInput['items']>[number];
type InboxReader = { name: string; read: (query?: Query) => Promise<InboxResult> };
const projectId = 'prj_inbox_contract';
const task = (id: string, fields: Partial<Update> = {}): Update => ({
  id,
  title: id,
  kind: 'milestone',
  status: 'open',
  summary: 'Inbox contract fixture',
  ...fields,
});
const readyIds = (inbox: InboxResult) => inbox.ready.map((item) => item.id).sort();

async function withInbox(
  run: (ctx: {
    store: PharosStore;
    url: string;
    client: Client;
    readers: InboxReader[];
  }) => Promise<void>,
) {
  const home = mkdtempSync(join(tmpdir(), 'pharos-inbox-contract-'));
  const store = new PharosStore(home);
  const server = createPharosHttpServer({ store });
  const client = new Client({ name: 'inbox-contract', version: '1.0.0' });
  try {
    store.upsertProgress({
      project: { id: projectId, name: 'Inbox Contract', summary: 'Transport contracts' },
    });
    const { url } = await server.listen(0, '127.0.0.1');
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`)));
    const readers: InboxReader[] = [
      {
        name: 'HTTP',
        read: async (query = {}) => {
          const params = new URLSearchParams(
            Object.entries(query).map(([key, value]) => [key, String(value)]),
          );
          const response = await fetch(`${url}/api/inbox?${params}`);
          expect(response.status).toBe(200);
          return (await response.json()) as InboxResult;
        },
      },
      {
        name: 'MCP',
        read: async (query = {}) => {
          const result = await client.callTool({ name: 'list_inbox', arguments: query });
          expect(result.isError).toBeFalsy();
          const content = result.content as Array<{ type: string; text: string }>;
          expect(content[0]?.type).toBe('text');
          return JSON.parse(content[0]!.text) as InboxResult;
        },
      },
    ];
    await run({ store, url, client, readers });
  } finally {
    await client.close();
    await server.close();
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
}

describe('list_inbox transport contract', () => {
  it('keeps ready global by default and scopes opt-in claimable work with active-stage booleans', async () => {
    await withInbox(async ({ store, readers }) => {
      const fixtures = [
        task('blank', { stageId: 'stg_current', assignee: null }),
        task('direct', { stageId: 'stg_other', assignee: 'claude' }),
        task('alias', { stageId: 'stg_current', assignee: 'Claude Opus' }),
        task('owner', { assignee: 'owner' }),
        task('orchestrator', { stageId: 'stg_current', assignee: 'otopus' }),
        task('scoped', { stageId: 'stg_other', assignee: 'otopus:claude' }),
        task('sibling', { stageId: 'stg_current', assignee: 'otopus:claude#8' }),
        task('other_vendor', { stageId: 'stg_other', assignee: 'otopus:codex' }),
        task('human', { assignee: 'Alex Rivera' }),
      ];
      store.upsertProgress({
        project: { id: projectId, currentStageId: 'stg_current' },
        stages: [
          { id: 'stg_current', title: 'Current', order: 0, status: 'active', summary: 'Now' },
          { id: 'stg_other', title: 'Other', order: 1, status: 'upcoming', summary: 'Later' },
        ],
        items: [
          ...fixtures,
          task('held', { stageId: 'stg_current', claim: { agent: 'claude' } }),
          task('blocked', { status: 'blocked' }),
          task('waiting', { dependsOnItemIds: ['blocked'] }),
          task('done', { status: 'done' }),
        ],
      });

      for (const { name, read } of readers) {
        const baseline = await read();
        expect(readyIds(baseline), name).toEqual(fixtures.map((item) => item.id!).sort());
        const globalQueries: Query[] = [
          { forAgent: 'claude' },
          { readyScope: 'all' },
          { readyScope: 'all', forAgent: 'owner' },
          { readyScope: 'all', forAgent: 'otopus:claude#7' },
        ];
        for (const query of globalQueries) {
          expect((await read(query)).ready, name).toEqual(baseline.ready);
        }
        const flags = new Map(baseline.ready.map((item) => [item.id, item.inActiveStage]));
        expect(flags.get('blank'), name).toBe(true);
        expect(flags.get('direct'), name).toBe(false);
        expect(flags.get('owner'), name).toBe(false);
        for (const [forAgent, expected] of [
          [' CLAUDE ', ['alias', 'blank', 'direct']],
          ['owner', ['blank']],
          ['otopus:claude#7', ['blank', 'orchestrator', 'scoped', 'sibling']],
        ] as const) {
          const scoped = await read({ readyScope: 'claimable', forAgent });
          expect(readyIds(scoped), `${name}: ${forAgent}`).toEqual([...expected].sort());
          expect(scoped.ready, name).toEqual(
            baseline.ready.filter((item) => (expected as readonly string[]).includes(item.id)),
          );
        }
      }
    });
  });

  it('rejects missing or blank claimable agents and invalid scopes over HTTP and MCP', async () => {
    await withInbox(async ({ url, client }) => {
      const invalid: Record<string, string>[] = [
        { readyScope: 'claimable' },
        { readyScope: 'claimable', forAgent: '' },
        { readyScope: 'claimable', forAgent: ' \t ' },
        { readyScope: 'mine', forAgent: 'claude' },
      ];
      for (const query of invalid) {
        const params = new URLSearchParams(query);
        const response = await fetch(`${url}/api/inbox?${params}`);
        expect(response.status, JSON.stringify(query)).toBe(400);
        const path = query.readyScope === 'claimable' ? 'forAgent' : 'readyScope';
        expect(await response.json()).toMatchObject({
          error: 'Validation failed',
          issues: expect.arrayContaining([
            expect.objectContaining({
              path,
              message: expect.stringMatching(/claimable/),
            }),
          ]),
        });

        const result = await client.callTool({ name: 'list_inbox', arguments: query });
        expect(result.isError, JSON.stringify(query)).toBe(true);
        expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining(path) }]);
      }
    });
  });

  it('adds decisionId to each document note only for one open decision, without duplicating notes', async () => {
    await withInbox(async ({ store, readers }) => {
      const noteIds = new Map<string, string>();
      for (const [suffix, openCount] of [
        ['none', 0],
        ['single', 1],
        ['many', 2],
      ] as const) {
        const documentId = `doc_${suffix}`;
        store.publishDocument({
          id: documentId,
          projectId,
          topic: 'Contract',
          title: `${suffix} open decisions`,
          summary: 'Inbox document links',
          takeaway: 'Only unambiguous open decisions identify the note.',
          html: '<main class="page pharos-editorial"><h1>Inbox links</h1><p class="lead">Document note fixture.</p></main>',
        });
        for (let index = 0; index <= openCount; index++) {
          const decision = store.askDecision({
            id: `dec_${suffix}_${index}`,
            projectId,
            documentId,
            title: `${suffix} choice ${index}`,
            context: 'Choose a route',
            options: [
              { id: 'yes', label: 'Proceed', summary: 'Proceed now', recommended: true },
              { id: 'no', label: 'Wait', summary: 'Wait for review' },
            ],
          });
          if (index === openCount) store.deferDecision(decision.id, {});
        }
        const { comment } = store.addDocumentComment(documentId, {
          to: 'claude',
          body: 'Please review this report.',
        });
        noteIds.set(suffix, comment.id);
      }

      for (const { name, read } of readers) {
        for (const includeResolved of [false, true]) {
          const inbox = await read({ forAgent: 'claude', includeResolved });
          expect(inbox.decisions, name).toHaveLength(includeResolved ? 6 : 3);
          expect(inbox.openNoteCount, name).toBe(3);
          expect(inbox.notes, name).toHaveLength(3);
          const byId = new Map(inbox.notes.map((note) => [note.id, note]));
          for (const [suffix, id] of noteIds) {
            const note = byId.get(id);
            expect(note, name).toMatchObject({ targetKind: 'document', targetId: `doc_${suffix}` });
            if (suffix === 'single')
              expect(note, name).toHaveProperty('decisionId', 'dec_single_0');
            else expect(note, name).not.toHaveProperty('decisionId');
          }
        }
      }
    });
  });

  it('advertises the optional scope enum and actionable hints without adding tools', async () => {
    await withInbox(async ({ client }) => {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(8);
      expect(tools.map((tool) => tool.name)).toEqual([...MCP_TOOL_NAMES]);
      const inbox = tools.find((tool) => tool.name === 'list_inbox')!;
      const properties = inbox.inputSchema.properties as Record<string, Record<string, unknown>>;
      expect(properties.readyScope).toMatchObject({ type: 'string', enum: ['all', 'claimable'] });
      expect(inbox.inputSchema.required ?? []).not.toContain('readyScope');
      expect(properties.readyScope).not.toHaveProperty('default');
      expect(properties.readyScope!.description).toMatch(/forAgent/);
      for (const hint of ['readyScope', 'claimable', 'forAgent', 'inActiveStage', 'decisionId']) {
        expect(inbox.description).toContain(hint);
      }
      expect(inbox.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
    });
  });
});
