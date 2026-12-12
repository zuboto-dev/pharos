import { useState, type ReactNode } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleHelp,
  FileText,
} from 'lucide-react';
import { Link } from 'react-router';
import type {
  AttachedFile,
  Decision,
  EntityConnections,
  Item,
  PharosDocument,
} from '@pharos/schema';
import { DECISION_TONE } from '../lib/counts';
import { STATUS_WORD, kindMeta, statusTone } from '../lib/taskMeta';
import { FileTypeIcon } from './FileTypeIcon';

/* ------------------------------------------------------------------------------------------------
 * Addresses. Every surface links the same way, so a connected thing always opens in one place.
 * ---------------------------------------------------------------------------------------------- */

/** A task opens in the project's map with its details panel. */
export function taskHref(task: Pick<Item, 'id' | 'projectId'>): string {
  return `/projects/${encodeURIComponent(task.projectId)}?task=${encodeURIComponent(task.id)}`;
}

/** A report opens in the report reader. */
export function reportHref(doc: Pick<PharosDocument, 'id' | 'projectId'>): string {
  return `/projects/${encodeURIComponent(doc.projectId)}/docs/${encodeURIComponent(doc.id)}`;
}

/** A decision opens in the project's page with its details panel. */
export function decisionHref(decision: Pick<Decision, 'id' | 'projectId'>): string {
  return `/projects/${encodeURIComponent(decision.projectId)}?decision=${encodeURIComponent(decision.id)}`;
}

/* ------------------------------------------------------------------------------------------------
 * The marks that lead and close each row.
 * ---------------------------------------------------------------------------------------------- */

const ICON = 'h-3.5 w-3.5 shrink-0';

function TaskKindIcon({ task }: { task: Item }) {
  const meta = kindMeta(task.kind);
  const Icon = meta.icon;
  return <Icon className={ICON} style={{ color: meta.fg }} aria-hidden="true" />;
}

function TaskStatusWord({ task }: { task: Item }) {
  return (
    <span
      className="shrink-0 text-small"
      data-connected-status={task.status}
      style={{ color: statusTone(task.status).fg }}
    >
      {STATUS_WORD[task.status]}
    </span>
  );
}

/** Open decisions wait on the owner; every other state is answered. */
export function decisionStateWord(decision: Decision): string {
  return decision.status === 'open' ? 'Waiting on your answer' : 'Answered';
}

function DecisionStateIcon({ decision }: { decision: Decision }) {
  return decision.status === 'open' ? (
    <CircleHelp className={ICON} style={{ color: DECISION_TONE.fg }} aria-hidden="true" />
  ) : (
    <CheckCircle2 className={ICON} style={{ color: 'var(--ok)' }} aria-hidden="true" />
  );
}

/* ------------------------------------------------------------------------------------------------
 * The strip.
 * ---------------------------------------------------------------------------------------------- */

type GroupKey = 'tasks' | 'reports' | 'decisions' | 'files';

const GROUP_LABEL: Record<GroupKey, { one: string; many: string }> = {
  tasks: { one: 'Task', many: 'Tasks' },
  reports: { one: 'Report', many: 'Reports' },
  decisions: { one: 'Decision', many: 'Decisions' },
  files: { one: 'Source', many: 'Sources' },
};

export interface ConnectedStripProps {
  connections: EntityConnections;
  /**
   * `strip`: one quiet hairline band of groups side by side (the report page, above the report).
   * `list`: the same groups stacked as rows (the decision and file panels).
   */
  layout: 'strip' | 'list';
  /** Which surface shows it, for `data-connected-strip`. */
  surface: string;
  /** Where a decision opens; defaults to the decision's project page. */
  hrefForDecision?: (decision: Decision) => string;
  /** Opens a file's preview; without it, files are not listed. */
  onOpenFile?: (fileId: string) => void;
  /** Called when a link leaves this surface (a drawer closes itself). */
  onLeave?: () => void;
  /** Files already shown on this surface (pictures, chips): not repeated here. */
  hideFileIds?: ReadonlySet<string>;
  /** Groups left out on this surface, e.g. the report the panel already leads with. */
  omit?: readonly GroupKey[];
  /**
   * Opens a task on this surface (the report page's task panel). Without it, a task row is a
   * link to the task on its project map.
   */
  onOpenTask?: (taskId: string) => void;
  /** Long groups fold back to their first rows whenever this changes (e.g. the report's id). */
  resetKey?: string;
}

