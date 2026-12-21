import { Link } from 'react-router';
import type { Decision } from '@pharos/schema';
import { DECISION_TONE } from '../lib/counts';
import { useDecisionParam } from '../lib/decisionDetails';
import { useWorkspace } from '../state/workspace';
import { DateChip } from './DateChip';
import { InboxProjectTag, ProjectNameForReaders } from './InboxRows';

export type DecisionStateKey = 'open' | 'decided' | 'deferred' | 'declined';

/** The decision's state: its key, the words for the tooltip, and the short outcome shown in the row. */
export function decisionState(decision: Decision): {
  key: DecisionStateKey;
  label: string;
  outcome: string;
} {
  const chosen = decision.options.find((o) => o.id === decision.chosenOptionId);
  if (decision.status === 'decided') {
    return {
      key: 'decided',
      label: chosen ? `Decided: ${chosen.label}` : 'Decided',
      outcome: chosen?.label ?? 'Decided',
    };
  }
  if (decision.status === 'declined') return { key: 'declined', label: 'Declined', outcome: 'Declined' };
  if (decision.status === 'deferred') return { key: 'deferred', label: 'Deferred', outcome: 'Deferred' };
  return { key: 'open', label: 'Waiting for your answer', outcome: 'Answer' };
}

/** The outcome is plain words; only "Answer" (waiting on you) is orange, with its square mark. */
const OUTCOME_STYLE: Record<DecisionStateKey, { color: string }> = {
  open: { color: DECISION_TONE.fg },
  decided: { color: 'var(--ink)' },
  deferred: { color: 'var(--mute)' },
  declined: { color: 'var(--mute)' },
};

/**
 * One decision as one line, the same wherever a decision is listed (Inbox, report page):
 * the project's icon where several projects are listed, the title, a date, and "Answer" or
 * the outcome. A click opens the decision details panel (?decision=<id>).
 */
export function DecisionRow({
  decision,
  showProject = false,
  href,
}: {
  decision: Decision;
  /** Show the project's icon (lists that mix projects, like the Inbox). */
  showProject?: boolean;
  /** Link target; defaults to opening the decision panel on this page, keeping other parameters. */
  href?: string;
}) {
  const { getProject, today } = useWorkspace();
  const details = useDecisionParam();
  const project = showProject ? getProject(decision.projectId) : undefined;
  const selected = details.openId === decision.id;
  const state = decisionState(decision);
  const dateKind =
    state.key === 'open' ? (decision.dueDate ? 'due' : 'asked') : state.key;
  const date = state.key === 'open' && decision.dueDate ? decision.dueDate : decision.updatedAt;

  return (
    <div
      data-decision-row={decision.id}
      data-decision-status={state.key}
      data-selected={selected ? 'true' : undefined}
      className="relative flex min-h-[44px] items-center gap-2 px-2 py-2 transition hover:bg-[var(--surface-2)] sm:gap-3"
      style={
        selected
          ? { background: 'var(--surface-2)', boxShadow: 'inset 3px 0 0 var(--accent)' }
          : undefined
      }
    >
      {showProject && (
        <InboxProjectTag project={project} to={href ?? details.hrefFor(decision.id)} />
      )}
      <Link
        to={href ?? details.hrefFor(decision.id)}
        title="See all details"
        aria-current={selected ? 'true' : undefined}
        data-decision-row-title=""
        className="min-w-0 flex-1 truncate text-body font-semibold text-inherit no-underline after:absolute after:inset-0 hover:text-[var(--accent)] sm:min-w-40"
      >
        {showProject && <ProjectNameForReaders project={project} />}
        {decision.title}
      </Link>
      <span className="hidden shrink-0 sm:inline-flex">
        <DateChip date={date} today={today} kind={dateKind} />
      </span>
      <span
        data-decision-state={state.key}
        data-decision-row-outcome
        title={state.label}
        aria-label={state.label}
        // A long answered outcome gives way to the title on small screens; "Answer" never shrinks
        className={`max-w-[30%] truncate text-small sm:max-w-[40%] ${
          state.key === 'open' ? 'ph-status shrink-0' : 'min-w-0 shrink font-normal'
        }`}
        style={OUTCOME_STYLE[state.key]}
      >
        {state.outcome}
      </span>
    </div>
  );
}
