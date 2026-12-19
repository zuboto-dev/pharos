import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  CircleHelp,
  Clock,
  Map as MapIcon,
  RotateCcw,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { Link } from 'react-router';
import {
  computeConnections,
  evaluateItemReviewGate,
  formatAgentClaimLabel,
  getClaimAgeInfo,
  type Decision,
  type Item,
} from '@pharos/schema';
import { formatClaimTime, formatRelativeTime, formatShortDate } from '../lib/theme';
import { DECISION_TONE } from '../lib/counts';
import { useDecisionParam } from '../lib/decisionDetails';
import { STATUS_WORD, kindMeta, statusTone } from '../lib/taskMeta';
import { findItem, useWorkspace } from '../state/workspace';
import { CommentThread } from './CommentThread';
import { reportHref, taskHref } from './ConnectedStrip';
import { CopyReferenceButton } from './CopyReferenceButton';
import { FileTypeIcon, useOpenFile } from './FilePreviewDrawer';
import { ForceReleaseControl, useNowTick } from './ForceReleaseControl';
import { OwnerMenu } from './OwnerMenu';
import { TaskFieldsBlock, formatFullDateTime, personName } from './TaskFields';
import { PersonMark } from './PersonMark';

export { STATUS_WORD, kindMeta, statusTone };

/** Held-by mark: who is working on a task, claim age, and stale highlight (>= 2h). */
export function HeldByMark({
  item,
  size = 'md',
  nowMs,
}: {
  item: Item;
  size?: 'sm' | 'md';
  nowMs?: number;
}) {
  if (!item.claimedBy) return null;
  const ageInfo = getClaimAgeInfo(item.claimedAt, nowMs);
  const stale = Boolean(ageInfo?.stale);
  const ageText = item.claimedAt ? formatRelativeTime(item.claimedAt) : null;
  const claimDisplay = formatAgentClaimLabel(item.claimedBy);
  const runDetail = claimDisplay !== item.claimedBy ? ` (${item.claimedBy})` : '';
  const label = stale
    ? `Being worked on by ${claimDisplay}${runDetail} since ${formatClaimTime(item.claimedAt)} · stale claim${ageText ? ` (${ageText})` : ''}`
    : `Being worked on by ${claimDisplay}${runDetail} since ${formatClaimTime(item.claimedAt)}`;
  return (
    <span
      title={label}
      aria-label={label}
      data-claim-holder={item.claimedBy}
      data-claim-stale={stale ? '1' : undefined}
      className={
        size === 'sm'
          ? 'inline-flex min-w-0 max-w-[105px] items-center gap-1 text-small font-semibold'
          : 'inline-flex items-center gap-1 text-small font-semibold'
      }
      style={{ color: stale ? 'var(--warn)' : 'var(--accent)' }}
    >
      <span className={`inline-flex shrink-0 ${size === 'sm' ? 'scale-[0.8]' : ''}`}>
        <PersonMark name={item.claimedBy} label={claimDisplay} decorative />
      </span>
      <span className="truncate">{claimDisplay}</span>
      {size === 'md' && ageText && (
        <span className="tabular shrink-0 font-normal" data-claim-age="">
          · {ageText}
          {stale ? ' · stale' : ''}
        </span>
      )}
    </span>
  );
}

function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <h4 className="ph-heading mb-1.5 flex items-center gap-1.5">
      {children}
    </h4>
  );
}

/**
 * Reviewer confirmation status and owner controls (confirm/withdraw + any-one vs all-reviewers rule).
 * Only shown on tasks that list reviewers. Every button leads with an icon and has a title.
 */
