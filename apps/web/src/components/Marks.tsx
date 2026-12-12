import { AlertTriangle, Check, CheckCircle2, Circle, Clock } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ItemStatus, Stage } from '@pharos/schema';
import { DECISION_TONE } from '../lib/counts';
import { STATUS_WORD } from './TaskDetails';

/**
 * Small marks used on more than one screen. Each carries its own tooltip; the small
 * legends in MarkLegends render these same components, so they never drift.
 */

/** "Changed since you last looked": one mark style on every screen. */
export function ChangedMark({ title }: { title: string }) {
  return (
    <span
      role="img"
      title={title}
      aria-label={title}
      data-changed-mark=""
      className="inline-block h-1.5 w-1.5 shrink-0"
      style={{ background: 'var(--accent)' }}
    />
  );
}

/**
 * "Not opened yet": a solid dot that sits before a title, as in a mail inbox. It never shows
 * together with the changed mark (that one is for reports opened before and changed since).
 */
export function UnreadMark({ title = 'Not opened yet' }: { title?: string }) {
  return (
    <span
      role="img"
      title={title}
      aria-label={title}
      data-unread-mark=""
      className="inline-block h-2 w-2 shrink-0"
      style={{ background: 'var(--accent)' }}
    />
  );
}

/**
 * "Waiting on you": the orange number in a solid orange square. Orange means only this.
 * One look on every screen (sidebar, project header,
 * map cards); the words are in the tooltip. `countKey` sets data-count where the number is a
 * count shown on other screens too.
 */
export function WaitingCount({
  count,
  title,
  countKey,
}: {
  count: number;
  title: string;
  countKey?: string;
}) {
  return (
    <span
      data-count={countKey}
      data-waiting-count=""
      title={title}
      aria-label={title}
      className="tabular inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-ctl px-1 text-small font-bold"
      style={{ background: DECISION_TONE.fg, color: 'var(--card)' }}
    >
      {count}
    </span>
  );
}

/** Task status as an icon, with the status word in the tooltip. */
export function TaskStatusMark({ status }: { status: ItemStatus }) {
  const word = STATUS_WORD[status];
  const icon =
    status === 'done' ? (
      <CheckCircle2 className="h-4 w-4" style={{ color: 'var(--ok)' }} aria-hidden="true" />
    ) : status === 'blocked' ? (
      <AlertTriangle className="h-4 w-4" style={{ color: 'var(--danger)' }} aria-hidden="true" />
    ) : status === 'in_progress' ? (
      <Clock className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
    ) : (
      <Circle className="h-4 w-4" style={{ color: 'var(--mute)' }} aria-hidden="true" />
    );
  return (
    <span role="img" title={word} aria-label={word} className="inline-flex shrink-0">
      {icon}
    </span>
  );
}

export const PHASE_WORD: Record<Stage['status'], string> = {
  done: 'Done',
  active: 'In progress',
  upcoming: 'Next',
};

/** Phase number square: a tick when done, dark when in progress, grey when next. */
export function PhaseMark({ status, number }: { status: Stage['status']; number: number }) {
  const word = `Phase ${number}: ${PHASE_WORD[status]}`;
  return (
    <span
      role="img"
      title={word}
      aria-label={word}
      className="tabular grid h-5 w-5 shrink-0 place-items-center rounded-ctl text-small font-bold"
      style={
        status === 'done'
          ? { background: 'var(--ok-soft)', color: 'var(--ok)' }
          : status === 'active'
            ? { background: 'var(--ink)', color: 'var(--bg)' }
            : { background: 'var(--surface-2)', color: 'var(--mute)' }
      }
    >
      {status === 'done' ? <Check className="h-3 w-3" aria-hidden="true" /> : number}
    </span>
  );
}

/**
 * One colour rule for due dates everywhere: past due = red, due within 5 days = ink,
 * later = grey. Orange is kept for what waits on you.
 */
export function deadlineTone(daysUntil: number): { fg: string; soft: string; word: string } {
  if (daysUntil < 0) return { fg: 'var(--danger)', soft: 'var(--danger-soft)', word: 'Past due' };
  if (daysUntil <= 5)
    return { fg: 'var(--ink)', soft: 'var(--surface-2)', word: 'Due within 5 days' };
  return { fg: 'var(--mute)', soft: 'var(--surface-2)', word: 'Due later' };
}

