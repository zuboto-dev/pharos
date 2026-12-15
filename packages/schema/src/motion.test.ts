import { describe, expect, it } from 'vitest';
import {
  buildReportCspHeader,
  buildReportCspMeta,
  compileReportMotions,
  extractDeclarativeMotionFileIds,
  extractReportReferences,
  hasDeclarativeMotions,
  lintVisualReportHtml,
  normalizeVisualReportHtml,
  parseMotionSpec,
  reportStylesDarkMode,
  stripDeclarativeMotionPayloads,
  validateReportMotions,
  withPharosFrameStyle,
} from './index.js';

const SAMPLE_BRIEF_SPEC = {
  title: 'Rollout Summary',
  subtitle: '3 stages in 18 seconds',
  aspect: '16:9',
  audioFileId: 'file_narration_01',
  posterFileId: 'file_poster_01',
  scenes: [
    {
      id: 'intro',
      label: 'Problem',
      headline: 'Chat logs bury key decisions under hundreds of messages',
      body: 'Long threads scatter status updates, files, and open questions.',
      durationSec: 6,
      tone: 'warn',
      metrics: [
        { value: '42', label: 'Messages per task', tone: 'warn' },
        { value: '0', label: 'Decision cards', delta: 'before Pharos', tone: 'danger' },
      ],
      caption: 'Before Pharos, updates vanished into scrolling chat history.',
    },
    {
      id: 'compare',
      label: 'Shift',
      headline: 'Pharos anchors plans, briefs, and choices side by side',
      durationSec: 6,
      tone: 'accent',
      compare: {
        leftTitle: 'Before (Chat only)',
        leftItems: ['Walls of raw Markdown', 'Lost file links'],
        rightTitle: 'With Pharos',
        rightItems: ['Calm visual briefs', '1-click decisions'],
      },
      imageFileId: 'file_shot_01',
      imageAlt: 'Pharos comparison board',
      fileId: 'file_evidence_01',
      fileLabel: 'Open rollout log',
    },
    {
      id: 'steps',
      label: 'Rollout',
      headline: 'Three steps ship every milestone cleanly',
      durationSec: 6,
      tone: 'ok',
      steps: [
        { label: 'Orient', detail: 'Read project snapshot & inbox', state: 'done' },
        { label: 'Publish', detail: 'Attach media & visual brief', state: 'active' },
        { label: 'Decide', detail: 'Surface 1-click owner choice', state: 'pending' },
      ],
    },
  ],
};

