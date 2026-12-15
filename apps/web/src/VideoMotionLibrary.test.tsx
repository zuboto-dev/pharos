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

      vi.advanceTimersByTime(6200);
      expect(toggleBtn.getAttribute('data-mo-playing')).toBe('0');
      expect(scenes[2]?.getAttribute('data-mo-active')).toBe('1');
    } finally {
      host.remove();
    }
  });
});
