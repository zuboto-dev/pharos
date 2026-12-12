import type { ReactNode } from 'react';
import { AlertTriangle, Copy } from 'lucide-react';
import { useWorkspace } from '../state/workspace';
import { PAGE_COLUMN, TopBar } from './TopBar';
import { Spinner } from './WorkingSign';

/**
 * The frame of the four pages behind the sidebar's More menu (Settings, Guides, Bookmarks,
 * Connected agents): the shared top bar, a page title, then groups of rows.
 */
export function MorePage({
  title,
  count,
  countTitle,
  children,
}: {
  title: string;
  count?: number;
  countTitle?: string;
  children: ReactNode;
}) {
  return (
    <>
      <TopBar crumbs={[{ label: 'Portfolio', to: '/' }, { label: title }]} />
      <div className={`${PAGE_COLUMN} space-y-8 py-7`} data-more-page={title}>
        <h1 className="ph-title flex items-baseline gap-3">
          {title}
          {count !== undefined && (
            <span
              className="tabular font-normal"
              style={{ color: 'var(--mute)' }}
              title={countTitle}
              data-count="page"
            >
              {count}
            </span>
          )}
        </h1>
        {children}
      </div>
    </>
  );
}

/** One group on a More page: a semibold heading with an optional sign beside it, then its rows. */
export function MoreSection({
  title,
  side,
  id,
  children,
}: {
  title: string;
  side?: ReactNode;
  id?: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} id={id} className="space-y-3">
      <h2 className="ph-heading flex items-center gap-2 text-lead">
        {title}
        {side}
      </h2>
      <div className="divide-y divide-[var(--line)] border-t border-b" style={{ borderColor: 'var(--line)' }}>
        {children}
      </div>
    </section>
  );
}

/** A row: icon, a short label, its value, and icon buttons on the right. */
export function MoreRow({
  icon,
  label,
  value,
  actions,
  title,
  dataAttrs,
}: {
  icon?: ReactNode;
  label: ReactNode;
  value?: ReactNode;
  actions?: ReactNode;
  title?: string;
  dataAttrs?: Record<string, string>;
}) {
  return (
    <div className="flex min-h-11 items-center gap-3 py-1.5 text-body" title={title} {...dataAttrs}>
      {icon && (
        <span className="grid w-5 shrink-0 place-items-center" style={{ color: 'var(--mute)' }}>
          {icon}
        </span>
      )}
      <span className="w-44 shrink-0 font-semibold">{label}</span>
      <span className="min-w-0 flex-1 truncate" style={{ color: 'var(--mute)' }}>
        {value}
      </span>
      {actions && <span className="flex shrink-0 items-center gap-0.5">{actions}</span>}
    </div>
  );
}

/** Copies one value; the confirmation is the shared wordless mark. */
export function CopyValueButton({ text, label }: { text: string; label: string }) {
  const { pushToast } = useWorkspace();
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className="ph-icon-btn"
      onClick={() => {
        void navigator.clipboard
          ?.writeText(text)
          .then(() => pushToast('Copied', 'ok'))
          .catch(() => pushToast('Could not copy', 'info'));
      }}
    >
      <Copy className="h-3.5 w-3.5" />
    </button>
  );
}

/** Wordless loading and error signs for a group that waits on the server; words in the tooltip. */
export function LoadSign({ state }: { state: 'loading' | 'error' | 'ready' | 'none' }) {
  if (state === 'loading') return <Spinner label="Loading" />;
  if (state === 'error')
    return (
      <span
        role="img"
        title="Could not reach the Pharos server"
        aria-label="Could not reach the Pharos server"
        className="inline-flex"
        style={{ color: 'var(--danger)' }}
      >
        <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    );
  return null;
}
