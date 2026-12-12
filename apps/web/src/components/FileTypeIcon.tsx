import { FileSpreadsheet, FileText, Film, Image, StickyNote, Volume2 } from 'lucide-react';
import type { FileType } from '@pharos/schema';

/** A file's type is meaning (a table, a scan, a picture, a video), so every file row keeps its icon. */
export function FileTypeIcon({
  type,
  className = 'h-4 w-4',
}: {
  type: FileType;
  className?: string;
}) {
  switch (type) {
    case 'spreadsheet':
      return <FileSpreadsheet className={className} />;
    case 'image':
      return <Image className={className} />;
    case 'video':
      return <Film className={className} />;
    case 'audio':
      return <Volume2 className={className} />;
    case 'note':
      return <StickyNote className={className} />;
    default:
      return <FileText className={className} />;
  }
}
