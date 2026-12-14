import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Flag,
  Link2,
  MessageSquare,
  UserRound,
  UserRoundCheck,
} from 'lucide-react';
import { daysBetween, type Item, type Stage } from '@pharos/schema';
import { changedSinceTooltip } from '../lib/changes';
import { isTaskStuck } from '../lib/counts';
import { DEFAULT_PHASE_TASKS_VISIBLE } from '../lib/libraryPrefs';
import { formatShortDate } from '../lib/theme';
import { useWorkspace } from '../state/workspace';
import { EmptyLine } from './EmptyLine';
import { ShowMoreBar, useProgressiveList } from './ListScaleControls';
import { InfoPopover, TaskMarksLegend, TaskStatusLegend } from './MarkLegends';
import { ChangedMark, DueDateText, TaskStatusMark } from './Marks';
import { Picker } from './Picker';
import { HeldByMark } from './TaskDetails';
import { AssigneeMark, PRIORITY_WORD, PriorityMark, personName } from './TaskFields';

/**
 * The project map's List view: the project's tasks grouped by phase, with the filters the
 * old Tasks tab had. A row opens the task in the one panel beside the list.
 */

export type TaskStatusFilter = 'open' | 'stuck' | 'done' | 'all';
/** '' = anyone; NOBODY = tasks with no assignee; otherwise a name as saved. */
export const NOBODY = '\u0000nobody';
export type PriorityFilter = '' | 'high' | 'normal' | 'low';

export interface TaskListFilters {
  status: TaskStatusFilter;
  assignee: string;
  reviewer: string;
  priority: PriorityFilter;
}

export const DEFAULT_TASK_FILTERS: TaskListFilters = {
  status: 'open',
  assignee: '',
  reviewer: '',
  priority: '',
};

const STATUS_OPTIONS: ReadonlyArray<{ value: TaskStatusFilter; label: string }> = [
  { value: 'open', label: 'Open' },
  { value: 'stuck', label: 'Stuck' },
  { value: 'done', label: 'Done' },
  { value: 'all', label: 'All' },
];

interface MenuOption {
  value: string;
  label: string;
  icon?: ReactNode;
}

/**
 * An icon button that opens a short list of choices. The icon turns the accent colour while a
 * choice other than the first is picked; the tooltip names the current choice.
 */
