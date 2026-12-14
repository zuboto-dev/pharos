import { Maximize2, Trash2, X } from 'lucide-react';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { computeConnections, type AttachedFile } from '@pharos/schema';
import { certaintyMeta, formatShortDate } from '../lib/theme';
import { useOwnerActions } from '../state/ownerActions';
import { useWorkspace } from '../state/workspace';
import { ConnectedStrip } from './ConnectedStrip';
import { CopyReferenceButton } from './CopyReferenceButton';
import { DeleteThingConfirm } from './OwnerMenu';
import { classifySourceFile } from '../lib/sourceFileViewer';
import { FileTypeIcon } from './FileTypeIcon';
import { SourceLocation } from './SourceLocation';
import { SourceFileModal } from './SourceFileModal';
import { ThinBar } from './WorkingSign';

export { FileTypeIcon };

/**
 * A page can show file previews in its own panel instead of the drawer: inside this provider,
 * every "open file" click calls `open` (the project page shows the file beside its map).
 */
const FileOpenContext = createContext<((fileId: string) => void) | null>(null);

export function FileOpenProvider({
  open,
  children,
}: {
  open: (fileId: string) => void;
  children: ReactNode;
}) {
  return <FileOpenContext.Provider value={open}>{children}</FileOpenContext.Provider>;
}

/** Opens a file preview where this page shows them: its own panel, or the drawer. */
export function useOpenFile(): (fileId: string) => void {
  const override = useContext(FileOpenContext);
  const { openFilePreview } = useWorkspace();
  return override ?? openFilePreview;
}

/** The file's icon, name, project, topic and size: the top of every file preview. */
export function FilePreviewHeading({ file }: { file: AttachedFile }) {
  const { getProject } = useWorkspace();
  const project = getProject(file.projectId);
  return (
    <div className="flex min-w-0 items-start gap-3">
      <span className="mt-1 inline-flex shrink-0" style={{ color: 'var(--ink)' }}>
        <FileTypeIcon type={file.fileType} className="h-4 w-4" />
      </span>
      <div className="min-w-0">
        <h2 className="break-words text-lead font-bold leading-snug">{file.name}</h2>
        <div
          className="mt-0.5 flex flex-wrap items-center gap-3 text-small"
          style={{ color: 'var(--mute)' }}
        >
          {project && <span title="Project">{project.name}</span>}
          <span title="Topic">{file.topic ?? file.folder}</span>
          <span className="tabular" title="Size">
            {file.sizeLabel}
          </span>
        </div>
      </div>
    </div>
  );
}

/** Address of the file's own bytes, when the server holds them. */
export function fileContentUrl(file: AttachedFile, connectionMode: string): string | null {
  return connectionMode === 'server' && file.hasContent
    ? `/api/files/${encodeURIComponent(file.id)}/content`
    : null;
}

