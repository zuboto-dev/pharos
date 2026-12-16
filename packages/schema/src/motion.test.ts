import { describe, expect, it } from 'vitest';
import {
  buildReportCspHeader,
  buildReportCspMeta,
  compileReportMotions,
  DISALLOWED_MOTION_SLIDESHOW_ERROR,
  evaluateReportVideoSuggestion,
  extractDeclarativeMotionFileIds,
  extractReportReferences,
  hasDeclarativeMotions,
  hasLiveMotionSlideshowMarkup,
  lintVisualReportHtml,
  normalizeVisualReportHtml,
  parseMotionSpec,
  reportStylesDarkMode,
  stripDeclarativeMotionPayloads,
  validateReportMotions,
  validateVisualReportHtml,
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

describe('Declarative Motion Brief kit (legacy render + publish rejection)', () => {
  it('blocks new data-pharos-motion and data-pharos-mo slideshows on publish while allowing inert code mentions and legacy compilation', () => {
    const html = wrapMotionHtml(SAMPLE_BRIEF_SPEC, 'brief');
    expect(hasDeclarativeMotions(html)).toBe(true);
    expect(hasLiveMotionSlideshowMarkup(html)).toBe(true);
    expect(validateReportMotions(html)).toEqual({
      ok: false,
      errors: [DISALLOWED_MOTION_SLIDESHOW_ERROR],
    });
    const htmlCheck = validateVisualReportHtml(html);
    expect(htmlCheck.ok).toBe(false);
    if (!htmlCheck.ok) {
      expect(htmlCheck.errors).toContain(DISALLOWED_MOTION_SLIDESHOW_ERROR);
    }

    // Pre-compiled slideshow markup is also rejected on publish
    const preCompiled = '<!doctype html><html><body><main><div data-pharos-mo="1"></div></main></body></html>';
    expect(validateReportMotions(preCompiled).ok).toBe(false);
    expect(validateVisualReportHtml(preCompiled).ok).toBe(false);

    // Documentation mentioning data-pharos-motion inside inert <code>/<pre>/<template>/comments/scripts passes cleanly
    const docsMention = `<!doctype html><html><body><main class="page pharos-editorial">
      <h1>Video Policy</h1>
      <svg width="16" height="16"><title/></svg>
      <p>Never embed <code>&lt;figure data-pharos-motion="walkthrough"&gt;</code> or <code><figure data-pharos-motion="brief"></figure></code>.</p>
      <pre><div data-pharos-mo="1"></div></pre>
      <template><figure data-pharos-motion="compare"></figure></template>
      <!-- <figure data-pharos-motion="brief"></figure> -->
      <script>const note = '<figure data-pharos-motion="brief">';</script>
    </main></body></html>`;
    expect(hasLiveMotionSlideshowMarkup(docsMention)).toBe(false);
    expect(validateReportMotions(docsMention)).toEqual({ ok: true, count: 0 });
    expect(validateVisualReportHtml(docsMention)).toEqual({ ok: true });

    // Legacy stored reports still compile and render safely on read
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

  it('escapes untrusted characters in legacy compiled headlines, labels, and captions cleanly', () => {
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
    expect(validateReportMotions(html).ok).toBe(false);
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
    const origin = 'https://pharos.example.com';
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
    // Progress bar starts strictly at 0% (matching 0:00) on initial paint
    expect(sixScenes).toContain('data-mo-progress="1" style="width:0%"');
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

  it('suggests the impulse-pharos-video skill on long reports while skipping short briefs, checklists, boards, collapsed appendices, and reports that already embed video or motion', () => {
    const words = (n: number) => Array.from({ length: n }, (_, i) => `finding${i + 1}`).join(' ');
    const wrapDoc = (inner: string) =>
      `<!doctype html><html><body><main class="page pharos-editorial"><h1>Executive Brief</h1><div class="kpis"><div class="kpi"><div class="val">1</div><div class="lab">Signal</div></div></div>${inner}</main></body></html>`;

    // Short brief (< 450 words) -> null
    expect(
      evaluateReportVideoSuggestion(
        wrapDoc(`<section class="sec" data-section="Overview"><p>${words(220)}</p></section>`),
      ),
    ).toBeNull();

    // 4 sections but still compact (< 450 words) -> null
    expect(
      evaluateReportVideoSuggestion(
        wrapDoc(
          [1, 2, 3, 4]
            .map((i) => `<section class="sec" data-section="Finding ${i}"><p>${words(70)}</p></section>`)
            .join(''),
        ),
      ),
    ).toBeNull();

    // 4 sections + >= 450 words -> recommends impulse-pharos-video
    const multiSectionLong = wrapDoc(
      [1, 2, 3, 4]
        .map((i) => `<section class="sec" data-section="Finding ${i}"><p>${words(125)}</p></section>`)
        .join(''),
    );
    const multiSuggest = evaluateReportVideoSuggestion(multiSectionLong, { kind: 'report' });
    expect(multiSuggest).toBeTruthy();
    expect(multiSuggest?.recommended).toBe(true);
    expect(multiSuggest?.skill).toBe('impulse-pharos-video');
    expect(multiSuggest?.sectionCount).toBe(4);
    expect(multiSuggest?.wordCount).toBeGreaterThanOrEqual(500);

    // >= 700 words with only 2 sections -> recommends impulse-pharos-video
    const longTwoSection = wrapDoc(
      `<section class="sec" data-section="Core Thesis"><p>${words(380)}</p></section><section class="sec" data-section="Risk Analysis"><p>${words(360)}</p></section>`,
    );
    const wordSuggest = evaluateReportVideoSuggestion(longTwoSection);
    expect(wordSuggest?.recommended).toBe(true);
    expect(wordSuggest?.skill).toBe('impulse-pharos-video');
    expect(wordSuggest?.wordCount).toBeGreaterThanOrEqual(700);

    // Compact interactive fill-in checklists (< 700 words with data-field controls) stay excluded,
    // while long narrative/gate checklists (no data-field inputs or >= 700 words) recommend Impulse!
    const interactiveFillChecklist = wrapDoc(
      [1, 2, 3, 4]
        .map(
          (i) =>
            `<section class="sec" data-section="Gate ${i}"><label><input type="checkbox" data-field="gate_${i}" /> ${words(125)}</label></section>`,
        )
        .join(''),
    );
    expect(evaluateReportVideoSuggestion(interactiveFillChecklist, { kind: 'checklist' })).toBeNull();
    expect(
      evaluateReportVideoSuggestion(multiSectionLong, { kind: 'checklist' })?.recommended,
    ).toBe(true);
    expect(
      evaluateReportVideoSuggestion(longTwoSection, { kind: 'checklist' })?.recommended,
    ).toBe(true);
    expect(
      evaluateReportVideoSuggestion(
        wrapDoc(
          `<section class="sec" data-section="Gate"><input type="checkbox" data-field="g1" /><p>${words(720)}</p></section>`,
        ),
        { kind: 'checklist' },
      )?.recommended,
    ).toBe(true);

    // Map boards (by kind or embedded board script) -> null even when long
    expect(evaluateReportVideoSuggestion(longTwoSection, { kind: 'board' })).toBeNull();
    expect(
      evaluateReportVideoSuggestion(
        wrapDoc(
          `<section class="sec" data-section="Map"><p>${words(750)}</p></section><script type="application/pharos-board+json">{"title":"Map","nodes":[],"edges":[]}</script>`,
        ),
      ),
    ).toBeNull();

    // Collapsed <details> appendices & declarative JSON payloads must NOT inflate primary word count
    const shortWithHugeDetails = wrapDoc(
      `<section class="sec" data-section="Summary"><p>${words(180)}</p></section><details><summary>Full log</summary><p>${words(900)}</p></details>`,
    );
    expect(evaluateReportVideoSuggestion(shortWithHugeDetails)).toBeNull();

    const shortWithHugeDiagramJson = wrapDoc(
      `<section class="sec" data-section="Diagram"><p>${words(180)}</p><figure data-pharos-diagram="flow"><script type="application/json">${JSON.stringify({
        nodes: Array.from({ length: 12 }, (_, i) => ({
          key: `n${i}`,
          label: `Node ${i}`,
          description: words(65),
        })),
        edges: [],
      })}</script></figure></section>`,
    );
    expect(evaluateReportVideoSuggestion(shortWithHugeDiagramJson)).toBeNull();

    // Inert code examples or mismatched _wrap/_stage IDs must NOT suppress the suggestion
    const longWithInertMediaAndMismatch = wrapDoc(
      `<section class="sec" data-section="Docs"><p>${words(740)}</p><div id="card_wrap"></div><div id="deploy_stage"></div><pre><code>&lt;video&gt;&lt;/video&gt;<video src="/api/files/f/content"></video><div data-pharos-impulse="1"></div></code></pre></section>`,
    );
    expect(evaluateReportVideoSuggestion(longWithInertMediaAndMismatch)?.skill).toBe(
      'impulse-pharos-video',
    );

    // Already embeds Impulse or <video> -> null; static motion slideshows must NOT suppress suggestion
    expect(
      evaluateReportVideoSuggestion(
        wrapDoc(`<section class="sec" data-section="Walkthrough" data-pharos-impulse="1"><p>${words(750)}</p></section>`),
      ),
    ).toBeNull();
    expect(
      evaluateReportVideoSuggestion(
        wrapDoc(`<div id="imp_wrap"><div id="imp_stage"></div></div><p>${words(750)}</p>`),
      ),
    ).toBeNull();
    expect(
      evaluateReportVideoSuggestion(
        wrapDoc(`<video controls src="/api/files/file_v/content"></video><p>${words(750)}</p>`),
      ),
    ).toBeNull();
    expect(
      evaluateReportVideoSuggestion(
        wrapDoc(
          `<figure data-pharos-motion="brief"><script type="application/json">${JSON.stringify(SAMPLE_BRIEF_SPEC)}</script></figure><p>${words(750)}</p>`,
        ),
      )?.recommended,
    ).toBe(true);
    expect(
      evaluateReportVideoSuggestion(
        wrapDoc(`<div data-pharos-mo="1"></div><p>${words(750)}</p>`),
      )?.recommended,
    ).toBe(true);
    expect(
      evaluateReportVideoSuggestion(
        wrapDoc(`<div data-pharos-player="impulse"></div><p>${words(750)}</p>`),
      ),
    ).toBeNull();

    // Exact word & section boundary thresholds (449 vs 450 @ 4 sections; 699 vs 700 @ 2 sections; 3 vs 4 sections @ 500 words)
    const exactDoc = (secCount: number, totalWords: number) => {
      const perSec = Math.floor(totalWords / secCount);
      const rem = totalWords - perSec * secCount;
      const body = Array.from({ length: secCount }, (_, idx) => {
        const w = perSec + (idx === 0 ? rem : 0);
        return `<section data-section="S${idx + 1}"><p>${words(w)}</p></section>`;
      }).join('');
      return `<!doctype html><html><body><main>${body}</main></body></html>`;
    };
    expect(evaluateReportVideoSuggestion(exactDoc(4, 449))).toBeNull();
    expect(evaluateReportVideoSuggestion(exactDoc(4, 450))?.wordCount).toBe(450);
    expect(evaluateReportVideoSuggestion(exactDoc(3, 500))).toBeNull();
    expect(evaluateReportVideoSuggestion(exactDoc(4, 500))?.sectionCount).toBe(4);
    expect(evaluateReportVideoSuggestion(exactDoc(2, 699))).toBeNull();
    expect(evaluateReportVideoSuggestion(exactDoc(2, 700))?.wordCount).toBe(700);

    // <h2> fallback (when no data-section is present) + <nav> exclusion
    const h2Fallback = `<!doctype html><html><body><nav><h2>Nav A</h2><h2>Nav B</h2><h2>Nav C</h2><h2>Nav D</h2></nav><main>${[
      1, 2, 3, 4,
    ]
      .map((i) => `<h2>Heading ${i}</h2><p>${words(120)}</p>`)
      .join('')}</main></body></html>`;
    const h2Res = evaluateReportVideoSuggestion(h2Fallback);
    expect(h2Res?.sectionCount).toBe(4);
    const navOnlySections = `<!doctype html><html><body><nav><a data-section="Nav 1">1</a><a data-section="Nav 2">2</a><a data-section="Nav 3">3</a><a data-section="Nav 4">4</a></nav><main><p>${words(500)}</p></main></body></html>`;
    expect(evaluateReportVideoSuggestion(navOnlySections)).toBeNull();

    // Legacy board <script type="application/json" id="pharos-board"> excluded; unrelated data-type is NOT excluded
    expect(
      evaluateReportVideoSuggestion(
        wrapDoc(
          `<section data-section="Map"><p>${words(740)}</p></section><script type="application/json" id="pharos-board">{"title":"Legacy","nodes":[],"edges":[]}</script>`,
        ),
      ),
    ).toBeNull();
    expect(
      evaluateReportVideoSuggestion(
        wrapDoc(
          `<section data-section="Notes"><p data-type="application/pharos-board+json">${words(740)}</p></section>`,
        ),
      )?.skill,
    ).toBe('impulse-pharos-video');

    // Tooltips mentioning data-pharos-impulse / data-section must NOT suppress or inflate counts
    expect(
      evaluateReportVideoSuggestion(
        wrapDoc(
          `<section data-section="Guide"><p><span data-tip='Use data-pharos-impulse="1" and data-section="One"'>Guide</span> ${words(740)}</p></section>`,
        ),
      )?.sectionCount,
    ).toBe(1);

    // Unclosed <script>/<style> and whitespace closing tags (</script >) never inflate word counts
    expect(
      evaluateReportVideoSuggestion(
        `<!doctype html><html><body><main><p>${words(120)}</p><script>/* ${words(900)} */</script ><style>/* ${words(900)} */</style ><script>const unclosed = "${words(900)}"`,
      ),
    ).toBeNull();

    // Expanded <details open> counts as visible content; collapsed <details> (including nested <details open> or hidden <video>) stays excluded
    expect(
      evaluateReportVideoSuggestion(
        `<!doctype html><html><body><main><details open><summary>Analysis</summary><p>${words(720)}</p></details></main></body></html>`,
      )?.wordCount,
    ).toBeGreaterThanOrEqual(700);
    expect(
      evaluateReportVideoSuggestion(
        `<!doctype html><html><body><main><p>${words(120)}</p><details><summary>Hidden</summary><details open><p>${words(900)}</p></details></details></main></body></html>`,
      ),
    ).toBeNull();
    expect(
      evaluateReportVideoSuggestion(
        `<!doctype html><html><body><main><p>${words(740)}</p><details><summary>Appendix</summary><video src="/api/files/f/content"></video></details></main></body></html>`,
      )?.skill,
    ).toBe('impulse-pharos-video');

    // Multilingual CJK report triggers accurately while punctuation-only noise does NOT inflate word counts
    const cjkSentence = '시스템 아키텍처와 성능 병목을 단계별로 분석하여 핵심 개선 과제를 정리했습니다. ';
    const cjkLong = `<!doctype html><html><body><main><section data-section="요약"><p>${cjkSentence.repeat(95)}</p></section></main></body></html>`;
    expect(evaluateReportVideoSuggestion(cjkLong)?.skill).toBe('impulse-pharos-video');
    const zhSentence = '我们全面评估了系统吞吐量、延迟分布与容错边界条件并提出了可落地的架构优化方案。';
    const zhLong = `<!doctype html><html><body><main><section data-section="总结"><p>${zhSentence.repeat(40)}</p></section></main></body></html>`;
    expect(evaluateReportVideoSuggestion(zhLong)?.skill).toBe('impulse-pharos-video');
    const punctuationNoise = `<!doctype html><html><body><main><p>${words(100)} ${'— · | : / '.repeat(200)}</p></main></body></html>`;
    expect(evaluateReportVideoSuggestion(punctuationNoise)).toBeNull();
  });
});
