import { describe, expect, it } from 'vitest';
import { PHAROS_DIAGRAM_STYLE, compileReportDiagrams } from '@pharos/schema';
import { reportPictureDoc } from './components/DecisionPicture';
import { reportFirstImageSrc } from './lib/decisionDetails';

const FLOW = JSON.stringify({
  title: 'Request review flow',
  nodes: [
    { key: 'ask', label: 'Agent submits', kind: 'terminal' },
    { key: 'rule', label: 'Rule covers it?', kind: 'decision' },
    { key: 'desk', label: 'Owner review' },
  ],
  edges: [
    { from: 'ask', to: 'rule' },
    { from: 'rule', to: 'desk', label: 'No' },
  ],
  direction: 'right',
});

const SYSTEMS = JSON.stringify({
  title: 'Local architecture',
  systems: [
    { key: 'b', label: 'Browser', kind: 'browser' },
    { key: 's', label: 'Server', kind: 'server' },
    { key: 'd', label: 'Database', kind: 'database' },
  ],
  connections: [
    { from: 'b', to: 's', label: 'HTTP' },
    { from: 's', to: 'd', label: 'SQL' },
  ],
});

const declarative = (type: string, spec: string) =>
  `<!doctype html><html><head><title>R</title></head><body><main><h1>Plan</h1><p>Intro.</p><figure data-pharos-diagram="${type}"><figcaption>Cap</figcaption><script type="application/json">${spec}</script></figure></main></body></html>`;

function parse(doc: string): Document {
  return new DOMParser().parseFromString(doc, 'text/html');
}

const DIAGRAM_MARK = 'data-pharos-diagram-style="1"';
const EDITORIAL_MARK = 'data-pharos-editorial="1"';
const count = (s: string, part: string) => s.split(part).length - 1;

