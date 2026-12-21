import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Archive, ArchiveRestore, Ellipsis, Mail, PencilLine, Trash2, X } from 'lucide-react';
import { useOwnerActions, type OwnerThing } from '../state/ownerActions';
import { SidebarMenu } from './SidebarMenu';

const BUTTON =
  'inline-flex h-ctl cursor-pointer items-center gap-1.5 rounded-ctl border px-3 text-body font-semibold transition hover:bg-[var(--surface-2)]';
const QUIET = { borderColor: 'var(--line-strong)', color: 'var(--ink)' } as const;

const WORD: Record<OwnerThing, string> = { report: 'report', task: 'task' };
const GOES_WITH: Record<OwnerThing | 'file', string> = {
  report: 'Its comments and form answers go with it. This cannot be undone.',
  task: 'Its comments go with it. This cannot be undone.',
  file: 'Any stored copy and links from tasks, reports, or decisions will be removed. This cannot be undone.',
};

/** A small dialog over a dimmed page, as the sidebar's; Escape or a click outside closes it. */
function OwnerDialog({
  label,
  role = 'dialog',
  onClose,
  children,
  data,
}: {
  label: string;
  role?: 'dialog' | 'alertdialog';
  onClose: () => void;
  children: ReactNode;
  data: string;
}) {
  const returnTo = useRef<Element | null>(document.activeElement);
  useEffect(() => {
    const back = returnTo.current;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (back instanceof HTMLElement && back.isConnected) back.focus();
    };
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/35 p-6 pt-32"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role={role}
        aria-modal="true"
        aria-label={label}
        {...{ [data]: '' }}
        className="ph-panel ph-pop w-96 p-4"
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="ph-heading truncate">{label}</h2>
          <button
            type="button"
            onClick={onClose}
            title="Close"
            aria-label="Close"
            className="ph-icon-btn ghost w-ctl-sm px-0"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** Asks before a report or task is deleted for good. The safe choice has the focus. */
export function DeleteThingConfirm({
  kind,
  title,
  detail,
  onCancel,
  onArchive,
  onDelete,
}: {
  kind: OwnerThing | 'file';
  title: string;
  detail?: string;
  onCancel: () => void;
  /** Keeps it, hidden; null when it is archived already. */
  onArchive: (() => void) | null;
  onDelete: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => cancelRef.current?.focus(), []);
  return (
    <OwnerDialog
      label={`Delete ${title}`}
      role="alertdialog"
      onClose={onCancel}
      data="data-owner-delete-confirm"
    >
      <p className="mb-4 text-body" style={{ color: 'var(--mute)' }}>
        {detail ?? GOES_WITH[kind]}
      </p>
      <div className="flex items-center justify-end gap-2">
        <button ref={cancelRef} type="button" onClick={onCancel} className={BUTTON} style={QUIET}>
          Cancel
        </button>
        {onArchive && (
          <button type="button" onClick={onArchive} className={BUTTON} style={QUIET}>
            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
            Archive instead
          </button>
        )}
        <button
          type="button"
          onClick={onDelete}
          data-delete-go=""
          className={`${BUTTON} hover:opacity-90`}
          style={{ borderColor: 'var(--danger)', background: 'var(--danger)', color: 'var(--bg)' }}
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          Delete
        </button>
      </div>
    </OwnerDialog>
  );
}

/** A new name: Enter saves, Escape keeps the old one. A name in `taken` cannot be saved. */
function RenameDialog({
  word,
  title,
  taken = [],
  onCancel,
  onSave,
}: {
  word: string;
  title: string;
  taken?: readonly string[];
  onCancel: () => void;
  onSave: (next: string) => void;
}) {
  const [value, setValue] = useState(title);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.select(), []);
  const next = value.trim();
  const clash = next !== title && taken.includes(next);
  const ok = next.length > 0 && next !== title && !clash;
  return (
    <OwnerDialog label={`Rename ${word}`} onClose={onCancel} data="data-owner-rename">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) onSave(value);
          else onCancel();
        }}
      >
        <input
          ref={inputRef}
          value={value}
          maxLength={200}
          onChange={(e) => setValue(e.target.value)}
          aria-label={`New ${word} name`}
          aria-invalid={clash || undefined}
          title={clash ? `Another ${word} has this name` : undefined}
          className="mb-4 h-ctl w-full rounded-ctl border px-2.5 text-body outline-none focus:border-[var(--accent)]"
          style={{ borderColor: 'var(--line-control)', background: 'var(--card)', color: 'var(--ink)' }}
        />
        <div className="flex items-center justify-end gap-2">
          <button type="button" onClick={onCancel} className={BUTTON} style={QUIET}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={!ok}
            className={`${BUTTON} disabled:cursor-not-allowed disabled:opacity-40`}
            style={{ borderColor: 'var(--ink)', background: 'var(--ink)', color: 'var(--bg)' }}
          >
            <PencilLine className="h-3.5 w-3.5" aria-hidden="true" />
            Rename
          </button>
        </div>
      </form>
    </OwnerDialog>
  );
}

