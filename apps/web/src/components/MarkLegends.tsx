import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Calendar, Check, Circle, Info, Link2 } from 'lucide-react';
import type { ItemStatus, ProjectStatus, Stage } from '@pharos/schema';
import { statusMeta } from '../lib/theme';
import { PHASE_WORD, PhaseMark, TaskStatusMark } from './Marks';
import { STATUS_WORD } from './TaskDetails';
import { AssigneeMark, PriorityMark } from './TaskFields';

/**
 * Small legends that live where their marks are used over and over: the map, the
 * Portfolio status column, the Tasks list. Marks that appear on many screens carry their
 * own tooltip instead and have no legend.
 */

/** Info icon that opens a small panel below it; Escape or a click outside closes it. */
export function InfoPopover({
  label,
  width = 300,
  align = 'right',
  children,
}: {
  label: string;
  width?: number;
  align?: 'left' | 'right';
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  // Fixed position from the button, so a panel with hidden overflow cannot clip it
  useLayoutEffect(() => {
    if (!open || !btnRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    const left = align === 'right' ? r.right - width : r.left;
    setPos({ top: r.bottom + 6, left: Math.max(8, Math.min(left, window.innerWidth - width - 8)) });
  }, [open, align, width]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onScroll = () => setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={label}
        aria-label={label}
        aria-expanded={open}
        className="grid h-ctl-sm w-ctl-sm shrink-0 cursor-pointer place-items-center rounded-ctl transition hover:bg-[var(--surface-2)]"
        style={{ color: open ? 'var(--ink)' : 'var(--faint)' }}
      >
        <Info className="h-3.5 w-3.5" />
      </button>
      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label={label}
          className="ph-panel fixed z-50 space-y-2.5 p-3.5 text-left font-normal normal-case tracking-normal"
          style={{
            width,
            top: pos?.top ?? -9999,
            left: pos?.left ?? -9999,
            boxShadow: 'var(--shadow-pop)',
            color: 'var(--ink)',
          }}
        >
          {children}
        </div>
      )}
    </>
  );
}

export function LegendGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section
      className="border-t pt-2 first:border-t-0 first:pt-0"
      style={{ borderColor: 'var(--line)' }}
    >
      <h3 className="ph-heading mb-1">
        {title}
      </h3>
      <ul className="space-y-0.5">{children}</ul>
    </section>
  );
}

export function LegendRow({
  mark,
  word,
  markWidth = 52,
}: {
  mark: ReactNode;
  word: string;
  markWidth?: number;
}) {
  return (
    <li className="flex items-center gap-2.5 text-body">
      <span
        className="inline-flex shrink-0 items-center"
        style={{ width: markWidth }}
        aria-hidden="true"
      >
        {mark}
      </span>
      <span style={{ color: 'var(--mute)' }}>{word}</span>
    </li>
  );
}

function LineSample({
  dashed,
  strong,
  accent,
}: {
  dashed?: boolean;
  strong?: boolean;
  accent?: boolean;
}) {
  const color = accent ? 'var(--accent)' : 'var(--line-strong)';
  return (
    <svg width="44" height="10" viewBox="0 0 44 10" aria-hidden="true">
      <line
        x1="1"
        y1="5"
        x2={dashed ? 43 : 37}
        y2="5"
        stroke={color}
        strokeWidth={accent ? 2 : strong ? 1.5 : 1.25}
        strokeDasharray={dashed ? '4 3' : undefined}
      />
      {!dashed && <path d="M36,1.5 L43,5 L36,8.5 z" fill={color} />}
    </svg>
  );
}

const PHASE_STATES: Stage['status'][] = ['done', 'active', 'upcoming'];

/** What the phase, task and line marks on the project map mean. */
export function MapLegend({ helpText }: { helpText: string }) {
  return (
    <>
      <div className="text-small" style={{ color: 'var(--mute)' }}>
        {helpText}
      </div>
      <LegendGroup title="Phases">
        {PHASE_STATES.map((s, i) => (
          <LegendRow key={s} mark={<PhaseMark status={s} number={i + 1} />} word={PHASE_WORD[s]} />
        ))}
      </LegendGroup>
      <LegendGroup title="Tasks">
        <LegendRow mark={<Circle className="h-3 w-3 text-[var(--faint)]" />} word="Open" />
        <LegendRow mark={<Check className="h-3.5 w-3.5 text-[var(--ok)]" />} word="Done" />
        <LegendRow
          mark={<AlertTriangle className="h-3.5 w-3.5 text-[var(--danger)]" />}
          word="Blocked (red edge)"
        />
        <LegendRow mark={<Calendar className="h-3.5 w-3.5 text-[var(--ink)]" />} word="Deadline" />
      </LegendGroup>
      <LegendGroup title="Lines">
        <LegendRow mark={<LineSample strong />} word="Next phase" />
        <LegendRow mark={<LineSample />} word="Task waits on the one before" />
        <LegendRow mark={<LineSample dashed />} word="Report linked to a task" />
        <LegendRow mark={<LineSample accent />} word="Linked to what you picked" />
      </LegendGroup>
    </>
  );
}

/** The project's place on the map bar: info icon with the help line and the legend. */
export function MapInfoButton({ helpText }: { helpText: string }) {
  return (
    <InfoPopover label="What the map shows" width={300}>
      <MapLegend helpText={helpText} />
    </InfoPopover>
  );
}

const PROJECT_STATES: ProjectStatus[] = ['on_track', 'attention', 'at_risk', 'completed', 'paused'];

/** Project status words with their square mark, for the Portfolio status column. */
export function ProjectStatusLegend() {
  return (
    <LegendGroup title="Project status">
      {PROJECT_STATES.map((s) => {
        const m = statusMeta(s);
        return (
          <LegendRow
            key={s}
            mark={
              <span className="ph-status" style={{ color: m.fg }}>
                {m.label}
              </span>
            }
            word={m.hint}
            markWidth={84}
          />
        );
      })}
    </LegendGroup>
  );
}

const TASK_STATES: ItemStatus[] = ['open', 'in_progress', 'blocked', 'done'];

/** Task status icons, for a task list header. */
export function TaskStatusLegend() {
  return (
    <LegendGroup title="Task status">
      {TASK_STATES.map((s) => (
        <LegendRow key={s} mark={<TaskStatusMark status={s} />} word={STATUS_WORD[s]} />
      ))}
      <LegendRow
        mark={<Link2 className="h-3.5 w-3.5" style={{ color: 'var(--ink)' }} />}
        word="Waiting on another task"
      />
    </LegendGroup>
  );
}

/** Who and priority marks on a task row, for a task list header. */
export function TaskMarksLegend() {
  return (
    <LegendGroup title="Who and priority">
      <LegendRow mark={<AssigneeMark name="Claude" />} word="Who is assigned: their picture, a person icon or the agent's own icon" />
      <LegendRow mark={<PriorityMark priority="high" />} word="High priority" />
    </LegendGroup>
  );
}
