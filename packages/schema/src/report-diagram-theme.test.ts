import { describe, expect, it } from 'vitest';
import {
  PHAROS_FRAME_STYLE,
  PHAROS_FRAME_STYLE_LIGHT_ONLY,
  lintVisualReportHtml,
  normalizeVisualReportHtml,
  reportStylesDarkMode,
  withPharosFrameStyle,
} from './html-safety.js';

const DIAGRAM_NOTE = 'A diagram has a fixed white background';
const bridgeTags = (doc: string) => doc.match(/<script data-pharos-bridge="1">/g)?.length ?? 0;
const hasDiagramNote = (html: string) =>
  lintVisualReportHtml(html).warnings.some((w) => w.startsWith(DIAGRAM_NOTE));

/**
 * The structure of the Diagram Kit merge review: the kit's diagram style, a Swiss kit page with
 * drawn diagrams, and its own focus script that looks for the bridge with a selector naming the
 * bridge mark. It carries no bridge of its own.
 */
const KIT_REPORT = `<!doctype html>
<html lang="en">
<head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:;" />
<style data-pharos-diagram-style="1">
:where(.pharos-dg){--dg-bg:#ffffff;--dg-surface:#ffffff;--dg-ink:var(--ink,#111111)}
:where(html.dark .pharos-dg){--dg-bg:#0a0a0a;--dg-surface:#141414;--dg-ink:var(--ink,#ededed)}
:where(.pharos-dg .pharos-dg-shape){fill:var(--dg-surface);stroke:var(--dg-border)}
</style>
<title>Merge Review: Report Diagram Kit</title>
</head>
<body>
<main class="page pharos-editorial">
  <h1>Declarative diagrams are ready to merge</h1>
  <figure class="pharos-dg"><svg data-pharos-dg viewBox="0 0 200 80"><rect class="pharos-dg-shape" width="120" height="40"/><text class="pharos-dg-title" x="8" y="24">Agent writes figure</text></svg></figure>
</main>
<script>
(function(){
  function wireFallbackFocus(){
    var bridge = document.querySelector('script[data-pharos-bridge="1"]');
    if (bridge && bridge.textContent && bridge.textContent.indexOf('toggleDiagramFocus') !== -1) return;
    if (window.__pharosPremergeFocusReady) return;
    window.__pharosPremergeFocusReady = true;
  }
  wireFallbackFocus();
})();
</script>
</body>
</html>`;

describe('Every report gets the Pharos bridge (height and light/dark mode)', () => {
  it('adds the bridge to a report whose own script names the bridge mark in a selector', () => {
    const doc = normalizeVisualReportHtml(KIT_REPORT, 'Merge Review: Report Diagram Kit');
    expect(bridgeTags(doc)).toBe(1);
    const bridge = /<script data-pharos-bridge="1">([\s\S]*?)<\/script>/.exec(doc)![1]!;
    expect(bridge).toContain("type: 'pharos:height'");
    expect(bridge).toContain("ev.data.type === 'pharos:theme'");
    // The report's own script is kept, and the bridge comes after it
    expect(doc).toContain('__pharosPremergeFocusReady');
    expect(doc.indexOf('__pharosPremergeFocusReady')).toBeLessThan(doc.indexOf('<script data-pharos-bridge="1">'));
    // Shown again, it still has one bridge
    expect(bridgeTags(normalizeVisualReportHtml(doc, 'x'))).toBe(1);
  });

  it('adds the bridge when the bridge message names only appear in the report text', () => {
    const doc = normalizeVisualReportHtml(
      '<main><p>The frame listens for <code>pharos:open-file</code> and <code>pharos:height</code>.</p></main>',
      'Notes',
    );
    expect(bridgeTags(doc)).toBe(1);
  });

  it('leaves a report that carries its own working bridge script as it is', () => {
    const own =
      "<html><head></head><body><p>x</p><script>parent.postMessage({type:'pharos:height',height:1},'*');function o(id){parent.postMessage({type:'pharos:open-file',fileId:id},'*')}</script></body></html>";
    expect(bridgeTags(normalizeVisualReportHtml(own, 'Own'))).toBe(0);
  });

  it('replaces an older copy of the bridge that was saved with the report', () => {
    const saved = '<html><head></head><body><p>x</p><script data-pharos-bridge="1">/* old */</script></body></html>';
    const doc = normalizeVisualReportHtml(saved, 'Old');
    expect(bridgeTags(doc)).toBe(1);
    expect(doc).not.toContain('/* old */');
    expect(doc).toContain('pharos:height');
  });
});

