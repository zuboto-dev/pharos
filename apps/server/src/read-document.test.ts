import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PharosStore } from './db.js';
import { extractReportSections, findPageEnd, splitMarkdownSections } from './document-text.js';
import { createPharosMcpServer } from './mcp.js';
import { readDocument, type ReadDocumentStore } from './read-document.js';

const EXAMPLES = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../skills/pharos-reporter/examples',
);

const plain = (html: string, fields = {}) =>
  extractReportSections(html, fields)
    .map((s) => (s.title ? `## ${s.title}\n${s.text}` : s.text))
    .join('\n');

describe('report text extraction', () => {
  it('keeps structure and drops markup, styles, scripts and hidden content', () => {
    const text = plain(`<html><head><title>No</title><style>.x{}</style></head><body>
      <nav><a href="#a">Jump</a></nav><h1>Plan &amp; scope</h1><p>One   <b>two</b></p>
      <section data-section="Steps"><h2>Steps</h2><ol><li>First</li><li>Second<ul><li>Inner</li></ul></li></ol>
      <table><tr><th>Name</th><th>Cost</th></tr><tr><td>Desk</td><td>$5</td></tr></table>
      <p hidden>Secret</p><div style="display: none">Gone</div><script>alert(1)</script></section></body></html>`);
    expect(text).toBe(
      '# Plan & scope\nOne two\n## Steps\n1. First\n2. Second\n  - Inner\nName | Cost\nDesk | $5',
    );
  });

  it('keeps table rows on one line and drops number badges from repeated headings', () => {
    const text = plain(`<section data-section="Costs"><h2><span class="n">01</span>Costs</h2>
      <table><tr><td><p>Desk</p><div>Oak</div></td><td>$5<br>each</td></tr><tr><td>Lamp</td><td>$2</td></tr></table></section>
      <section data-section="Next"><h2><span>2</span>What is next</h2><p>Go</p></section>`);
    expect(text).toBe('## Costs\nDesk Oak | $5 each\nLamp | $2\n## Next\n## 2 What is next\nGo');
  });

  it('shows saved answers over the defaults in the HTML', () => {
    const html = `<label><input type="checkbox" data-field="a"> Pack</label><br>
      <label><input type="checkbox" data-field="b" checked> Ship</label><br>
      <label><input type="radio" data-field="how" value="air"> Air</label><br>
      <p>Date <input type="date" data-field="when"></p><textarea data-field="note">old</textarea>
      <select data-field="state"><option>Open</option></select>`;
    const text = plain(html, {
      a: { value: true },
      b: { value: false },
      how: { value: 'air' },
      note: { value: 'call first' },
    });
    expect(text).toContain('[x] {a} Pack');
    expect(text).toContain('[ ] {b} Ship');
    expect(text).toContain('(x) {how=air} Air');
    expect(text).toContain('Date {when: (empty)}');
    expect(text).toContain('{note: call first}');
    expect(text).toContain('{state: (empty)}');
    expect(text).not.toContain('Open');
    expect(plain(html)).toContain('[x] {b} Ship');
  });

  it('keeps chart data, graphic labels, links and cited files', () => {
    const text =
      plain(`<figure data-pharos-chart="line"><script type="application/json">{ "y": [1, 2] }</script>
      <figcaption>Growth</figcaption></figure><svg aria-label="Flow"><text>Start</text></svg>
      <p><a href="https://example.com/a?b=1&amp;c=2">Docs</a> <a href="javascript:x()">Bad</a></p>
      <button data-file-id="file_1">Lease</button><button data-filter="all">All</button>`);
    expect(text).toContain('[chart (line) data] {"y":[1,2]}');
    expect(text).toContain('Growth');
    expect(text).toContain('[graphic] Flow: Start');
    expect(text).toContain('[Docs](https://example.com/a?b=1&c=2)');
    expect(text).toContain('Bad');
    expect(text).not.toContain('javascript');
    expect(text).toContain('[Lease](file_1)');
    expect(text).not.toContain('All');
  });

  it('survives unclosed and malformed HTML without losing later text', () => {
    expect(plain('<p hidden>x <p>Visible')).toContain('Visible');
    expect(plain('a < b and <p>c')).toBe('a < b and\nc');
    expect(plain('<section data-section="S"><p>Body')).toBe('## S\nBody');
  });

  it('keeps hiding content after many hidden void elements', () => {
    const voids = '<img aria-hidden="true"><input hidden><br hidden><hr hidden>'.repeat(4);
    const text = plain(
      `${voids}${'<p>Filler</p>'.repeat(200)}<div hidden>Secret</div><button>Filter</button><p>End</p>`,
    );
    expect(text).toContain('End');
    expect(text).not.toMatch(/Secret|Filter/);
  });

  it('stays fast on hostile input', () => {
    const inputs = [
      '<p hidden>'.repeat(150_000),
      '<svg>'.repeat(300_000),
      '<a b="'.repeat(250_000),
      '<button>'.repeat(190_000),
      '<h2>'.repeat(370_000),
      '<div style="display:none"><!--'.repeat(50_000),
      `<button>${'<a b="'.repeat(250_000)}</button>`,
      `<svg>${'<text a="'.repeat(160_000)}</svg>`,
      `<pre>${' '.repeat(1_400_000)}x</pre>`,
    ];
    for (const html of inputs) {
      const started = performance.now();
      extractReportSections(html);
      expect(performance.now() - started, html.slice(0, 20)).toBeLessThan(3_000);
    }
  });

  it('reads every shipped example report with its sections, far smaller than its HTML', () => {
    const files = readdirSync(EXAMPLES).filter((f) => f.endsWith('.html'));
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const html = readFileSync(join(EXAMPLES, file), 'utf8');
      const text = plain(html);
      expect(text.length, file).toBeGreaterThan(500);
      expect(text.length, file).toBeLessThan(html.length * 0.75);
      expect(text, file).not.toMatch(/<\/?(?:div|p|section|span|svg)\b/i);
    }
  });
});

