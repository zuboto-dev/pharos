import { useEffect, useRef, useState, type ComponentType } from 'react';
import {
  Check,
  Cloud,
  Copy,
  ExternalLink,
  Eye,
  Globe,
  HardDrive,
  Server,
  ShieldCheck,
} from 'lucide-react';
import { inferFileLocationType, type AttachedFile, type FileLocationType } from '@pharos/schema';
import { shortLocation } from '../lib/shortLocation';
import { useWorkspace } from '../state/workspace';

type LocatedFile = Pick<AttachedFile, 'id' | 'name' | 'hasContent' | 'locationType' | 'location'>;

export const LOCATION_META: Record<
  FileLocationType,
  { label: string; hint: string; Icon: ComponentType<{ className?: string }> }
> = {
  local: { label: 'Local', hint: 'On a computer', Icon: HardDrive },
  cloud: { label: 'Cloud', hint: 'In a cloud drive', Icon: Cloud },
  remote: { label: 'Remote', hint: 'On another server', Icon: Server },
  web: { label: 'Web', hint: 'On a web page', Icon: Globe },
  attached: { label: 'Saved proof', hint: 'A copy saved in Pharos', Icon: ShieldCheck },
};

/** Where the real file lives. Older rows carry no type, so it is worked out from the location. */
export function sourceLocationType(file: LocatedFile): FileLocationType {
  return file.locationType ?? inferFileLocationType(file.location, file.hasContent);
}

/** Only http(s) ever becomes a link; anything else is shown and copied, never opened. */
export function safeOpenUrl(location: string | undefined): string | null {
  const loc = location?.trim();
  return loc && /^https?:\/\/[^\s/]+/i.test(loc) ? loc : null;
}

/**
 * The source's location type and its one-click actions.
 * Web and Cloud open in a new tab; Local and Remote show the path and copy it
 * (the browser never opens or fetches them); a saved copy opens the preview.
 * The location shows in short form; the tooltip and the copy button keep the full value.
 */
export function SourceLocation({
  file,
  compact = false,
  showPreview = true,
  onPreview,
}: {
  file: LocatedFile;
  /** Chip size for rows of chips: ghost buttons and a narrower short location. */
  compact?: boolean;
  /** Off inside the preview itself. */
  showPreview?: boolean;
  /** Where the preview opens; the drawer by default. */
  onPreview?: (fileId: string) => void;
}) {
  const { openFilePreview } = useWorkspace();
  const type = sourceLocationType(file);
  const meta = LOCATION_META[type];
  const location = file.location?.trim() || undefined;
  const openUrl = type === 'web' || type === 'cloud' ? safeOpenUrl(location) : null;
  const canPreview = showPreview && Boolean(file.hasContent);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const copy = async () => {
    if (!location) return;
    try {
      await navigator.clipboard?.writeText(location);
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1400);
    } catch {
      // Clipboard refused (e.g. no permission): the path stays visible in the tooltip.
    }
  };

  const copyLabel =
    type === 'web' || type === 'cloud' ? `Copy link to ${file.name}` : `Copy path of ${file.name}`;
  const btn = compact ? 'ph-icon-btn ghost' : 'ph-icon-btn';

  // "Saved proof" only when the server reports stored bytes it can serve (hasContent);
  // a row with no location and no stored copy says nothing it cannot back up.
  if (type === 'attached' && !file.hasContent) {
    return (
      <span
        className="inline-flex shrink-0 items-center px-1.5 text-small"
        style={{ color: 'var(--faint)' }}
        data-source-location="none"
        title="No location recorded"
        aria-label="No location recorded"
        role="img"
      >
        —
      </span>
    );
  }

  return (
    <span
      className="inline-flex min-w-0 items-center gap-1.5"
      data-source-location={type}
      onClick={(e) => e.stopPropagation()}
    >
      <span
        className="inline-flex shrink-0 items-center gap-1 rounded-ctl px-1.5 py-0.2 text-small font-semibold"
        style={{ background: 'var(--surface-2)', color: 'var(--mute)' }}
        title={location ? `${meta.hint}: ${location}` : meta.hint}
      >
        <meta.Icon className="h-3 w-3" aria-hidden="true" />
        {meta.label}
      </span>
      {location && (
        <span
          className="tabular min-w-0 truncate whitespace-nowrap text-small"
          style={{ color: 'var(--faint)', maxWidth: compact ? 180 : 280 }}
          title={location}
          data-source-path
        >
          {shortLocation(location, type, file.name)}
        </span>
      )}
      {openUrl && (
        <a
          href={openUrl}
          target="_blank"
          rel="noopener noreferrer"
          referrerPolicy="no-referrer"
          className={btn}
          title={`Open ${file.name}`}
          aria-label={`Open ${file.name}`}
        >
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      )}
      {location && type !== 'attached' && (
        <button
          type="button"
          onClick={() => void copy()}
          className={btn}
          title={copied ? 'Copied' : copyLabel}
          aria-label={copyLabel}
          data-copied={copied || undefined}
        >
          {copied ? (
            <Check className="h-3.5 w-3.5" aria-hidden="true" style={{ color: 'var(--ok)' }} />
          ) : (
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      )}
      {canPreview && (
        <button
          type="button"
          onClick={() => (onPreview ?? openFilePreview)(file.id)}
          className={btn}
          title={`Preview ${file.name}`}
          aria-label={`Preview ${file.name}`}
        >
          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </span>
  );
}