function TaskReviewGateBlock({ item }: { item: Item }) {
  const { reviewItem } = useWorkspace();
  const [busy, setBusy] = useState(false);
  const gate = evaluateItemReviewGate(item);
  if (!gate.required) return null;

  const isDone = item.status === 'done';
  const ownerIsReviewer = gate.reviewers.some((r) => r.toLowerCase() === 'owner');
  const ownerIsWorker =
    item.assignee?.trim().toLowerCase() === 'owner' ||
    item.claimedBy?.trim().toLowerCase() === 'owner';
  const canOwnerReview = ownerIsReviewer && !ownerIsWorker && !isDone;
  const ownerConfirmed = gate.confirmedReviewers.some((r) => r.toLowerCase() === 'owner');
  const confirmWouldSatisfy =
    gate.policy === 'any' ||
    (gate.pendingReviewers.length === 1 && gate.pendingReviewers[0]?.toLowerCase() === 'owner');

  const confirmedCount = gate.confirmedReviewers.length;
  const totalCount = gate.reviewers.length;
  const policyLabel = gate.policy === 'all' ? 'All reviewers' : 'Any 1 reviewer';
  const nextPolicy = gate.policy === 'all' ? 'any' : 'all';

  const runReview = async (input: Parameters<typeof reviewItem>[1]) => {
    if (busy) return;
    setBusy(true);
    try {
      await reviewItem(item.id, input);
    } finally {
      setBusy(false);
    }
  };

  const summaryText = gate.satisfied
    ? confirmedCount > 0
      ? `Confirmed (${confirmedCount}/${totalCount})`
      : 'Confirmed'
    : `${confirmedCount}/${totalCount} confirmed · waiting on ${gate.pendingReviewers.map(personName).join(', ')}`;

  const showMarkDoneStandalone = !isDone && gate.satisfied && (!canOwnerReview || ownerConfirmed);

  return (
    <div
      data-task-review-gate=""
      data-review-policy={gate.policy}
      data-review-satisfied={gate.satisfied ? 'true' : 'false'}
      className="space-y-2 border-b pb-3"
      style={{ borderColor: 'var(--line)' }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className="inline-flex min-w-0 items-center gap-1.5 text-small font-semibold"
          style={{ color: gate.satisfied ? 'var(--ok)' : 'var(--mute)' }}
        >
          {gate.satisfied ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          )}
          <span className="break-words">{summaryText}</span>
        </span>
        {!isDone ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void runReview({ reviewPolicy: nextPolicy })}
            title={
              gate.policy === 'all'
                ? 'All reviewers must confirm before done — click to switch to any 1 reviewer'
                : 'Any 1 reviewer must confirm before done — click to require all reviewers'
            }
            aria-label={`Review rule: ${policyLabel}`}
            data-review-policy-toggle={gate.policy}
            className="inline-flex h-ctl-sm shrink-0 cursor-pointer items-center gap-1 rounded-ctl border px-2 text-small font-normal transition hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:cursor-wait disabled:opacity-60"
            style={{ borderColor: 'var(--line)', color: 'var(--mute)', background: 'var(--card)' }}
          >
            {gate.policy === 'all' ? (
              <Users className="h-3 w-3 shrink-0" aria-hidden="true" />
            ) : (
              <UserCheck className="h-3 w-3 shrink-0" aria-hidden="true" />
            )}
            <span>{policyLabel}</span>
          </button>
        ) : (
          <span className="text-small" style={{ color: 'var(--mute)' }}>
            {policyLabel}
          </span>
        )}
      </div>

      {(canOwnerReview || showMarkDoneStandalone) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {canOwnerReview && !ownerConfirmed && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runReview({ action: 'confirm' })}
                title="Confirm your review for this task"
                aria-label="Confirm review"
                data-review-confirm=""
                className="inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-2.5 text-small font-semibold transition hover:border-[var(--ok)] disabled:cursor-wait disabled:opacity-60"
                style={{
                  borderColor: 'var(--line-strong)',
                  background: 'var(--card)',
                  color: 'var(--ink)',
                }}
              >
                <Check className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ok)' }} aria-hidden="true" />
                <span>Confirm review</span>
              </button>
              {confirmWouldSatisfy && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void runReview({ action: 'confirm', markDone: true })}
                  title="Confirm your review and mark this task done"
                  aria-label="Confirm review and mark done"
                  data-review-confirm-done=""
                  className="inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-2.5 text-small font-semibold transition hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
                  style={{
                    borderColor: 'var(--ok)',
                    background: 'var(--ok)',
                    color: 'var(--card)',
                  }}
                >
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Confirm &amp; done</span>
                </button>
              )}
            </>
          )}
          {showMarkDoneStandalone && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void runReview({ markDone: true })}
              title="Mark this reviewed task done"
              aria-label="Mark task done"
              data-review-mark-done=""
              className="inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-2.5 text-small font-semibold transition hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
              style={{
                borderColor: 'var(--ok)',
                background: 'var(--ok)',
                color: 'var(--card)',
              }}
            >
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Mark done</span>
            </button>
          )}
          {canOwnerReview && ownerConfirmed && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void runReview({ action: 'revoke' })}
              title="Withdraw your review confirmation"
              aria-label="Withdraw review confirmation"
              data-review-revoke=""
              className="inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-2.5 text-small font-normal transition hover:border-[var(--danger)] hover:text-[var(--danger)] disabled:cursor-wait disabled:opacity-60"
              style={{ borderColor: 'var(--line)', color: 'var(--mute)', background: 'var(--card)' }}
            >
              <RotateCcw className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>Withdraw confirmation</span>
            </button>
          )}
        </div>
      )}

      {gate.confirmations.length > 0 && (
        <ul
          data-review-confirmations=""
          className="space-y-1 text-small leading-snug"
          style={{ color: 'var(--mute)' }}
        >
          {gate.confirmations.map((c) => (
            <li key={c.reviewer} className="break-words">
              <strong style={{ color: 'var(--ink)' }}>{personName(c.reviewer)}</strong> confirmed{' '}
              <span title={formatFullDateTime(c.confirmedAt)}>
                {formatRelativeTime(c.confirmedAt)}
              </span>
              {c.note ? ` — ${c.note}` : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A linked thing in the panel: an open row with a hairline under it, no box. */
const ROW =
  'flex w-full cursor-pointer items-center justify-between gap-2 border-b py-2 text-left text-body font-normal text-inherit no-underline transition hover:text-[var(--accent)]';
const ROW_STYLE = { borderColor: 'var(--line)' };

/**
 * Everything about one task in one place: status, held-by mark, what it waits on and
 * unblocks, its report, source files, linked decision (as a link), done-when, and the one
 * comment thread.
 */
export function TaskDetails({
  itemId,
  onSelectItem,
  hrefForDecision,
}: {
  itemId: string;
  /** Show another task in the same panel (depends on / unblocks rows). */
  onSelectItem?: (itemId: string) => void;
  /** Where a linked decision opens; defaults to the decision panel on this page. */
  hrefForDecision?: (decision: Decision) => string;
}) {
  const { data } = useWorkspace();
  const openFilePreview = useOpenFile();
  const nowMs = useNowTick();
  // The decision row opens the decision details panel (?decision=<id>) on this page
  const decisionPanel = useDecisionParam();
  const item = findItem(data.items, itemId);
  // What this task waits on, unblocks, cites and answers to: the one connection graph
  const connections = useMemo(
    () => computeConnections(data, { kind: 'task', id: itemId }),
    [data, itemId],
  );

  if (!item) return null;

  const upstream = connections.upstreamTasks;
  const downstream = connections.downstreamTasks;
  const docs = connections.reports;
  const files = connections.files;
  const linkedDecisions = connections.decisions;
  const tone = statusTone(item.status);

  // A task row leads with its kind's icon, as the report and source rows lead with theirs
  const taskRowLabel = (t: Item) => {
    const meta = kindMeta(t.kind);
    const KindIcon = meta.icon;
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <KindIcon className="h-3.5 w-3.5 shrink-0" style={{ color: meta.fg }} aria-hidden="true" />
        <span className="truncate">{t.title}</span>
      </span>
    );
  };
  const taskRow = (t: Item, trailing: ReactNode) =>
    onSelectItem ? (
      <button
        key={t.id}
        type="button"
        onClick={() => onSelectItem(t.id)}
        title={`Open task: ${t.title}`}
        className={ROW}
        style={ROW_STYLE}
      >
        {taskRowLabel(t)}
        {trailing}
      </button>
    ) : (
      // Without a panel to show it in, the task opens in its project's map
      <Link
        key={t.id}
        to={taskHref(t)}
        title={`Open task: ${t.title}`}
        className={ROW}
        style={ROW_STYLE}
      >
        {taskRowLabel(t)}
        {trailing}
      </Link>
    );

  return (
    <div className="flex flex-col" data-task-details={item.id}>
      <div className="space-y-4 px-4 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <span data-task-status={item.status} className="ph-status" style={{ color: tone.fg }}>
            {STATUS_WORD[item.status]}
          </span>
          <HeldByMark item={item} nowMs={nowMs} />
          <ForceReleaseControl item={item} nowMs={nowMs} />
          {item.dueDate && (
            <span
              className="tabular inline-flex items-center gap-1 text-body"
              style={{ color: 'var(--mute)' }}
              title="Due date"
            >
              Due {formatShortDate(item.dueDate)}
            </span>
          )}
        </div>

        <p className="text-body leading-relaxed">{item.summary}</p>

        <TaskFieldsBlock item={item} />

        <TaskReviewGateBlock item={item} />

        {item.doneWhen && (
          <div>
            <SectionLabel>Done when</SectionLabel>
            <p className="text-body leading-snug">{item.doneWhen}</p>
          </div>
        )}

        {item.outcomes.length > 0 && (
          <div>
            <SectionLabel>Outcomes</SectionLabel>
            <ul className="space-y-1 pl-4 text-body leading-snug" style={{ color: 'var(--mute)' }}>
              {item.outcomes.map((outcome, idx) => (
                <li key={idx} className="list-disc">
                  {outcome}
                </li>
              ))}
            </ul>
          </div>
        )}

        {upstream.length > 0 && (
          <div>
            <SectionLabel>Depends on</SectionLabel>
            <div className="space-y-1">
              {upstream.map((u) =>
                taskRow(
                  u,
                  <span className="shrink-0 text-small" style={{ color: statusTone(u.status).fg }}>
                    {STATUS_WORD[u.status]}
                  </span>,
                ),
              )}
            </div>
          </div>
        )}

        {downstream.length > 0 && (
          <div>
            <SectionLabel>Unblocks</SectionLabel>
            <div className="space-y-1">
              {downstream.map((d) =>
                taskRow(d, <ArrowRight className="h-3 w-3 shrink-0 text-[var(--mute)]" aria-hidden="true" />),
              )}
            </div>
          </div>
        )}

        {docs.length > 0 && (
          <div>
            <SectionLabel>Report</SectionLabel>
            <div className="space-y-1">
              {docs.map((doc) => (
                <Link
                  key={doc.id}
                  to={reportHref(doc)}
                  title={doc.takeaway || `Open report: ${doc.title}`}
                  className={ROW}
                  style={ROW_STYLE}
                >
                  <span className="truncate">{doc.title}</span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                </Link>
              ))}
            </div>
          </div>
        )}

        {files.length > 0 && (
          <div>
            <SectionLabel>Sources</SectionLabel>
            <div className="space-y-1">
              {files.map((file) => (
                <button
                  key={file.id}
                  type="button"
                  onClick={() => openFilePreview(file.id)}
                  title={`${file.name} · ${file.folder}`}
                  className={ROW}
                  style={ROW_STYLE}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    {/* The file's type is meaning (a table, a scan, a picture), so it keeps its icon */}
                    <FileTypeIcon type={file.fileType} className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" />
                    <span className="truncate">{file.name}</span>
                  </span>
                  <span className="shrink-0 text-small" style={{ color: 'var(--mute)' }}>
                    {file.folder}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {linkedDecisions.length > 0 && (
          <div>
            <SectionLabel>Decision</SectionLabel>
            <div className="space-y-1">
              {linkedDecisions.map((dec) => {
                const open = dec.status === 'open';
                return (
                  <Link
                    key={dec.id}
                    to={hrefForDecision ? hrefForDecision(dec) : decisionPanel.hrefFor(dec.id)}
                    title={open ? 'Waiting on your answer' : 'Answered'}
                    className={ROW}
                    style={ROW_STYLE}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      {open ? (
                        <CircleHelp
                          className="h-3.5 w-3.5 shrink-0"
                          style={{ color: DECISION_TONE.fg }}
                          aria-label="Waiting on your answer"
                        />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--ok)]" aria-label="Answered" />
                      )}
                      <span className="truncate">{dec.title}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {open && dec.dueDate && (
                        <span className="tabular text-small" style={{ color: 'var(--mute)' }}>
                          {formatShortDate(dec.dueDate)}
                        </span>
                      )}
                      <ArrowRight className="h-3.5 w-3.5 text-[var(--mute)]" aria-hidden="true" />
                    </span>
                  </Link>
                );
              })}
            </div>
          </div>
        )}

        <CommentThread target={{ kind: 'item', id: item.id }} comments={item.comments ?? []} />
      </div>
    </div>
  );
}

/** Header line of the one task panel beside the map. */
export function TaskHeading({ item, phaseTitle }: { item: Item; phaseTitle?: string }) {
  const meta = kindMeta(item.kind);
  const Icon = meta.icon;
  return (
    <div className="min-w-0">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <span
          data-task-kind={item.kind}
          className="inline-flex items-center gap-1 text-small font-semibold"
          style={{ color: meta.fg }}
        >
          <Icon className="h-3 w-3" aria-hidden="true" /> {meta.label}
        </span>
        {phaseTitle && (
          <span className="truncate text-small" style={{ color: 'var(--mute)' }} title="Phase">
            {phaseTitle}
          </span>
        )}
      </div>
      <h3 className="text-lead font-bold leading-snug">{item.title}</h3>
    </div>
  );
}

/**
 * The task panel as a drawer over a page (the report page): the same details as beside the map,
 * so a task linked from a report opens without leaving it. "Open on map" goes to the map.
 */
export function TaskDetailsDrawer({
  item,
  onClose,
  onSelectItem,
  hrefForDecision,
}: {
  item: Item;
  onClose: () => void;
  /** Show another task in this drawer (depends on / unblocks rows). */
  onSelectItem?: (itemId: string) => void;
  hrefForDecision?: (decision: Decision) => string;
}) {
  const { data } = useWorkspace();
  const stage = data.stages.find((s) => s.id === item.stageId);
  // Escape closes the drawer, unless another window (a file preview, a picture) is open over it
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"]:not([data-task-details-drawer])')) return;
      closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/35"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`Task details: ${item.title}`}
        data-task-details-drawer={item.id}
        data-panel-kind="item"
        className="flex h-full w-full max-w-lg flex-col border-l ph-pop"
        style={{ background: 'var(--card)', borderColor: 'var(--line)' }}
      >
        <div
          className="flex shrink-0 items-start justify-between gap-3 border-b px-4 py-3"
          style={{ borderColor: 'var(--line)' }}
        >
          <TaskHeading item={item} phaseTitle={stage?.title} />
          <span className="flex shrink-0 items-center gap-0.5">
            <Link
              to={taskHref(item)}
              title="Open on map"
              aria-label="Open on map"
              data-open-on-map=""
              className="ph-icon-btn"
            >
              <MapIcon className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
            <CopyReferenceButton kind="task" id={item.id} />
            <OwnerMenu
              kind="task"
              id={item.id}
              title={item.title}
              archived={Boolean(item.archivedAt)}
              buttonClassName="ph-icon-btn"
              onDeleted={onClose}
            />
            <button
              type="button"
              onClick={onClose}
              title="Close details"
              aria-label="Close details"
              className="ph-icon-btn"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </span>
        </div>
        <div className="ph-scroll min-h-0 flex-1 overflow-y-auto">
          <TaskDetails
            itemId={item.id}
            onSelectItem={onSelectItem}
            hrefForDecision={hrefForDecision}
          />
        </div>
      </aside>
    </div>
  );
}
