import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';
import { createPharosHttpServer } from './http.js';
import { createPharosMcpServer } from './mcp.js';
import type { PharosStorePort } from './store-interface.js';

let home: string;
let store: PharosStore;
let projectId: string;
let client: Client;

async function connect(port: PharosStorePort, cloudMode = false): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: 'claude', version: '1' });
  await Promise.all([createPharosMcpServer(port, undefined, { cloudMode }).connect(a), c.connect(b)]);
  return c;
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'pharos-tidy-'));
  store = new PharosStore(home);
  projectId = store.createProject({ name: 'Atlas', summary: 'Tidy tests' }).id;
  client = await connect(store);
});

afterEach(async () => {
  await client.close();
  store.close();
  rmSync(home, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown>, c = client) {
  const res = await c.callTool({ name, arguments: args });
  const text = (res.content as Array<{ text: string }>)[0]!.text;
  return { isError: Boolean(res.isError), text, json: res.isError ? null : JSON.parse(text) };
}

function publish(id: string, text = 'First version') {
  return store.publishDocument({
    projectId,
    id,
    topic: 'Migration',
    title: `Report ${id}`,
    summary: 'Mac migration',
    takeaway: 'Move the files first.',
    html: `<main><h1>${id}</h1><p>${text}</p><input type="checkbox" data-field="done"></main>`,
  }).document;
}

function ask(id: string, context = 'Two Macs are in use.') {
  return store.askDecision({
    projectId,
    id,
    title: `Which Mac should hold the archive ${id}?`,
    context,
    options: [
      { id: 'a', label: 'Air', summary: 'Keep it on the Air' },
      { id: 'b', label: 'Pro', summary: 'Move it to the Pro' },
    ],
  });
}

const suggest = (rows: Array<Record<string, unknown>>) =>
  call('upsert_progress', {
    project: { id: projectId },
    suggestTidy: rows.map((r) => ({ suggestedBy: 'claude', reason: 'Replaced by one page', ...r })),
  });
const undo = (answer: { resolutionId: string | null }) =>
  store.resolveTidySuggestions({ action: 'undo', resolutionId: answer.resolutionId! });
const open = () => store.getWorkspace().tidySuggestions!;

describe('publish_document without html', () => {
  it('moves a report and marks it superseded, leaving content, dates, comments and answers alone', async () => {
    publish('old');
    publish('new');
    store.updateDocumentFields('old', { values: { done: true } });
    store.addDocumentComment('old', { body: 'Keep this note' });
    store.markDocumentViewed('old');
    const before = store.getDocument('old');

    const res = await call('publish_document', {
      projectId,
      id: 'old',
      topic: 'Archive',
      supersededBy: 'new',
      sortOrder: 4,
    });
    expect(res.isError).toBe(false);
    expect(res.json).toMatchObject({
      contentUnchanged: true,
      document: { id: 'old', topic: 'Archive', supersededBy: 'new', sortOrder: 4 },
    });
    expect(store.getDocument('old')).toEqual({
      ...before,
      folder: 'Archive',
      topic: 'Archive',
      supersededBy: 'new',
      sortOrder: 4,
    });

    // Omitted fields stay; null clears
    await call('publish_document', { projectId, id: 'old', supersededBy: null });
    expect(store.getDocument('old')).toMatchObject({ topic: 'Archive', supersededBy: null, sortOrder: 4 });
  });

  it('refuses content fields without html, unknown reports, other projects and cycles', async () => {
    publish('one');
    publish('two');
    const other = store.createProject({ name: 'Other', summary: 'x' }).id;
    const title = await call('publish_document', { projectId, id: 'one', topic: 'T', title: 'New' });
    expect(title.text).toMatch(/Without html.*Remove title/s);
    expect((await call('publish_document', { projectId, id: 'nope', topic: 'T' })).text).toMatch(/not found/);
    expect((await call('publish_document', { projectId: other, id: 'one', topic: 'T' })).text).toMatch(/different project/);
    await call('publish_document', { projectId, id: 'one', supersededBy: 'two' });
    expect((await call('publish_document', { projectId, id: 'two', supersededBy: 'one' })).text).toMatch(/cycle/);
    expect((await call('publish_document', { projectId, topic: 'T' })).text).toMatch(/exactly one of html/);
    expect(store.getDocument('one')).toMatchObject({ title: 'Report one', topic: 'Migration' });
  });

  it('warns about a near-duplicate topic', async () => {
    publish('one');
    publish('two');
    const res = await call('publish_document', { projectId, id: 'one', topic: 'migrations' });
    expect(res.json.document.topicWarning).toMatch(/Reuse "Migration"/);
  });
});

describe('tidy suggestions', () => {
  it('change nothing until the owner approves; one approval does all, and Undo restores everything', async () => {
    publish('r1');
    publish('r2');
    ask('d1');
    store.addDecisionComment('d1', { body: 'Please answer', to: 'owner' }, 'claude');
    const before = store.getWorkspace();
    const res = await suggest([{ documentId: 'r1' }, { documentId: 'r2' }, { decisionId: 'd1' }]);
    expect(res.json.tidySuggestionIds).toHaveLength(3);
    expect(store.getWorkspace()).toEqual({ ...before, tidySuggestions: open() });
    expect(store.getProjectSnapshot(projectId).tidySuggestions).toHaveLength(3);

    const ids = open().map((s) => s.id);
    const done = store.resolveTidySuggestions({ action: 'approve', ids });
    expect(done).toMatchObject({ skippedIds: [], projectIds: [projectId] });
    expect(open()).toEqual([]);
    expect(store.getDocument('r1').archivedAt).toBeTruthy();
    expect(store.getDocument('r2').archivedAt).toBeTruthy();
    const card = store.getWorkspace().decisions[0]!;
    expect(card).toMatchObject({ status: 'declined', decidedBy: 'owner' });
    expect(card.comments![0]!.resolvedBy).toBe('pharos');

    expect(undo(done).skippedIds).toEqual([]);
    const after = store.getWorkspace();
    expect(after.documents).toEqual(before.documents);
    expect(after.decisions).toEqual(before.decisions);
    expect(open().map((s) => s.id).sort()).toEqual([...ids].sort());
  });

  it('skips what changed after the suggestion, and Undo never overrides a later answer', async () => {
    publish('r1');
    ask('d1');
    ask('d2');
    await suggest([{ documentId: 'r1' }, { decisionId: 'd1' }, { decisionId: 'd2' }]);
    const ids = open().map((s) => s.id);
    store.answerDecision('d1', { chosenOptionId: 'a' });
    expect(open()).toHaveLength(2);
    const done = store.resolveTidySuggestions({ action: 'approve', ids });
    expect(done.skippedIds).toHaveLength(1);
    expect(store.getWorkspace().decisions.find((d) => d.id === 'd1')!.status).toBe('decided');

    store.reopenDecision('d2');
    store.answerDecision('d2', { chosenOptionId: 'b' });
    store.setArchived('document', 'r1', { archived: false });
    expect(undo(done).ids).toEqual([]);
    expect(store.getWorkspace().decisions.find((d) => d.id === 'd2')!.status).toBe('decided');
  });

  it('a kept thing cannot be suggested again until it changes', async () => {
    publish('r1');
    await suggest([{ documentId: 'r1' }]);
    const ids = open().map((s) => s.id);
    const kept = store.resolveTidySuggestions({ action: 'keep', ids });
    expect(open()).toEqual([]);
    expect(store.getDocument('r1').archivedAt).toBeUndefined();
    const again = await suggest([{ documentId: 'r1' }]);
    expect(again.isError).toBe(true);
    expect(again.text).toMatch(/owner chose to keep/);
    undo(kept);
    expect(open()).toHaveLength(1);
    store.resolveTidySuggestions({ action: 'keep', ids });
    publish('r1', 'Second version');
    expect((await suggest([{ documentId: 'r1' }])).isError).toBe(false);
  });

  it('never archives or dismisses something edited after it was suggested', async () => {
    publish('r1');
    ask('d1');
    await suggest([{ documentId: 'r1' }, { decisionId: 'd1' }]);
    const ids = open().map((s) => s.id);
    publish('r1', 'New content');
    ask('d1', 'New context');
    expect(open()).toEqual([]);
    const res = store.resolveTidySuggestions({ action: 'approve', ids });
    expect(res).toMatchObject({ ids: [], resolutionId: null });
    expect(res.skippedIds).toHaveLength(2);
    expect(store.getDocument('r1').archivedAt).toBeUndefined();
    expect(store.getWorkspace().decisions[0]!.status).toBe('open');
    await suggest([{ documentId: 'r1' }]);
    expect(open()).toHaveLength(1);
    expect(ids).not.toContain(open()[0]!.id);
  });

  it('is void after a rename or a new link, and after another reason was given', async () => {
    publish('r1');
    publish('r2');
    ask('d1');
    await suggest([{ documentId: 'r1' }, { documentId: 'r2' }, { decisionId: 'd1' }]);
    const ids = open().map((s) => s.id);
    const { folder, title: _title, summary, takeaway, html } = store.getDocument('r1');
    store.publishDocument({ projectId, id: 'r1', folder, title: 'Renamed', summary, takeaway, html: html! });
    store.askDecision({ ...store.getWorkspace().decisions[0]!, documentId: 'r2' });
    await call('upsert_progress', {
      project: { id: projectId },
      suggestTidy: [{ documentId: 'r2', suggestedBy: 'codex', reason: 'Another reason' }],
    });
    expect(open().map((s) => s.reason)).toEqual(['Another reason']);
    expect(store.resolveTidySuggestions({ action: 'approve', ids }).ids).toEqual([]);
  });

  it('is void once the replacement link or the sources change', async () => {
    publish('r1');
    publish('r2');
    store.updateDocumentPlacement({ projectId, id: 'r1', supersededBy: 'r2' });
    await suggest([{ documentId: 'r1' }, { documentId: 'r2' }]);
    expect(open()).toHaveLength(2);
    store.updateDocumentPlacement({ projectId, id: 'r1', supersededBy: null });
    store.attachFile({ projectId, name: 'New.txt', summary: 's', contentText: 'x', linkDocumentId: 'r2' });
    expect(open()).toEqual([]);
  });

  it('is void once the certainty or a saved answer changes', async () => {
    publish('r1');
    publish('r2');
    await suggest([{ documentId: 'r1' }, { documentId: 'r2' }]);
    store.updateDocumentFields('r1', { values: { q: 'new answer' } });
    const { folder, title, summary, takeaway, html } = store.getDocument('r2');
    store.publishDocument({ projectId, id: 'r2', folder, title, summary, takeaway, html: html!, certainty: 'draft' });
    expect(open()).toEqual([]);
  });

  it('is void once the owner pins the report', async () => {
    publish('r1');
    await suggest([{ documentId: 'r1' }]);
    store.togglePinDocument('r1', true);
    expect(open()).toEqual([]);
  });

  it('leaves notes written after the suggestion in the Inbox', async () => {
    publish('r1');
    ask('d1');
    store.askDecision({ ...store.getWorkspace().decisions[0]!, documentId: 'r1' });
    const note = (body: string) =>
      store.upsertProgress({
        project: { id: projectId },
        comments: [{ documentId: 'r1', author: 'codex', to: 'owner', body }],
      });
    note('Before');
    await new Promise((done) => setTimeout(done, 5));
    await suggest([{ decisionId: 'd1' }, { documentId: 'r1' }]);
    const ids = open().map((s) => s.id);
    expect(ids).toHaveLength(2);
    await new Promise((done) => setTimeout(done, 5));
    note('After');
    expect(store.resolveTidySuggestions({ action: 'approve', ids }).ids).toHaveLength(1);
    expect(store.getDocument('r1').archivedAt).toBeUndefined();
    const left = store.getDocument('r1').comments!.filter((c) => !c.resolvedAt);
    expect(left.map((c) => c.body)).toEqual(['After']);
    await suggest([{ documentId: 'r1' }]);
    expect(open()).toHaveLength(1);
    expect(ids).not.toContain(open()[0]!.id);
  });

  it('an old Undo cannot reach a newer approval', async () => {
    publish('r1');
    await suggest([{ documentId: 'r1' }]);
    const ids = open().map((s) => s.id);
    const first = store.resolveTidySuggestions({ action: 'approve', ids });
    undo(first);
    store.resolveTidySuggestions({ action: 'approve', ids });
    expect(undo(first).ids).toEqual([]);
    expect(store.getDocument('r1').archivedAt).toBeTruthy();
  });

  it('answers a list of more than 500 at once', async () => {
    const all = Array.from({ length: 501 }, (_, i) => `r${i}`);
    for (const id of all) publish(id);
    for (let i = 0; i < all.length; i += 50) {
      await suggest(all.slice(i, i + 50).map((documentId) => ({ documentId })));
    }
    const ids = open().map((s) => s.id);
    expect(store.resolveTidySuggestions({ action: 'approve', ids }).ids).toHaveLength(501);
  });

  it('refuses bad targets as a whole, updates a repeated suggestion, and lets agents withdraw', async () => {
    publish('r1');
    publish('gone');
    store.setArchived('document', 'gone', { archived: true });
    const other = store.createProject({ name: 'Other', summary: 'x' }).id;
    expect((await suggest([{ documentId: 'r1' }, { documentId: 'gone' }])).text).toMatch(/already archived/);
    expect((await suggest([{ documentId: 'r1' }, { decisionId: 'none' }])).text).toMatch(/not found/);
    expect((await suggest([{ documentId: 'r1', decisionId: 'x' }])).text).toMatch(/exactly one/);
    expect((await suggest([{ documentId: 'r1', reason: undefined }])).text).toMatch(/reason/);
    expect((await suggest([{ documentId: 'r1', suggestedBy: 'owner' }])).text).toMatch(/agent name/);
    const wrong = await call('upsert_progress', {
      project: { id: other },
      suggestTidy: [{ documentId: 'r1', suggestedBy: 'claude', reason: 'x' }],
    });
    expect(wrong.text).toMatch(/different project/);
    expect(open()).toEqual([]);

    await suggest([{ documentId: 'r1' }]);
    await suggest([{ documentId: 'r1', reason: 'Better reason' }]);
    expect(open()).toMatchObject([{ reason: 'Better reason', targetTitle: 'Report r1' }]);
    await suggest([{ documentId: 'r1', withdraw: true }]);
    expect(open()).toEqual([]);
  });

  it('follows deletes, and survives a full export and restore', async () => {
    publish('r1');
    publish('r2');
    await suggest([{ documentId: 'r1' }, { documentId: 'r2' }]);
    store.deleteDocument('r1');
    expect(open()).toHaveLength(1);
    ask('d1');
    store.upsertProgress({
      project: { id: projectId },
      comments: [{ decisionId: 'd1', author: 'claude', body: 'Still needed?' }],
    });
    const full = store.getWorkspace();
    store.replaceWorkspace(full);
    expect(open()).toEqual(full.tidySuggestions);
    expect(store.getWorkspace().decisions[0]!.comments).toEqual(full.decisions[0]!.comments);
    expect(full.decisions[0]!.comments).toHaveLength(1);
  });

  it('is refused by adapters that cannot store it', async () => {
    publish('r1');
    const old = new Proxy(store, {
      get(target, key) {
        if (key === 'resolveTidySuggestions' || key === 'updateDocumentPlacement') return undefined;
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const c = await connect(old, true);
    const tools = (await c.listTools()).tools;
    expect(JSON.stringify(tools.map((t) => t.description))).not.toMatch(/suggestTidy|without html/);
    const progress = tools.find((t) => t.name === 'upsert_progress')!.inputSchema.properties!;
    expect(progress['suggestTidy']).toEqual({ description: 'Not supported by this server.' });
    const res = await call(
      'upsert_progress',
      { project: { id: projectId }, suggestTidy: [{ documentId: 'r1', suggestedBy: 'claude', reason: 'x' }] },
      c,
    );
    expect(res.text).toMatch(/not supported/);
    expect((await call('publish_document', { projectId, id: 'r1', topic: 'T' }, c)).text).toMatch(/not supported/);
    await c.close();
  });
});

describe('POST /api/tidy-suggestions', () => {
  it('needs the header only the Pharos page sends, then answers the whole list', async () => {
    publish('r1');
    await suggest([{ documentId: 'r1' }]);
    const ids = open().map((s) => s.id);
    const handle = createPharosHttpServer({ store });
    const { url } = await handle.listen(0, '127.0.0.1');
    try {
      const post = (headers: Record<string, string>) =>
        fetch(`${url}/api/tidy-suggestions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ action: 'approve', ids }),
        });
      expect((await post({})).status).toBe(403);
      expect(store.getDocument('r1').archivedAt).toBeUndefined();
      const ok = await post({ 'X-Pharos-UI': '1' });
      expect(await ok.json()).toMatchObject({ ids, skippedIds: [] });
      expect(store.getDocument('r1').archivedAt).toBeTruthy();
    } finally {
      await handle.close();
    }
  });
});
