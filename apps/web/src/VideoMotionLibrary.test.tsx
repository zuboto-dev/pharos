import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import {
  normalizeVisualReportHtml,
  withPharosFrameStyle,
  type PharosDocument,
  type WorkspaceData,
} from '@pharos/schema';
import { inspectReportMediaPreview, reportPictureDoc } from './components/DecisionPicture';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  window.localStorage.clear();
});

const SAMPLE_MOTION_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Motion Brief</title></head>
<body>
<main class="page pharos-editorial">
  <h1>Motion Recap</h1>
  <figure data-pharos-motion="brief">
    <script type="application/json">${JSON.stringify({
      title: 'Release Motion Brief',
      scenes: [
        { label: 'Overview', headline: 'Three milestones shipped cleanly', durationSec: 5 },
        { label: 'Next', headline: 'Ready for production verification', durationSec: 5 },
      ],
    })}</script>
  </figure>
</main>
</body>
</html>`;

const VIDEO_POSTER_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Video Brief</title></head>
<body>
<main class="page pharos-editorial">
  <h1>Walkthrough Video</h1>
  <figure class="video-brief">
    <video controls playsinline poster="/api/files/file_vid_poster/content">
      <source src="/api/files/file_vid_clip/content" type="video/mp4" />
    </video>
  </figure>
</main>
</body>
</html>`;

const VIDEO_NO_POSTER_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Raw Video Brief</title></head>
<body>
<main class="page pharos-editorial">
  <h1>Raw Walkthrough</h1>
  <figure class="video-brief">
    <video controls playsinline src="/api/files/file_vid_clip/content"></video>
  </figure>