/** A due date as text in the deadline colour (no icon: the date says what it is). */
export function DueDateText({
  label,
  daysUntil,
  title,
}: {
  label: string;
  daysUntil: number;
  title?: string;
}) {
  const tone = deadlineTone(daysUntil);
  const tip = title ? `${title} · ${tone.word}` : tone.word;
  return (
    <span
      title={tip}
      className="tabular inline-flex shrink-0 items-center gap-1 text-small font-semibold"
      style={{ color: tone.fg }}
    >
      {label}
    </span>
  );
}

export type ConnectionState = 'live' | 'paused' | 'sample';

export const CONNECTION_WORD: Record<ConnectionState, string> = {
  live: 'Up to date: changes save on this computer',
  paused: 'Saving on this computer; live updates paused',
  sample: 'Sample data: changes are not saved',
};

/** How long the live-update stream must stay down before the sign shows it as paused. */
export const PAUSE_AFTER_MS = 8000;

/**
 * The connection sign's state, held steady: a short drop (the server restarting after an
 * update) shows nothing; only a drop that lasts PAUSE_AFTER_MS in a row shows "paused",
 * and a reconnect shows "live" again at once.
 */
export function useConnectionState(
  mode: 'server' | 'offline',
  connected: boolean,
  delayMs: number = PAUSE_AFTER_MS,
): ConnectionState {
  const down = mode === 'server' && !connected;
  const [longDrop, setLongDrop] = useState(false);
  useEffect(() => {
    if (!down) {
      setLongDrop(false);
      return;
    }
    const timer = window.setTimeout(() => setLongDrop(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [down, delayMs]);
  if (mode !== 'server') return 'sample';
  return down && longDrop ? 'paused' : 'live';
}

/** The dot beside the Pharos name: whether changes are saved and live. */
export function ConnectionDot({ state }: { state: ConnectionState }) {
  return (
    <span
      role="img"
      title={CONNECTION_WORD[state]}
      aria-label={CONNECTION_WORD[state]}
      className="inline-block h-2 w-2 shrink-0"
      style={
        state === 'sample'
          ? { border: '1.5px solid var(--faint)' }
          : { background: state === 'live' ? 'var(--ok)' : 'var(--danger)' }
      }
    />
  );
}

/** A partial ring always keeps a clear gap, so "11 of 12" never looks finished. */
function partialArc(share: number, length: number): number {
  return Math.min(Math.max(share * length, 1.5), length - 7);
}

/**
 * Fill-in progress as one ring: empty when nothing is answered, a partial ring while some
 * are, a ring with a tick when every shown field is answered. The words are in the tooltip.
 */
export function FillMark({ answered, total }: { answered: number; total: number }) {
  const shown = Math.min(answered, total);
  const state = total > 0 && shown >= total ? 'done' : shown > 0 ? 'partial' : 'empty';
  const label = `${shown} of ${total} answered`;
  const r = 5.25;
  const length = 2 * Math.PI * r;
  const share = total > 0 ? shown / total : 0;
  return (
    <span
      role="img"
      title={label}
      aria-label={label}
      data-fill-mark={state}
      className="inline-flex h-3.5 w-3.5 shrink-0"
    >
      <svg viewBox="0 0 14 14" className="h-3.5 w-3.5" aria-hidden="true">
        <circle
          cx="7"
          cy="7"
          r={r}
          fill="none"
          strokeWidth="1.5"
          style={{ stroke: state === 'done' ? 'var(--ok)' : 'var(--faint)' }}
        />
        {state === 'partial' && (
          <circle
            cx="7"
            cy="7"
            r={r}
            fill="none"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeDasharray={`${partialArc(share, length)} ${length}`}
            transform="rotate(-90 7 7)"
            className="transition-[stroke-dasharray] duration-300 motion-reduce:transition-none"
            style={{ stroke: 'var(--accent)' }}
          />
        )}
        {state === 'done' && (
          <path
            d="M4.6 7.2 6.3 8.8 9.4 5.4"
            fill="none"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ stroke: 'var(--ok)' }}
          />
        )}
      </svg>
    </span>
  );
}
