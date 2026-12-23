import { useMemo } from 'react';
import { Send, X } from 'lucide-react';
import type { Decision, DecisionOption } from '@pharos/schema';
import { useWorkspace } from '../state/workspace';
import { CommentThread, type CommentTarget, type ThreadEntry } from './CommentThread';
import { Spinner } from './WorkingSign';

/** An option that asks for changes ("Merge with changes", "Revise") takes a note with it. */
export function asksForChanges(opt: Pick<DecisionOption, 'id' | 'label'>): boolean {
  return /(?:^|[\s_\-/])(?:chang|revis|edit|amend|adjust)/i.test(`${opt.id} ${opt.label}`);
}

/**
 * The note that goes with one choice: shown only after an option that asks for changes is
 * picked, or after "Add a reason". Sent together with the choice.
 */
export function ChoiceNoteBox({
  optionLabel,
  value,
  onChange,
  onSend,
  onCancel,
  busy,
  label: labelOverride,
  sendLabel: sendLabelOverride,
}: {
  /** The option the note goes with; null when the owner opened it without picking an option. */
  optionLabel: string | null;
  value: string;
  onChange: (value: string) => void;
  onSend?: () => void;
  onCancel: () => void;
  busy: boolean;
  /** Overrides the box's name and placeholder (the decision panel calls it "Reason"). */
  label?: string;
  /** Overrides the send button's accessible name and tooltip. */
  sendLabel?: string;
}) {
  const label =
    labelOverride ??
    (optionLabel ? `What should change (${optionLabel})` : 'Reason for your choice');
  const sendLabel = sendLabelOverride ?? (optionLabel ? `Send: ${optionLabel}` : 'Send');
  const canSend = !busy && value.trim().length > 0;
  return (
    <div data-choice-note className="flex items-center gap-1.5">
      <input
        type="text"
        autoFocus
        disabled={busy}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && onSend && canSend) {
            e.preventDefault();
            onSend();
          }
          if (e.key === 'Escape' && !busy) {
            e.preventDefault();
            onCancel();
          }
        }}
        placeholder={labelOverride ?? (optionLabel ? 'What should change' : 'Reason')}
        aria-label={label}
        title={label}
        className="h-ctl-sm min-w-0 flex-1 rounded-ctl border px-2.5 text-body outline-none focus:border-[var(--accent)] disabled:opacity-60"
        style={{ borderColor: 'var(--accent)', background: 'var(--bg)', color: 'var(--ink)' }}
      />
      {onSend && (
        <button
          type="button"
          onClick={onSend}
          disabled={!canSend}
          title={sendLabel}
          aria-label={sendLabel}
          data-choice-note-send
          className="inline-flex h-ctl-sm shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-ctl border px-2.5 text-small font-semibold transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
          style={{
            borderColor: 'var(--accent)',
            background: 'var(--accent)',
            color: 'var(--card)',
          }}
        >
          {busy ? <Spinner label="Saving" /> : <Send className="h-3.5 w-3.5" aria-hidden="true" />}
          <span>Send</span>
        </button>
      )}
      <button
        type="button"
        onClick={onCancel}
        disabled={busy}
        title="Cancel"
        aria-label="Cancel note"
        className="ph-icon-btn shrink-0"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/**
 * Merges comments from a report and one or more linked decisions into a single chronological
 * thread, deduplicated by id while preserving relative order for equal timestamps.
 */
export function mergeThreadComments(
  ...lists: ReadonlyArray<readonly ThreadEntry[] | undefined>
): ThreadEntry[] {
  const seen = new Set<string>();
  const merged: ThreadEntry[] = [];
  for (const list of lists) {
    if (!list) continue;
    for (const c of list) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      merged.push(c);
    }
  }
  return merged.sort((a, b) =>
    a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0,
  );
}

/**
 * The thread a decision's comments live in: its report's thread when it has a report, else its own.
 * Always merges comments stored directly on the decision (for example agent notes posted against
 * `decisionId` over MCP) so they are visible and clearable in the UI.
 */
export function useDecisionThread(decision: Decision): {
  target: CommentTarget & { kind: 'document' | 'decision' };
  comments: readonly ThreadEntry[];
  reportTitle?: string;
} {
  const { getDocument } = useWorkspace();
  const report = decision.documentId ? getDocument(decision.documentId) : undefined;
  const comments = useMemo(
    () =>
      report
        ? mergeThreadComments(report.comments, decision.comments)
        : (decision.comments ?? []),
    [report, decision.comments],
  );
  if (report) {
    return {
      target: { kind: 'document', id: report.id },
      comments,
      reportTitle: report.title,
    };
  }
  return { target: { kind: 'decision', id: decision.id }, comments };
}

/** The decision panel's comments: the one comment thread, shared with the report when there is one. */
export function DecisionComments({ decision }: { decision: Decision }) {
  const { target, comments, reportTitle } = useDecisionThread(decision);
  return (
    <CommentThread
      target={target}
      comments={comments}
      aside={
        reportTitle ? (
          <span
            className="ml-1 truncate normal-case tracking-normal"
            style={{ color: 'var(--faint)' }}
            title={`Shared with the report: ${reportTitle}`}
          >
            · {reportTitle}
          </span>
        ) : undefined
      }
    />
  );
}
