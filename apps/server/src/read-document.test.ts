import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { computeReportRevisionDiff } from '@pharos/schema';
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
      '<ul><li>a'.repeat(150_000),
      '<div data-section="a">'.repeat(65_000),
      `<h2>${'<span hidden>'.repeat(110_000)}</h2>`,
      `<button data-file-id="f">${'<i hidden>'.repeat(140_000)}</button>`,
    ];
    for (const html of inputs) {
      const started = performance.now();
      extractReportSections(html);
      expect(performance.now() - started, html.slice(0, 20)).toBeLessThan(10_000);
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
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it('never splits a surrogate pair and always advances', () => {
    expect(findPageEnd('a😀b', 0, 2)).toBe(1);
    expect(findPageEnd('😀b', 0, 1)).toBe(1);
    expect(findPageEnd('abc', 0, 10)).toBe(3);
  });
});

describe('agrees with the report viewer', () => {
  it('keeps text from growing faster than nested lists', () => {
    const size = (n: number) => plain(`${'<ul><li>a'.repeat(n)}${'</li></ul>'.repeat(n)}`).length;
    expect(size(2_000) / size(1_000)).toBeLessThan(2.1);
  });

  it('finds data-section however the attribute is written, and ignores it inside navigation', () => {
    const titles = (html: string) => extractReportSections(html).map((s) => s.title);
    expect(titles('<section data-section = "Revenue"><h2>Q4</h2>42</section>')).toEqual([
      'Revenue',
    ]);
    expect(titles('<nav><a data-section="x">x</a></nav><h2>Costs</h2><p>9</p>')).toEqual(['Costs']);
  });

  it('keeps ticks in a heading out of the title, and hidden words out of both', () => {
    const html =
      '<h2><input type="checkbox" data-field="ok">Budget<span hidden> Draft</span></h2><p>9</p>';
    expect(extractReportSections(html, { ok: { value: true } })).toEqual([
      { title: 'Budget', text: '[x] {ok}\n9' },
    ]);
    expect(plain('<button data-file-id="f">Lease<span hidden> old</span></button>')).toBe(
      '[Lease](f)',
    );
  });

  it('ignores saved values of the wrong type and decodes field names', () => {
    const box = '<input type="checkbox" data-field="go">';
    expect(plain(box, { go: { value: 'true' } })).toBe('[ ] {go}');
    expect(plain('<input data-field="t" value="def">', { t: { value: true } })).toBe('{t: def}');
    expect(plain('<input type="checkbox" data-field="q&#49;">', { q1: { value: true } })).toBe(
      '[x] {q1}',
    );
    expect(plain('<input data-field="constructor">')).toBe('{constructor: (empty)}');
  });

  it('keeps line breaks and spaces in answers, and pipes in text', () => {
    const area = '<textarea data-field="note"></textarea>';
    expect(plain(area, { note: { value: 'Sam\nLee  Jr' } })).toBe('{note: Sam\\nLee  Jr}');
    expect(plain('<p>Use the pipe |</p><pre>|</pre>')).toBe('Use the pipe |\n```\n|\n```');
    expect(plain('<table><tr><td>a</td><td>b</td></tr></table>')).toBe('a | b');
  });

  it('ends a section where its element ends, including nested ones', () => {
    const html =
      '<div data-section="Costs"><div><p>Fee</p></div><div data-section="Tax"><p>9%</p></div><p>Total</p></div><footer>Copyright</footer>';
    expect(extractReportSections(html)).toEqual([
      { title: 'Costs', text: 'Fee' },
      { title: 'Tax', text: '9%' },
      { title: 'Costs (continued)', text: 'Total' },
      { title: null, text: 'Copyright' },
    ]);
    expect(
      plain('<h2 data-section="A">A</h2><p>one</p><h2 data-section="B">B</h2><p>two</p>'),
    ).toBe('## A\none\n## B\ntwo');
  });

  it('puts every text in the section where the report viewer puts it', () => {
    // A fixed pseudo-random sequence of nested, sibling, hidden and unclosed elements.
    let seed = 7;
    const pick = (n: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      const t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      return ((t ^ (t >>> 14)) >>> 0) % n;
    };
    const tags = ['section', 'div', 'p', 'td', 'h2', 'h3', 'span', 'li', 'button', 'svg'];
    let checked = 0;
    for (let round = 0; round < 400; round++) {
      let n = 0;
      const build = (depth: number): string =>
        Array.from({ length: 1 + pick(3) }, () => {
          const tag = tags[pick(tags.length)]!;
          const named = pick(2) ? ` data-section="S${n++}"` : '';
          if (tag === 'svg') return `<svg${named}><text>g</text></svg>`;
          if (tag === 'button') return `<button data-file-id="f"${named}>src</button>`;
          // Closed on purpose: after an unclosed hidden element the reader keeps the text.
          if (!pick(12)) return `<${tag}${named} hidden><b>w${n++}w</b></${tag}>`;
          const inner = depth > 0 && !/^h/.test(tag) ? build(depth - 1) : '';
          const close = pick(12) ? `</${tag}>` : '';
          return `<${tag}${named}><b>w${n++}w</b>${inner}${close}<p>w${n++}w</p>`;
        }).join('');
      const html = `<main>${build(2)}</main>`;
      for (const section of extractReportSections(html)) {
        const ours = section.title?.replace(' (continued)', '') ?? null;
        for (const word of section.text.match(/w\d+w/g) ?? []) {
          const diff = computeReportRevisionDiff(html, html.replace(word, 'changed'), {
            fromRevision: 1,
            toRevision: 2,
          });
          const theirs = diff.sections.map((x) => x.title);
          expect(ours === null ? diff.introChanged : theirs.includes(ours), `${word} ${html}`).toBe(
            true,
          );
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it('keeps an accordion heading as the section title', () => {
    expect(plain('<h2><button aria-expanded="true">Costs</button></h2><p>Fee</p>')).toBe(
      '## Costs\nFee',
    );
    expect(plain('<h3><button>More</button></h3><button>Filter</button><p>x</p>')).toBe(
      '### More\nx',
    );
    expect(plain('<h2>Budget (continued)</h2><h2>Costs</h2>9')).toBe(
      '## Budget (continued)\n\n## Costs\n9',
    );
  });

  it('reads walkthroughs, source buttons and empty headings the way the viewer does', () => {
    const video =
      '<h2 data-section="Revenue">Revenue</h2><section data-section="Tour" data-pharos-impulse="1"><b>x</b></section><p>Net</p>';
    expect(extractReportSections(video)).toEqual([
      { title: 'Revenue', text: '' },
      { title: 'Tour', text: '[video walkthrough, not included]' },
      { title: null, text: 'Net' },
    ]);
    expect(plain('<h2><button data-file-id="file_1">Lease</button></h2><p>Fee</p>')).toBe(
      '## Lease\n[Lease](file_1)\nFee',
    );
    const empty =
      '<h2>Revenue</h2><p>Gross</p><h2><input type="checkbox" data-field="q"></h2><p>Net</p>';
    expect(plain(empty)).toBe('## Revenue\nGross\n[ ] {q}\nNet');
    expect(plain('<h2><button>Is <em>this</em>?</button></h2>a')).toBe('## Is this?\na');
    expect(plain('<h2><span>1</span>Costs</h2>a')).toBe('## 1 Costs\na');
    for (const c of ['sec-num', 'n'])
      expect(plain(`<h2><span class="${c}">1</span>15% are late</h2>a`)).toBe('## 1 15% are late\na');
    expect(plain('<button data-file-id="f"><strong hidden>Draft</strong>Lease.pdf</button>')).toBe('[Lease.pdf](f)');
    expect(plain('<h2><span>30</span>-day retention</h2>a')).toBe('## 30-day retention\na');
    expect(plain('<button data-file-id="f"><strong>Lease</strong>.pdf</button>')).toBe('[Lease.pdf](f)');
    expect(plain('<textarea data-field="q"></textarea>', { q: { value: 'A\tB' } })).toBe('{q: A\\tB}');
  });

  it('never shows inputs or graphic labels the reader cannot see', () => {
    expect(plain('<p>a<input type="hidden" data-field="key" value="internal"></p>')).toBe('a');
    const svg =
      '<svg><g display="none"><text>Draft</text></g><text visibility="hidden">Old</text><text>Final</text></svg>';
    expect(plain(svg)).toBe('[graphic] Final');
    expect(plain('<div hidden><textarea>Type </div> here</textarea>draft</div>final')).toBe(
      'final',
    );
  });

  it('applies saved answers only where the viewer does, without losing their characters', () => {
    const saved = { q1: { value: '99' }, n: { value: '7' } };
    expect(plain('<input data-field=" q1 " value="old">', saved)).toBe('{ q1 : old}');
    expect(plain('<input type="number" data-field="n" value="1">', saved)).toBe('{n: 1}');
    const area = '<textarea data-field="q1"></textarea>';
    expect(plain(area, { q1: { value: '  one\n    two\n' } })).toBe('{q1:   one\\n    two\\n}');
    expect(plain(area, { q1: { value: 'Sam\\nLee' } })).toBe('{q1: Sam\\\\nLee}');
  });

  it('includes a board kept in the document head once', () => {
    const settings = '<script type="application/json" id="pharos-board-settings">{"a":1}</script>';
    const real = '<script type="application/json" id="pharos-board">{"nodes":[]}</script>';
    expect(plain(settings + real)).toBe('[board data] {"nodes":[]}');
    const board = '<script type="application/pharos-board+json">{"nodes": []}</script>';
    const once = '[board data] {"nodes":[]}';
    expect(plain(`<head>${board}</head><body><h1>Map</h1></body>`)).toBe(`${once}\n# Map`);
    expect(plain(`<body><h1>Map</h1>${board}</body>`)).toBe(`# Map\n${once}`);
  });

  it('closes Markdown fences only on a bare fence line, and keeps a first indent', () => {
    const md =
      '## Script\n~~~txt\n~~~ more\n# Not a heading\n~~~\n## Next\n    npm test\n    npm run x';
    expect(splitMarkdownSections(md)).toEqual([
      { title: 'Script', text: '~~~txt\n~~~ more\n# Not a heading\n~~~' },
      { title: 'Next', text: '    npm test\n    npm run x' },
    ]);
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
    const doc = {
      id: 'd',
      projectId: 'p',
      title: 'T'.repeat(5_000),
      html,
      takeaway: 'W'.repeat(20_000),
      sourceFileIds: Array.from({ length: 500 }, (_, i) => `file_${i}`),
    };
    const store = { getDocument: async () => doc };
    const read = (section?: string) =>
      readDocument(store as unknown as ReadDocumentStore, {
        documentId: 'd',
        maxChars: 1_000,
        ...(section ? { section } : {}),
      });
    const { meta, text } = await read();
    expect(text.length).toBeLessThanOrEqual(1_000);
    expect(JSON.stringify(meta).length).toBeLessThan(8_000);
    expect(meta).toMatchObject({ sourceFileCount: 500 });
    const error = await read('missing').catch((e: Error) => e);
    expect((error as Error).message.length).toBeLessThan(8_000);
  });

  it('uses saved answers and hides archived reports on adapters without getDocument', async () => {
    publish('<main><input type="checkbox" data-field="go" checked></main>', {
      fieldValues: { go: false },
    });
    const adapter = {
      getWorkspace: (o: object) => store.getWorkspace(o),
      getDocumentHtml: (id: string) => store.getDocumentHtml(id),
    } as unknown as ReadDocumentStore;
    expect((await readDocument(adapter, { documentId: 'doc_r' })).text).toBe('[ ] {go}');
    store.setArchived('document', 'doc_r', { archived: true });
    await expect(readDocument(adapter, { documentId: 'doc_r' })).rejects.toThrow('archived');
  });

  it('lets outline numbers win over a section titled with a number', async () => {
    const md = store.attachFile({
      projectId: 'prj_r',
      name: 'n.md',
      summary: 'S',
      contentText: '# Intro\na\n# 1\nb\n# 2025\nc\n# Log in\nd\n# Login\ne',
    });
    expect((await read({ fileId: md.id, section: '1' })).text).toBe('## Intro\na');
    expect((await read({ fileId: md.id, section: '2025' })).text).toBe('## 2025\nc');
    expect((await read({ fileId: md.id, section: 'login' })).text).toBe('## Login\ne');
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
