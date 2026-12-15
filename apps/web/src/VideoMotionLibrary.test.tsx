import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import { normalizeVisualReportHtml, type PharosDocument, type WorkspaceData } from '@pharos/schema';
import { inspectReportMediaPreview, reportPictureDoc } from './components/DecisionPicture';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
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
});
