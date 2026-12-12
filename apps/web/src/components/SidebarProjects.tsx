import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  ArchiveRestore,
  Ellipsis,
  FolderInput,
  FolderPlus,
  ListPlus,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Trash2,
  Undo2,
} from 'lucide-react';
import type { Project, WorkspaceData } from '@pharos/schema';
import { changesTooltip, projectChanges } from '../lib/changes';
import { waitingCounts, waitingShortTooltip } from '../lib/counts';
import { useCollapsedGroups } from '../lib/projectGroups';
import {
  afterGroupRef,
  buildSidebarTree,
  planProjectMove,
  planSectionMove,
  planSectionRename,
  showsSectionHeader,
  siblingsOf,
  type DropTarget,
  type TreeEntry,
  type TreeSection,
} from '../lib/sidebarTree';
import { useSidebarActions } from '../state/sidebarActions';
import { sidebarLayer, useSidebarLayer } from '../state/sidebarLayer';
import { useWorkspace } from '../state/workspace';
import { GroupHeader } from './GroupHeader';
import { ChangedMark, WaitingCount } from './Marks';
import { ProjectIcon } from './ProjectIcon';
import { SampleMark } from './ProjectMarks';
import { DeleteConfirm, MoveDialog } from './SidebarDialogs';
import { SidebarMenu, type MenuEntry } from './SidebarMenu';

/** How long the Undo sign stays after a change. */
export const UNDO_MS = 6000;

type Drag = { kind: 'project' | 'section'; id: string };
type Over = { key: string; pos: 'before' | 'after' | 'inside' };

const ICON = 'h-3.5 w-3.5';

/** A name field in place of a row: Enter saves, Escape leaves it as it was, leaving the field saves. */
function InlineName({
  initial = '',
  label,
  onDone,
  indent = false,
}: {
  initial?: string;
  label: string;
  onDone: (value: string | null) => void;
  indent?: boolean;
}) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(v);
  };
  return (
    <div className={`flex h-ctl items-center ${indent ? 'pl-6' : 'pl-1.5'} pr-1`}>
      <input
        autoFocus
        value={value}
        aria-label={label}
        title={label}
        placeholder={label}
        maxLength={120}
        onChange={(e) => setValue(e.target.value)}
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') finish(value.trim() || null);
          if (e.key === 'Escape') {
            e.stopPropagation();
            finish(null);
          }
        }}
        onBlur={() => finish(value.trim() || null)}
        className="h-ctl-sm w-full min-w-0 rounded-ctl border px-2 text-body outline-none"
        style={{ borderColor: 'var(--accent)', background: 'var(--bg)', color: 'var(--ink)' }}
      />
    </div>
  );
}

/**
 * The 2 px line that shows where a dragged row lands. On a sub-project it starts at the
 * sub-project's indent, since a drop there makes the project a sub-project too.
 */
function DropLine({ at, child = false }: { at: 'before' | 'after'; child?: boolean }) {
  return (
    <span
      aria-hidden="true"
      data-drop-line={at}
      data-drop-indent={child ? 'sub-project' : 'project'}
      className={`pointer-events-none absolute right-1 z-10 h-0.5 ${child ? 'left-6' : 'left-1'} ${at === 'before' ? '-top-px' : '-bottom-px'}`}
      style={{ background: 'var(--accent)' }}
    />
  );
}

