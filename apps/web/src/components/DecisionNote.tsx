import { Send, X } from 'lucide-react';
import type { Decision, DecisionOption } from '@pharos/schema';
import { useWorkspace } from '../state/workspace';
import { CommentThread, type CommentTarget, type ThreadEntry } from './CommentThread';
import { Spinner } from './WorkingSign';

/** An option that asks for changes ("Merge with changes", "Revise") takes a note with it. */
export function asksForChanges(opt: Pick<DecisionOption, 'id' | 'label'>): boolean {
  return /chang|revis|edit|amend|adjust/i.test(`${opt.id} ${opt.label}`);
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
}: {
  /** The option the note goes with; null when the owner opened it with "Add a reason". */
  optionLabel: string | null;
  value: string;
  onChange: (value: string) => void;
  onSend?: () => void;
  onCancel: () => void;
  busy: boolean;
  /** Overrides the box's name and placeholder (the decision panel calls it "Reason"). */
  label?: string;
}) {
  const label =
    labelOverride ??
    (optionLabel ? `What should change (${optionLabel})` : 'Reason for your choice');
  return (
    <div data-choice-note className="flex items-center gap-1.5">
      <input
        type="text"
        autoFocus
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && onSend && value.trim()) {
            e.preventDefault();
            onSend();
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          }
        }}
        placeholder={labelOverride ?? (optionLabel ? 'What should change' : 'Reason')}
        aria-label={label}
        title={label}
        className="h-ctl-sm min-w-0 flex-1 rounded-ctl border px-2.5 text-body outline-none focus:border-[var(--accent)]"
        style={{ borderColor: 'var(--accent)', background: 'var(--bg)', color: 'var(--ink)' }}
      />
      {onSend && (
        <button
          type="button"
          onClick={onSend}
          disabled={busy || !value.trim()}
          title={optionLabel ? `Send: ${optionLabel}` : 'Send'}
          aria-label={optionLabel ? `Send: ${optionLabel}` : 'Send'}
          className="ph-icon-btn shrink-0"
          style={{ color: 'var(--accent)' }}
        >
          {busy ? <Spinner label="Saving" /> : <Send className="h-3.5 w-3.5" />}
        </button>
      )}
      <button
        type="button"
        onClick={onCancel}
        title="Cancel"
        aria-label="Cancel note"
        className="ph-icon-btn shrink-0"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/** The thread a decision's comments live in: its report's thread when it has a report, else its own. */
export function useDecisionThread(decision: Decision): {
  target: CommentTarget & { kind: 'document' | 'decision' };
  comments: readonly ThreadEntry[];
  reportTitle?: string;
} {
  const { getDocument } = useWorkspace();
  const report = decision.documentId ? getDocument(decision.documentId) : undefined;
  if (report) {
    return {
      target: { kind: 'document', id: report.id },
      comments: report.comments ?? [],
      reportTitle: report.title,
    };
  }
  return { target: { kind: 'decision', id: decision.id }, comments: decision.comments ?? [] };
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