</main>
</body>
</html>`;

function buildVideoWorkspace(): WorkspaceData {
  const baseDoc = INITIAL_WORKSPACE.documents.find((d) => d.projectId === 'prj_rem')!;
  const docs: PharosDocument[] = [
    {
      ...baseDoc,
      id: 'doc_vid_poster',
      title: 'Video With Poster',
      html: VIDEO_POSTER_HTML,
      sourceFileIds: ['file_vid_clip', 'file_vid_poster'],
      pinned: false,
    },
    {
      ...baseDoc,
      id: 'doc_vid_raw',
      title: 'Video Without Poster',
      html: VIDEO_NO_POSTER_HTML,
      sourceFileIds: ['file_vid_clip'],
      pinned: false,
    },
    {
      ...baseDoc,
      id: 'doc_motion_only',
      title: 'Kinetic Motion Brief',
      html: SAMPLE_MOTION_HTML,
      sourceFileIds: [],
      pinned: false,
    },
  ];

  return {
    ...INITIAL_WORKSPACE,
    documents: [...INITIAL_WORKSPACE.documents.filter((d) => d.projectId !== 'prj_rem'), ...docs],
    files: [
      ...INITIAL_WORKSPACE.files,
      {
        id: 'file_vid_clip',
        projectId: 'prj_rem',
        name: 'walkthrough.mp4',
        folder: 'Videos',
        fileType: 'video',
        mimeType: 'video/mp4',
        sizeLabel: '4.2 MB',
        hasContent: true,
        locationType: 'attached',
        location: 'walkthrough.mp4',
        certainty: 'confirmed',
        summary: 'Walkthrough clip',
        previewSections: [],
        updatedAt: '2026-12-14T00:00:00Z',
      },
      {
        id: 'file_vid_poster',
        projectId: 'prj_rem',
        name: 'walkthrough-poster.webp',
        folder: 'Videos',
        fileType: 'image',
        mimeType: 'image/webp',
        sizeLabel: '80 KB',
        hasContent: true,
        locationType: 'attached',
        location: 'walkthrough-poster.webp',
        certainty: 'confirmed',
        summary: 'Video poster frame',
        previewSections: [],
        updatedAt: '2026-12-14T00:00:00Z',
      },
    ],
  };
}

describe('Library video poster thumbnails and declarative motion previews', () => {
  it('inspects safe video posters and rejects external or javascript poster URLs', () => {
    const safe = inspectReportMediaPreview(VIDEO_POSTER_HTML);
    expect(safe).toEqual({
      posterSrc: '/api/files/file_vid_poster/content',
      videoSrc: '/api/files/file_vid_clip/content',
      hasVideo: true,
      hasMotion: false,
    });

    const unsafe = inspectReportMediaPreview(
      '<video poster="https://evil.example/a.png" src="javascript:alert(1)"></video>',
    );
    expect(unsafe.posterSrc).toBeNull();
    expect(unsafe.videoSrc).toBeNull();
    expect(unsafe.hasVideo).toBe(true);

    const motionDoc = reportPictureDoc(SAMPLE_MOTION_HTML, 'light');
    expect(motionDoc).toBeTruthy();
    expect(motionDoc).toContain('Three milestones shipped cleanly');
    expect(motionDoc).toContain('data-pharos-motion-style="1"');

    // API-backed scene images are stripped from sandboxed data-only motion thumbnails so no broken image icon appears
    const motionWithApiImage = `<!doctype html><html><body><main class="page pharos-editorial"><h1>Img Motion</h1><figure data-pharos-motion="brief"><script type="application/json">${JSON.stringify({
      title: 'With Scene Image',
      scenes: [
        { label: 'One', headline: 'Scene with API image', imageFileId: 'file_shot_99' },
        { label: 'Two', headline: 'Second scene' },
      ],
    })}</script></figure></main></body></html>`;
    const strippedMotionPreview = reportPictureDoc(motionWithApiImage, 'light');
    expect(strippedMotionPreview).toBeTruthy();
    expect(strippedMotionPreview).toContain('Scene with API image');
    expect(strippedMotionPreview).not.toContain('/api/files/file_shot_99/content');
    expect(strippedMotionPreview).not.toContain('class="pharos-mo-img-wrap"');
    expect(strippedMotionPreview).not.toContain('<img');

    // Normalized ordinary reports (containing PHAROS_BRIDGE_SCRIPT's data-pharos-mo selector) stay fast-path false
    const ordinaryNormalized = normalizeVisualReportHtml(
      '<main class="page pharos-editorial"><h1>Plain Report</h1><p>Just text and a table.</p></main>',
      'Plain Report',
    );
    expect(inspectReportMediaPreview(ordinaryNormalized)).toEqual({
      posterSrc: null,
      videoSrc: null,
      hasVideo: false,
      hasMotion: false,
    });

    // Impulse embeds expose safe data-pharos-poster and Video indicator while rejecting unsafe URLs and pre/code samples
    const impulseReport = `<!doctype html><html><body><main class="page pharos-editorial">
      <h1>Impulse Walkthrough</h1>
      <section class="sec" data-pharos-impulse="1" data-pharos-poster="https://evil.example/p.jpg">
        <div data-impulse-poster="/api/files/file_imp_poster/content"><button type="button" data-imp-vp="desktop">Desktop</button></div>
      </section>
    </main></body></html>`;
    expect(inspectReportMediaPreview(impulseReport)).toEqual({
      posterSrc: '/api/files/file_imp_poster/content',
      videoSrc: null,
      hasVideo: true,
      hasMotion: false,
    });

    const inertCodeDoc = `<!doctype html><html><body><main class="page pharos-editorial">
      <h1>Docs</h1>
      <pre><code><section data-pharos-impulse="1"></section>&lt;button data-imp-vp="desktop"&gt;&lt;/button&gt;</code></pre>
      <template><div data-pharos-impulse="1" data-pharos-poster="/api/files/file_tpl/content"></div></template>
      <button type="button" data-preview-vp="desktop">Generic Responsive Demo</button>
      <div id="fake_wrap"><button type="button" data-fake-vp="desktop">D</button><div id="fake_stage"></div><div id="fake_audio"></div></div>
    </main></body></html>`;
    expect(inspectReportMediaPreview(inertCodeDoc)).toEqual({
      posterSrc: null,
      videoSrc: null,
      hasVideo: false,
      hasMotion: false,
    });

    // Poster-less Impulse DOM player (wrap + desktop vp button + stage + audio) is still recognized as video
    const posterlessImpulse = `<!doctype html><html><body><main class="page pharos-editorial">
      <div id="custom1_wrap"><button type="button" data-custom1-vp="desktop">Desktop</button><div id="custom1_stage"></div><audio id="custom1_audio"></audio></div>
    </main></body></html>`;
    expect(inspectReportMediaPreview(posterlessImpulse)).toEqual({
      posterSrc: null,
      videoSrc: null,
      hasVideo: true,
      hasMotion: false,
    });
  });

  it('renders video poster images, first-frame video fallbacks, motion previews, and quiet Video/Motion badges in Library', () => {
    window.localStorage.setItem('pharos-v2-library-view', 'media');
    const { container } = render(
      <WorkspaceProvider initialData={buildVideoWorkspace()} initialConnectionMode="server">
        <MemoryRouter initialEntries={['/projects/prj_rem/docs']}>
          <Routes>
            <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    const posterCard = container.querySelector('[data-library-item="doc_vid_poster"]')!;
    const posterMedia = posterCard.querySelector('[data-library-media="video-poster"]')!;
    expect(posterMedia).toBeTruthy();
    expect(posterMedia.querySelector('img')?.getAttribute('src')).toBe(
      '/api/files/file_vid_poster/content',
    );
    expect(posterMedia.querySelector('[data-library-media-badge="video"]')).toBeTruthy();

    const rawCard = container.querySelector('[data-library-item="doc_vid_raw"]')!;
    const rawMedia = rawCard.querySelector('[data-library-media="video"]')!;
    expect(rawMedia).toBeTruthy();
    expect(rawMedia.querySelector('video')?.getAttribute('src')).toBe(
      '/api/files/file_vid_clip/content#t=0.1',
    );
    expect(rawMedia.querySelector('[data-library-media-badge="video"]')).toBeTruthy();

    const motionCard = container.querySelector('[data-library-item="doc_motion_only"]')!;
    const motionMedia = motionCard.querySelector('[data-library-media="picture"]')!;
    expect(motionMedia).toBeTruthy();
    expect(motionMedia.querySelector('iframe')).toBeTruthy();
    expect(motionMedia.querySelector('[data-library-media-badge="motion"]')).toBeTruthy();
  });

  it('runs compiled motion runtime end-to-end: handles short narration, chapter jumps past audio duration, restart, and nested stage buttons', async () => {
    vi.useFakeTimers();
    const spec = {
      title: 'Runtime Playback Spec',
      audioFileId: 'file_short_narration',
      scenes: [
        { label: 'One', headline: 'Scene one', durationSec: 6, fileId: 'file_src_1' },
        { label: 'Two', headline: 'Scene two', durationSec: 6 },
        { label: 'Three', headline: 'Scene three', durationSec: 6 },
      ],
    };
    const rawHtml = `<!doctype html><html><body><main class="page pharos-editorial"><h1>Runtime</h1><figure data-pharos-motion="brief"><script type="application/json">${JSON.stringify(spec)}</script></figure></main><script>/* custom bridge: pharos:open-file pharos:height */</script></body></html>`;
    const compiled = withPharosFrameStyle(normalizeVisualReportHtml(rawHtml, 'Runtime'));
    const runtimeMatch = compiled.match(
      /<script[^>]*data-pharos-media-runtime="1"[^>]*>([\s\S]*?)<\/script>/i,
    );
    expect(runtimeMatch).toBeTruthy();

    const bodyMatch = compiled.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    expect(bodyMatch).toBeTruthy();
    const host = document.createElement('div');
    host.innerHTML = bodyMatch![1]!;
    document.body.appendChild(host);

    try {
      const audioEl = host.querySelector('[data-mo-audio="1"]') as HTMLAudioElement;
      expect(audioEl).toBeTruthy();

      let curTime = 0;
      let isPaused = true;
      let isEnded = false;
      const playSpy = vi.fn(() => {
        isPaused = false;
        isEnded = false;
        return Promise.resolve();
      });
      const pauseSpy = vi.fn(() => {
        isPaused = true;
      });
      Object.defineProperties(audioEl, {
        duration: { configurable: true, get: () => 6 },
        currentTime: {
          configurable: true,
          get: () => curTime,
          set: (v: number) => {
            curTime = Math.min(6, Math.max(0, v));
          },
        },
        paused: { configurable: true, get: () => isPaused },
        ended: { configurable: true, get: () => isEnded },
        play: { configurable: true, value: playSpy },
        pause: { configurable: true, value: pauseSpy },
      });

      // Execute the real compiled standalone media runtime against mounted DOM
      new Function(runtimeMatch![1]!)();

      const toggleBtn = host.querySelector('[data-mo-toggle="1"]') as HTMLButtonElement;
      const restartBtn = host.querySelector('[data-mo-restart="1"]') as HTMLButtonElement;
      const stage = host.querySelector('[data-mo-stage="1"]') as HTMLElement;
      const chapters = Array.from(host.querySelectorAll('[data-mo-jump]')) as HTMLButtonElement[];
      const scenes = Array.from(host.querySelectorAll('[data-mo-scene]')) as HTMLElement[];
      const nestedFileBtn = host.querySelector('[data-file-id="file_src_1"]') as HTMLButtonElement;
      expect(chapters).toHaveLength(3);
      expect(nestedFileBtn).toBeTruthy();

      // Nested interactive button Enter must NOT start playback via stage keydown
      nestedFileBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(playSpy).not.toHaveBeenCalled();

      // Start playback at t=0 -> plays narration
      toggleBtn.click();
      await Promise.resolve();
      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(toggleBtn.getAttribute('data-mo-playing')).toBe('1');

      // Narration ends at 6s -> player stays playing and finishes remaining scenes via visual timer
      curTime = 6;
      isEnded = true;
      isPaused = true;
      audioEl.dispatchEvent(new Event('ended'));
      vi.advanceTimersByTime(1000);
      expect(toggleBtn.getAttribute('data-mo-playing')).toBe('1');
      expect(scenes[1]?.getAttribute('data-mo-active')).toBe('1');

      // Jump to chapter 3 (t=12s, beyond 6s narration) -> must NOT replay ended audio or rewind to 0!
      const callsBeforeJump = playSpy.mock.calls.length;
      chapters[2]!.click();
      await Promise.resolve();
      expect(playSpy).toHaveBeenCalledTimes(callsBeforeJump);
      expect(scenes[2]?.getAttribute('data-mo-active')).toBe('1');
      vi.advanceTimersByTime(1500);
      expect(scenes[2]?.getAttribute('data-mo-active')).toBe('1');

      // Advance to end (total=18s) -> pauses cleanly on final scene
      vi.advanceTimersByTime(5000);
      expect(toggleBtn.getAttribute('data-mo-playing')).toBe('0');
      expect(scenes[2]?.getAttribute('data-mo-active')).toBe('1');

      // Clicking Restart resets elapsed & audio currentTime to 0 and calls audioEl.play() again
      restartBtn.click();
      await Promise.resolve();
      expect(curTime).toBe(0);
      expect(playSpy).toHaveBeenCalledTimes(callsBeforeJump + 1);
      expect(scenes[0]?.getAttribute('data-mo-active')).toBe('1');

      // Space directly on stage pauses playback
      stage.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      expect(toggleBtn.getAttribute('data-mo-playing')).toBe('0');
    } finally {
      host.remove();
    }
  });

  it('keeps visual playback alive when loadedmetadata arrives after jumping past short audio and aborts pending play()', async () => {
    vi.useFakeTimers();
    const spec = {
      title: 'Delayed Metadata Spec',
      audioFileId: 'file_delayed_meta',
      scenes: [
        { label: 'One', headline: 'Scene one', durationSec: 6 },
        { label: 'Two', headline: 'Scene two', durationSec: 6 },
        { label: 'Three', headline: 'Scene three', durationSec: 6 },
      ],
    };
    const rawHtml = `<!doctype html><html><body><main class="page pharos-editorial"><h1>Delayed</h1><figure data-pharos-motion="brief"><script type="application/json">${JSON.stringify(spec)}</script></figure></main><script>/* custom bridge: pharos:open-file pharos:height */</script></body></html>`;
    const compiled = withPharosFrameStyle(normalizeVisualReportHtml(rawHtml, 'Delayed'));
    const runtimeMatch = compiled.match(
      /<script[^>]*data-pharos-media-runtime="1"[^>]*>([\s\S]*?)<\/script>/i,
    );
    const bodyMatch = compiled.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    const host = document.createElement('div');
    host.innerHTML = bodyMatch![1]!;
    document.body.appendChild(host);

    try {
      const audioEl = host.querySelector('[data-mo-audio="1"]') as HTMLAudioElement;
      let durationVal = Number.NaN;
      let curTime = 0;
      let isPaused = true;
      let rejectPendingPlay: ((err: Error) => void) | null = null;
      const playSpy = vi.fn(
        () =>
          new Promise<void>((_resolve, reject) => {
            isPaused = false;
            rejectPendingPlay = reject;
          }),
      );
      const pauseSpy = vi.fn(() => {
        isPaused = true;
        if (rejectPendingPlay) {
          const rej = rejectPendingPlay;
          rejectPendingPlay = null;
          rej(new Error('AbortError: paused while play pending'));
        }
      });
      Object.defineProperties(audioEl, {
        duration: { configurable: true, get: () => durationVal },
        currentTime: {
          configurable: true,
          get: () => curTime,
          set: (v: number) => {
            curTime = v;
          },
        },
        paused: { configurable: true, get: () => isPaused },
        ended: { configurable: true, get: () => false },
        play: { configurable: true, value: playSpy },
        pause: { configurable: true, value: pauseSpy },
      });

      new Function(runtimeMatch![1]!)();

      const toggleBtn = host.querySelector('[data-mo-toggle="1"]') as HTMLButtonElement;
      const chapters = Array.from(host.querySelectorAll('[data-mo-jump]')) as HTMLButtonElement[];
      const scenes = Array.from(host.querySelectorAll('[data-mo-scene]')) as HTMLElement[];

      // Jump to chapter 3 (12s) BEFORE audio metadata loads, then click Play
      chapters[2]!.click();
      toggleBtn.click();
      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(toggleBtn.getAttribute('data-mo-playing')).toBe('1');

      // Metadata now arrives showing narration is only 6s -> pauses audio (aborting pending play() promise)
      durationVal = 6;
      audioEl.dispatchEvent(new Event('loadedmetadata'));
      await Promise.resolve();
      await Promise.resolve();

      // Visual playback MUST remain active despite the aborted play() promise and finish to 18s cleanly
      expect(pauseSpy).toHaveBeenCalledTimes(1);
      expect(toggleBtn.getAttribute('data-mo-playing')).toBe('1');
      expect(scenes[2]?.getAttribute('data-mo-active')).toBe('1');

      // Speed dropdown opens, switches rate to 1.5x (accelerating visual timer), closes, and restores focus to trigger
      const menuBtn = host.querySelector('[data-mo-menu-btn="1"]') as HTMLButtonElement;
      const menuEl = host.querySelector('[data-mo-menu="1"]') as HTMLElement;
      expect(menuBtn).toBeTruthy();
      expect(menuEl.getAttribute('role')).toBe('group');
      expect(menuBtn.hasAttribute('aria-haspopup')).toBe(false);
      expect(menuBtn.getAttribute('aria-controls')).toBe(menuEl.id);
      expect(menuEl.hidden).toBe(true);
      menuBtn.click();
      expect(menuEl.hidden).toBe(false);
      const rate15Btn = menuEl.querySelector('[data-mo-rate="1.5"]') as HTMLButtonElement;
      rate15Btn.focus();
      rate15Btn.click();
      expect(menuEl.hidden).toBe(true);
      expect(document.activeElement).toBe(menuBtn);
      expect(menuBtn.getAttribute('data-mo-has-custom')).toBe('1');

      vi.advanceTimersByTime(4200);
      expect(toggleBtn.getAttribute('data-mo-playing')).toBe('0');
      expect(scenes[2]?.getAttribute('data-mo-active')).toBe('1');
    } finally {
      host.remove();
    }
  });

  it('skins Impulse v1.4 players into Swiss chrome, collapses developer options, formats chapters, and retrofits button-only reference strips', async () => {
    const sampleHtml = `<!doctype html><html><body><main class="page pharos-editorial">
      <h1>Impulse &amp; Citation Test</h1>
      <section class="sec" data-section="Explainer" data-pharos-impulse="1">
        <div class="outer-video-wrap">
        <div class="impv14dm-wrap" id="impv14dm_wrap" tabindex="0">
          <div class="impv14dm-tb">
            <button type="button" class="impv14dm-btn" data-impv14dm-vp="auto">Auto</button>
            <button type="button" class="impv14dm-btn active" data-impv14dm-vp="desktop">Desktop 16:9</button>
            <button type="button" class="impv14dm-btn active" id="impv14dm_sfxBtn">SFX: On</button>
            <button type="button" class="impv14dm-btn" id="impv14dm_xrayBtn">Toggle Live DOM X-Ray</button>
            <span class="impv14dm-vbadge hot">Vibe: doomscroll</span>
          </div>
          <div id="impv14dm_frame" class="impv14dm-frame desktop">
            <div id="impv14dm_stage"></div>
            <svg id="impv14dm_xray" class="impv14dm-xray"></svg>
            <div id="impv14dm_hud" class="impv14dm-hud">Impulse · Desktop 16:9 · Beat 1/6</div>
          </div>
          <div class="impv14dm-ctrl">
            <button type="button" class="impv14dm-btn active" id="impv14dm_play">Play</button>
            <button type="button" class="impv14dm-btn" id="impv14dm_rate">1x</button>
            <input type="range" id="impv14dm_scrub" class="impv14dm-scrub" min="0" max="60" value="0" />
            <span class="impv14dm-time" id="impv14dm_time">0:00 / 1:00</span>
          </div>
          <div class="impv14dm-scenes" id="impv14dm_scenes"></div>
          <div class="impv14dm-meta">Impulse v1.4.0 · Leaks: 0/12</div>
        </div>
        </div>
      </section>
      <p id="ref-only">
        <button type="button" data-file-id="f1">Pharos Cloud Terms of Service (Draft).md</button>
        <button type="button" data-file-id="f2">Pharos Cloud Hosted Privacy Policy (Draft).md</button>
        <button type="button" data-file-id="f3">AI-Connector (MCP) &amp; Subprocessor Disclosure (Draft).md</button>
      </p>
      <p id="ref-labeled">
        <strong>Sources:</strong>
        <button type="button" data-file-id="f1">Terms.md</button>
        <button type="button" data-item-id="itm_1">Launch Gate</button>
      </p>
      <div id="ref-hidden" style="display:none">
        <button type="button" data-file-id="f1">Hidden A</button>
        <button type="button" data-file-id="f2">Hidden B</button>
      </div>
      <div id="ref-checkbox-label">
        <label><input type="checkbox" /> Compare</label>
        <button type="button" data-file-id="f1">A.md</button>
        <button type="button" data-file-id="f2">B.md</button>
      </div>
      <p id="prose-inline">
        Compare <button type="button" data-file-id="f1">Terms.md</button> with <button type="button" data-file-id="f2">Privacy.md</button> before signing.
      </p>
    </main></body></html>`;

    const normalized = normalizeVisualReportHtml(sampleHtml, 'Impulse & Citation Test');
    const runtimeMatch = normalized.match(/<script[^>]*data-pharos-bridge="1"[^>]*>([\s\S]*?)<\/script>/i);
    expect(runtimeMatch).toBeTruthy();

    const host = document.createElement('div');
    const bodyMatch = normalized.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    host.innerHTML = bodyMatch![1]!.replace(/<script\b[\s\S]*?<\/script>/gi, '');
    document.body.appendChild(host);

    try {
      // Simulate Impulse populating chapter buttons and wiring click handlers before bridge runs
      const scenesEl = host.querySelector('#impv14dm_scenes') as HTMLElement;
      const xrayBtn = host.querySelector('#impv14dm_xrayBtn') as HTMLButtonElement;
      const sfxBtn = host.querySelector('#impv14dm_sfxBtn') as HTMLButtonElement;
      const playBtn = host.querySelector('#impv14dm_play') as HTMLButtonElement;
      const rateBtn = host.querySelector('#impv14dm_rate') as HTMLButtonElement;
      const scrubEl = host.querySelector('#impv14dm_scrub') as HTMLInputElement;
      const clickedChapters: number[] = [];
      // Simulate Impulse's default boot seek(0.45) and oninput timeline binding
      const seekHistory: number[] = [];
      scrubEl.value = '0.45';
      scrubEl.oninput = () => seekHistory.push(Number(scrubEl.value));
      const rawLabels = [
        '1. Memory Wall [editorial-poster]',
        '02 · 128K Context Growth [depth-cutaway]',
        '10 – 20 ms latency [canvas-sim]',
        'Revenue [USD]',
        '5) Throughput Gain [spatial-atlas]',
      ];
      rawLabels.forEach((lbl, idx) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = idx === 0 ? 'impv14dm-sc active' : 'impv14dm-sc';
        b.textContent = lbl;
        b.onclick = () => clickedChapters.push(idx);
        scenesEl.appendChild(b);
      });
      xrayBtn.onclick = () => xrayBtn.classList.toggle('active');
      sfxBtn.onclick = () => {
        const next = !sfxBtn.classList.contains('active');
        sfxBtn.classList.toggle('active', next);
        sfxBtn.textContent = next ? 'SFX: On' : 'SFX: Off';
      };
      const rates = [1, 1.25, 1.5, 0.75];
      let rateIdx = 0;
      rateBtn.onclick = () => {
        rateIdx = (rateIdx + 1) % rates.length;
        rateBtn.textContent = `${rates[rateIdx]}x`;
      };
      playBtn.onclick = () => {
        playBtn.textContent = playBtn.textContent === 'Play' ? 'Pause' : 'Play';
      };
      // Real Impulse wrapper keyboard listener (intercepts Space, arrows, and 1-9 unless stopped by Options/drawer)
      let wrapShortcutCount = 0;
      const wrapEl = host.querySelector('#impv14dm_wrap') as HTMLElement;
      wrapEl.addEventListener('keydown', (ev) => {
        if (ev.code === 'Space' || ev.key === 'ArrowLeft' || ev.key === 'ArrowRight' || /^[1-9]$/.test(ev.key)) {
          ev.preventDefault();
          wrapShortcutCount += 1;
          if (ev.code === 'Space') playBtn.click();
        }
      });
      const autoVpBtn = host.querySelector('[data-impv14dm-vp="auto"]') as HTMLButtonElement;
      const desktopVpBtn = host.querySelector('[data-impv14dm-vp="desktop"]') as HTMLButtonElement;
      autoVpBtn.onclick = () => {
        autoVpBtn.classList.add('active');
        desktopVpBtn.classList.remove('active');
      };

      // Reset bridge guard in shared JSDOM window before executing
      delete (window as unknown as Record<string, unknown>).__pharosBridgeReady;
      new Function(runtimeMatch![1]!)();

      const wrap = host.querySelector('#impv14dm_wrap') as HTMLElement;
      expect(wrap.getAttribute('data-pharos-player-skinned')).toBe('1');
      // Impulse's 0.45s thumbnail seek is reset back to 0:00 cleanly so the cursor starts flush at 00:00
      expect(scrubEl.value).toBe('0');
      expect(seekHistory).toEqual([0]);
      // Outer .outer-video-wrap must NOT be skinned or double-bind Options
      expect(host.querySelector('.outer-video-wrap')?.hasAttribute('data-pharos-player-skinned')).toBe(false);
      expect(wrap.querySelector('[data-pharos-player-slot="stage"]')?.id).toBe('impv14dm_frame');
      expect(wrap.querySelector('[data-pharos-player-slot="hud"]')?.id).toBe('impv14dm_hud');

      // Developer toolbar, speed controls, & QA meta live inside the overlaid Settings dropdown menu
      const drawer = wrap.querySelector('[data-pharos-player-slot="drawer"]') as HTMLElement;
      expect(drawer).toBeTruthy();
      expect(drawer.hidden).toBe(true);
      expect(drawer.parentElement?.getAttribute('data-pharos-player-slot')).toBe('controls');
      expect(drawer.querySelector('[data-pharos-player-slot="speed-row"]')).toBeTruthy();
      expect(drawer.querySelector('[data-pharos-player-slot="toolbar"]')).toBeTruthy();
      expect(drawer.querySelector('[data-pharos-player-slot="meta"]')).toBeTruthy();
      expect(drawer.querySelector('[data-pharos-player-vibe="1"]')).toBeTruthy();

      // Icon-first controls: disclosure ARIA semantics, natural Tab order (optBtn before drawer), crisp inline SVG symbols
      const optBtn = wrap.querySelector('[data-pharos-player-slot="options"]') as HTMLButtonElement;
      expect(optBtn).toBeTruthy();
      expect(optBtn.querySelector('svg.pharos-pl-ic')).toBeTruthy();
      expect(optBtn.hasAttribute('aria-haspopup')).toBe(false);
      expect(optBtn.getAttribute('aria-expanded')).toBe('false');
      expect(optBtn.getAttribute('aria-controls')).toBe(drawer.id);
      expect(drawer.getAttribute('role')).toBe('group');
      expect(optBtn.nextElementSibling).toBe(drawer);
      expect(wrap.querySelector('[data-impv14dm-vp="desktop"] svg.pharos-pl-ic')).toBeTruthy();
      expect(wrap.querySelector('[data-impv14dm-vp="desktop"]')?.textContent).toBe('16:9');
      expect(desktopVpBtn.getAttribute('aria-pressed')).toBe('true');
      expect(autoVpBtn.getAttribute('aria-pressed')).toBe('false');
      expect(sfxBtn.querySelector('svg.pharos-pl-ic')).toBeTruthy();
      expect(xrayBtn.querySelector('svg.pharos-pl-ic')).toBeTruthy();

      // Pressing Space/arrows/1-9 on Options or inside drawer must NOT bubble to Impulse's wrapper shortcuts
      optBtn.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
      optBtn.click();
      expect(drawer.hidden).toBe(false);
      expect(optBtn.getAttribute('aria-expanded')).toBe('true');
      drawer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      drawer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      drawer.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
      expect(wrapShortcutCount).toBe(0);

      // Switching viewport updates aria-pressed via MutationObserver
      autoVpBtn.click();
      await Promise.resolve();
      expect(autoVpBtn.getAttribute('aria-pressed')).toBe('true');
      expect(desktopVpBtn.getAttribute('aria-pressed')).toBe('false');

      // Speed selector inside dropdown drives Impulse's live rateBtn and marks custom indicator on settings icon
      const speed15Btn = drawer.querySelector('[data-pharos-rate-opt="1.5"]') as HTMLButtonElement;
      expect(speed15Btn).toBeTruthy();
      speed15Btn.click();
      await Promise.resolve();
      expect(rateBtn.textContent).toBe('1.5x');
      expect(speed15Btn.getAttribute('aria-pressed')).toBe('true');
      expect(optBtn.getAttribute('data-pharos-has-custom')).toBe('1');
      expect(drawer.hidden).toBe(false);

      // Toggling SFX preserves icon button and updates aria-pressed cleanly
      expect(sfxBtn.getAttribute('aria-pressed')).toBe('true');
      sfxBtn.click();
      await Promise.resolve();
      expect(sfxBtn.getAttribute('aria-pressed')).toBe('false');
      expect(sfxBtn.querySelector('svg.pharos-pl-ic')).toBeTruthy();

      // Pressing Escape inside dropdown closes it cleanly; clicking outside also closes it
      drawer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(drawer.hidden).toBe(true);
      expect(optBtn.getAttribute('aria-expanded')).toBe('false');
      optBtn.click();
      expect(drawer.hidden).toBe(false);
      document.body.click();
      expect(drawer.hidden).toBe(true);

      // X-Ray button toggles data-pharos-player-xray="1" on wrap (HUD hidden by default)
      expect(wrap.hasAttribute('data-pharos-player-xray')).toBe(false);
      xrayBtn.click();
      await Promise.resolve();
      expect(wrap.getAttribute('data-pharos-player-xray')).toBe('1');
      expect(xrayBtn.getAttribute('aria-pressed')).toBe('true');

      // Play/Pause state mirrors to data-pharos-playing + accessible aria-label
      expect(playBtn.getAttribute('data-pharos-playing')).toBe('0');
      expect(playBtn.getAttribute('aria-label')).toBe('Play');
      playBtn.click();
      await Promise.resolve();
      expect(playBtn.getAttribute('data-pharos-playing')).toBe('1');
      expect(playBtn.getAttribute('aria-label')).toBe('Pause');

      // Chapter buttons strip only matching ordinal & Impulse layout tags while preserving "128K", "10 – 20 ms", "[USD]", & click handlers
      const chBtns = Array.from(scenesEl.querySelectorAll('button')) as HTMLButtonElement[];
      expect(chBtns).toHaveLength(5);
      expect(scenesEl.hasAttribute('data-pharos-pl-cols')).toBe(false);
      expect(chBtns[0]?.getAttribute('data-pharos-layout')).toBe('editorial-poster');
      expect(chBtns[0]?.getAttribute('aria-current')).toBe('step');
      expect(chBtns[0]?.querySelector('.pharos-pl-ch-idx')?.textContent).toBe('01');
      expect(chBtns[0]?.querySelector('.pharos-pl-ch-lab')?.textContent).toBe('Memory Wall');
      expect(chBtns[1]?.querySelector('.pharos-pl-ch-lab')?.textContent).toBe('128K Context Growth');
      expect(chBtns[2]?.querySelector('.pharos-pl-ch-lab')?.textContent).toBe('10 – 20 ms latency');
      expect(chBtns[3]?.querySelector('.pharos-pl-ch-lab')?.textContent).toBe('Revenue [USD]');
      chBtns[2]?.click();
      expect(clickedChapters).toEqual([2]);

      // Prepending a 6th chapter dynamically triggers MutationObserver -> reconciles all indices + 2-column grid
      const prependedBtn = document.createElement('button');
      prependedBtn.type = 'button';
      prependedBtn.className = 'impv14dm-sc';
      prependedBtn.textContent = '1. Opening Hook [editorial-poster]';
      scenesEl.insertBefore(prependedBtn, scenesEl.firstChild);
      await Promise.resolve();
      expect(scenesEl.getAttribute('data-pharos-pl-cols')).toBe('2');
      expect(prependedBtn.querySelector('.pharos-pl-ch-idx')?.textContent).toBe('01');
      expect(prependedBtn.querySelector('.pharos-pl-ch-lab')?.textContent).toBe('Opening Hook');
      expect(chBtns[0]?.querySelector('.pharos-pl-ch-idx')?.textContent).toBe('02');

      // Button-only reference rows get data-pharos-ref-row="1", while hidden/checkbox-label/prose rows do NOT
      const refOnly = host.querySelector('#ref-only') as HTMLElement;
      expect(refOnly.getAttribute('data-pharos-ref-row')).toBe('1');
      expect(refOnly.querySelector('button[data-file-id="f1"]')?.getAttribute('title')).toBe(
        'Pharos Cloud Terms of Service (Draft).md',
      );
      const refLabeled = host.querySelector('#ref-labeled') as HTMLElement;
      expect(refLabeled.getAttribute('data-pharos-ref-row')).toBe('1');
      expect(refLabeled.querySelector('strong')?.getAttribute('data-pharos-ref-label')).toBe('1');
      expect(host.querySelector('#ref-hidden')?.hasAttribute('data-pharos-ref-row')).toBe(false);
      expect(host.querySelector('#ref-checkbox-label')?.hasAttribute('data-pharos-ref-row')).toBe(false);
      const proseInline = host.querySelector('#prose-inline') as HTMLElement;
      expect(proseInline.hasAttribute('data-pharos-ref-row')).toBe(false);
    } finally {
      host.remove();
      delete (window as unknown as Record<string, unknown>).__pharosBridgeReady;
    }
  });

  it('closes sibling player dropdowns when opening another and falls back cleanly on non-standard rate cycles', async () => {
    const dualHtml = `<!doctype html><html><body><main class="page pharos-editorial">
      <h1>Dual Player Test</h1>
      <div class="impA-wrap" id="impA_wrap" tabindex="0">
        <div id="impA_frame" class="impA-frame desktop"><div id="impA_stage"></div></div>
        <div class="impA-ctrl">
          <button type="button" id="impA_play">Play</button>
          <button type="button" id="impA_rate">1x</button>
          <input type="range" id="impA_scrub" min="0" max="10" value="0" />
          <span id="impA_time">0:00 / 0:10</span>
        </div>
      </div>
      <div class="impB-wrap" id="impB_wrap" tabindex="0">
        <div id="impB_frame" class="impB-frame desktop"><div id="impB_stage"></div></div>
        <div class="impB-ctrl">
          <button type="button" id="impB_play">Play</button>
          <button type="button" id="impB_rate">1x</button>
          <input type="range" id="impB_scrub" min="0" max="10" value="6.8" />
          <span id="impB_time">0:06 / 0:10</span>
        </div>
      </div>
    </main></body></html>`;

    const normalized = normalizeVisualReportHtml(dualHtml, 'Dual Player Test');
    const runtimeMatch = normalized.match(/<script[^>]*data-pharos-bridge="1"[^>]*>([\s\S]*?)<\/script>/i);
    const bodyMatch = normalized.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    const host = document.createElement('div');
    host.innerHTML = bodyMatch![1]!.replace(/<script\b[\s\S]*?<\/script>/gi, '');
    document.body.appendChild(host);

    try {
      // Player A only supports non-standard cycle [1, 1.5, 2] (no 1.25x!)
      const rateA = host.querySelector('#impA_rate') as HTMLButtonElement;
      const customRates = [1, 1.5, 2];
      let idxA = 0;
      rateA.onclick = () => {
        idxA = (idxA + 1) % customRates.length;
        rateA.textContent = `${customRates[idxA]}x`;
      };

      delete (window as unknown as Record<string, unknown>).__pharosBridgeReady;
      new Function(runtimeMatch![1]!)();

      const optA = host.querySelector('#impA_wrap [data-pharos-player-slot="options"]') as HTMLButtonElement;
      const drawerA = host.querySelector('#impA_wrap [data-pharos-player-slot="drawer"]') as HTMLElement;
      const optB = host.querySelector('#impB_wrap [data-pharos-player-slot="options"]') as HTMLButtonElement;
      const drawerB = host.querySelector('#impB_wrap [data-pharos-player-slot="drawer"]') as HTMLElement;

      expect(drawerA.id).not.toBe(drawerB.id);
      // Explicit non-zero default timestamp slider (value="6.8") stays untouched
      expect((host.querySelector('#impB_scrub') as HTMLInputElement).value).toBe('6.8');

      // Opening player A, then opening player B must close player A automatically
      optA.click();
      expect(drawerA.hidden).toBe(false);
      expect(drawerB.hidden).toBe(true);
      optB.click();
      expect(drawerA.hidden).toBe(true);
      expect(drawerB.hidden).toBe(false);

      // Clicking unsupported 1.25x on player A disables 1.25x and keeps native rateBtn visible persistently
      optA.click();
      expect(drawerA.hidden).toBe(false);
      expect(drawerB.hidden).toBe(true);
      expect(rateA.hidden).toBe(true);
      const unsupported125 = drawerA.querySelector('[data-pharos-rate-opt="1.25"]') as HTMLButtonElement;
      unsupported125.click();
      await Promise.resolve();
      expect(unsupported125.disabled).toBe(true);
      expect(rateA.hidden).toBe(false);
      // Native rateBtn stays visible even when cycling back to 1x
      rateA.click();
      await Promise.resolve();
      expect(rateA.hidden).toBe(false);
    } finally {
      host.remove();
      delete (window as unknown as Record<string, unknown>).__pharosBridgeReady;
    }
  });

  it('renders Impulse v1.5 responsive 16:9 / 9:16 cover thumbnails, survives 0:00 cursor reset, dismisses cleanly, and blocks unsafe URLs', async () => {
    // 1. Mobile-only fallback works in Library preview extractor, even when desktop attr is empty or unsafe
    expect(
      inspectReportMediaPreview(
        '<section data-pharos-impulse="1" data-pharos-poster-mobile="/api/files/file_m916/content"></section>',
      ).posterSrc,
    ).toBe('/api/files/file_m916/content');
    expect(
      inspectReportMediaPreview(
        '<section data-pharos-impulse="1" data-pharos-poster="" data-pharos-poster-mobile="/api/files/file_m916_empty/content"></section>',
      ).posterSrc,
    ).toBe('/api/files/file_m916_empty/content');
    expect(
      inspectReportMediaPreview(
        '<section data-pharos-impulse="1" data-pharos-poster="javascript:alert(1)" data-pharos-poster-mobile="/api/files/file_m916_safe/content"></section>',
      ).posterSrc,
    ).toBe('/api/files/file_m916_safe/content');

    // 2. Runtime cover thumbnail overlay behavior across single & multi-player scenarios
    const html = `<!doctype html><html><body><main class="page pharos-editorial">
      <h1>Impulse v1.5 Cover Tests</h1>
      <section data-pharos-impulse="1" data-pharos-poster="/api/files/file_desk_16x9/content" data-pharos-poster-mobile="/api/files/file_mob_9x16/content">
        <div class="imp1-wrap" id="imp1_wrap" tabindex="0">
          <div id="imp1_frame" class="imp1-frame desktop"><div id="imp1_stage"></div></div>
          <div class="imp1-ctrl">
            <button type="button" id="imp1_play">Play</button>
            <input type="range" id="imp1_scrub" min="0" max="60" value="0" />
            <span id="imp1_time">0:00 / 1:00</span>
          </div>
        </div>
      </section>
      <section data-pharos-impulse="1" data-pharos-poster="/api/files/file_scrub_desk/content">
        <div class="imp2-wrap" id="imp2_wrap" tabindex="0">
          <div id="imp2_frame" class="imp2-frame desktop"><div id="imp2_stage"></div></div>
          <div class="imp2-ctrl">
            <button type="button" id="imp2_play">Play</button>
            <input type="range" id="imp2_scrub" min="0" max="60" value="0" />
          </div>
          <div id="imp2_scenes" class="imp2-scenes"><button type="button">1. Hook</button></div>
        </div>
      </section>
      <section data-pharos-impulse="1" data-pharos-poster="/api/files/file_fb_desk/content" data-pharos-poster-mobile="/api/files/file_fb_mob/content">
        <div class="imp3-wrap" id="imp3_wrap" tabindex="0">
          <div id="imp3_frame" class="imp3-frame mobile"><div id="imp3_stage"></div></div>
          <div class="imp3-ctrl">
            <button type="button" id="imp3_play">Play</button>
            <input type="range" id="imp3_scrub" min="0" max="60" value="0" />
          </div>
        </div>
      </section>
      <section data-pharos-impulse="1" data-pharos-poster="javascript:alert(1)" data-pharos-poster-mobile="data:image/svg+xml;base64,PHN2Zy8+">
        <div class="imp4-wrap" id="imp4_wrap" tabindex="0">
          <div id="imp4_frame" class="imp4-frame desktop"><div id="imp4_stage"></div></div>
          <div class="imp4-ctrl">
            <button type="button" id="imp4_play">Play</button>
            <input type="range" id="imp4_scrub" min="0" max="60" value="0" />
          </div>
        </div>
      </section>
      <section data-pharos-poster="/api/files/file_shared_section_desk/content">
        <div class="imp5a-wrap" id="imp5a_wrap" tabindex="0" data-pharos-poster-mobile="/api/files/file_5a_mob/content">
          <div id="imp5a_frame" class="imp5a-frame desktop"><div id="imp5a_stage"></div></div>
          <div class="imp5a-ctrl">
            <button type="button" id="imp5a_play">Play</button>
            <input type="range" id="imp5a_scrub" min="0" max="60" value="0" />
          </div>
        </div>
        <div class="imp5b-wrap" id="imp5b_wrap" tabindex="0">
          <div id="imp5b_frame" class="imp5b-frame desktop"><div id="imp5b_stage"></div></div>
          <div class="imp5b-ctrl">
            <button type="button" id="imp5b_play">Play</button>
            <input type="range" id="imp5b_scrub" min="0" max="60" value="0" />
          </div>
        </div>
      </section>
    </main></body></html>`;

    const normalized = normalizeVisualReportHtml(html, 'Impulse v1.5 Cover Tests');
    const runtimeMatch = normalized.match(/<script[^>]*data-pharos-bridge="1"[^>]*>([\s\S]*?)<\/script>/i);
    const bodyMatch = normalized.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    const host = document.createElement('div');
    host.innerHTML = bodyMatch![1]!.replace(/<script\b[\s\S]*?<\/script>/gi, '');
    document.body.appendChild(host);

    try {
      // Simulate Impulse booting with clock.seek(0.45) + Space wrapper shortcut on player 1
      const scrub1 = host.querySelector('#imp1_scrub') as HTMLInputElement;
      scrub1.value = '0.45';
      let play1Count = 0;
      const play1 = host.querySelector('#imp1_play') as HTMLButtonElement;
      const wrap1 = host.querySelector('#imp1_wrap') as HTMLElement;
      play1.addEventListener('click', () => {
        play1Count += 1;
        play1.textContent = play1Count % 2 === 1 ? 'Pause' : 'Play';
      });
      wrap1.addEventListener('keydown', (ev) => {
        if (ev.code === 'Space' || ev.key === ' ') play1.click();
      });

      delete (window as unknown as Record<string, unknown>).__pharosBridgeReady;
      new Function(runtimeMatch![1]!)();

      // Player 1: resetInitialCursor snapped scrub 0.45 -> 0 WITHOUT dismissing the cover!
      expect(scrub1.value).toBe('0');
      const cover1 = host.querySelector('#imp1_frame [data-pharos-player-slot="cover"]') as HTMLButtonElement;
      const img1 = cover1.querySelector('img') as HTMLImageElement;
      expect(cover1).toBeTruthy();
      expect(cover1.hidden).toBe(false);
      expect(img1.getAttribute('src')).toBe('/api/files/file_desk_16x9/content');
      expect(cover1.getAttribute('data-pharos-cover-variant')).toBe('desktop');

      // Tabbing through scrubber must NOT dismiss the cover
      scrub1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      scrub1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(cover1.hidden).toBe(false);

      // Switching frame class desktop -> mobile swaps cover image live to 9:16 thumbnail!
      const frame1 = host.querySelector('#imp1_frame') as HTMLElement;
      frame1.className = 'imp1-frame mobile';
      await Promise.resolve();
      expect(img1.getAttribute('src')).toBe('/api/files/file_mob_9x16/content');
      expect(cover1.getAttribute('data-pharos-cover-variant')).toBe('mobile');

      // Switching back to desktop restores 16:9 thumbnail
      frame1.className = 'imp1-frame desktop';
      await Promise.resolve();
      expect(img1.getAttribute('src')).toBe('/api/files/file_desk_16x9/content');

      // Pressing Space while cover1 has focus triggers Play EXACTLY ONCE (no double toggle) and moves focus to play1
      cover1.focus();
      expect(document.activeElement).toBe(cover1);
      cover1.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
      expect(cover1.hidden).toBe(true);
      expect(cover1.getAttribute('data-pharos-cover-hidden')).toBe('1');
      expect(play1Count).toBe(1);
      expect(document.activeElement).toBe(play1);

      // Player 2: ArrowRight while focused on cover dismisses cover AND restores focus to play2
      const cover2 = host.querySelector('#imp2_frame [data-pharos-player-slot="cover"]') as HTMLButtonElement;
      const play2 = host.querySelector('#imp2_play') as HTMLButtonElement;
      expect(cover2.hidden).toBe(false);
      cover2.focus();
      cover2.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      expect(cover2.hidden).toBe(true);
      expect(document.activeElement).toBe(play2);

      // Player 3 (mobile start): mobile image error falls back to desktop URL, then final error dismisses cover & restores focus
      const cover3 = host.querySelector('#imp3_frame [data-pharos-player-slot="cover"]') as HTMLButtonElement;
      const img3 = cover3.querySelector('img') as HTMLImageElement;
      const play3 = host.querySelector('#imp3_play') as HTMLButtonElement;
      expect(img3.getAttribute('src')).toBe('/api/files/file_fb_mob/content');
      cover3.focus();
      img3.dispatchEvent(new Event('error'));
      expect(cover3.hidden).toBe(false);
      expect(img3.getAttribute('src')).toBe('/api/files/file_fb_desk/content');
      img3.dispatchEvent(new Event('error'));
      expect(cover3.hidden).toBe(true);
      expect(document.activeElement).toBe(play3);

      // Player 4: unsafe javascript: and data:image/svg+xml URLs are completely rejected (no cover rendered)
      expect(host.querySelector('#imp4_frame [data-pharos-player-slot="cover"]')).toBeNull();

      // Player 5a & 5b inside shared multi-player section: 5a uses ONLY its own mobile poster (never mixes section desktop), 5b inherits nothing
      const img5a = host.querySelector('#imp5a_frame [data-pharos-player-slot="cover"] img') as HTMLImageElement;
      expect(img5a.getAttribute('src')).toBe('/api/files/file_5a_mob/content');
      expect(host.querySelector('#imp5b_frame [data-pharos-player-slot="cover"]')).toBeNull();
    } finally {
      host.remove();
      delete (window as unknown as Record<string, unknown>).__pharosBridgeReady;
    }
  });

  it('wires Chart / Table / Sources switcher in both standard-bridge and custom-bridge compiled reports', () => {
    const rawReport = `<!doctype html><html><head><title>Chart Switcher</title></head><body>
      <main class="page pharos-editorial">
        <h1>Latency drop</h1>
        <figure data-pharos-chart="bar">
          <script type="application/json">{
            "title": "P95 Latency",
            "orientation": "horizontal",
            "suffix": "ms",
            "items": [
              { "label": "Before", "value": 240 },
              { "label": "After", "value": 45, "tone": "accent" }
            ],
            "sources": [{ "fileId": "file_latency_csv", "label": "Latency CSV" }]
          }</script>
          <figcaption>FIG. 1 · P95 drop</figcaption>
        </figure>
      </main>
    </body></html>`;

    const customBridgeReport = rawReport.replace(
      '</body>',
      '<script>window.parent.postMessage({ type: "pharos:height" }, "*"); window.parent.postMessage({ type: "pharos:open-file" }, "*");</script></body>',
    );

    for (const [label, sourceHtml, scriptRe] of [
      [
        'standard bridge',
        withPharosFrameStyle(normalizeVisualReportHtml(rawReport, 'Chart Switcher')),
        /<script\b[^>]*data-pharos-bridge="1"[^>]*>([\s\S]*?)<\/script>/i,
      ],
      [
        'custom bridge standalone media runtime',
        withPharosFrameStyle(normalizeVisualReportHtml(customBridgeReport, 'Chart Switcher')),
        /<script\b[^>]*data-pharos-media-runtime="1"[^>]*>([\s\S]*?)<\/script>/i,
      ],
    ] as const) {
      const runtimeMatch = scriptRe.exec(sourceHtml);
      expect(runtimeMatch, `${label} missing runtime script`).toBeTruthy();
      const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(sourceHtml);
      const host = document.createElement('div');
      host.innerHTML = bodyMatch![1]!.replace(/<script\b[\s\S]*?<\/script>/gi, '');
      document.body.appendChild(host);
      try {
        delete (window as unknown as Record<string, unknown>).__pharosBridgeReady;
        new Function(runtimeMatch![1]!)();

        const chartTab = host.querySelector('[data-ch-tab="chart"]') as HTMLButtonElement;
        const tableTab = host.querySelector('[data-ch-tab="table"]') as HTMLButtonElement;
        const sourcesTab = host.querySelector('[data-ch-tab="sources"]') as HTMLButtonElement;
        const chartPanel = host.querySelector('[data-ch-panel="chart"]') as HTMLElement;
        const tablePanel = host.querySelector('[data-ch-panel="table"]') as HTMLElement;
        const sourcesPanel = host.querySelector('[data-ch-panel="sources"]') as HTMLElement;

        expect(chartPanel.hidden, `${label} initial chart`).toBe(false);
        expect(tablePanel.hidden, `${label} initial table`).toBe(true);
        expect(sourcesPanel.hidden, `${label} initial sources`).toBe(true);

        tableTab.click();
        expect(chartPanel.hidden).toBe(true);
        expect(tablePanel.hidden).toBe(false);
        expect(tableTab.getAttribute('aria-selected')).toBe('true');
        expect(tablePanel.textContent).toContain('240ms');

        // Keyboard ArrowRight from Table moves cleanly to Sources
        tableTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        expect(sourcesPanel.hidden).toBe(false);
        expect(tablePanel.hidden).toBe(true);
        expect(sourcesTab.getAttribute('aria-selected')).toBe('true');
        expect(sourcesPanel.querySelector('[data-file-id="file_latency_csv"]')).toBeTruthy();

        // Click back to Chart
        chartTab.click();
        expect(chartPanel.hidden).toBe(false);
        expect(sourcesPanel.hidden).toBe(true);
      } finally {
        host.remove();
        delete (window as unknown as Record<string, unknown>).__pharosBridgeReady;
      }
    }
  });
});
