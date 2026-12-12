import { Window as HappyDomWindow } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeVisualReportHtml } from '@pharos/schema';
import { pickChecklistSampleHtml } from './data/reports/pick-checklist-reports';

type Posted = { type?: string; [k: string]: unknown };

const REPORT = `
  <h1>Escrow readiness</h1>
  <section id="timing">
    <h2>Deposit timing</h2>
    <h3>Filing</h3>
    <p>Deposit #3 is filed   after the permit clears.</p>
    <ul><li>Lender letter in hand</li></ul>
  </section>
  <h2 id="money">Money</h2>
  <figure><svg aria-label="Balance by month"><rect width="10" height="10"></rect></svg><figcaption>Balance by month</figcaption></figure>
  <table><tr><td>Deposit</td><td>$4,000</td></tr></table>
  <p id="long">${'word '.repeat(200)}</p>
  <img src="data:image/png;base64,iVBORw0KGgo=" alt="Site photo" />
`;

let win: HappyDomWindow | null = null;

afterEach(() => {
  win?.close();
  win = null;
  vi.useRealTimers();
});

/** Runs the real injected bridge on a made-up report inside a happy-dom window. */
function startBridge(setup?: (w: HappyDomWindow) => void, body: string = REPORT) {
  vi.useFakeTimers();
  const normalized = normalizeVisualReportHtml(`<body>${body}</body>`, 'Pick test');
  const match = normalized.match(/<script\b[^>]*data-pharos-bridge="1"[^>]*>([\s\S]*?)<\/script>/i);
  expect(match).toBeTruthy();
  win = new HappyDomWindow();
  const w = win;
  w.document.body.innerHTML = body;
  setup?.(w);
  const posted: Posted[] = [];
  const parent = { postMessage: (msg: unknown) => posted.push(msg as Posted) };
  Object.defineProperty(w, 'parent', { value: parent, configurable: true });
  new Function('window', 'document', 'setTimeout', 'clearTimeout', match![1]!)(w, w.document, setTimeout, clearTimeout);
  const fromParent = (data: unknown, source: unknown = parent) =>
    w.dispatchEvent(new w.MessageEvent('message', { data, source: source as never }));
  const el = (selector: string) => w.document.querySelector(selector)! as unknown as HTMLElement;
  const fire = (target: HTMLElement, type: string, init: Record<string, unknown> = {}) =>
    target.dispatchEvent(new w.MouseEvent(type, { bubbles: true, cancelable: true, ...init }) as unknown as Event);
  const picked = () => posted.filter((m) => m.type === 'pharos:picked');
  return { w, posted, picked, fromParent, el, fire, parent };
}