/** What a file preview shows under its heading: the same in the drawer and in a page's panel. */
export function FilePreviewContent({
  file,
  onLeave,
  onImageLoaded,
}: {
  file: AttachedFile;
  /** Called when a link inside leaves the preview (a report that uses the file). */
  onLeave?: () => void;
  onImageLoaded?: () => void;
}) {
  const { data, connectionMode } = useWorkspace();
  const cert = certaintyMeta(file.certainty);
  // The reports, tasks and decisions that use this file, from the one connection graph
  const connections = useMemo(
    () => computeConnections(data, { kind: 'file', id: file.id }),
    [data, file.id],
  );
  const contentUrl = fileContentUrl(file, connectionMode);
  // The in-app viewer for the stored file; mounted only while open
  const [viewerOpen, setViewerOpen] = useState(false);
  useEffect(() => setViewerOpen(false), [file.id]);

  return (
    <div className="space-y-5" data-file-preview={file.id}>
      <div className="flex items-center justify-between">
        <span title={cert.hint} className="ph-status" style={{ color: cert.fg }}>
          {cert.label}
        </span>
        <span className="tabular text-small" style={{ color: 'var(--mute)' }}>
          Updated {formatShortDate(file.updatedAt)}
        </span>
      </div>

      <div className="flex min-w-0" data-preview-location>
        <SourceLocation file={file} showPreview={false} />
      </div>

      <p className="text-body leading-relaxed" style={{ color: 'var(--ink)' }}>
        {file.summary}
      </p>

      {contentUrl && classifySourceFile(file) === 'image' && (
        <button
          type="button"
          onClick={() => setViewerOpen(true)}
          aria-label={`Open ${file.name} in the viewer`}
          title={`Open ${file.name} in the viewer`}
          className="block w-full cursor-zoom-in overflow-hidden p-0"
          style={{ background: 'var(--surface-2)' }}
          data-file-thumbnail
        >
          <img
            src={contentUrl}
            alt={file.name}
            onLoad={onImageLoaded}
            onError={onImageLoaded}
            className="max-h-64 w-full object-contain"
          />
        </button>
      )}

      {contentUrl && classifySourceFile(file) === 'video' && (
        <div
          className="overflow-hidden border"
          style={{ borderColor: 'var(--line)', background: 'var(--ink)' }}
          data-file-video-wrap
        >
          <video
            key={contentUrl}
            src={contentUrl}
            controls
            playsInline
            preload="metadata"
            className="block max-h-72 w-full object-contain"
            data-file-video
          />
        </div>
      )}

      {contentUrl && classifySourceFile(file) === 'audio' && (
        <div
          className="border p-3"
          style={{ borderColor: 'var(--line)', background: 'var(--surface-2)' }}
          data-file-audio-wrap
        >
          <audio
            key={contentUrl}
            src={contentUrl}
            controls
            preload="metadata"
            className="block w-full"
            data-file-audio
          />
        </div>
      )}

      {contentUrl && (
        <button
          type="button"
          onClick={() => setViewerOpen(true)}
          className="inline-flex h-ctl cursor-pointer items-center gap-1.5 rounded-ctl px-3 text-body font-semibold transition hover:opacity-90"
          style={{ background: 'var(--ink)', color: 'var(--bg)' }}
          data-open-file
        >
          <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
          Open file
        </button>
      )}

      {contentUrl && viewerOpen && (
        <SourceFileModal
          key={file.id}
          file={file}
          contentUrl={contentUrl}
          onClose={() => setViewerOpen(false)}
        />
      )}

      {file.previewSections.map((section) => (
        <div key={section.heading}>
          <div className="ph-heading mb-1.5">{section.heading}</div>
          <div
            className="divide-y divide-[var(--line)] border-t border-b"
            style={{ borderColor: 'var(--ink)' }}
          >
            {section.rows.map((row) => (
              <div
                key={row.label}
                className="flex items-center justify-between gap-3 py-2 text-body"
              >
                <span style={{ color: 'var(--mute)' }}>{row.label}</span>
                <div className="flex items-center gap-2 text-right font-normal">
                  <span className="tabular">{row.value}</span>
                  {row.badge && (
                    <span
                      className="ph-status"
                      style={{ color: /pending|needs|low/i.test(row.badge) ? 'var(--ink)' : 'var(--mute)' }}
                    >
                      {row.badge}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}

      <ConnectedStrip connections={connections} layout="list" surface="file" onLeave={onLeave} />

    </div>
  );
}

export function FilePreviewDrawer() {
  const { previewFileId, closeFilePreview, getFile, connectionMode } = useWorkspace();
  const { removeFile } = useOwnerActions();
  const [imageLoaded, setImageLoaded] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    setImageLoaded(false);
    setConfirmDelete(false);
  }, [previewFileId]);
  // Escape closes the drawer, unless another window (the file viewer, a picture) is open over it.
  // A decision or task drawer (z-40) always sits under this one (z-50), so it does not hold Escape back.
  useEffect(() => {
    if (!previewFileId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (
        document.querySelector(
          '[aria-modal="true"]:not([data-file-preview-drawer]):not([data-decision-details]):not([data-task-details-drawer])',
        )
      )
        return;
      e.preventDefault();
      closeFilePreview();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [previewFileId, closeFilePreview]);
  if (!previewFileId) return null;

  const file = getFile(previewFileId);
  if (!file) return null;

  const loadsImage = Boolean(fileContentUrl(file, connectionMode)) && file.fileType === 'image';

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/35"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeFilePreview();
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`Source: ${file.name}`}
        data-file-preview-drawer
        className="relative flex h-full w-full max-w-[460px] flex-col border-l ph-pop"
        style={{ background: 'var(--card)', borderColor: 'var(--line)' }}
      >
        <ThinBar label="Loading file" active={loadsImage && !imageLoaded} />
        <div
          className="flex items-start justify-between gap-3 border-b px-5 py-4"
          style={{ borderColor: 'var(--line)' }}
        >
          <FilePreviewHeading file={file} />
          <span className="flex shrink-0 items-center gap-0.5">
            <CopyReferenceButton
              kind="file"
              id={file.id}
              className="grid h-ctl-sm w-ctl-sm cursor-pointer place-items-center rounded-ctl text-[var(--mute)] hover:bg-[var(--surface-2)]"
            />
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              aria-label={`Delete ${file.name}`}
              title={`Delete ${file.name}`}
              data-file-delete={file.id}
              className="grid h-ctl-sm w-ctl-sm cursor-pointer place-items-center rounded-ctl hover:bg-[var(--surface-2)]"
              style={{ color: 'var(--mute)' }}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={closeFilePreview}
              aria-label="Close"
              title="Close"
              className="grid h-ctl-sm w-ctl-sm cursor-pointer place-items-center rounded-ctl hover:bg-[var(--surface-2)]"
              style={{ color: 'var(--mute)' }}
            >
              <X className="h-4 w-4" />
            </button>
          </span>
        </div>

        {confirmDelete && (
          <DeleteThingConfirm
            kind="file"
            title={file.name}
            onCancel={() => setConfirmDelete(false)}
            onArchive={null}
            onDelete={() => {
              setConfirmDelete(false);
              void removeFile(file.id);
              closeFilePreview();
            }}
          />
        )}

        <div className="ph-scroll flex-1 overflow-y-auto px-5 py-5">
          <FilePreviewContent
            file={file}
            onLeave={closeFilePreview}
            onImageLoaded={() => setImageLoaded(true)}
          />
        </div>
      </aside>
    </div>
  );
}
