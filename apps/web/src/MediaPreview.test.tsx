import { cleanup, fireEvent, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { AttachedFile } from '@pharos/schema';
import { FilePreviewContent } from './components/FilePreviewDrawer';
import { SourceFileModal } from './components/SourceFileModal';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { classifySourceFile, isTextKind, sourceKindLabel } from './lib/sourceFileViewer';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const baseFile: AttachedFile = {
  id: 'file_demo_mp4',
  projectId: INITIAL_WORKSPACE.projects[0]!.id,
  name: 'attention_preview.mp4',
  folder: 'Demos',
  fileType: 'video',
  mimeType: 'video/mp4',
  sizeLabel: '5.0 MB',
  hasContent: true,
  certainty: 'confirmed',
  summary: '30fps 9x16 educational video clip',
  previewSections: [],
  updatedAt: '2026-12-11T18:00:00.000Z',
};

describe('Video and audio media preview support', () => {
  it('classifies video and audio files by MIME, extension, and fileType', () => {
    expect(classifySourceFile({ name: 'clip.mp4', mimeType: 'video/mp4', fileType: 'document' })).toBe('video');
    expect(classifySourceFile({ name: 'clip.webm', mimeType: undefined, fileType: 'document' })).toBe('video');
    expect(classifySourceFile({ name: 'clip', mimeType: undefined, fileType: 'video' })).toBe('video');
    expect(classifySourceFile({ name: 'voice.mp3', mimeType: 'audio/mpeg', fileType: 'document' })).toBe('audio');
    expect(classifySourceFile({ name: 'voice.wav', mimeType: undefined, fileType: 'document' })).toBe('audio');
    expect(classifySourceFile({ name: 'voice', mimeType: undefined, fileType: 'audio' })).toBe('audio');
    expect(isTextKind('video')).toBe(false);
    expect(isTextKind('audio')).toBe(false);
    expect(sourceKindLabel('video')).toBe('Video');
    expect(sourceKindLabel('audio')).toBe('Audio');
  });

  it('renders an inline video player in FilePreviewContent and full player in SourceFileModal', () => {
    const ws = { ...INITIAL_WORKSPACE, files: [...INITIAL_WORKSPACE.files, baseFile] };
    const { container } = render(
      <MemoryRouter>
        <WorkspaceProvider initialData={ws} initialConnectionMode="server">
          <FilePreviewContent file={baseFile} />
        </WorkspaceProvider>
      </MemoryRouter>,
    );

    const inlineVideo = container.querySelector<HTMLVideoElement>('[data-file-video]');
    expect(inlineVideo).toBeTruthy();
    expect(inlineVideo!.getAttribute('src')).toBe('/api/files/file_demo_mp4/content');
    expect(inlineVideo!.controls).toBe(true);

    const modal = render(
      <SourceFileModal
        file={baseFile}
        contentUrl="/api/files/file_demo_mp4/content"
        onClose={() => {}}
      />,
    );
    const modalVideo = modal.baseElement.querySelector<HTMLVideoElement>('[data-source-video]');
    expect(modalVideo).toBeTruthy();
    expect(modalVideo!.getAttribute('src')).toBe('/api/files/file_demo_mp4/content');

    // Graceful fallback if browser cannot play codec
    fireEvent.error(modalVideo!);
    expect(modal.baseElement.textContent).toContain('This video could not be played in this browser');
  });

  it('renders an inline audio player and modal audio player', () => {
    const audioFile: AttachedFile = {
      ...baseFile,
      id: 'file_demo_mp3',
      name: 'narration.mp3',
      fileType: 'audio',
      mimeType: 'audio/mpeg',
    };
    const ws = { ...INITIAL_WORKSPACE, files: [...INITIAL_WORKSPACE.files, audioFile] };
    const { container } = render(
      <MemoryRouter>
        <WorkspaceProvider initialData={ws} initialConnectionMode="server">
          <FilePreviewContent file={audioFile} />
        </WorkspaceProvider>
      </MemoryRouter>,
    );
    expect(container.querySelector('[data-file-audio]')?.getAttribute('src')).toBe(
      '/api/files/file_demo_mp3/content',
    );

    const modal = render(
      <SourceFileModal
        file={audioFile}
        contentUrl="/api/files/file_demo_mp3/content"
        onClose={() => {}}
      />,
    );
    expect(modal.baseElement.querySelector('[data-source-audio]')?.getAttribute('src')).toBe(
      '/api/files/file_demo_mp3/content',
    );
  });
});
