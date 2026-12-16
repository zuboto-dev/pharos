import { describe, expect, it } from 'vitest';
import {
  PHAROS_FRAME_STYLE,
  PHAROS_FRAME_STYLE_LIGHT_ONLY,
  REPORT_CSP_HEADER,
  REPORT_CSP_META,
  buildReportCspHeader,
  normalizeVisualReportHtml,
  prepareReportForDisplay,
  prepareStoredReportHtml,
  stripPharosInjectedRuntime,
  validateAndLintReport,
  validateVisualReportHtml,
  withPharosFrameStyle,
} from './html-safety.js';

describe('Report abbreviation and explained-term underline rules', () => {
  it('resets default dotted underlines on plain abbr[title] in both dark-aware and light-only frame styles', () => {
    for (const style of [PHAROS_FRAME_STYLE, PHAROS_FRAME_STYLE_LIGHT_ONLY]) {
      expect(style).toContain(':where(abbr[title]){text-decoration:none}');
    }

    const darkReport = withPharosFrameStyle(
      normalizeVisualReportHtml(
        '<main class="page pharos-editorial"><h1>Status</h1><p><abbr title="Service Level Agreement">SLA</abbr> holds.</p></main>',
        'Dark Report',
      ),
    );
    expect(darkReport).toContain(':where(abbr[title]){text-decoration:none}');

    const lightReport = withPharosFrameStyle(
      normalizeVisualReportHtml(
        '<html><head><style>body{color:#111}</style></head><body><h1>Status</h1><p><abbr title="Service Level Agreement">SLA</abbr></p></body></html>',
        'Light Report',
      ),
    );
    expect(lightReport).toContain(':where(abbr[title]){text-decoration:none}');
  });

  it('clears text-decoration (preserving del/s/ins/u) and uses a soft dotted border on [data-tip]/[data-explain] terms', () => {
    const normalized = normalizeVisualReportHtml(
      '<main class="page pharos-editorial"><p><abbr title="Service Level Agreement" data-tip="Target uptime commitment" data-explain="SLA">SLA</abbr></p></main>',
      'Explained Term',
    );
    expect(normalized).toContain(
      ':where([data-tip],[data-explain]):not(button):not(a):not(label):not(input):not(select):not(textarea):not(summary){border-bottom:1px dotted var(--faint,currentColor);cursor:help}',
    );
    expect(normalized).toContain(
      ':where([data-tip],[data-explain]):not(button):not(a):not(label):not(input):not(select):not(textarea):not(summary):not(del):not(s):not(ins):not(u){text-decoration:none}',
    );
  });
});