/**
 * The quiet … menu for a report or a task: Rename (with Undo) and Delete (asked first). Used on
 * the report page bar, the Library rows and the task side panel.
 */
export function OwnerMenu({
  kind,
  id,
  title,
  archived = false,
  className = '',
  buttonClassName,
  hoverOnly = false,
  onDeleted,
  onMarkUnread,
}: {
  kind: OwnerThing;
  id: string;
  title: string;
  /** It is archived now: the menu offers Unarchive. */
  archived?: boolean;
  className?: string;
  buttonClassName?: string;
  /** Shows only while the pointer or focus is on the row (a parent with `group`), or while open. */
  hoverOnly?: boolean;
  /** Runs after the delete was confirmed, e.g. to leave a page that showed it. */
  onDeleted?: () => void;
  /** A report that was opened before: the menu offers Mark unread first. */
  onMarkUnread?: () => void;
}) {
  const { rename, remove, setArchived } = useOwnerActions();
  const [asking, setAsking] = useState<null | 'rename' | 'delete'>(null);
  const [open, setOpen] = useState(false);
  const label = kind === 'report' ? 'Report actions' : 'Task actions';
  return (
    <>
      <SidebarMenu
        label={label}
        icon={<Ellipsis className="h-3.5 w-3.5" aria-hidden="true" />}
        onOpenChange={setOpen}
        className={`${className} ${
          hoverOnly
            ? `transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 ${open ? 'opacity-100' : 'opacity-0'}`
            : ''
        }`.trim()}
        buttonProps={{
          'data-owner-menu': `${kind}:${id}`,
          ...(buttonClassName ? { className: buttonClassName } : {}),
        }}
        entries={[
          ...(onMarkUnread
            ? [
                {
                  key: 'unread',
                  label: 'Mark unread',
                  icon: <Mail className="h-3.5 w-3.5" />,
                  onSelect: onMarkUnread,
                },
              ]
            : []),
          {
            key: 'rename',
            label: 'Rename',
            icon: <PencilLine className="h-3.5 w-3.5" />,
            onSelect: () => setAsking('rename'),
          },
          {
            key: 'archive',
            label: archived ? 'Unarchive' : 'Archive',
            icon: archived ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />,
            onSelect: () => void setArchived(kind, id, !archived),
          },
          {
            key: 'delete',
            label: 'Delete',
            icon: <Trash2 className="h-3.5 w-3.5" />,
            danger: true,
            onSelect: () => setAsking('delete'),
          },
        ]}
      />
      {asking === 'rename' && (
        <RenameDialog
          word={WORD[kind]}
          title={title}
          onCancel={() => setAsking(null)}
          onSave={(next) => {
            setAsking(null);
            void rename(kind, id, next);
          }}
        />
      )}
      {asking === 'delete' && (
        <DeleteThingConfirm
          kind={kind}
          title={title}
          onCancel={() => setAsking(null)}
          onArchive={
            archived
              ? null
              : () => {
                  setAsking(null);
                  void setArchived(kind, id, true);
                }
          }
          onDelete={() => {
            setAsking(null);
            onDeleted?.();
            void remove(kind, id);
          }}
        />
      )}
    </>
  );
}

/** The … menu on a Library topic: Rename only (with Undo). Its reports and sources move with it. */
export function TopicMenu({
  projectId,
  topic,
  taken,
  onRenamed,
}: {
  projectId: string;
  topic: string;
  /** The project's other topic names: renaming onto one is refused. */
  taken: readonly string[];
  onRenamed?: (to: string) => void;
}) {
  const { renameTopic } = useOwnerActions();
  const [asking, setAsking] = useState(false);
  const [open, setOpen] = useState(false);
  return (
    <>
      <SidebarMenu
        label="Topic actions"
        icon={<Ellipsis className="h-3.5 w-3.5" aria-hidden="true" />}
        onOpenChange={setOpen}
        className={`absolute right-1 top-1/2 -translate-y-1/2 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 ${
          open ? 'z-30 opacity-100' : 'opacity-0'
        }`}
        buttonProps={{ 'data-topic-menu': topic }}
        entries={[
          {
            key: 'rename',
            label: 'Rename',
            icon: <PencilLine className="h-3.5 w-3.5" />,
            onSelect: () => setAsking(true),
          },
        ]}
      />
      {asking && (
        <RenameDialog
          word="topic"
          title={topic}
          taken={taken}
          onCancel={() => setAsking(false)}
          onSave={(next) => {
            setAsking(false);
            void renameTopic(projectId, topic, next).then((ok) => {
              if (ok) onRenamed?.(next.trim());
            });
          }}
        />
      )}
    </>
  );
}