describe('reportPictureDoc: compiled .pharos-dg diagrams', () => {
  const compiledWithStyle = compileReportDiagrams(declarative('flow', FLOW));

  it.each(['light', 'dark'] as const)(
    'keeps the .pharos-dg wrapper, the diagram style and fits the svg (%s)',
    (theme) => {
      const out = reportPictureDoc(compiledWithStyle, theme)!;
      expect(out).not.toBeNull();
      const d = parse(out);
      expect(d.documentElement.classList.contains('dark')).toBe(theme === 'dark');
      const svg = d.querySelector('svg[data-pharos-pic]')!;
      expect(svg).toBeTruthy();
      expect(svg.getAttribute('data-pharos-dg')).toBe('1');
      expect(svg.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet');
      expect(svg.getAttribute('style') ?? '').not.toMatch(/min-width|max-width/);
      expect(svg.closest('figure.pharos-dg[data-pharos-pic-wrap]')).toBeTruthy();
      expect(svg.closest('.pharos-dg-scroll[data-pharos-pic-wrap]')).toBeTruthy();
      expect(count(out, DIAGRAM_MARK)).toBe(1);
      expect(out).toContain(EDITORIAL_MARK);
      // Preview fit rules come last in the head
      const last = [...d.head.querySelectorAll('style')].at(-1)!;
      expect(last.getAttribute('data-pharos-picture-preview')).toBe('1');
    },
  );

  it.each(['light', 'dark'] as const)(
    'adds the diagram style when a drawn diagram arrives without it (%s)',
    (theme) => {
      const stripped = compiledWithStyle.replace(PHAROS_DIAGRAM_STYLE, '');
      expect(stripped).not.toContain(DIAGRAM_MARK);
      const out = reportPictureDoc(stripped, theme)!;
      expect(count(out, DIAGRAM_MARK)).toBe(1);
      // After the editorial base, before the preview rules
      expect(out.indexOf(EDITORIAL_MARK)).toBeLessThan(out.indexOf(DIAGRAM_MARK));
      expect(out.indexOf(DIAGRAM_MARK)).toBeLessThan(out.indexOf('data-pharos-picture-preview'));
      expect(parse(out).querySelector('.pharos-dg svg[data-pharos-pic]')).toBeTruthy();
    },
  );
});

describe('reportPictureDoc: declarative diagrams written as data', () => {
  it.each([
    ['flow', 'light', FLOW],
    ['flow', 'dark', FLOW],
    ['systems', 'light', SYSTEMS],
    ['systems', 'dark', SYSTEMS],
  ] as const)('draws a %s diagram into a previewable svg (%s)', (type, theme, spec) => {
    const out = reportPictureDoc(declarative(type, spec), theme);
    expect(out).not.toBeNull();
    const d = parse(out!);
    const svg = d.querySelector('svg[data-pharos-pic]')!;
    expect(svg.getAttribute('data-dg-type')).toBe(type);
    expect(svg.closest('figure.pharos-dg')).toBeTruthy();
    expect(out).toContain(DIAGRAM_MARK);
    expect(out).toContain(EDITORIAL_MARK);
    expect(d.querySelector('script')).toBeNull();
    expect(d.documentElement.classList.contains('dark')).toBe(theme === 'dark');
  });
});

describe('reportPictureDoc: bespoke editorial reports', () => {
  const fragment = `<style>.arch-wrap .box{fill:var(--tint);stroke:var(--rule-strong)}</style>
<div class="shell" style="--wrap-gap:4px;padding:40px;width:300px">
<main class="page pharos-editorial"><section class="sec" data-section="Shape"><div class="arch-wrap" id="arch">
<svg viewBox="0 0 400 200"><rect class="box" x="0" y="0" width="100" height="50"/><text x="5" y="20">A</text></svg>
</div></section></main></div>`;

  it('keeps body styles, the editorial base and every wrapper up to the body', () => {
    const out = reportPictureDoc(
      `<body class="report-body" data-x="1" style="--k:2;margin:30px">${fragment}</body>`,
      'light',
    )!;
    const d = parse(out);
    expect(out).toContain('.arch-wrap .box{fill:var(--tint)');
    expect(out).toContain(EDITORIAL_MARK);
    const svg = d.querySelector('svg[data-pharos-pic]')!;
    const wrap = svg.closest('#arch.arch-wrap')!;
    expect(wrap.getAttribute('data-pharos-pic-wrap')).toBe('1');
    expect(svg.closest('section.sec[data-section="Shape"]')).toBeTruthy();
    expect(svg.closest('main.page.pharos-editorial')).toBeTruthy();
    const shell = svg.closest('.shell')!;
    expect(shell.getAttribute('style')).toBe('--wrap-gap:4px');
    expect(d.body.className).toBe('report-body');
    expect(d.body.getAttribute('data-x')).toBe('1');
    expect(d.body.getAttribute('style')).toBe('--k:2');
    // A dark-aware report: transparent page in dark mode
    expect(out).toContain('background:transparent!important');
    expect(out).not.toContain('data-pharos-light-only');
  });

  it('keeps a style tag from a fragment with no head', () => {
    const out = reportPictureDoc(fragment, 'dark')!;
    expect(out).toContain('.arch-wrap .box{fill:var(--tint)');
    expect(parse(out).documentElement.className).toBe('dark');
  });
});

describe('reportPictureDoc: light-only vs dark-aware in dark mode', () => {
  const chart = '<svg viewBox="0 0 400 200"><rect width="100" height="50"/></svg>';

  it('a light-only report keeps its light-only page style', () => {
    const out = reportPictureDoc(
      `<html><head><style>.x{color:#123}</style></head><body>${chart}</body></html>`,
      'dark',
    )!;
    expect(out).toContain('data-pharos-light-only="1"');
    expect(parse(out).documentElement.classList.contains('dark')).toBe(true);
    // The preview leaves the background un-forced so the white light-only page wins
    expect(out).toContain('background:transparent}');
  });

  it('a report with its own dark rules sits on a transparent page', () => {
    const out = reportPictureDoc(
      `<html class="dark theme-x"><head><style>html.dark .x{color:white}</style></head><body>${chart}</body></html>`,
      'light',
    )!;
    expect(out).not.toContain('data-pharos-light-only');
    const root = parse(out).documentElement;
    // The theme comes only from the setting, other classes stay
    expect(root.classList.contains('dark')).toBe(false);
    expect(root.classList.contains('theme-x')).toBe(true);
  });

  it('a report with its own dark rules turns dark in dark mode, on a transparent page', () => {
    const out = reportPictureDoc(
      `<html class="theme-x"><head><style>html.dark .x{color:white}</style></head><body>${chart}</body></html>`,
      'dark',
    )!;
    expect(out).not.toContain('data-pharos-light-only');
    expect(out).toContain('background:transparent!important');
    const root = parse(out).documentElement;
    expect(root.classList.contains('dark')).toBe(true);
    expect(root.classList.contains('theme-x')).toBe(true);
  });
});

describe('reportPictureDoc: scripts and handlers', () => {
  it('drops scripts and on* handlers and keeps the strict content policy', () => {
    const out = reportPictureDoc(
      `<html><head><script>alert(1)</script></head><body><div class="w" onclick="x()" onmouseover="y()"><svg viewBox="0 0 400 200" onload="z()"><rect width="10" height="10" onclick="q()"/><script>alert(2)</script></svg></div><script>alert(3)</script></body></html>`,
      'light',
    )!;
    expect(out).not.toMatch(/<script/i);
    expect(out).not.toMatch(/\son[a-z]+=/i);
    expect(out).toContain(
      `content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;"`,
    );
    expect(
      parse(out).querySelector('div.w[data-pharos-pic-wrap] > svg[data-pharos-pic]'),
    ).toBeTruthy();
  });
});

describe('reportPictureDoc: edge cases', () => {
  it('opens a closed details wrapper and drops hidden and layout styles', () => {
    const out = reportPictureDoc(
      `<body><details class="more"><summary>More</summary><div hidden style="--c:red;display:none;width:20px" class="inner"><svg viewBox="0 0 400 200"><ellipse cx="5" cy="5" rx="3" ry="2"/></svg></div></details></body>`,
      'light',
    )!;
    const d = parse(out);
    const details = d.querySelector('details.more')!;
    expect(details.hasAttribute('open')).toBe(true);
    const inner = d.querySelector('.inner')!;
    expect(inner.hasAttribute('hidden')).toBe(false);
    expect(inner.getAttribute('style')).toBe('--c:red');
    // Only the chain to the picture, not the summary
    expect(d.querySelector('summary')).toBeNull();
  });

  it('skips a nested svg and an icon, and picks the outer chart', () => {
    const out = reportPictureDoc(
      `<body><svg class="ic" viewBox="0 0 400 200"><path d="M0 0"/></svg><svg viewBox="0 0 500 300" id="outer"><svg viewBox="0 0 300 100" id="inner"><rect width="1" height="1"/></svg></svg></body>`,
      'light',
    )!;
    expect(parse(out).querySelector('svg[data-pharos-pic]')!.id).toBe('outer');
  });

  it('derives a viewBox from width and height', () => {
    const out = reportPictureDoc(
      '<body><svg width="900" height="120" style="min-width:451px;max-width:820px;opacity:.9"><rect width="30" height="100"/></svg></body>',
      'light',
    )!;
    const svg = parse(out).querySelector('svg[data-pharos-pic]')!;
    expect(svg.getAttribute('viewBox')).toBe('0 0 900 120');
    expect(svg.getAttribute('style')).toBe('opacity:.9');
  });

  it('returns null when there is no picture', () => {
    expect(reportPictureDoc('<body><p>Words only</p></body>', 'light')).toBeNull();
  });

  it('shows an embedded image when the report has no chart', () => {
    const out = reportPictureDoc(
      '<body><figure class="shot"><img src="data:image/png;base64,AAAA" alt="A" onerror="x()"></figure></body>',
      'dark',
    )!;
    const img = parse(out).querySelector('img[data-pharos-pic]')!;
    expect(img.getAttribute('onerror')).toBeNull();
    expect(img.closest('figure.shot[data-pharos-pic-wrap]')).toBeTruthy();
  });
});

describe('reportFirstImageSrc', () => {
  const img = '<img src="data:image/png;base64,AAAA" alt="Shot">';

  it('gives no image when a diagram written as data comes first', () => {
    expect(
      reportFirstImageSrc(`<body><figure data-pharos-diagram="flow">${FLOW}</figure>${img}</body>`),
    ).toBeNull();
  });

  it('gives the image when it comes before the diagram', () => {
    expect(
      reportFirstImageSrc(`<body>${img}<figure data-pharos-diagram="flow">${FLOW}</figure></body>`),
    ).toEqual({ src: 'data:image/png;base64,AAAA', alt: 'Shot' });
  });
});
