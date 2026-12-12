import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Archive, Trash2, X } from 'lucide-react';
import type { Project } from '@pharos/schema';
import type { DropTarget, SidebarTree, TreeEntry } from '../lib/sidebarTree';
import { Picker, type PickerOption } from './Picker';

const BUTTON =
  'inline-flex h-ctl cursor-pointer items-center gap-1.5 rounded-ctl border px-3 text-body font-semibold transition hover:bg-[var(--surface-2)]';

/** A small dialog over a dimmed page; Escape or a click outside closes it. */
function Dialog({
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

/**
 * Asks before a project is deleted for good. The safe choice has the focus; archiving keeps the
 * project and can be taken back.
 */
export function DeleteConfirm({
  project,
  subProjects,
  onCancel,
  onArchive,
  onDelete,
}: {
  project: Project;
  subProjects: number;
  onCancel: () => void;
  onArchive: (() => void) | null;
  onDelete: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => cancelRef.current?.focus(), []);
  return (
    <Dialog
      label={`Delete ${project.name}`}
      role="alertdialog"
      onClose={onCancel}
      data="data-delete-confirm"
    >
      <ul className="mb-4 space-y-1 text-body" style={{ color: 'var(--mute)' }}>
        <li>Tasks, decisions, reports and files go with it. This cannot be undone.</li>
        {subProjects > 0 && (
          <li>
            {subProjects === 1
              ? 'Its sub-project stays, on its own.'
              : `Its ${subProjects} sub-projects stay, on their own.`}
          </li>
        )}
      </ul>
      <div className="flex items-center justify-end gap-2">
        <button
          ref={cancelRef}
          type="button"
          onClick={onCancel}
          className={BUTTON}
          style={{ borderColor: 'var(--line-strong)', color: 'var(--ink)' }}
        >
          Cancel
        </button>
        {onArchive && (
          <button
            type="button"
            onClick={onArchive}
            className={BUTTON}
            style={{ borderColor: 'var(--line-strong)', color: 'var(--ink)' }}
          >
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
    </Dialog>
  );
}

const PINNED = '\u0000pinned';
const NONE = '\u0000none';
const FIRST = '\u0000first';

/**
 * The keyboard way to do what dragging does: pick the section, the project it sits inside (to
 * make it a sub-project) and its place among the others.
 */
export function MoveDialog({
  project,
  tree,
  onCancel,
  onMove,
}: {
  project: Project;
  tree: SidebarTree;
  onCancel: () => void;
  onMove: (target: DropTarget) => void;
}) {
  const own = useMemo(
    () =>
      [...tree.pinned, ...tree.sections.flatMap((s) => s.entries)].find(
        (e) => e.project.id === project.id,
      ),
    [project.id, tree],
  );
  const hasChildren = Boolean(own && own.children.length > 0);
  const where = useMemo(() => {
    if (tree.pinned.some((e) => e.project.id === project.id))
      return { section: PINNED, parent: NONE };
    for (const list of [tree.pinned, ...tree.sections.map((s) => s.entries)]) {
      const parent = list.find((e) => e.children.some((c) => c.id === project.id));
      if (parent) {
        const section = tree.sections.find((s) => s.entries.includes(parent))?.name ?? PINNED;
        return { section, parent: parent.project.id };
      }
    }
    const section = tree.sections.find((s) => s.entries.some((e) => e.project.id === project.id));
    return { section: section?.name ?? tree.sections[0]?.name ?? PINNED, parent: NONE };
  }, [project.id, tree]);

  const [section, setSection] = useState(where.section);
  const [parent, setParent] = useState(where.parent);

  const entries: TreeEntry[] =
    section === PINNED
      ? tree.pinned
      : (tree.sections.find((s) => s.name === section)?.entries ?? []);
  const parentEntry = parent === NONE ? undefined : entries.find((e) => e.project.id === parent);
  const siblings: Project[] = (
    parentEntry ? parentEntry.children : entries.map((e) => e.project)
  ).filter((p) => p.id !== project.id);
  const currentIndex = (
    parentEntry ? parentEntry.children : entries.map((e) => e.project)
  ).findIndex((p) => p.id === project.id);
  const defaultPlace =
    currentIndex > 0
      ? (parentEntry ? parentEntry.children : entries.map((e) => e.project))[currentIndex - 1]!.id
      : FIRST;
  const [place, setPlace] = useState(defaultPlace);
  const placeValue = place === FIRST || siblings.some((s) => s.id === place) ? place : FIRST;

  const sectionOptions: PickerOption[] = [
    { value: PINNED, label: 'Pinned' },
    ...tree.sections.map((s) => ({ value: s.name, label: s.name })),
  ];
  const parentOptions: PickerOption[] = [
    { value: NONE, label: 'None' },
    ...entries
      .filter(
        (e) => e.project.id !== project.id && !(e.project.parentProjectId && section === PINNED),
      )
      .map((e) => ({
        value: e.project.id,
        label: e.project.name,
        ...(hasChildren
          ? { disabled: true, title: 'A project with sub-projects cannot go inside another' }
          : {}),
      })),
  ];
  const placeOptions: PickerOption[] = [
    { value: FIRST, label: 'First' },
    ...siblings.map((s) => ({ value: s.id, label: `After ${s.name}` })),
  ];

  const go = () => {
    let target: DropTarget;
    if (placeValue !== FIRST) target = { kind: 'after', refId: placeValue };
    else if (siblings[0]) target = { kind: 'before', refId: siblings[0].id };
    else if (parentEntry) target = { kind: 'inside', parentId: parentEntry.project.id };
    else if (section === PINNED) target = { kind: 'pinned' };
    else target = { kind: 'section', section };
    onMove(target);
  };

  const field = (label: string, control: ReactNode) => (
    <div className="grid grid-cols-3 items-center gap-2 text-body">
      <span style={{ color: 'var(--mute)' }}>{label}</span>
      <span className="col-span-2">{control}</span>
    </div>
  );

  return (
    <Dialog label={`Move ${project.name}`} onClose={onCancel} data="data-move-dialog">
      <div className="mb-4 space-y-2">
        {field(
          'Section',
          <Picker
            label="Section"
            value={section}
            options={sectionOptions}
            onChange={(v) => {
              setSection(v);
              setParent(NONE);
              setPlace(FIRST);
            }}
          />,
        )}
        {field(
          'Inside',
          <Picker
            label="Inside"
            value={parent}
            options={parentOptions}
            onChange={(v) => {
              setParent(v);
              setPlace(FIRST);
            }}
          />,
        )}
        {field(
          'Place',
          <Picker label="Place" value={placeValue} options={placeOptions} onChange={setPlace} />,
        )}
      </div>
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className={BUTTON}
          style={{ borderColor: 'var(--line-strong)', color: 'var(--ink)' }}
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={go}
          data-move-go=""
          className={`${BUTTON} hover:opacity-90`}
          style={{ borderColor: 'var(--ink)', background: 'var(--ink)', color: 'var(--bg)' }}
        >
          Move
        </button>
      </div>
    </Dialog>
  );
}