describe('Pick mode inside a report (the bridge)', () => {
  it('a click on a paragraph under h2 › h3 posts its heading path, kind, words and the section anchor', () => {
    const b = startBridge();
    b.fromParent({ type: 'pharos:pick-start' });
    expect(b.w.document.documentElement.hasAttribute('data-pharos-picking')).toBe(true);
    const p = b.el('#timing p');
    // Hover: an outline and a label with the path
    b.fire(p, 'pointermove');
    expect(b.el('[data-pharos-pick-outline]')).toBeTruthy();
    expect(b.el('[data-pharos-pick-label]').textContent).toBe('Deposit timing › Filing › paragraph');
    b.fire(p, 'click');
    expect(b.picked()).toEqual([
      {
        type: 'pharos:picked',
        headings: ['Deposit timing', 'Filing'],
        kind: 'paragraph',
        text: 'Deposit #3 is filed after the permit clears.',
        anchor: 'timing',
        section: 'Deposit timing',
      },
    ]);
    // One pick, then it ends: marks gone, the next click is the report's again
    expect(b.w.document.documentElement.hasAttribute('data-pharos-picking')).toBe(false);
    expect(b.w.document.querySelector('[data-pharos-pick-outline]')).toBeNull();
    b.fire(p, 'click');
    expect(b.picked()).toHaveLength(1);
  });

  it('names a list item, a chart in a figure, a table cell, and cuts long words near 600 characters', () => {
    const b = startBridge();
    const pickOne = (selector: string) => {
      b.fromParent({ type: 'pharos:pick-start' });
      b.fire(b.el(selector), 'click');
      return b.picked().at(-1)!;
    };
    expect(pickOne('li')).toMatchObject({ kind: 'list item', text: 'Lender letter in hand', headings: ['Deposit timing', 'Filing'] });
    expect(pickOne('rect')).toMatchObject({ kind: 'chart', headings: ['Money'], anchor: 'money', section: 'Money' });
    // A cell names its row; a table without column names gives the row's words
    expect(pickOne('td')).toMatchObject({ kind: 'table cell', text: 'Deposit · $4,000', detail: 'Deposit' });
    // The table itself (its edge, between cells): every row, cells split by |
    expect(pickOne('table')).toMatchObject({ kind: 'table', text: 'Deposit | $4,000' });
    const long = pickOne('#long');
    // A block's own id is not an anchor: the nearest heading's is
    expect(long).toMatchObject({ kind: 'paragraph', anchor: 'money', section: 'Money' });
    expect(String(long['text']).length).toBeLessThanOrEqual(601);
    expect(String(long['text']).endsWith('…')).toBe(true);
  });

  it('a click while picking never reaches the report or opens a picture; Escape posts pharos:pick-cancel', () => {
    let reportClicks = 0;
    const b = startBridge((w) => {
      w.document.addEventListener('click', () => {
        reportClicks++;
      });
    });
    b.fromParent({ type: 'pharos:pick-start' });
    b.fire(b.el('img'), 'click');
    expect(reportClicks).toBe(0);
    expect(b.posted.filter((m) => m.type === 'pharos:open-image')).toEqual([]);
    expect(b.picked().at(-1)).toMatchObject({ kind: 'picture', text: 'Site photo' });

    b.fromParent({ type: 'pharos:pick-start' });
    b.w.dispatchEvent(new b.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(b.posted.at(-1)).toEqual({ type: 'pharos:pick-cancel' });
    expect(b.w.document.documentElement.hasAttribute('data-pharos-picking')).toBe(false);
  });

  it('outside pick mode clicks behave as before: the report gets them, a picture opens, nothing is picked', () => {
    let reportClicks = 0;
    const b = startBridge((w) => {
      w.document.addEventListener('click', () => {
        reportClicks++;
      });
    });
    b.fire(b.el('#timing p'), 'click');
    b.fire(b.el('img'), 'click');
    expect(reportClicks).toBe(2);
    expect(b.posted.filter((m) => m.type === 'pharos:open-image')).toHaveLength(1);
    expect(b.picked()).toEqual([]);
  });

  it('starts only when the page asks: a pick-start from any other window is ignored; pick-end stops', () => {
    const b = startBridge();
    b.fromParent({ type: 'pharos:pick-start' }, b.w);
    b.fire(b.el('#timing p'), 'click');
    expect(b.picked()).toEqual([]);
    b.fromParent({ type: 'pharos:pick-start' });
    b.fromParent({ type: 'pharos:pick-end' });
    expect(b.w.document.documentElement.hasAttribute('data-pharos-picking')).toBe(false);
    b.fire(b.el('#timing p'), 'click');
    expect(b.picked()).toEqual([]);
  });

  it('links the section the block is in: under the second h2, a wrapper id around the first section is not used', () => {
    const body = `
      <h1>Report headline</h1>
      <div id="intro-wrap"><h2>Overview</h2><p>First words.</p></div>
      <h2>Second part</h2>
      <p>The picked words.</p>
    `;
    const b = startBridge(undefined, body);
    b.fromParent({ type: 'pharos:pick-start' });
    b.fire(b.w.document.querySelectorAll('p')[1] as unknown as HTMLElement, 'click');
    expect(b.picked()).toEqual([
      {
        type: 'pharos:picked',
        headings: ['Second part'],
        kind: 'paragraph',
        text: 'The picked words.',
        anchor: '',
        section: 'Second part',
      },
    ]);
  });

  it('uses the section the reader lists ([data-section]) and a heading id, never a page-wide wrapper or a block id', () => {
    const body = `
      <article id="page">
        <h1>Prose style guides fail alone</h1>
        <section data-section="Five industry approaches"><h2>How teams prevent AI slop</h2><p>One.</p></section>
        <section data-section="Why prose rules break down"><h2>Where rules fail</h2>
          <aside><h3 id="md-title">Editorial Base Kit</h3><p id="md-body">Ships a reading column.</p></aside>
        </section>
      </article>
    `;
    const b = startBridge(undefined, body);
    b.fromParent({ type: 'pharos:pick-start' });
    b.fire(b.el('#md-body'), 'click');
    expect(b.picked().at(-1)).toMatchObject({
      headings: ['Where rules fail', 'Editorial Base Kit'],
      anchor: 'md-title',
      section: 'Why prose rules break down',
    });
    b.fromParent({ type: 'pharos:pick-start' });
    b.fire(b.el('section p'), 'click');
    // No heading id and only a page-wide wrapper with an id: no anchor
    expect(b.picked().at(-1)).toMatchObject({ headings: ['How teams prevent AI slop'], anchor: '', section: 'Five industry approaches' });
  });
});

/** A report with one of each thing a reader may want to pick. */
const KINDS = `
  <h1>Business status</h1>
  <section id="nums" data-section="Numbers"><h2 id="numbers">Numbers</h2>
    <div class="kpis">
      <div class="kpi"><div class="v num">14 left</div><div class="l">Open items</div></div>
      <div><b>0.25</b><span>agreement between designers</span></div>
    </div>
    <div class="fact"><b style="display:block">0</b>reports use fill-in fields yet</div>
    <div class="eyebrow">Business status · Dec 9</div>
    <div class="point"><b>Northstar</b> is formed and <a id="inline-link" href="#money">funded</a>.</div>
    <div class="legend"><span class="dot"></span><span class="leg">Spent so far</span></div>
  </section>
  <section data-section="Data"><h2 id="data">Data</h2>
    <table>
      <thead><tr><th>Item</th><th>Amount</th><th>Due</th></tr></thead>
      <tbody><tr><td>Deposit</td><td>$4,000</td><td>May</td></tr><tr><td>Lease</td><td>$1,200</td><td>June</td></tr></tbody>
    </table>
    <figure><svg aria-label="Balance by month">
      <g data-month="Oct" data-value="12"><rect id="bar" width="10" height="10"></rect></g>
      <circle id="pt" r="4"><title>Nov: 14</title></circle>
      <text id="lbl">Dec</text>
      <g data-method="kit"><circle id="pt2" r="5"></circle><text>Editorial Base Kit</text></g>
    </svg><figcaption>Balance by month</figcaption></figure>
    <div role="tablist"><button role="tab" id="tab-chart">Chart</button><button role="tab" id="tab-table">Table</button></div>
    <details><summary>More detail</summary><p>Folded words.</p></details>
    <pre><code>pnpm test</code></pre>
    <blockquote><span>Quoted words.</span></blockquote>
    <aside class="callout">Watch the deadline.</aside>
    <p>The <span id="term" data-tip="North American industry code" data-explain="NAICS">NAICS</span> code matters.</p>
    <button class="src-chip" data-file-id="fil_resume"><svg width="12" height="12"><path d="M0 0h1"></path></svg>Resume v6.0</button>
    <img alt="Site photo" src="data:image/png;base64,iVBORw0KGgo=" />
    <h3 id="h3"><span>Inner</span> heading</h3>
    <h3 id="h3t">About <span id="term2" data-tip="A rule of thumb">slop</span></h3>
  </section>
`;

describe('Pick mode picks any content in a report, not only whole blocks', () => {
  const pickIn = (b: ReturnType<typeof startBridge>, selector: string) => {
    b.fromParent({ type: 'pharos:pick-start' });
    const target = b.el(selector);
    b.fire(target, 'pointermove');
    const label = b.w.document.querySelector('[data-pharos-pick-label]')?.textContent ?? '';
    b.fire(target, 'click');
    return { ...b.picked().at(-1)!, label };
  };

  it('a stat picks its number and its label together', () => {
    const b = startBridge(undefined, KINDS);
    expect(pickIn(b, '.kpi .v')).toMatchObject({ kind: 'stat', text: '14 left · Open items', headings: ['Numbers'], section: 'Numbers', anchor: 'numbers' });
    expect(pickIn(b, '.kpi .l')).toMatchObject({ kind: 'stat', text: '14 left · Open items' });
    // A cell of a stat strip without a class of its own: <b>number</b><span>label</span>
    expect(pickIn(b, '.kpis > div:nth-child(2) b')).toMatchObject({ kind: 'stat', text: '0.25 · agreement between designers' });
    // A big number set on its own line above its words
    expect(pickIn(b, '.fact b')).toMatchObject({ kind: 'stat', text: '0 reports use fill-in fields yet' });
    expect(pickIn(b, '.kpi .v').label).toBe('Numbers › stat');
  });

  it('a line of text in a plain box is picked as that line; words inside a sentence pick the sentence', () => {
    const b = startBridge(undefined, KINDS);
    expect(pickIn(b, '.eyebrow')).toMatchObject({ kind: 'text', text: 'Business status · Dec 9' });
    expect(pickIn(b, '.point b')).toMatchObject({ kind: 'text', text: 'Northstar is formed and funded.' });
    expect(pickIn(b, '#inline-link')).toMatchObject({ kind: 'text', text: 'Northstar is formed and funded.' });
    // A dot with no words belongs to the legend line around it
    expect(pickIn(b, '.dot')).toMatchObject({ text: 'Spent so far' });
  });

  it('a table cell copies its row as header: value pairs; a column header copies its column', () => {
    const b = startBridge(undefined, KINDS);
    expect(pickIn(b, 'tbody tr:first-child td:nth-child(2)')).toMatchObject({
      kind: 'table cell',
      text: 'Item: Deposit · Amount: $4,000 · Due: May',
      detail: 'Amount: $4,000',
      headings: ['Data'],
      section: 'Data',
    });
    expect(pickIn(b, 'thead th:nth-child(2)')).toMatchObject({ kind: 'table column', text: 'Amount: $4,000 · $1,200' });
    expect(pickIn(b, 'tbody tr:nth-child(2)')).toMatchObject({ kind: 'table row', text: 'Item: Lease · Amount: $1,200 · Due: June' });
  });

  it('a chart mark picks the whole chart plus the mark’s own words: its text, its title or its data labels', () => {
    const b = startBridge(undefined, KINDS);
    expect(pickIn(b, '#bar')).toMatchObject({ kind: 'chart', text: 'Balance by month', detail: 'month: Oct, value: 12' });
    expect(pickIn(b, '#pt')).toMatchObject({ kind: 'chart', detail: 'Nov: 14' });
    expect(pickIn(b, '#lbl')).toMatchObject({ kind: 'chart', detail: 'Dec' });
    // A point with its label in one group: the label's words and the point's data
    expect(pickIn(b, '#pt2')).toMatchObject({ kind: 'chart', detail: 'Editorial Base Kit · method: kit' });
    expect(pickIn(b, 'figcaption')).toMatchObject({ kind: 'caption', text: 'Balance by month' });
    // The chart itself, not a mark: no detail line
    const whole = pickIn(b, 'svg[aria-label]');
    expect(whole).toMatchObject({ kind: 'chart', text: 'Balance by month' });
    expect('detail' in whole).toBe(false);
  });

  it('a button or tab, code, a quote, a callout, a picture and a heading each pick themselves', () => {
    const b = startBridge(undefined, KINDS);
    expect(pickIn(b, '#tab-chart')).toMatchObject({ kind: 'button', text: 'Chart', section: 'Data' });
    expect(pickIn(b, 'summary')).toMatchObject({ kind: 'button', text: 'More detail' });
    expect(pickIn(b, 'pre code')).toMatchObject({ kind: 'code', text: 'pnpm test' });
    expect(pickIn(b, 'blockquote span')).toMatchObject({ kind: 'quote', text: 'Quoted words.' });
    expect(pickIn(b, 'aside')).toMatchObject({ kind: 'callout', text: 'Watch the deadline.' });
    expect(pickIn(b, 'img')).toMatchObject({ kind: 'picture', text: 'Site photo' });
    expect(pickIn(b, '#h3 span')).toMatchObject({ kind: 'heading', text: 'Inner heading', headings: ['Data', 'Inner heading'], anchor: 'h3' });
  });

  it('a term copies the term and its meaning; a file chip copies the file name and its id', () => {
    const b = startBridge(undefined, KINDS);
    expect(pickIn(b, '#term')).toMatchObject({ kind: 'term', text: 'NAICS', detail: 'North American industry code' });
    // A term inside a heading keeps that heading in the path
    expect(pickIn(b, '#term2')).toMatchObject({ kind: 'term', text: 'slop', detail: 'A rule of thumb', headings: ['Data', 'About slop'] });
    expect(pickIn(b, '[data-file-id] path')).toMatchObject({ kind: 'file', text: 'Resume v6.0', detail: 'fil_resume' });
  });

  it('while picking, the report’s own clicks and hovers never run: no tab switch, term pop-up, file opener or link', () => {
    let tabClicks = 0;
    let hovers = 0;
    let linkDefault = 0;
    const b = startBridge((w) => {
      w.document.getElementById('tab-table')!.addEventListener('click', () => tabClicks++);
      w.document.getElementById('term')!.addEventListener('mouseover', () => hovers++);
      w.document.getElementById('inline-link')!.addEventListener('click', (e) => {
        if (!e.defaultPrevented) linkDefault++;
      });
    }, KINDS);
    for (const selector of ['#tab-table', '#term', '[data-file-id]', '#inline-link', 'summary']) {
      b.fromParent({ type: 'pharos:pick-start' });
      b.fire(b.el(selector), 'mouseover');
      b.fire(b.el(selector), 'click');
    }
    expect(tabClicks).toBe(0);
    expect(hovers).toBe(0);
    expect(linkDefault).toBe(0);
    expect(b.posted.filter((m) => m.type === 'pharos:open-file' || m.type === 'pharos:explain-term')).toEqual([]);
    expect(b.w.document.querySelector('.pharos-term-pop')).toBeNull();
    expect((b.el('details') as unknown as { open: boolean }).open).toBe(false);
    expect(b.picked().map((m) => m.kind)).toEqual(['button', 'term', 'file', 'text', 'button']);
    // Outside pick mode the same clicks reach the report again
    b.fire(b.el('#tab-table'), 'click');
    b.fire(b.el('[data-file-id]'), 'click');
    expect(tabClicks).toBe(1);
    expect(b.posted.filter((m) => m.type === 'pharos:open-file')).toHaveLength(1);
  });
});

/* A fill-in checklist report: stats, a row of file chips, a filter bar of labelled button groups and
 * sections of checkbox rows. Made-up words; the structure copies a real checklist report. */
const SAMPLE_BODY = (() => {
  const style = /<style>([\s\S]*?)<\/style>/.exec(pickChecklistSampleHtml)![1]!;
  const body = /<body>([\s\S]*?)<script>/.exec(pickChecklistSampleHtml)![1]!;
  return `<style>${style}</style>${body}`;
})();

describe('Readable picks in a checklist report, and ↑ / ↓ to widen and narrow', () => {
  const key = (b: ReturnType<typeof startBridge>, k: string) =>
    b.w.dispatchEvent(new b.w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  const label = (b: ReturnType<typeof startBridge>) => b.w.document.querySelector('[data-pharos-pick-label]')?.textContent ?? '';

  const FILTER_LINES = 'View: All · Unchecked · Prepare next · Ask advisor · Hold / skip\nWho: Everyone · Forms · Ana · Ben · Shop';
  const FILE_LINE = 'Files: Old lease · Floor plan · Insurance · Oven permit · Ana ID card · Ben ID card · checklist.md · Q1 sales · Q2 sales · Q3 sales';

  it('the filter bar is a "filter bar": one "Label: a · b" line per group, and the lists it works on', () => {
    const b = startBridge(undefined, SAMPLE_BODY);
    b.fromParent({ type: 'pharos:pick-start' });
    b.fire(b.el('.filters'), 'pointermove');
    expect(label(b)).toBe('filter bar');
    // The keys that widen and narrow are a tooltip on the label, not words on it
    expect(b.el('[data-pharos-pick-label]').getAttribute('title')).toBe('↑ wider · ↓ narrower');
    b.fire(b.el('.filters'), 'click');
    expect(b.picked().at(-1)).toEqual({
      type: 'pharos:picked',
      headings: [],
      kind: 'filter bar',
      text: FILTER_LINES,
      detail: '01 Prepare Next · 02 Ask Advisor',
      anchor: '',
      section: '',
    });
    // A group's label stands for the whole bar; one button stays a button
    b.fromParent({ type: 'pharos:pick-start' });
    b.fire(b.el('.flab'), 'click');
    expect(b.picked().at(-1)).toMatchObject({ kind: 'filter bar', text: FILTER_LINES });
    b.fromParent({ type: 'pharos:pick-start' });
    b.fire(b.el('.pill'), 'click');
    expect(b.picked().at(-1)).toMatchObject({ kind: 'button', text: 'All' });
    // The file chips are a file list
    b.fromParent({ type: 'pharos:pick-start' });
    b.fire(b.el('.src-label'), 'click');
    expect(b.picked().at(-1)).toMatchObject({ kind: 'file list', text: FILE_LINE });
  });

  it('a filter bar names the list it controls through aria-controls', () => {
    const body = `<div role="group" aria-label="Filter"><span>Show</span><button aria-controls="todo">Open</button><button aria-controls="todo">Done</button></div>
      <p>Between</p><ul id="todo" aria-label="Open items"><li>One</li></ul>`;
    const b = startBridge(undefined, body);
    b.fromParent({ type: 'pharos:pick-start' });
    b.el('[role=group]').setAttribute('aria-controls', 'todo');
    b.fire(b.el('[role=group]'), 'click');
    expect(b.picked().at(-1)).toMatchObject({ kind: 'filter bar', text: 'Show: Open · Done', detail: 'Open items' });
  });

  it('↑ widens from the filter bar to the whole checklist, file list included; ↓ narrows back', () => {
    const b = startBridge(undefined, SAMPLE_BODY);
    b.fromParent({ type: 'pharos:pick-start' });
    const bar = b.el('.filters');
    b.fire(bar, 'pointermove');
    key(b, 'ArrowUp');
    expect(label(b)).toBe('checklist');
    // Moving inside the widened block keeps it widened
    b.fire(b.el('.pill'), 'pointermove');
    expect(label(b)).toBe('checklist');
    key(b, 'ArrowDown');
    expect(label(b)).toBe('filter bar');
    key(b, 'ArrowUp');
    // The click picks what is outlined, not the button under the pointer
    b.fire(b.el('.pill'), 'click');
    const wide = b.picked().at(-1)!;
    expect(wide['kind']).toBe('checklist');
    const lines = String(wide['text']).split('\n');
    expect(lines.slice(0, 9)).toEqual([
      'Bakery Lease Renewal Checklist',
      'Every paper the landlord asks for before the renewal meeting. Tick each one as it lands in the binder; the counts above the list update as you go.',
      '9 left · Prepare next',
      '3 left · Ask advisor',
      '2 left · Hold or skip for now',
      '6 / 20 · 30% done',
      FILE_LINE,
      ...FILTER_LINES.split('\n'),
    ]);
    // About 600 characters, cut where a line ends
    expect(String(wide['text']).length).toBeLessThanOrEqual(601);
    expect(lines.at(-1)).toBe('…');
  });

  it('the page can widen and narrow too (its arrow keys, sent as messages), and Alt + wheel does the same', () => {
    const b = startBridge(undefined, SAMPLE_BODY);
    b.fromParent({ type: 'pharos:pick-start' });
    b.fire(b.el('.sec-note'), 'pointermove');
    expect(label(b)).toBe('01 Prepare next for the meeting › paragraph');
    b.fromParent({ type: 'pharos:pick-wider' });
    expect(label(b)).toBe('01 Prepare next for the meeting › section');
    b.fromParent({ type: 'pharos:pick-narrower' });
    expect(label(b)).toBe('01 Prepare next for the meeting › paragraph');
    // A message from anywhere but the page is ignored
    b.fromParent({ type: 'pharos:pick-wider' }, {});
    expect(label(b)).toBe('01 Prepare next for the meeting › paragraph');
    const wheel = (deltaY: number, altKey: boolean) => {
      const ev = new b.w.WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
      // happy-dom's WheelEvent leaves out the modifier keys; a browser sets them
      Object.defineProperty(ev, 'altKey', { value: altKey });
      return b.el('.sec-note').dispatchEvent(ev as unknown as Event);
    };
    wheel(-100, false);
    expect(label(b)).toBe('01 Prepare next for the meeting › paragraph');
    expect(wheel(-100, true)).toBe(false);
    expect(label(b)).toBe('01 Prepare next for the meeting › section');
    vi.advanceTimersByTime(200);
    wheel(100, true);
    expect(label(b)).toBe('01 Prepare next for the meeting › paragraph');
    // Outside pick mode the arrow keys and the wheel are the report's own
    b.fire(b.el('.sec-note'), 'click');
    const ev = new b.w.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
    b.w.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(b.w.document.querySelector('[data-pharos-pick-outline]')).toBeNull();
  });

  it('checklist rows carry [x] / [ ] and their words; a section reads one line per block, hidden words left out', () => {
    const b = startBridge(undefined, SAMPLE_BODY);
    const pick = (selector: string) => {
      b.fromParent({ type: 'pharos:pick-start' });
      b.fire(b.el(selector), 'click');
      return b.picked().at(-1)!;
    };
    expect(pick('label[for=chk_a_insurance] .ct')).toMatchObject({
      kind: 'checklist item',
      text: '[x] Insurance certificate, this year — Saved as insurance-2026.pdf in the binder.',
      headings: ['01 Prepare next for the meeting'],
      section: '01 Prepare Next',
    });
    expect(pick('label[for=chk_a_bank] .csub')).toMatchObject({
      kind: 'checklist item',
      text: '[ ] Bank letter for the deposit — Ask the branch for a dated letter that names the shop account.',
    });
    // A box ticked on the page counts, not the attribute it was written with
    (b.el('#chk_a_bank') as unknown as HTMLInputElement).checked = true;
    expect(pick('label[for=chk_a_bank] .ct')['text']).toMatch(/^\[x\] Bank letter/);
    expect(pick('.clist')).toMatchObject({ kind: 'checklist' });
    // The section: its heading, its note, each sub-heading and row on a line; the hidden "nothing matches" line is not there
    b.fromParent({ type: 'pharos:pick-start' });
    b.fire(b.el('.sec-note'), 'pointermove');
    key(b, 'ArrowUp');
    b.fire(b.el('.sec-note'), 'click');
    expect(b.picked().at(-1)).toMatchObject({
      kind: 'section',
      text: [
        '01 Prepare next for the meeting',
        'Papers we can gather ourselves this week, before anything goes to the advisor.',
        'Forms the landlord sends',
        '[ ] Renewal form, pages one to three — Signed by both owners; the landlord keeps the original copy.',
        '[ ] Tenant details sheet with phone numbers — Two contacts for after-hours alarms and deliveries at the back door.',
        'Ana gathers',
        '[x] Bank letter for the deposit — Ask the branch for a dated letter that names the shop account.',
        '[x] Insurance certificate, this year — Saved as insurance-2026.pdf in the binder.',
      ].join('\n'),
    });
    expect(pickChecklistSampleHtml).toContain('Nothing matches these filters yet.');
  });

  it('hidden words (hidden, aria-hidden, display:none) and icon glyphs are left out; lists read as "- item" lines', () => {
    const body = `<div class="box" style="border:1px solid #000">
      <h3>Plan</h3>
      <p>Seen <span style="display:none">unseen</span>words.</p>
      <p aria-hidden="true">Screen reader only no</p>
      <p hidden>Hidden</p>
      <ul><li>First <span aria-hidden="true">✓</span></li><li>Second<ul><li>Inner</li></ul></li></ul>
      <p> ★ Starred</p>
    </div>`;
    const b = startBridge(undefined, body);
    b.fromParent({ type: 'pharos:pick-start' });
    b.fire(b.el('.box h3'), 'pointermove');
    key(b, 'ArrowUp');
    b.fire(b.el('.box h3'), 'click');
    expect(b.picked().at(-1)!['text']).toBe(['Plan', 'Seen words.', '- First', '- Second', '  - Inner', 'Starred'].join('\n'));
  });
});