export function FilterMenu({
  name,
  icon,
  value,
  options,
  onChange,
}: {
  name: string;
  icon: ReactNode;
  value: string;
  options: readonly MenuOption[];
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.value === value) ?? options[0]!;
  const active = value !== options[0]!.value;
  const label = `${name}: ${current.label}`;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-filter-menu={name}
        className="ph-icon-btn relative"
        style={
          active
            ? {
                borderColor: 'var(--accent)',
                background: 'var(--accent-soft)',
                color: 'var(--accent)',
              }
            : undefined
        }
      >
        {icon}
        {active && (
          <span
            aria-hidden="true"
            className="absolute -top-1 -right-1 h-2 w-2 rounded-full"
            style={{ background: 'var(--accent)', boxShadow: '0 0 0 2px var(--bg)' }}
          />
        )}
      </button>
      {open && (
        <div
          role="menu"
          aria-label={name}
          className="absolute right-0 z-30 mt-1 min-w-[180px] rounded-box border p-1 ph-pop"
          style={{ borderColor: 'var(--line)', background: 'var(--card)' }}
        >
          {options.map((opt) => {
            const checked = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="menuitemradio"
                aria-checked={checked}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className="flex h-ctl w-full cursor-pointer items-center gap-2 rounded-ctl px-2 text-left text-body transition hover:bg-[var(--surface-2)]"
                style={{ color: 'var(--ink)', fontWeight: checked ? 600 : 400 }}
              >
                <span className="grid w-5 shrink-0 place-items-center">{opt.icon}</span>
                <span className="min-w-0 flex-1 truncate">{opt.label}</span>
                {checked && (
                  <Check
                    className="h-3.5 w-3.5 shrink-0"
                    style={{ color: 'var(--accent)' }}
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** The status dropdown (Open / Stuck / Done / All), shown at the left of the map bar. */
export function TaskStatusPicker({
  value,
  onChange,
}: {
  value: TaskStatusFilter;
  onChange: (value: TaskStatusFilter) => void;
}) {
  return (
    <span data-task-status-filter="">
      <Picker
        label="Show tasks"
        value={value}
        onChange={(v) => onChange(v as TaskStatusFilter)}
        options={STATUS_OPTIONS}
        className="w-[112px]"
      />
    </span>
  );
}

/** Who, reviewer and priority menus. */
export function TaskListMenus({
  items,
  filters,
  onChange,
}: {
  items: readonly Item[];
  filters: TaskListFilters;
  onChange: (patch: Partial<TaskListFilters>) => void;
}) {
  const assignees = useMemo(() => {
    const names = new Set<string>();
    for (const item of items) if (item.assignee) names.add(item.assignee);
    return [...names].sort((a, b) => personName(a).localeCompare(personName(b)));
  }, [items]);
  const reviewerNames = useMemo(() => {
    const names = new Set<string>();
    for (const item of items) for (const name of item.reviewers ?? []) names.add(name);
    return [...names].sort((a, b) => personName(a).localeCompare(personName(b)));
  }, [items]);

  return (
    <>
      <FilterMenu
        name="Assigned to"
        icon={<UserRound className="h-3.5 w-3.5" aria-hidden="true" />}
        value={filters.assignee}
        onChange={(assignee) => onChange({ assignee })}
        options={[
          { value: '', label: 'Anyone' },
          ...assignees.map((name) => ({
            value: name,
            label: personName(name),
            icon: <AssigneeMark name={name} />,
          })),
          { value: NOBODY, label: 'Not assigned' },
        ]}
      />
      <FilterMenu
        name="Reviewer"
        icon={<UserRoundCheck className="h-3.5 w-3.5" aria-hidden="true" />}
        value={filters.reviewer}
        onChange={(reviewer) => onChange({ reviewer })}
        options={[
          { value: '', label: 'Any reviewer' },
          ...reviewerNames.map((name) => ({ value: name, label: personName(name) })),
          { value: NOBODY, label: 'No reviewer' },
        ]}
      />
      <FilterMenu
        name="Priority"
        icon={<Flag className="h-3.5 w-3.5" aria-hidden="true" />}
        value={filters.priority}
        onChange={(v) => onChange({ priority: v as PriorityFilter })}
        options={[
          { value: '', label: 'Any priority' },
          { value: 'high', label: PRIORITY_WORD.high, icon: <PriorityMark priority="high" /> },
          { value: 'normal', label: PRIORITY_WORD.normal },
          { value: 'low', label: PRIORITY_WORD.low, icon: <PriorityMark priority="low" /> },
        ]}
      />
    </>
  );
}

/** The List view's info icon: what the task marks mean (the map's own explains the map). */
export function TaskMarksInfo() {
  return (
    <InfoPopover label="What the task marks mean" width={280}>
      <TaskStatusLegend />
      <TaskMarksLegend />
    </InfoPopover>
  );
}

interface PhaseGroup {
  key: string;
  title: string;
  items: Item[];
  isCompletedStage: boolean;
}

function TaskPhaseSection({
  phase,
  defaultCollapsed,
  selectedId,
  itemById,
  changedItemIds,
  changedSince,
  today,
  resetKey,
  onOpen,
}: {
  phase: PhaseGroup;
  defaultCollapsed: boolean;
  selectedId?: string | null;
  itemById: ReadonlyMap<string, Item>;
  changedItemIds?: ReadonlySet<string>;
  changedSince?: string;
  today: string;
  resetKey: string;
  onOpen: (itemId: string) => void;
}) {
  const [override, setOverride] = useState<{
    resetKey: string;
    collapsed: boolean;
    dismissedSelectedId?: string | null;
  } | null>(null);
  const selectedIdx = selectedId ? phase.items.findIndex((i) => i.id === selectedId) : -1;

  // Clear dismissedSelectedId once selection leaves that task so reselecting it later
  // expands its phase cleanly on the first render.
  useEffect(() => {
    setOverride((prev) =>
      prev?.dismissedSelectedId && prev.dismissedSelectedId !== selectedId
        ? { resetKey: prev.resetKey, collapsed: prev.collapsed }
        : prev,
    );
  }, [selectedId]);

  // Derive selected phase expansion synchronously during render so parent mount effects
  // (e.g. ListView scrollIntoView) immediately find the selected row on render #1, while
  // preserving manual expansion independently across unrelated selection changes.
  const activeOverride = override !== null && override.resetKey === resetKey ? override : null;
  const collapsed = activeOverride
    ? activeOverride.collapsed
      ? selectedIdx >= 0 && selectedId !== activeOverride.dismissedSelectedId
        ? false
        : true
      : false
    : selectedIdx >= 0
      ? false
      : defaultCollapsed;
  const prog = useProgressiveList(phase.items.length, {
    initial: DEFAULT_PHASE_TASKS_VISIBLE,
    step: DEFAULT_PHASE_TASKS_VISIBLE,
    resetKey: `${phase.key}:${resetKey}`,
    ensureMin: selectedIdx >= 0 ? selectedIdx + 1 : 0,
  });

  const visibleItems = phase.items.slice(0, prog.shown);

  return (
    <div data-phase-group={phase.key}>
      <div className="flex items-center gap-2 px-5 pb-1 pt-3">
        <button
          type="button"
          data-phase-toggle={phase.key}
          aria-expanded={!collapsed}
          onClick={() =>
            setOverride({
              resetKey,
              collapsed: !collapsed,
              ...( !collapsed && selectedIdx >= 0 ? { dismissedSelectedId: selectedId } : {} ),
            })
          }
          className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-ctl text-small font-semibold transition hover:text-[var(--ink)]"
          style={{ color: 'var(--faint)' }}
        >
          {collapsed ? (
            <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
          )}
          <span>{phase.title}</span>
          <span className="tabular font-normal">{phase.items.length}</span>
        </button>
        <span aria-hidden="true" className="h-px flex-1" style={{ background: 'var(--line)' }} />
      </div>
      {!collapsed && (
        <>
          <div className="divide-y" style={{ borderColor: 'var(--line)' }}>
            {visibleItems.map((item) => {
              const commentCount = item.comments?.length ?? 0;
              const isStuck = isTaskStuck(item, itemById);
              const isChanged = changedItemIds?.has(item.id) ?? false;
              const daysUntil = item.dueDate ? daysBetween(today, item.dueDate) : 0;
              const isSelected = selectedId === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onOpen(item.id)}
                  data-task-row={item.id}
                  data-archived={item.archivedAt ? '' : undefined}
                  aria-current={isSelected ? 'true' : undefined}
                  title="Open the task"
                  className="flex w-full cursor-pointer items-center gap-3 px-5 py-2.5 text-left text-inherit transition hover:bg-[var(--surface-2)]"
                  style={{
                    borderColor: 'var(--line)',
                    background: isSelected ? 'var(--accent-soft)' : undefined,
                  }}
                >
                  <TaskStatusMark status={item.status} />
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span
                      className={`truncate text-body font-semibold ${
                        item.status === 'done' ? 'text-[var(--mute)]' : 'text-[var(--ink)]'
                      }`}
                    >
                      {item.title}
                    </span>
                    {isChanged && changedSince && (
                      <ChangedMark title={changedSinceTooltip(changedSince)} />
                    )}
                    {isStuck && item.status !== 'blocked' && (
                      <span
                        title="Waiting on another task"
                        aria-label="Waiting on another task"
                        className="inline-flex shrink-0"
                        style={{ color: 'var(--warn)' }}
                      >
                        <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                    )}
                  </span>

                  {item.priority === 'high' && <PriorityMark priority="high" />}
                  <HeldByMark item={item} />
                  <span className="inline-flex w-5 shrink-0 justify-center">
                    {item.assignee && <AssigneeMark name={item.assignee} />}
                  </span>

                  <span className="inline-flex w-10 shrink-0 justify-end">
                    {commentCount > 0 && (
                      <span
                        title={`${commentCount} ${commentCount === 1 ? 'comment' : 'comments'}`}
                        aria-label={`${commentCount} ${commentCount === 1 ? 'comment' : 'comments'}`}
                        className="tabular inline-flex items-center gap-1 text-small"
                        style={{ color: 'var(--mute)' }}
                      >
                        <MessageSquare className="h-3 w-3" aria-hidden="true" />
                        {commentCount}
                      </span>
                    )}
                  </span>

                  <span className="inline-flex w-20 shrink-0 justify-end">
                    {item.dueDate &&
                      (item.status === 'done' ? (
                        <span
                          className="tabular text-small font-normal"
                          style={{ color: 'var(--faint)' }}
                        >
                          {formatShortDate(item.dueDate)}
                        </span>
                      ) : (
                        <DueDateText
                          label={formatShortDate(item.dueDate)}
                          daysUntil={daysUntil}
                          title={`Due ${formatShortDate(item.dueDate)}`}
                        />
                      ))}
                  </span>
                </button>
              );
            })}
          </div>
          {phase.items.length > DEFAULT_PHASE_TASKS_VISIBLE && (
            <div className="px-5">
              <ShowMoreBar
                sectionKey={`phase-tasks-${phase.key}`}
                shown={prog.shown}
                total={phase.items.length}
                initial={DEFAULT_PHASE_TASKS_VISIBLE}
                step={DEFAULT_PHASE_TASKS_VISIBLE}
                noun="tasks"
                onMore={prog.showMore}
                onAll={prog.showAll}
                onFewer={prog.showFewer}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function TaskList({
  stages,
  items,
  filters,
  onlyChanged,
  changedItemIds,
  changedSince,
  selectedId,
  onOpen,
}: {
  stages: readonly Stage[];
  items: readonly Item[];
  filters: TaskListFilters;
  onlyChanged: boolean;
  changedItemIds?: ReadonlySet<string>;
  changedSince?: string;
  selectedId?: string | null;
  onOpen: (itemId: string) => void;
}) {
  const { data, today } = useWorkspace();
  const itemById = useMemo(() => new Map(data.items.map((item) => [item.id, item])), [data.items]);

  const phases = useMemo<PhaseGroup[]>(() => {
    const { status, assignee, reviewer, priority } = filters;
    const matching = items.filter((item) => {
      if (status === 'open' && item.status === 'done') return false;
      if (status === 'done' && item.status !== 'done') return false;
      if (status === 'stuck' && !isTaskStuck(item, itemById)) return false;
      if (onlyChanged && !changedItemIds?.has(item.id)) return false;
      if (assignee === NOBODY && item.assignee) return false;
      if (assignee && assignee !== NOBODY && item.assignee !== assignee) return false;
      const reviewers = item.reviewers ?? [];
      if (reviewer === NOBODY && reviewers.length > 0) return false;
      if (reviewer && reviewer !== NOBODY && !reviewers.includes(reviewer)) return false;
      if (priority && (item.priority ?? 'normal') !== priority) return false;
      return true;
    });
    const stageIds = new Set(stages.map((s) => s.id));
    const out: PhaseGroup[] = [];
    for (const stage of stages) {
      const phaseItems = matching.filter((item) => item.stageId === stage.id);
      if (phaseItems.length > 0) {
        const allStageItems = items.filter((item) => item.stageId === stage.id);
        const isCompletedStage =
          stage.status === 'done' &&
          allStageItems.length > 0 &&
          allStageItems.every((i) => i.status === 'done');
        out.push({ key: stage.id, title: stage.title, items: phaseItems, isCompletedStage });
      }
    }
    const other = matching.filter((item) => !item.stageId || !stageIds.has(item.stageId));
    if (other.length > 0) {
      out.push({ key: 'other', title: 'Other', items: other, isCompletedStage: false });
    }
    return out;
  }, [changedItemIds, filters, itemById, items, onlyChanged, stages]);

  if (phases.length === 0) {
    const emptyText =
      filters.assignee || filters.reviewer || filters.priority
        ? 'No matching tasks'
        : onlyChanged
          ? 'No changed tasks'
          : filters.status === 'stuck'
            ? 'No stuck tasks'
            : filters.status === 'done'
              ? 'No completed tasks'
              : filters.status === 'all'
                ? 'No tasks yet'
                : 'No open tasks';
    return (
      <div className="px-5 py-3">
        <EmptyLine icon={<Check className="h-4 w-4" />} text={emptyText} />
      </div>
    );
  }

  // When showing 'all' with >= 3 completed stages, auto-collapse completed phases cleanly
  // (never when filtering specifically by 'done' or 'onlyChanged', or when a task inside is selected).
  const completedPhaseCount = phases.filter((p) => p.isCompletedStage).length;
  const autoCollapseCompleted =
    filters.status === 'all' && !onlyChanged && completedPhaseCount >= 3;
  const filterResetKey = `${filters.status}:${filters.assignee}:${filters.reviewer}:${filters.priority}:${onlyChanged ? '1' : '0'}`;

  return (
    <div className="pb-1" data-task-list="">
      {phases.map((phase) => (
        <TaskPhaseSection
          key={phase.key}
          phase={phase}
          defaultCollapsed={autoCollapseCompleted && phase.isCompletedStage}
          selectedId={selectedId}
          itemById={itemById}
          changedItemIds={changedItemIds}
          changedSince={changedSince}
          today={today}
          resetKey={filterResetKey}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
}