function wrapMotionHtml(spec: unknown, preset = 'brief', extra = ''): string {
  const safeJson = JSON.stringify(spec).replace(/<\//g, '<\\/');
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Motion Test</title></head>
<body>
<main class="page pharos-editorial">
  <h1>Motion brief test</h1>
  <p class="lead">Concise lead summary before the kinetic visual.</p>
  <figure data-pharos-motion="${preset}">
    <script type="application/json">${safeJson}</script>
    <figcaption>Interactive 18-second executive recap</figcaption>
  </figure>
  ${extra}
</main>
</body>
</html>`;
}

describe('Declarative Motion Brief kit (data-pharos-motion)', () => {
  it('validates, compiles idempotently, escapes HTML, and preserves captions & dark-mode parity', () => {
    const html = wrapMotionHtml(SAMPLE_BRIEF_SPEC, 'brief');
    expect(hasDeclarativeMotions(html)).toBe(true);
    expect(validateReportMotions(html)).toEqual({ ok: true, count: 1 });

    const compiled = compileReportMotions(html);
    expect(compiled).toContain('data-pharos-motion-compiled="1"');
    expect(compiled).toContain('data-pharos-motion-style="1"');
    expect(compiled).toContain('data-pharos-mo="1"');
    expect(compiled).toContain('data-mo-active="1"');
    expect(compiled).toContain('01 / 03');
    expect(compiled).toContain('0:00 / 0:18');
    expect(compiled).toContain('src="/api/files/file_narration_01/content"');
    expect(compiled).toContain('data-mo-poster="/api/files/file_poster_01/content"');
    expect(compiled).toContain('src="/api/files/file_shot_01/content"');
    expect(compiled).toContain('data-file-id="file_evidence_01"');
    expect(compiled).toContain('<figcaption>Interactive 18-second executive recap</figcaption>');

    // Strictly idempotent
    expect(compileReportMotions(compiled)).toBe(compiled);
    expect(withPharosFrameStyle(html)).toContain('data-pharos-motion-compiled="1"');
    expect(reportStylesDarkMode(compiled)).toBe(true);
  });

  it('escapes untrusted characters in headlines, labels, and captions cleanly', () => {
    const xssSpec = {
      title: 'Test <img src=x onerror=alert(1)>',
      scenes: [
        {
          label: 'Step <1>',
          headline: 'Safe "headline" & <script>alert(1)</script>',
          body: 'Body <b>escaped</b>',
          caption: 'Caption "quoted" <svg/onload=1>',
        },
        {
          label: 'Step 2',
          headline: 'Second scene',
        },
      ],
    };
    const html = wrapMotionHtml(xssSpec);
    expect(validateReportMotions(html)).toEqual({ ok: true, count: 1 });
    const compiled = compileReportMotions(html);
    expect(compiled).not.toContain('<script>alert(1)</script>');
    expect(compiled).not.toContain('<img src=x');
    expect(compiled).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('rejects malformed presets, oversized arrays, bad file IDs, duplicate scene IDs, and missing compare payloads', () => {
    expect(validateReportMotions(wrapMotionHtml(SAMPLE_BRIEF_SPEC, 'cinema')).ok).toBe(false);
    expect(parseMotionSpec('brief', { scenes: [{ label: 'Only one', headline: 'Too short' }] }).ok).toBe(false);
    expect(
      parseMotionSpec('brief', {
        audioFileId: '../etc/passwd',
        scenes: [
          { label: 'A', headline: 'One' },
          { label: 'B', headline: 'Two' },
        ],
      }).ok,
    ).toBe(false);
    expect(
      parseMotionSpec('brief', {
        scenes: [
          { id: 'dup', label: 'A', headline: 'One' },
          { id: 'dup', label: 'B', headline: 'Two' },
        ],
      }).ok,
    ).toBe(false);
    expect(
      parseMotionSpec('compare', {
        scenes: [
          { label: 'A', headline: 'No compare block' },
          { label: 'B', headline: 'Still no compare block' },
        ],
      }).ok,
    ).toBe(false);
    expect(
      parseMotionSpec('brief', {
        scenes: Array.from({ length: 11 }, (_, i) => ({ label: `S${i}`, headline: `H${i}` })),
      }).ok,
    ).toBe(false);
  });

  it('auto-links motion & video/audio/poster/track file IDs and clears report linter with zero warnings', () => {
    const html = wrapMotionHtml(SAMPLE_BRIEF_SPEC, 'brief');
    expect(extractDeclarativeMotionFileIds(html)).toEqual([
      'file_narration_01',
      'file_poster_01',
      'file_shot_01',
      'file_evidence_01',
    ]);
    expect(extractReportReferences(html).fileIds).toEqual([
      'file_narration_01',
      'file_poster_01',
      'file_shot_01',
      'file_evidence_01',
    ]);

    const stripped = stripDeclarativeMotionPayloads(html);
    expect(stripped).not.toContain('file_narration_01');
    expect(stripped).toContain('<figcaption>Interactive 18-second executive recap</figcaption>');

    const lint = lintVisualReportHtml(html, {
      takeaway: 'Motion brief distills the rollout into three interactive scenes.',
      sourceFileIds: ['file_narration_01', 'file_poster_01'],
    });
    expect(lint.metrics.hasMedia).toBe(true);
    expect(lint.metrics.hasSourceLinks).toBe(true);
    expect(lint.warnings).toEqual([]);

    // Native .video-brief with <video>, poster, and .vtt <track> also auto-links and passes with 0 warnings
    const videoHtml = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Video Brief</title></head>
<body>
<main class="page pharos-editorial">
  <h1>Walkthrough recording</h1>
  <p class="lead">Watch the 21-second end-to-end flow with chapters and captions.</p>
  <figure class="video-brief">
    <video controls playsinline preload="metadata" poster="/api/files/file_poster_v1/content">
      <source src="/api/files/file_clip_v1/content" type="video/mp4" />
      <track kind="subtitles" srclang="en" label="English" src="/api/files/file_subs_v1/content" default />
    </video>
    <div class="video-chapters">
      <button type="button" data-seek="0">Kickoff · 0:00</button>
      <button type="button" data-seek="7">Visual brief · 0:07</button>
    </div>
    <figcaption>Recorded walkthrough clip</figcaption>
  </figure>
</main>
</body>
</html>`;
    expect(extractReportReferences(videoHtml).fileIds).toEqual([
      'file_poster_v1',
      'file_clip_v1',
      'file_subs_v1',
    ]);
    const videoLint = lintVisualReportHtml(videoHtml, {
      takeaway: 'The 21-second walkthrough shows kickoff, brief publishing, and decision sign-off.',
      sourceFileIds: ['file_clip_v1', 'file_poster_v1', 'file_subs_v1'],
    });
    expect(videoLint.metrics.hasMedia).toBe(true);
    expect(videoLint.metrics.hasSourceLinks).toBe(true);
    expect(videoLint.warnings).toEqual([]);
  });

  it('includes strict mediaOrigin in report CSP header and meta without relaxing sandbox allow-scripts', () => {
    const origin = 'https://pharos.int.zuboto.com';
    const meta = buildReportCspMeta(origin);
    expect(meta).toContain(`img-src 'self' ${origin} data: blob:;`);
    expect(meta).toContain(`media-src 'self' ${origin} data: blob:;`);
    expect(meta).toContain("default-src 'none';");
    expect(meta).not.toContain('connect-src');

    const header = buildReportCspHeader(undefined, origin);
    expect(header).toContain(`img-src 'self' ${origin} data: blob:;`);
    expect(header).toContain(`media-src 'self' ${origin} data: blob:;`);
    expect(header).toContain('sandbox allow-scripts;');
    expect(header).not.toContain('allow-same-origin');

    const normalized = normalizeVisualReportHtml('<main><h1>Demo</h1></main>', 'Demo', {
      mediaOrigin: origin,
    });
    expect(normalized).toContain(`content="${meta}"`);
    expect(normalized).toContain('wireVideoAndMotion');
    expect(normalized).toContain('if (!ev || ev.target !== stage) return;');
    expect(normalized).toContain('audioFinished = true;');

    // Custom-bridge reports containing data-pharos-motion or .video-brief still receive standalone media runtime (idempotently)
    const customBridgeMotion = `<!doctype html><html><body><main class="page pharos-editorial"><h1>Custom</h1><figure data-pharos-motion="brief"><script type="application/json">${JSON.stringify({
      scenes: [
        { label: 'A', headline: 'First scene' },
        { label: 'B', headline: 'Second scene' },
      ],
    })}</script></figure><script>window.parent.postMessage({type:'pharos:open-file'},'*');window.parent.postMessage({type:'pharos:height',height:300},'*');</script></main></body></html>`;
    const normalizedCustom = normalizeVisualReportHtml(customBridgeMotion, 'Custom');
    expect(normalizedCustom).toContain('data-pharos-media-runtime="1"');
    expect(normalizedCustom).not.toContain('data-pharos-bridge="1"');
    expect(normalizeVisualReportHtml(normalizedCustom, 'Custom').match(/data-pharos-media-runtime="1"/g)).toHaveLength(1);

    expect(() => buildReportCspMeta('https://evil.example/path')).toThrow();
    expect(() => buildReportCspMeta('javascript:alert(1)')).toThrow();
  });

  it('extracts Impulse script DATA.audioSrc/assets and data-pharos-poster while ignoring inert pre/code/template examples', () => {
    const html = `<!doctype html><html><body><main class="page pharos-editorial">
      <h1>Impulse Explainer</h1>
      <p class="lead">Narrated multi-aspect walkthrough.</p>
      <section class="sec" data-section="Walkthrough" data-pharos-impulse="1" data-pharos-poster="/api/files/file_imp_poster/content">
        <h2><span class="sec-num">1</span>Walkthrough</h2>
        <div class="imp-wrap"><audio id="imp_audio"></audio></div>
      </section>
      <pre><code>const FAKE = "/api/files/file_doc_example/content";</code></pre>
      <template><div><template>inner</template><img src="/api/files/file_tpl_example/content" /><button data-file-id="file_tpl_nested">Ghost</button></div></template>
      <script>
        // Commented-out URL must NOT create a phantom source link: "/api/files/file_line_comment/content"
        /* Block comment must NOT link: '/api/files/file_block_comment/content' */
        const QUOTE_RE = /'/g; // "/api/files/file_after_regex_comment/content"
        if (QUOTE_RE) /'/.test("x"); // "/api/files/file_after_control_regex_comment/content"
        if (QUOTE_RE) {} /'/.test("x"); // "/api/files/file_after_block_regex_comment/content"
        const DATA = {"audioSrc":"/api/files/file_imp_audio/content","assets":{"hero":"/api/files/file_imp_shot/content"}};
        const SINGLE_QUOTED = { audioSrc: '/api/files/file_sq_audio/content' };
        const HTML_IN_JS = "<pre><code>ok</code></pre>";
      </script>
    </main></body></html>`;

    const refs = extractReportReferences(html);
    expect(refs.fileIds).toEqual([
      'file_imp_poster',
      'file_imp_audio',
      'file_imp_shot',
      'file_sq_audio',
    ]);

    const lint = lintVisualReportHtml(html, {
      takeaway: 'Impulse explainer streams narration and spotlight assets cleanly inside sandboxed reports.',
      sourceFileIds: refs.fileIds,
    });
    expect(lint.metrics.hasMedia).toBe(true);
    expect(lint.metrics.hasSourceLinks).toBe(true);
    expect(lint.warnings).toEqual([]);

    // Single-quoted-only script embed must agree between extractor and linter (0 false missing-source warnings)
    const sqOnly = `<!doctype html><html><body><main class="page pharos-editorial">
      <h1>Single Quoted Audio</h1>
      <p class="lead">Uses single quotes in custom player script.</p>
      <section class="sec" data-section="Player" data-pharos-impulse="1"><div id="imp_wrap"></div></section>
      <script>const AUDIO = '/api/files/file_sq_only/content';</script>
    </main></body></html>`;
    const sqRefs = extractReportReferences(sqOnly);
    expect(sqRefs.fileIds).toEqual(['file_sq_only']);
    expect(
      lintVisualReportHtml(sqOnly, {
        takeaway: 'Single-quoted media URLs lint identically to double-quoted embeds.',
        sourceFileIds: sqRefs.fileIds,
      }).warnings,
    ).toEqual([]);

    // Commented-out or template-contained pharos.openFile() must NOT satisfy source citation checks
    const commentedOpenFile = `<!doctype html><html><body><main class="page pharos-editorial">
      <h1>Uncited</h1>
      <div class="kpis"><div class="kpi"><div class="val">1</div><div class="lab">Metric</div></div></div>
      <!-- <button onclick="pharos.openFile('file_1')">Open</button> -->
      <!-- <script>pharos.openFile('file_1');</script> -->
      <template><div><template>inner</template><script>pharos.openFile('file_1');</script><button data-file-id="file_1">Ghost</button></div></template>
      <script>// pharos.openFile('file_1');</script>
    </main></body></html>`;
    expect(
      lintVisualReportHtml(commentedOpenFile, {
        takeaway: 'Commented and template-contained openFile calls must not hide uncited sources.',
        sourceFileIds: ['file_1'],
      }).metrics.hasSourceLinks,
    ).toBe(false);

    // Valid unquoted HTML5 data-file-id=file_1 buttons MUST be recognized even after literal `<` or Unicode İ before <title>,
    // while <img data-file-id=file_slash/> matches HTML5's trailing-slash attribute value (`file_slash/`).
    const unquotedCitation = `<!doctype html><html><head><title>İstanbul <button data-file-id="file_title_phantom"></title></head><body><main class="page pharos-editorial">
      <h1>Unquoted Citation</h1>
      <div class="kpis"><div class="kpi"><div class="val">1</div><div class="lab">Metric</div></div></div>
      <p>Latency a < b <span data-tip="Use data-file-id=file_attr_phantom and onclick=pharos.openFile('file_attr_phantom')" data-explain="Attr">Attr</span> <button type=button data-file-id=file_unquoted_1>Open evidence</button></p>
    </main></body></html>`;
    expect(extractReportReferences(unquotedCitation).fileIds).toEqual(['file_unquoted_1']);
    expect(extractReportReferences('<img data-file-id=file_slash/>').fileIds).toEqual(['file_slash/']);
    expect(
      lintVisualReportHtml(unquotedCitation, {
        takeaway: 'Unquoted HTML5 data-file-id attributes link and lint cleanly.',
        sourceFileIds: ['file_unquoted_1'],
      }).warnings,
    ).toEqual([]);

    const phantomOnlyAttr = `<!doctype html><html><head><title><button data-file-id="file_title_phantom"></title></head><body><main class="page pharos-editorial">
      <h1>Phantom Only</h1>
      <div class="kpis"><div class="kpi"><div class="val">1</div><div class="lab">Metric</div></div></div>
      <p><span data-tip="Use data-file-id=file_1 and onclick=pharos.openFile('file_1')" data-explain="Tip">Tip</span></p>
    </main></body></html>`;
    expect(extractReportReferences(phantomOnlyAttr).fileIds).toEqual([]);
    expect(
      lintVisualReportHtml(phantomOnlyAttr, {
        takeaway: 'Attribute documentation text must never satisfy source citation checks.',
        sourceFileIds: ['file_1'],
      }).metrics.hasSourceLinks,
    ).toBe(false);
  });

  it('renders hairline numbered chapter index and switches to 2-column grid for 6+ scenes', () => {
    const threeScenes = compileReportMotions(wrapMotionHtml(SAMPLE_BRIEF_SPEC, 'brief'));
    expect(threeScenes).toContain('class="pharos-mo-ch-idx">01</span>');
    expect(threeScenes).toContain('class="pharos-mo-ch-lab">Problem</span>');
    expect(threeScenes).not.toContain('class="pharos-mo-chapters" data-mo-cols="2"');

    const sixSceneSpec = {
      title: 'Six-Scene Walkthrough',
      scenes: Array.from({ length: 6 }, (_, i) => ({
        label: `Stage ${i + 1}`,
        headline: `Headline for scene ${i + 1}`,
        durationSec: 4,
      })),
    };
    const sixScenes = compileReportMotions(wrapMotionHtml(sixSceneSpec, 'walkthrough'));
    expect(sixScenes).toContain('class="pharos-mo-chapters" data-mo-cols="2"');
    expect(sixScenes).toContain('class="pharos-mo-ch-idx">06</span>');
    expect(sixScenes).toContain('title="Stage 6"');
    // Icon-first transport bar + floating speed dropdown (disclosure semantics)
    expect(sixScenes).toContain('class="pharos-mo-ic-play"');
    expect(sixScenes).toContain('class="pharos-mo-ic-pause"');
    expect(sixScenes).toContain('data-mo-menu-btn="1"');
    expect(sixScenes).toContain('data-mo-menu="1" role="group"');
    expect(sixScenes).not.toContain('aria-haspopup="menu"');
    expect(sixScenes).toContain('data-mo-rate="1.25"');
  });

  it('refreshes stale saved data-pharos-motion-style stylesheets idempotently on pre-compiled reports', () => {
    const compiled = compileReportMotions(wrapMotionHtml(SAMPLE_BRIEF_SPEC, 'brief'));
    const staleSaved = compiled.replace(
      /<style\b[^>]*data-pharos-motion-style="1"[^>]*>[\s\S]*?<\/style>/i,
      '<style data-pharos-motion-style="1">.pharos-mo{color:red}</style>',
    );
    expect(staleSaved).toContain('.pharos-mo{color:red}');

    const refreshed = compileReportMotions(staleSaved);
    expect(refreshed).not.toContain('.pharos-mo{color:red}');
    expect(refreshed).toContain('.pharos-mo-btn[data-mo-toggle="1"] .pharos-mo-ic-pause{display:none}');
    expect(refreshed).toContain(':where(.pharos-mo-btn:not(:has(svg))){width:auto;padding:0 10px}');
    expect(refreshed).toContain('@container (max-width:280px)');
    // Strictly idempotent
    expect(compileReportMotions(refreshed)).toBe(refreshed);
  });
});