describe('Light and dark mode around diagrams', () => {
  it('counts the kit report as following dark mode, so its page lets the Pharos page show', () => {
    expect(reportStylesDarkMode(KIT_REPORT)).toBe(true);
    const framed = withPharosFrameStyle(normalizeVisualReportHtml(KIT_REPORT, 'Kit'));
    expect(framed).toContain(PHAROS_FRAME_STYLE);
    expect(framed).not.toContain('<style data-pharos-frame="1" data-pharos-light-only="1">');
  });

  it('keeps a light-only report fully light in dark mode: white page, light colour scheme, no dark switch', () => {
    const lightOnly =
      '<html><head><style>body{color:#111;background:#fff}.box{background:#f5f5f5}</style></head><body><svg viewBox="0 0 10 10"><rect width="10" height="10" fill="#ffffff"/></svg></body></html>';
    expect(reportStylesDarkMode(lightOnly)).toBe(false);
    const framed = withPharosFrameStyle(normalizeVisualReportHtml(lightOnly, 'Light'));
    expect(framed).toContain(PHAROS_FRAME_STYLE_LIGHT_ONLY);
    expect(PHAROS_FRAME_STYLE_LIGHT_ONLY).toContain('data-pharos-light-only="1"');
    expect(PHAROS_FRAME_STYLE_LIGHT_ONLY).toContain('html{color-scheme:light}');
    expect(PHAROS_FRAME_STYLE_LIGHT_ONLY).toContain('html.dark,html.dark body{background-color:#ffffff}');
    expect(PHAROS_FRAME_STYLE_LIGHT_ONLY).not.toContain('transparent');
    // The bridge reads the mark and never switches such a page to dark
    const bridge = /<script data-pharos-bridge="1">([\s\S]*?)<\/script>/.exec(framed)![1]!;
    expect(bridge).toContain("document.querySelector('style[data-pharos-light-only]')");
    expect(bridge).toContain("ev.data.theme === 'dark' && !lightOnly");
    // Pharos's own styles never make a light-only report look dark-aware
    expect(reportStylesDarkMode(framed)).toBe(false);
  });
});

describe('Report check: a diagram with a fixed white background in a report that follows dark mode', () => {
  const darkAware = (head: string, body: string) =>
    `<html><head><style>html.dark body{color:#eee}${head}</style></head><body><h1>Flow</h1>${body}</body></html>`;

  it('tells the agent when a drawn box is filled white', () => {
    expect(hasDiagramNote(darkAware('', '<svg viewBox="0 0 10 10"><rect width="10" height="10" fill="#ffffff"/></svg>'))).toBe(true);
    expect(hasDiagramNote(darkAware('', '<svg viewBox="0 0 10 10"><rect width="10" height="10" fill="white"/></svg>'))).toBe(true);
    expect(hasDiagramNote(darkAware('', '<svg viewBox="0 0 10 10"><rect width="10" height="10" fill="#f5f5f5"/></svg>'))).toBe(true);
  });

  it('tells the agent when a drawing has a white background written on it', () => {
    expect(hasDiagramNote(darkAware('', '<svg style="background:#fff" viewBox="0 0 10 10"><path d="M0 0L5 5" stroke="currentColor"/></svg>'))).toBe(true);
  });

  it('tells the agent when a diagram style rule paints white with no dark rule for it', () => {
    expect(hasDiagramNote(darkAware('.diagram{background:#ffffff;border:1px solid #ddd}', '<figure class="diagram"><svg viewBox="0 0 10 10"></svg></figure>'))).toBe(true);
  });

  it('stays quiet when the diagram uses the kit colours or the text colour', () => {
    expect(hasDiagramNote(darkAware('', '<svg viewBox="0 0 10 10"><rect width="10" height="10" fill="var(--tint)" stroke="currentColor"/></svg>'))).toBe(false);
    expect(hasDiagramNote(KIT_REPORT)).toBe(false);
  });

  it('stays quiet when a dark rule repaints the drawing', () => {
    expect(
      hasDiagramNote(
        darkAware('html.dark svg rect{fill:#141414}', '<svg viewBox="0 0 10 10"><rect width="10" height="10" fill="#ffffff"/></svg>'),
      ),
    ).toBe(false);
    expect(
      hasDiagramNote(darkAware('.diagram{background:#fff}html.dark .diagram{background:#111}', '<figure class="diagram"><svg viewBox="0 0 10 10"></svg></figure>')),
    ).toBe(false);
  });

  it('stays quiet for a see-through white wash and for a light mat behind a screenshot', () => {
    expect(hasDiagramNote(darkAware('', '<svg viewBox="0 0 10 10"><rect width="10" height="10" fill="rgba(255,255,255,0.08)"/></svg>'))).toBe(false);
    expect(hasDiagramNote(darkAware('figure img{background:#fff}', '<figure><img src="data:image/png;base64,AA" alt="x"></figure>'))).toBe(false);
  });

  it('stays quiet for a light-only report (it is shown light in both modes)', () => {
    expect(
      hasDiagramNote('<html><body><h1>Flow</h1><svg viewBox="0 0 10 10"><rect width="10" height="10" fill="#ffffff"/></svg></body></html>'),
    ).toBe(false);
  });

  it('ignores the colours inside the Pharos bridge saved with a report', () => {
    const saved = normalizeVisualReportHtml(darkAware('', '<svg viewBox="0 0 10 10"><rect width="10" height="10" fill="var(--tint)"/></svg>'), 'Saved');
    expect(hasDiagramNote(saved)).toBe(false);
  });
});