/** A group longer than this folds to its first rows, with a "+N more" control. */
const COMPACT_OVER = 4;
/** Rows a folded group shows. */
const DEFAULT_VISIBLE = 3;

/**
 * The tasks, reports, decisions and source files connected to one thing, from the one
 * connection graph (`computeConnections`), so every surface agrees on what connects to what.
 * Draws nothing when there is nothing to show.
 */
export function ConnectedStrip({
  connections,
  layout,
  surface,
  hrefForDecision = decisionHref,
  onOpenFile,
  onLeave,
  hideFileIds,
  omit = [],
  onOpenTask,
  resetKey,
}: ConnectedStripProps) {
  // Which long groups are unfolded; every group folds again on another surface or report
  const [expanded, setExpanded] = useState<Partial<Record<GroupKey, boolean>>>({});
  const foldKey = `${surface}|${resetKey ?? ''}`;
  const [seenFoldKey, setSeenFoldKey] = useState(foldKey);
  if (seenFoldKey !== foldKey) {
    setSeenFoldKey(foldKey);
    setExpanded({});
  }

  const skip = new Set(omit);
  const tasks = skip.has('tasks') ? [] : connections.tasks;
  const reports = skip.has('reports') ? [] : connections.reports;
  const decisions = skip.has('decisions') ? [] : connections.decisions;
  const files =
    skip.has('files') || !onOpenFile
      ? []
      : connections.files.filter((f) => !hideFileIds?.has(f.id));

  if (tasks.length + reports.length + decisions.length + files.length === 0) return null;

  const strip = layout === 'strip';
  const row = strip
    ? 'inline-flex min-h-6 min-w-0 max-w-full cursor-pointer items-center gap-1.5 py-0.5 text-body font-normal text-inherit no-underline transition hover:text-[var(--accent)]'
    : 'flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 border-b py-2 text-left text-body font-normal text-inherit no-underline transition hover:text-[var(--accent)]';
  const rowStyle = strip ? undefined : { borderColor: 'var(--line)' };
  const titleClass = strip ? 'max-w-60 truncate' : 'min-w-0 truncate';

  const lead = (icon: ReactNode, text: string) => (
    <span className="flex min-w-0 items-center gap-1.5">
      {icon}
      <span className={titleClass}>{text}</span>
    </span>
  );
  const arrow = strip ? null : (
    <ArrowRight className="h-3 w-3 shrink-0" style={{ color: 'var(--mute)' }} aria-hidden="true" />
  );

  // The strip folds every long group; the stacked list folds only a long list of sources
  const compacts = (key: GroupKey, count: number) =>
    count > COMPACT_OVER && (strip || key === 'files');

  const toggle = (key: GroupKey, hidden: number) => {
    const open = Boolean(expanded[key]);
    // Name the group, so two folded groups on one report never share an accessible name
    const groupWord = GROUP_LABEL[key].many.toLowerCase();
    const label = open ? `Show fewer ${groupWord}` : `Show ${hidden} more ${groupWord}`;
    return (
      <button
        key={`toggle-${key}`}
        type="button"
        onClick={() => setExpanded((prev) => ({ ...prev, [key]: !open }))}
        title={label}
        aria-label={label}
        aria-expanded={open}
        data-connected-toggle={key}
        className="inline-flex min-h-6 cursor-pointer items-center gap-1 rounded-ctl px-1.5 py-0.5 text-small font-semibold transition hover:bg-[var(--surface-2)]"
        style={{ color: 'var(--accent)' }}
      >
        {open ? (
          <ChevronUp className="h-3 w-3 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
        )}
        <span>{open ? 'Show less' : `+${hidden} more`}</span>
      </button>
    );
  };

  const group = (key: GroupKey, count: number, rows: ReactNode[]) => {
    if (count === 0) return null;
    let children: ReactNode = rows;
    if (compacts(key, count)) {
      const open = Boolean(expanded[key]);
      const hidden = count - DEFAULT_VISIBLE;
      children = [...(open ? rows : rows.slice(0, DEFAULT_VISIBLE)), toggle(key, hidden)];
    }
    const label = count === 1 ? GROUP_LABEL[key].one : GROUP_LABEL[key].many;
    return (
      <div
        key={key}
        role="group"
        aria-label={`Connected ${label.toLowerCase()}`}
        data-connected-group={key}
        className={strip ? 'flex min-w-0 max-w-full items-start gap-x-3' : 'min-w-0'}
      >
        {/* In the strip the label is as tall as one row, so it centres on the first row; its
            minimum width puts every group's first icon on one line when groups stack */}
        <span
          data-connected-label=""
          className={
            strip
              ? 'inline-flex min-h-6 min-w-14 shrink-0 items-center text-small font-semibold'
              : 'ph-heading mb-1 block'
          }
          style={strip ? { color: 'var(--mute)' } : undefined}
        >
          {label}
        </span>
        {strip ? (
          // Wrapped rows hang under the first row, not under the label
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">{children}</div>
        ) : (
          <div className="border-t" style={{ borderColor: 'var(--line)' }}>
            {children}
          </div>
        )}
      </div>
    );
  };

  const taskRows = tasks.map((task: Item) =>
    onOpenTask ? (
      <button
        key={task.id}
        type="button"
        onClick={() => onOpenTask(task.id)}
        title={`Open task: ${task.title} · ${STATUS_WORD[task.status]}`}
        aria-label={`Open task: ${task.title}, ${STATUS_WORD[task.status]}`}
        data-connected-task={task.id}
        className={row}
        style={rowStyle}
      >
        {lead(<TaskKindIcon task={task} />, task.title)}
        <TaskStatusWord task={task} />
      </button>
    ) : (
      <Link
        key={task.id}
        to={taskHref(task)}
        onClick={onLeave}
        title={`Open task: ${task.title} · ${STATUS_WORD[task.status]}`}
        aria-label={`Open task: ${task.title}, ${STATUS_WORD[task.status]}`}
        data-connected-task={task.id}
        className={row}
        style={rowStyle}
      >
        {lead(<TaskKindIcon task={task} />, task.title)}
        <TaskStatusWord task={task} />
      </Link>
    ),
  );

  const reportRows = reports.map((doc: PharosDocument) => (
    <Link
      key={doc.id}
      to={reportHref(doc)}
      onClick={onLeave}
      title={`Open connected report: ${doc.title}`}
      aria-label={`Open connected report: ${doc.title}`}
      data-connected-report={doc.id}
      className={row}
      style={rowStyle}
    >
      {lead(
        <FileText className={ICON} style={{ color: 'var(--mute)' }} aria-hidden="true" />,
        doc.title,
      )}
      {arrow}
    </Link>
  ));

  const decisionRows = decisions.map((dec: Decision) => (
    <Link
      key={dec.id}
      to={hrefForDecision(dec)}
      onClick={onLeave}
      title={`Open decision: ${dec.title} · ${decisionStateWord(dec)}`}
      aria-label={`Open decision: ${dec.title}, ${decisionStateWord(dec)}`}
      data-connected-decision={dec.id}
      data-connected-state={dec.status === 'open' ? 'open' : 'answered'}
      className={row}
      style={rowStyle}
    >
      {lead(<DecisionStateIcon decision={dec} />, dec.title)}
      {arrow}
    </Link>
  ));

  const fileRows = files.map((file: AttachedFile) => (
    <button
      key={file.id}
      type="button"
      onClick={() => onOpenFile?.(file.id)}
      title={`Preview source: ${file.name}`}
      aria-label={`Preview source: ${file.name}`}
      data-connected-file={file.id}
      className={row}
      style={rowStyle}
    >
      {lead(
        <span className="inline-flex shrink-0" style={{ color: 'var(--mute)' }} aria-hidden="true">
          <FileTypeIcon type={file.fileType} className="h-3.5 w-3.5" />
        </span>,
        file.name,
      )}
      {strip ? null : (
        <span className="shrink-0 text-small" style={{ color: 'var(--mute)' }}>
          {file.folder}
        </span>
      )}
    </button>
  ));

  const groups = [
    group('tasks', tasks.length, taskRows),
    group('reports', reports.length, reportRows),
    group('decisions', decisions.length, decisionRows),
    group('files', files.length, fileRows),
  ];

  if (strip) {
    return (
      <nav
        aria-label="Connected"
        data-connected-strip={surface}
        className="flex flex-wrap items-start gap-x-8 gap-y-1.5 border-t border-b py-2"
        style={{ borderColor: 'var(--line)' }}
      >
        {groups}
      </nav>
    );
  }
  return (
    <section aria-label="Connected" data-connected-strip={surface} className="space-y-3">
      {groups}
    </section>
  );
}