export function SidebarProjects({
  data,
  activeProjectId,
}: {
  data: WorkspaceData;
  activeProjectId?: string;
}) {
  const { collapsed, toggle } = useCollapsedGroups();

  const actions = useSidebarActions(sidebarLayer.showUndo);
  const { emptySections } = actions;

  const [creating, setCreating] = useState<'project' | 'section' | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null); // 'p:<id>' or 's:<name>'
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [openMenu, setOpenMenu] = useState<string | null>(null);

  const dragRef = useRef<Drag | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [over, setOver] = useState<Over | null>(null);

  const tree = useMemo(
    () => buildSidebarTree(data.projects, emptySections),
    [data.projects, emptySections],
  );
  const nameOf = (id: string) => data.projects.find((p) => p.id === id)?.name ?? '';

  // With a long list, the open project's row is brought into view inside the sidebar
  const scrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!activeProjectId) return;
    const el = scrollRef.current?.querySelector<HTMLElement>(
      `[data-sidebar-row="${activeProjectId}"]`,
    );
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [activeProjectId]);

  if (data.projects.length === 0) return null;

  /* ---------------------------------------------------------------- moving ---- */

  const move = (projectId: string, target: DropTarget) =>
    void actions.applyPlan(
      planProjectMove(data.projects, projectId, target, emptySections),
      `Moved ${nameOf(projectId)}`,
    );

  const endDrag = () => {
    dragRef.current = null;
    setDrag(null);
    setOver(null);
  };

  const startDrag = (e: DragEvent, d: Drag) => {
    e.stopPropagation();
    dragRef.current = d;
    setDrag(d);
    try {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', d.id);
    } catch {
      // Some browsers and test pages have no data on the drag; the ref carries it
    }
  };

  const half = (e: DragEvent): 'before' | 'after' => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return e.clientY < r.top + r.height / 2 ? 'before' : 'after';
  };

  const hover = (e: DragEvent, key: string, pos: Over['pos']) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      e.dataTransfer.dropEffect = 'move';
    } catch {
      // As above
    }
    if (over?.key !== key || over.pos !== pos) setOver({ key, pos });
  };

  const rowDrag = (project: Project) => ({
          draggable: true,
          onDragStart: (e: DragEvent) => startDrag(e, { kind: 'project', id: project.id }),
          onDragEnd: endDrag,
          onDragOver: (e: DragEvent) => {
            const d = dragRef.current;
            if (d?.kind !== 'project' || d.id === project.id) return;
            hover(e, `p:${project.id}`, half(e));
          },
          onDrop: (e: DragEvent) => {
            const d = dragRef.current;
            if (d?.kind !== 'project') return;
            e.preventDefault();
            e.stopPropagation();
            const pos =
              over?.key === `p:${project.id}` && over.pos !== 'inside' ? over.pos : half(e);
            endDrag();
            if (d.id !== project.id) move(d.id, { kind: pos, refId: project.id });
          },
        });

  const zoneDrop = (key: string, target: () => DropTarget) => ({
    onDragOver: (e: DragEvent) => {
      if (dragRef.current?.kind === 'project') hover(e, key, 'inside');
    },
    onDrop: (e: DragEvent) => {
      const d = dragRef.current;
      if (d?.kind !== 'project') return;
      e.preventDefault();
      e.stopPropagation();
      endDrag();
      move(d.id, target());
    },
  });

  // The space after a group: a drop there lands after the group, before the project below it,
  // and the drop line shows on that project at its own (outer) indent
  const afterGroupDrop = (refId: string) => ({
    onDragOver: (e: DragEvent) => {
      const d = dragRef.current;
      if (d?.kind !== 'project' || d.id === refId) return;
      hover(e, `p:${refId}`, 'before');
    },
    onDrop: (e: DragEvent) => {
      const d = dragRef.current;
      if (d?.kind !== 'project') return;
      e.preventDefault();
      e.stopPropagation();
      endDrag();
      if (d.id !== refId) move(d.id, { kind: 'before', refId });
    },
  });

  const sectionDrag = (section: TreeSection) => ({
          draggable: renaming !== `s:${section.name}`,
          onDragStart: (e: DragEvent) => startDrag(e, { kind: 'section', id: section.name }),
          onDragEnd: endDrag,
          onDragOver: (e: DragEvent) => {
            const d = dragRef.current;
            if (d?.kind === 'project') hover(e, `s:${section.name}`, 'inside');
            else if (d?.kind === 'section' && d.id !== section.name)
              hover(e, `s:${section.name}`, half(e));
          },
          onDrop: (e: DragEvent) => {
            const d = dragRef.current;
            if (!d) return;
            e.preventDefault();
            e.stopPropagation();
            const pos = over?.key === `s:${section.name}` ? over.pos : half(e);
            endDrag();
            if (d.kind === 'project') move(d.id, { kind: 'section', section: section.name });
            else if (d.id !== section.name)
              void actions.applyPlan(
                planSectionMove(
                  data.projects,
                  d.id,
                  { kind: pos === 'before' ? 'before' : 'after', section: section.name },
                  emptySections,
                ),
                `Moved ${d.id}`,
              );
          },
        });

  // Alt + Arrow Up or Down: the keyboard's way to drag a row one place
  const onRowKey = (e: KeyboardEvent, project: Project) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    const siblings = siblingsOf(tree, project.id);
    const i = siblings.indexOf(project.id);
    const next = e.key === 'ArrowUp' ? siblings[i - 1] : siblings[i + 1];
    e.preventDefault();
    if (!next) return;
    move(project.id, { kind: e.key === 'ArrowUp' ? 'before' : 'after', refId: next });
    window.requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-sidebar-project="${project.id}"]`)?.focus(),
    );
  };

  /* ----------------------------------------------------------------- menus ---- */

  const projectMenu = (project: Project): MenuEntry[] => {
    const archived = Boolean(project.archivedAt);
    const entries: MenuEntry[] = [];
    if (!archived)
      entries.push({
        key: 'pin',
        label: project.pinned ? 'Unpin' : 'Pin',
        icon: project.pinned ? <PinOff className={ICON} /> : <Pin className={ICON} />,
        onSelect: () => void actions.setPinned(project.id, !project.pinned),
      });
    entries.push({
      key: 'rename',
      label: 'Rename',
      icon: <Pencil className={ICON} />,
      onSelect: () => setRenaming(`p:${project.id}`),
    });
    if (!archived)
      entries.push({
        key: 'move',
        label: 'Move…',
        icon: <FolderInput className={ICON} />,
        onSelect: () => sidebarLayer.move(project.id),
      });
    entries.push(
      archived
        ? {
            key: 'unarchive',
            label: 'Unarchive',
            icon: <ArchiveRestore className={ICON} />,
            onSelect: () => void actions.setArchived(project.id, false),
          }
        : {
            key: 'archive',
            label: 'Archive',
            icon: <Archive className={ICON} />,
            onSelect: () => void actions.setArchived(project.id, true),
          },
      {
        key: 'delete',
        label: 'Delete…',
        icon: <Trash2 className={ICON} />,
        danger: true,
        onSelect: () => sidebarLayer.askDelete(project.id),
      },
    );
    return entries;
  };

  const sectionMenu = (section: TreeSection): MenuEntry[] => {
    const entries: MenuEntry[] = [
      {
        key: 'rename',
        label: 'Rename section',
        icon: <Pencil className={ICON} />,
        onSelect: () => setRenaming(`s:${section.name}`),
      },
    ];
    // The keyboard's way to drag a section: one place up or down
    const i = tree.sections.findIndex((s) => s.name === section.name);
    const stepTo = (j: number, kind: 'before' | 'after') => () =>
      void actions.applyPlan(
        planSectionMove(
          data.projects,
          section.name,
          { kind, section: tree.sections[j]!.name },
          emptySections,
        ),
        `Moved ${section.name}`,
      );
    if (i > 0)
      entries.push({
        key: 'up',
        label: 'Move up',
        icon: <ArrowUp className={ICON} />,
        onSelect: stepTo(i - 1, 'before'),
      });
    if (i >= 0 && i < tree.sections.length - 1)
      entries.push({
        key: 'down',
        label: 'Move down',
        icon: <ArrowDown className={ICON} />,
        onSelect: stepTo(i + 1, 'after'),
      });
    if (section.named)
      entries.push({
        key: 'remove',
        label: 'Remove section',
        icon: <Trash2 className={ICON} />,
        danger: true,
        onSelect: () => void actions.removeSection(section.name),
      });
    return entries;
  };

  const menuButton = (
    key: string,
    label: string,
    entries: MenuEntry[],
    data: Record<string, string>,
  ) => (
    <SidebarMenu
      label={label}
      icon={<Ellipsis className={ICON} aria-hidden="true" />}
      entries={entries}
      buttonProps={data}
      onOpenChange={(o) => setOpenMenu((m) => (o ? key : m === key ? null : m))}
      className={`shrink-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 ${
        openMenu === key ? 'opacity-100' : 'opacity-0'
      }`}
    />
  );

  /* ------------------------------------------------------------------ rows ---- */

  const row = (project: Project, opts: { child?: boolean; archived?: boolean } = {}) => {
    const { child = false, archived = false } = opts;
    const key = `p:${project.id}`;
    if (renaming === key)
      return (
        <InlineName
          key={project.id}
          initial={project.name}
          label="Project name"
          indent={child}
          onDone={(v) => {
            setRenaming(null);
            if (v) void actions.rename(project.id, v);
          }}
        />
      );
    const waiting = waitingCounts(data, project.id);
    const isSelected = activeProjectId === project.id;
    const changes = projectChanges(data, project);
    const lifted = drag?.kind === 'project' && drag.id === project.id;
    return (
      <div
        key={project.id}
        data-sidebar-row={project.id}
        className={`group relative flex items-center rounded-ctl pr-0.5 transition ${
          isSelected ? 'bg-[var(--surface-2)]' : 'hover:bg-[var(--surface-2)]'
        } ${lifted ? 'opacity-40' : ''}`}
        onKeyDown={archived ? undefined : (e) => onRowKey(e, project)}
        {...(archived ? {} : rowDrag(project))}
      >
        {over?.key === key && over.pos !== 'inside' && <DropLine at={over.pos} child={child} />}
        <NavLink
          to={`/projects/${project.id}`}
          data-sidebar-project={project.id}
          aria-keyshortcuts={archived ? undefined : 'Alt+ArrowUp Alt+ArrowDown'}
          className={`flex h-ctl min-w-0 flex-1 items-center justify-between gap-2 rounded-ctl pr-1 text-body no-underline ${
            child ? 'pl-6' : 'pl-2.5'
          } ${
            isSelected
              ? 'font-semibold text-[var(--ink)]'
              : archived
                ? 'text-[var(--faint)] hover:text-[var(--ink)]'
                : 'text-[var(--mute)] hover:text-[var(--ink)]'
          }`}
        >
          <span className="flex min-w-0 items-center gap-2">
            <ProjectIcon project={project} size="sm" />
            <span className="truncate" title={project.name}>
              {project.name}
            </span>
            {project.isSample && <SampleMark />}
            {changes.hasUnseen && project.lastViewedAt && (
              <ChangedMark title={changesTooltip(changes, project.lastViewedAt)} />
            )}
          </span>
          {waiting.total > 0 && (
            <WaitingCount
              count={waiting.total}
              title={waitingShortTooltip(waiting)}
              countKey={`waiting:${project.id}`}
            />
          )}
        </NavLink>
        {/* The … has its own slot, kept even while hidden, so the numbers and marks never move */}
        <span data-menu-slot="" className="flex w-ctl-sm shrink-0 justify-center">
          {menuButton(key, `Actions for ${project.name}`, projectMenu(project), {
            'data-project-menu': project.id,
          })}
        </span>
      </div>
    );
  };

  const entryRows = (e: TreeEntry) => [
    row(e.project),
    ...e.children.map((c) => row(c, { child: true })),
  ];

  /* -------------------------------------------------------------- sections ---- */

  const activeSection = tree.sections.find((s) =>
    s.entries.some(
      (e) => e.project.id === activeProjectId || e.children.some((c) => c.id === activeProjectId),
    ),
  )?.name;

  const sectionBlock = (section: TreeSection) => {
    const header = showsSectionHeader(section);
    const open = !header || !collapsed.has(section.name) || section.name === activeSection;
    const key = `s:${section.name}`;
    const lifted = drag?.kind === 'section' && drag.id === section.name;
    const dropInside = over?.key === key && over.pos === 'inside';
    const afterRef = header ? afterGroupRef(tree, section.name) : null;
    return (
      <div
        key={key}
        data-sidebar-section={section.name}
        className={`${header ? 'pt-1' : ''} ${lifted ? 'opacity-40' : ''}`}
      >
        {header &&
          (renaming === key ? (
            <InlineName
              initial={section.name}
              label="Section name"
              onDone={(v) => {
                setRenaming(null);
                if (!v || v === section.name) return;
                if (section.count === 0) actions.renameEmptySection(section.name, v);
                else
                  void actions.applyPlan(
                    planSectionRename(data.projects, section.name, v, emptySections),
                    `Renamed section ${section.name} to ${v}`,
                  );
              }}
            />
          ) : (
            <div
              data-section-header={section.name}
              className={`group relative flex items-center rounded-ctl pr-0.5 ${
                dropInside ? 'ring-1 ring-[var(--accent)]' : ''
              }`}
              {...sectionDrag(section)}
            >
              {over?.key === key && over.pos !== 'inside' && <DropLine at={over.pos} />}
              <GroupHeader
                name={section.name}
                count={section.count}
                open={open}
                onToggle={() => toggle(section.name)}
                className="h-ctl-sm min-w-0 flex-1 px-1.5 text-small"
              />
              {menuButton(key, `Actions for section ${section.name}`, sectionMenu(section), {
                'data-section-menu': section.name,
              })}
            </div>
          ))}
        {open && (
          <div
            data-group-members={header ? section.name : undefined}
            className={header ? 'relative ml-3 space-y-0.5 pl-1' : 'space-y-0.5'}
          >
            {header && (
              <span
                aria-hidden="true"
                data-group-guide={section.name}
                className="pointer-events-none absolute inset-y-0 left-0 w-px"
                style={{ background: 'var(--line)' }}
              />
            )}
            {section.entries.flatMap(entryRows)}
            {section.count === 0 && (
              <div
                data-empty-section={section.name}
                title="Drag a project here, or use Move… on a project"
                aria-label={`${section.name}: no projects yet`}
                className={`mx-1.5 h-ctl-sm rounded-ctl border border-dashed transition ${
                  over?.key === `e:${section.name}`
                    ? 'border-[var(--accent)]'
                    : 'border-[var(--line-strong)]'
                }`}
                {...zoneDrop(`e:${section.name}`, () => ({
                  kind: 'section',
                  section: section.name,
                }))}
              />
            )}
          </div>
        )}
        {header && (
          <div
            aria-hidden="true"
            data-group-end={section.name}
            className="h-2"
            {...(afterRef ? afterGroupDrop(afterRef) : {})}
          />
        )}
      </div>
    );
  };

  /* ---------------------------------------------------------------- blocks ---- */

  const header = (
    <div className="mb-1.5 flex items-center justify-between pl-2.5 pr-0.5">
      <span className="ph-heading">Projects</span>
      <SidebarMenu
        label="New project or section"
        icon={<Plus className={ICON} aria-hidden="true" />}
        buttonProps={{ 'data-sidebar-add': '' }}
        entries={[
          {
            key: 'project',
            label: 'New project',
            icon: <FolderPlus className={ICON} />,
            onSelect: () => setCreating('project'),
          },
          {
            key: 'section',
            label: 'New section',
            icon: <ListPlus className={ICON} />,
            onSelect: () => setCreating('section'),
          },
        ]}
      />
    </div>
  );

  const createField = creating && (
    <InlineName
      label={creating === 'project' ? 'New project name' : 'New section name'}
      onDone={(v) => {
        const kind = creating;
        setCreating(null);
        if (!v) return;
        if (kind === 'project') void actions.createProject(v);
        else actions.addSection(v);
      }}
    />
  );

  const showPinned = tree.pinned.length > 0 || drag?.kind === 'project';
  const pinnedBlock = showPinned && (
    <div data-sidebar-pinned="" className="mb-2">
      <div
        className={`flex h-ctl-sm items-center gap-1.5 rounded-ctl px-1.5 text-small font-semibold ${
          over?.key === 'pinned' ? 'ring-1 ring-[var(--accent)]' : ''
        }`}
        style={{ color: 'var(--mute)' }}
        title={tree.pinned.length ? 'Pinned projects' : 'Drop here to pin'}
        {...zoneDrop('pinned', () => ({ kind: 'pinned' }))}
      >
        <Pin className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>Pinned</span>
        <span className="tabular font-normal" style={{ color: 'var(--faint)' }}>
          {tree.pinned.length || ''}
        </span>
      </div>
      <div className="space-y-0.5">{tree.pinned.flatMap(entryRows)}</div>
    </div>
  );

  const archivedBlock = tree.archived.length > 0 && (
    <div
      data-sidebar-archived=""
      className="mt-2 border-t pt-2"
      style={{ borderColor: 'var(--line)' }}
    >
      <GroupHeader
        name="Archived"
        count={tree.archived.length}
        open={archivedOpen}
        onToggle={() => setArchivedOpen((v) => !v)}
        className="h-ctl-sm px-1.5 text-small"
      />
      {archivedOpen && (
        <div className="space-y-0.5">{tree.archived.map((p) => row(p, { archived: true }))}</div>
      )}
    </div>
  );

  // Every project at any count, under its section; sub-projects under their parent. The
  // heading stays put while the rows below it scroll inside the sidebar.
  return (
    <div data-sidebar-tree="" className="flex min-h-0 flex-1 flex-col">
      {header}
      <div ref={scrollRef} data-sidebar-scroll="" className="ph-scroll -mr-3 min-h-0 flex-1 overflow-y-auto pr-3 pb-4">
        {createField}
        {pinnedBlock}
        <div className="space-y-0.5">{tree.sections.map(sectionBlock)}</div>
        {archivedBlock}
      </div>
    </div>
  );
}

/**
 * The tree's Undo sign and its Move and Delete dialogs, mounted once beside the page so they stay
 * when the sidebar that slid out from the rail closes. `sidebarPinned` places the Undo sign next to
 * the confirmation marks, just right of the sidebar or of the rail.
 */
export function SidebarTreeLayer({ sidebarPinned = true }: { sidebarPinned?: boolean }) {
  const { data } = useWorkspace();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { undo, moving: movingId, deleting: deletingId } = useSidebarLayer();
  const actions = useSidebarActions(sidebarLayer.showUndo);
  const { emptySections } = actions;
  const tree = useMemo(
    () => buildSidebarTree(data.projects, emptySections),
    [data.projects, emptySections],
  );
  const moving = movingId ? data.projects.find((p) => p.id === movingId) : undefined;
  const deleting = deletingId ? data.projects.find((p) => p.id === deletingId) : undefined;

  useEffect(() => () => sidebarLayer.reset(), []);

  const runUndo = useCallback(async () => {
    if (!undo) return;
    sidebarLayer.clearUndo();
    await undo.undo();
  }, [undo]);

  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => sidebarLayer.clearUndo(undo.n), UNDO_MS);
    const onKey = (e: globalThis.KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        void runUndo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, [undo, runUndo]);

  return (
    <>
      {undo && (
        <div
          data-undo-sign=""
          className={`fixed bottom-5 z-50 grid h-9 w-9 place-items-center rounded-ctl border ph-pop ${
            sidebarPinned ? 'left-76' : 'left-28'
          }`}
          style={{ borderColor: 'var(--line-strong)', background: 'var(--card)' }}
        >
          <button
            type="button"
            onClick={() => void runUndo()}
            title={`Undo: ${undo.label} (⌘Z)`}
            aria-label={`Undo: ${undo.label}`}
            aria-keyshortcuts="Meta+Z Control+Z"
            className="ph-icon-btn ghost w-ctl-sm px-0"
            style={{ color: 'var(--ink)' }}
          >
            <Undo2 className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
      {moving && (
        <MoveDialog
          project={moving}
          tree={tree}
          onCancel={() => sidebarLayer.move(null)}
          onMove={(target) => {
            sidebarLayer.move(null);
            void actions.applyPlan(
              planProjectMove(data.projects, moving.id, target, emptySections),
              `Moved ${moving.name}`,
            );
          }}
        />
      )}
      {deleting && (
        <DeleteConfirm
          project={deleting}
          subProjects={data.projects.filter((p) => p.parentProjectId === deleting.id).length}
          onCancel={() => sidebarLayer.askDelete(null)}
          onArchive={
            deleting.archivedAt
              ? null
              : () => {
                  sidebarLayer.askDelete(null);
                  void actions.setArchived(deleting.id, true);
                }
          }
          onDelete={() => {
            sidebarLayer.askDelete(null);
            // An earlier Undo could name this project, which is gone: drop it
            sidebarLayer.clearUndo();
            if (pathname.split('/')[2] === deleting.id) navigate('/');
            void actions.deleteProject(deleting.id);
          }}
        />
      )}
    </>
  );
}