describe('text helpers', () => {
  it('splits Markdown on headings outside code fences', () => {
    const out = splitMarkdownSections('intro\n# One\na\n```sh\n# not a heading\n```\n## Two ##\nb');
    expect(out.map((s) => s.title)).toEqual([null, 'One', 'Two']);
    expect(out[1]!.text).toContain('# not a heading');
  });

  it('strips closing hashes only when they are separated from the title', () => {
    const titles = splitMarkdownSections('# A ##  \n# C#\n# #\n## D # e').map((s) => s.title);
    expect(titles).toEqual(['A', 'C#', '#', 'D # e']);
  });

  it('stays fast on long blank runs in a Markdown heading', () => {
    const started = performance.now();
    splitMarkdownSections(`# a${' '.repeat(4_000_000)}b`);
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  it('never splits a surrogate pair and always advances', () => {
    expect(findPageEnd('a😀b', 0, 2)).toBe(1);
    expect(findPageEnd('😀b', 0, 1)).toBe(1);
    expect(findPageEnd('abc', 0, 10)).toBe(3);
  });
});

describe('read_document over MCP', () => {
  let home: string;
  let store: PharosStore;
  let client: Client;

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'pharos-read-document-'));
    store = new PharosStore(home);
    store.upsertProgress({
      project: { id: 'prj_r', name: 'Reader', summary: 'Read back reports' },
    });
    const server = createPharosMcpServer(store);
    client = new Client({ name: 'test', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
  });

  afterEach(async () => {
    await client.close();
    store.close();
    rmSync(home, { recursive: true, force: true });
  });

  const publish = (html: string, extra = {}) =>
    store.publishDocument({
      id: 'doc_r',
      projectId: 'prj_r',
      title: 'Move plan',
      kind: 'checklist',
      folder: 'Ops',
      summary: 'How we move',
      takeaway: 'Move on Friday',
      html,
      ...extra,
    });

  const read = async (args: Record<string, unknown>) => {
    const res = await client.callTool({ name: 'read_document', arguments: args });
    const content = res.content as Array<{ text: string }>;
    if (res.isError) return { error: content[0]!.text, meta: {} as Record<string, any>, text: '' };
    return {
      error: '',
      meta: JSON.parse(content[0]!.text) as Record<string, any>,
      text: content[1]!.text,
    };
  };

  const longReport = `<main><h1>Plan</h1>${['Pack', 'Ship', 'Unpack']
    .map(
      (t) =>
        `<section data-section="${t}"><h2>${t}</h2>${`<p>${t} the boxes with care 😀.</p>`.repeat(80)}</section>`,
    )
    .join('')}</main>`;

  it('returns a short report in one call with its takeaway and saved answers', async () => {
    publish(
      '<main><h1>Plan</h1><label><input type="checkbox" data-field="done"> Pack</label></main>',
      {
        fieldValues: { done: true },
      },
    );
    const { meta, text } = await read({ documentId: 'doc_r' });
    expect(meta).toMatchObject({
      documentId: 'doc_r',
      title: 'Move plan',
      takeaway: 'Move on Friday',
    });
    expect(meta).not.toHaveProperty('nextCursor');
    expect(meta).not.toHaveProperty('outline');
    expect(text).toContain('[x] {done} Pack');
  });

  it('pages through a long report without gaps or repeats, sending the outline once', async () => {
    publish(longReport);
    const whole = await read({ documentId: 'doc_r', maxChars: 40_000 });
    let page = await read({ documentId: 'doc_r', maxChars: 1_000 });
    expect(page.meta.outline).toHaveLength(4);
    expect(page.meta.outline[1]).toMatch(/^2\. Pack \(\d+\)$/);
    let joined = page.text;
    let pages = 1;
    while (page.meta.nextCursor) {
      page = await read({ documentId: 'doc_r', maxChars: 1_000, cursor: page.meta.nextCursor });
      expect(page.error).toBe('');
      expect(page.text.length).toBeLessThanOrEqual(1_000);
      expect(page.meta).not.toHaveProperty('outline');
      expect(page.meta).not.toHaveProperty('takeaway');
      joined += page.text;
      pages++;
    }
    expect(pages).toBeGreaterThan(3);
    expect(joined).toBe(whole.text);
  });

  it('reads one section by title, partial title or number, and continues inside it', async () => {
    publish(longReport);
    const byTitle = await read({ documentId: 'doc_r', section: 'ship', maxChars: 1_000 });
    expect(byTitle.text).toMatch(/^## Ship\nShip the boxes/);
    expect((await read({ documentId: 'doc_r', section: '3', maxChars: 1_000 })).text).toBe(
      byTitle.text,
    );
    expect((await read({ documentId: 'doc_r', section: 'unp' })).meta.section).toBe('4. Unpack');
    const more = await read({ documentId: 'doc_r', cursor: byTitle.meta.nextCursor });
    expect(more.text).not.toContain('Unpack');
    expect((await read({ documentId: 'doc_r', section: 'pack' })).meta.section).toBe('2. Pack');
    expect((await read({ documentId: 'doc_r', section: 'nope' })).error).toContain('3. Ship');
  });

  it('keeps the header small when section titles are huge', async () => {
    const html = Array.from(
      { length: 40 },
      (_, i) => `<section data-section="${i} ${'L'.repeat(5_000)}"><p>x</p></section>`,
    ).join('');
    const store = { getDocumentHtml: async () => ({ title: 'T', html, projectId: 'p' }) };
    const read = (section?: string) =>
      readDocument(store as unknown as ReadDocumentStore, {
        documentId: 'd',
        maxChars: 1_000,
        ...(section ? { section } : {}),
      });
    const { meta, text } = await read();
    expect(text.length).toBeLessThanOrEqual(1_000);
    expect(JSON.stringify(meta).length).toBeLessThan(8_000);
    const error = await read('missing').catch((e: Error) => e);
    expect((error as Error).message.length).toBeLessThan(8_000);
  });

  it('refuses a cursor after the content changed, and a made-up cursor', async () => {
    publish(longReport);
    const { meta } = await read({ documentId: 'doc_r', maxChars: 1_000 });
    publish(longReport.replace('Pack the boxes', 'Tape the boxes'));
    expect((await read({ documentId: 'doc_r', cursor: meta.nextCursor })).error).toContain(
      'changed',
    );
    expect((await read({ documentId: 'doc_r', cursor: 'abc' })).error).toContain('Invalid cursor');
  });

  it('reads stored text files and splits Markdown', async () => {
    const md = store.attachFile({
      projectId: 'prj_r',
      name: 'runbook.md',
      summary: 'Steps',
      contentText: '# One\r\nalpha\r\n# Two\r\nbeta',
    });
    expect((await read({ fileId: md.id })).text).toBe('## One\nalpha\n\n## Two\nbeta');
    expect((await read({ fileId: md.id, section: 'Two' })).text).toBe('## Two\nbeta');
  });

  it('refuses binary, oversized, metadata-only and missing files with a clear reason', async () => {
    const attach = (name: string, extra: object) =>
      store.attachFile({ projectId: 'prj_r', name, summary: 'S', ...extra }).id;
    const png = attach('a.png', {
      contentBase64: Buffer.from([137, 80, 78, 71, 0]).toString('base64'),
    });
    const bin = attach('a.dat', {
      contentBase64: Buffer.from([0xff, 0xfe, 0x41]).toString('base64'),
    });
    const big = attach('big.txt', { contentText: 'a'.repeat(5 * 1024 * 1024 + 1) });
    const pointer = attach('there.md', { locationType: 'local', location: '/x/there.md' });
    expect((await read({ fileId: png })).error).toContain('not a text file');
    expect((await read({ fileId: bin })).error).toContain('not a text file');
    expect((await read({ fileId: big })).error).toContain('up to 5 MB');
    expect((await read({ fileId: pointer })).error).toContain('metadata-only');
    expect((await read({ fileId: 'file_none' })).error).toContain('not found');
    expect((await read({ documentId: 'doc_none' })).error).toContain('not found');
  });

  it('rejects ambiguous arguments', async () => {
    expect((await read({})).error).toContain('exactly one');
    expect((await read({ documentId: 'a', fileId: 'b' })).error).toContain('exactly one');
    expect((await read({ documentId: 'a', section: 'b', cursor: 'c' })).error).toContain('cursor');
  });

  it('hides archived reports and never touches the owner read state', async () => {
    publish(longReport);
    const before = store.getDocument('doc_r');
    const { meta } = await read({ documentId: 'doc_r' });
    expect(store.getDocument('doc_r')).toEqual(before);
    expect(JSON.stringify(meta)).not.toContain('astViewed');
    store.setArchived('document', 'doc_r', { archived: true });
    expect((await read({ documentId: 'doc_r' })).error).toContain('archived');
  });
});
