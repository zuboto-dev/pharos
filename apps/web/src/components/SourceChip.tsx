import type { AttachedFile } from '@pharos/schema';
import { FileTypeIcon, useOpenFile } from './FilePreviewDrawer';
import { SourceLocation } from './SourceLocation';

/** A source as a chip: the name opens the preview, the location type and its actions sit beside it. */
export function SourceChip({
  file,
  background = 'var(--card)',
}: {
  file: AttachedFile;
  background?: string;
}) {
  const openFilePreview = useOpenFile();
  return (
    <span
      data-source-chip={file.id}
      className="inline-flex h-ctl-sm items-center gap-1 rounded-ctl border pr-0.5 pl-2.5 text-small font-normal"
      style={{ borderColor: 'var(--line)', background, color: 'var(--ink)' }}
    >
      <button
        type="button"
        onClick={() => openFilePreview(file.id)}
        title={`Preview ${file.name}`}
        className="inline-flex cursor-pointer items-center gap-1.5 transition hover:text-[var(--accent)]"
      >
        <FileTypeIcon type={file.fileType} className="h-3.5 w-3.5 text-[var(--mute)]" />
        {file.name}
      </button>
      <SourceLocation file={file} compact onPreview={openFilePreview} />
    </span>
  );
}