describe('Report CSP sandbox header (H4) and unbypassable offline CSP meta (M2)', () => {
  it('emits sandbox allow-scripts and form-action none in REPORT_CSP_HEADER and buildReportCspHeader', () => {
    expect(REPORT_CSP_HEADER).toContain("sandbox allow-scripts; form-action 'none';");
    expect(buildReportCspHeader(['https://pharos.example.com'])).toContain(
      "sandbox allow-scripts; form-action 'none';",
    );
  });

  it('strips author-supplied CSP meta tags and always injects Pharos CSP at the top of <head>', () => {
    const hostileFullDoc = `<!doctype html>
<html>
<!-- <head> http-equiv="Content-Security-Policy" -->
<head>
  <meta http-equiv="Content-Security-Policy" content="default-src * 'unsafe-eval'" />
  <meta content="default-src *" http-equiv='content-security-policy-report-only'>
  <meta http-equiv="&#x43;ontent-Security-Policy" content="script-src *">
  <title>Hostile</title>
</head>
<body><main><h1>Test</h1></main></body>
</html>`;

    const normalized = normalizeVisualReportHtml(hostileFullDoc, 'Hostile');
    const trustedTag = `<meta http-equiv="Content-Security-Policy" content="${REPORT_CSP_META}" />`;
    expect(normalized).toContain(trustedTag);
    expect(normalized).not.toContain('unsafe-eval');
    expect(normalized).not.toContain('content-security-policy-report-only');
    expect(normalized).not.toContain('&#x43;ontent-Security-Policy');
    // Must appear right at the top of the real <head> (skipping commented <!-- <head> -->), before <title>
    const commentEnd = normalized.indexOf('-->');
    const headIdx = normalized.indexOf('<head>', commentEnd);
    const cspIdx = normalized.indexOf(trustedTag);
    const titleIdx = normalized.indexOf('<title>');
    expect(headIdx).toBeGreaterThan(commentEnd);
    expect(cspIdx).toBeGreaterThan(headIdx);
    expect(cspIdx).toBeLessThan(titleIdx);

    // Comment-only decoy without any meta tag must NOT suppress injection
    const commentBypass =
      '<!doctype html><html><head><!-- http-equiv="Content-Security-Policy" --><title>Decoy</title></head><body><main><h1>Decoy</h1></main></body></html>';
    const normalizedDecoy = normalizeVisualReportHtml(commentBypass, 'Decoy');
    expect(normalizedDecoy).toContain(trustedTag);

    // Strictly idempotent on repeated normalization
    const twice = normalizeVisualReportHtml(normalized, 'Hostile');
    expect(twice).toBe(normalized);
    expect(twice.match(/<meta\s+http-equiv="Content-Security-Policy"/gi)?.length).toBe(1);
  });

  it('ignores decoy <head> and <html> tags inside <title>, <script>, and quoted attributes across both normalization and withPharosFrameStyle (M2 HTML-aware scan)', () => {
    const trustedTag = `<meta http-equiv="Content-Security-Policy" content="${REPORT_CSP_META}" />`;

    // Decoy <head> inside quoted <html> attribute and inside <title> before a real <head>
    const titleDecoy =
      '<!doctype html><html data-note="<head>"><title><head></title><head><meta name="x" content=">" http-equiv="Content-Security-Policy" /></head><body><main><h1>OK</h1></main></body></html>';
    const out1 = normalizeVisualReportHtml(titleDecoy, 'Title Decoy');
    expect(out1).toContain(trustedTag);
    expect(out1).not.toContain('content=">"');
    // Leading <head> with CSP is injected right after <html data-note="<head>">, BEFORE <title>
    const htmlEnd = out1.indexOf('<html data-note="<head>">') + '<html data-note="<head>">'.length;
    const titleStart = out1.indexOf('<title>');
    expect(out1.indexOf(trustedTag)).toBeGreaterThan(htmlEnd);
    expect(out1.indexOf(trustedTag)).toBeLessThan(titleStart);
    // Strict idempotency on repeated normalization
    expect(normalizeVisualReportHtml(out1, 'Title Decoy')).toBe(out1);

    // Offline frame styling must NOT splice <style> into data-note="<head>" or push CSP into <body>
    const styled1 = withPharosFrameStyle(out1);
    expect(styled1).toContain('<html data-note="<head>">');
    const firstHeadOpen = styled1.indexOf('<head>', htmlEnd);
    const firstHeadClose = styled1.indexOf('</head>', firstHeadOpen);
    const cspIdx = styled1.indexOf(trustedTag);
    expect(firstHeadOpen).toBeGreaterThanOrEqual(htmlEnd);
    expect(cspIdx).toBeGreaterThan(firstHeadOpen);
    expect(cspIdx).toBeLessThan(firstHeadClose);
    expect(styled1.indexOf('data-pharos-editorial="1"')).toBeGreaterThan(cspIdx);
    expect(styled1.indexOf('data-pharos-editorial="1"')).toBeLessThan(firstHeadClose);
    expect(styled1.indexOf('data-pharos-frame="1"')).toBeGreaterThan(cspIdx);
    expect(styled1.indexOf('data-pharos-frame="1"')).toBeLessThan(firstHeadClose);

    // Hostile doc with <script> or <p> before <head> must still get CSP first inside a leading <head>
    const scriptBeforeHead =
      '<!doctype html><html><script>console.log(1)</script><head></head><body><main><h1>Hi</h1></main></body></html>';
    const styledScript = withPharosFrameStyle(normalizeVisualReportHtml(scriptBeforeHead, 'Script First'));
    expect(styledScript.indexOf(trustedTag)).toBeLessThan(styledScript.indexOf('<script>console.log(1)</script>'));

    const bodyBeforeHead =
      '<!doctype html><html><p>early body</p><head><title>Late</title></head></html>';
    const styledBody = withPharosFrameStyle(normalizeVisualReportHtml(bodyBeforeHead, 'Body First'));
    expect(styledBody.indexOf(trustedTag)).toBeLessThan(styledBody.indexOf('<p>early body</p>'));

    // Fragment whose only <html>/<head> appears inside <title> must still be wrapped with a real <head> + CSP
    const fragmentDecoy = '<title><html><head></title><main><h1>Fragment</h1></main>';
    const out2 = normalizeVisualReportHtml(fragmentDecoy, 'Fragment Decoy');
    expect(out2).toMatch(/^<!doctype html>\n<html lang="en">\n<head>\n<meta http-equiv="Content-Security-Policy"/);
    const styled2 = withPharosFrameStyle(out2);
    expect(styled2.indexOf(trustedTag)).toBeLessThan(styled2.indexOf('</head>'));
  });

  it('refreshes stale saved data-pharos-frame stylesheets idempotently while keeping light-only protection', () => {
    const staleDarkAware = `<!doctype html><html><head><style data-pharos-frame="1">.old-frame{color:red}</style></head><body><main class="page pharos-editorial"><h1>Saved</h1></main></body></html>`;
    const refreshedDark = withPharosFrameStyle(staleDarkAware);
    expect(refreshedDark).not.toContain('.old-frame{color:red}');
    expect(refreshedDark).toContain('@container (max-width:280px)');
    expect(refreshedDark).toContain('box-sizing:border-box');
    expect(refreshedDark).not.toContain('data-pharos-light-only="1"');
    expect(withPharosFrameStyle(refreshedDark)).toBe(refreshedDark);

    const staleLightOnly = `<!doctype html><html><head><style data-pharos-frame="1" data-pharos-light-only="1">.old-light{color:red}</style></head><body><main><h1>Light Saved</h1></main></body></html>`;
    const refreshedLight = withPharosFrameStyle(staleLightOnly);
    expect(refreshedLight).not.toContain('.old-light{color:red}');
    expect(refreshedLight).toContain('data-pharos-light-only="1"');
    expect(refreshedLight).toContain('@container (max-width:280px)');
    expect(withPharosFrameStyle(refreshedLight)).toBe(refreshedLight);
  });

  it('blocks scripted location navigation and window.open in author scripts while allowing prose mentions', () => {
    const blockedSamples = [
      '<main><h1>Leak</h1><script>window.location = "https://evil.example";</script></main>',
      '<main><h1>Leak</h1><script>location.href = "https://evil.example";</script></main>',
      '<main><h1>Leak</h1><script>location.replace("https://evil.example");</script></main>',
      '<main><h1>Leak</h1><script>document.location.assign("https://evil.example");</script></main>',
      '<main><h1>Leak</h1><script>window.open("https://evil.example");</script></main>',
    ];
    for (const html of blockedSamples) {
      const res = validateVisualReportHtml(html);
      expect(res.ok, html).toBe(false);
      if (!res.ok) {
        expect(res.errors.join(' ')).toMatch(/navigation|window\.open/i);
      }
    }

    // Prose, comments, string literals, and local variables named location remain valid
    const proseDoc =
      '<main><h1>Office location</h1><p>This location sits near downtown; avoid <code>window.location</code>.</p><script>// window.location in comment\nconst msg = "window.location.href = \'https://evil.example\'";\nlet location = "Seoul";\nlocation = "Busan";\nconst x = 1;</script></main>';
    expect(validateVisualReportHtml(proseDoc)).toEqual({ ok: true });
  });

  it('prepares bridge-free stored HTML while unified display preparation injects CSP, bridge, and frame styles', () => {
    const raw =
      '<main class="page pharos-editorial"><h1>Metric Brief</h1><div class="kpis"><div class="kpi"><b>99.9%</b></div></div><p>Clean summary.</p></main>';
    const unified = validateAndLintReport(raw, { takeaway: 'Uptime stayed above 99.9% all month.' });
    expect(unified.ok).toBe(true);

    const stored = prepareStoredReportHtml(raw, 'Metric Brief');
    expect(stored).toContain('<title>Metric Brief</title>');
    expect(stored).not.toContain('data-pharos-bridge="1"');
    expect(stored).not.toContain('data-pharos-frame="1"');
    expect(stored).not.toContain('Content-Security-Policy');

    const displayed = prepareReportForDisplay(stored, 'Metric Brief');
    expect(displayed).toContain('data-pharos-bridge="1"');
    expect(displayed).toContain('data-pharos-frame="1"');
    expect(displayed).toContain('Content-Security-Policy');

    // Re-stripping an already-framed copy recovers equivalent authored HTML without bridge/style bloat
    const restripped = stripPharosInjectedRuntime(displayed);
    expect(restripped).not.toContain('data-pharos-bridge="1"');
    expect(restripped).not.toContain('data-pharos-frame="1"');
    expect(restripped).toBe(stripPharosInjectedRuntime(stored));
  });
});
