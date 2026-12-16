import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check, CheckCheck, Pencil, Send, X } from 'lucide-react';
import { AGENTS, agentLabel, agentName } from '../lib/askTargets';
import { isForOwner } from '../lib/counts';
import { formatClaimTime, formatCommentAuthor, formatRelativeTime } from '../lib/theme';
import { answeredDecisionFor, answeredTooltip } from '../lib/answeredDecision';
import { useWorkspace } from '../state/workspace';
import { CommentText } from './CommentText';
import { UnreadMark } from './Marks';
import { Spinner } from './WorkingSign';
import { PersonMark } from './PersonMark';

/** What a thread belongs to: a task, a report or a decision. */
export interface CommentTarget {
  kind: 'item' | 'document' | 'decision';
  id: string;
}

/** One comment as every thread shows it (task, report and decision comments share this shape). */
export interface ThreadEntry {
  id: string;
  author: string;
  to?: string;
  body: string;
  /** True only when an agent explicitly asks the owner to confirm reading/checking this note. */
  requiresAck?: boolean;
  resolvedAt?: string;
  /** 'pharos' when Pharos ticked it because the owner answered the decision it points to. */
  resolvedBy?: string;
  createdAt: string;
  updatedAt?: string;
}

/**
 * Who the owner's comment is for: saved in the comment's existing `to` field, the name agents read
 * in their inbox. 'all' reaches every agent and is the default; a blank `to` reaches no agent, so
 * the box never sends one. The owner writes here, so "the owner" is not a choice.
 */
const ALL_AGENTS = 'all';
interface Recipient {
  value: string;
  label: string;
}
const RECIPIENTS: readonly Recipient[] = [
  { value: ALL_AGENTS, label: 'All agents' },
  ...AGENTS.filter((a) => a.value !== ALL_AGENTS).map((a) => ({ value: a.value, label: a.name })),
];
const RECIPIENT_FIELD = 'Who the comment is for';

/**
 * The quiet "for" field: a small button with the chosen agent's mark (the words in its tooltip),
 * opening a short list above it. Keyboard: arrows move, Enter or Space picks, Escape closes only
 * the list.
 */
function RecipientButton({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const chosen = RECIPIENTS.find((r) => r.value === value) ?? RECIPIENTS[0]!;
  const tip = `${RECIPIENT_FIELD}: ${chosen.label}`;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const openList = () => {
    setActive(Math.max(0, RECIPIENTS.findIndex((r) => r.value === chosen.value)));
    setOpen(true);
  };
  const pick = (i: number) => {
    const r = RECIPIENTS[i];
    if (!r) return;
    setOpen(false);
    buttonRef.current?.focus();
    if (r.value !== value) onChange(r.value);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        openList();
      }
      return;
    }
    if (e.key === 'Escape') {
      // Close the list only, not the panel around it
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(RECIPIENTS.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(active);
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  return (
    <div ref={rootRef} className="relative shrink-0" data-comment-for={chosen.value}>
      <button
        ref={buttonRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        aria-label={tip}
        title={tip}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onKeyDown}
        className="ph-icon-btn shrink-0"
      >
        <PersonMark name={chosen.value} agent label={chosen.label} decorative />
      </button>
      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label={RECIPIENT_FIELD}
          className="ph-panel ph-pop absolute bottom-full right-0 z-20 mb-1 w-44 p-1"
        >
          {RECIPIENTS.map((r, i) => {
            const isSel = r.value === chosen.value;
            return (
              <li
                key={r.value}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={isSel}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(i)}
                className={`flex h-ctl cursor-pointer items-center gap-2 rounded-ctl px-2 text-body ${
                  isSel ? 'font-semibold' : ''
                }`}
                style={{
                  background: i === active ? 'var(--surface-2)' : undefined,
                  color: isSel ? 'var(--ink)' : 'var(--mute)',
                }}
              >
                <PersonMark name={r.value} agent label={r.label} decorative />
                <span className="min-w-0 flex-1 truncate">{r.label}</span>
                {isSel && (
                  <Check className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** A comment's "for" mark: the agent's own mark, a little smaller. */
function AgentGlyph({ name }: { name: string }) {
  return (
    <span aria-hidden="true" className="inline-flex scale-[0.8]">
      <PersonMark name={name} agent label={agentName(name)} decorative />
    </span>
  );
}

/** The words and icon for a comment's recipient, as the thread shows them. */
export function recipientMark(
  to: string | undefined,
  author?: string,
): { label: string; owner: boolean; shortLabel?: string } | null {
  const who = to?.trim();
  if (!who) return null;
  if (who.toLowerCase() === 'owner') return { label: 'For the owner', owner: true };
  if (who.toLowerCase() === ALL_AGENTS) {
    const fromOwner = author?.trim().toLowerCase() === 'owner';
    return fromOwner
      ? { label: 'For all agents', owner: false, shortLabel: 'All agents' }
      : { label: 'For everyone (includes you)', owner: false, shortLabel: 'Everyone' };
  }
  return { label: agentLabel(who), owner: false };
}

const DRAFT_PREFIX = 'pharos-v2-comment-draft:';
// Task drafts keep their earlier key so a draft typed before this change is not lost.
const ITEM_DRAFT_PREFIX = 'pharos-v2-item-comment-draft:';

function draftKey(target: CommentTarget): string {
  return target.kind === 'item'
    ? `${ITEM_DRAFT_PREFIX}${target.id}`
    : `${DRAFT_PREFIX}${target.kind}:${target.id}`;
}

function readDraft(target: CommentTarget): string {
  try {
    return window.localStorage.getItem(draftKey(target)) ?? '';
  } catch {
    return '';
  }
}

function writeDraft(target: CommentTarget, body: string): void {
  try {
    if (!body.trim()) window.localStorage.removeItem(draftKey(target));
    else window.localStorage.setItem(draftKey(target), body);
  } catch {
    // Ignore storage errors
  }
}

/**
 * The one comment thread, the same on tasks, decisions and reports: the comments, then the
 * owner's box with who it is for and a send icon. A draft survives closing the panel.
 */
export function CommentThread({
  target,
  comments,
  aside,
}: {
  target: CommentTarget;
  comments: readonly ThreadEntry[];
  /** Small muted words after the heading (for example the report a decision shares its thread with). */
  aside?: ReactNode;
}) {
  const { addItemComment, addThreadComment, resolveComment, updateComment, isPending, data } =
    useWorkspace();
  const targetProjectId =
    target.kind === 'item'
      ? data.items.find((i) => i.id === target.id)?.projectId
      : target.kind === 'document'
        ? data.documents.find((d) => d.id === target.id)?.projectId
        : data.decisions.find((d) => d.id === target.id)?.projectId;
  const [draft, setDraft] = useState(() => readDraft(target));
  const [to, setTo] = useState(ALL_AGENTS);
  const [sending, setSending] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState('');
  const [editTo, setEditTo] = useState(ALL_AGENTS);
  const [savingEdit, setSavingEdit] = useState(false);
  // Passive comments (without requiresAck) clear like blue dots when opened, while staying
  // full-contrast with a blue dot during this visit so the owner immediately spots what was new.
  const autoReadSentRef = useRef<Set<string>>(new Set());
  const [justReadIds, setJustReadIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setDraft(readDraft(target));
    setTo(ALL_AGENTS);
    setSending(false);
    setEditingId(null);
    setEditBody('');
    setEditTo(ALL_AGENTS);
    setSavingEdit(false);
    setJustReadIds(new Set());
    // Only a new thread resets the box
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.kind, target.id]);

  useEffect(() => {
    const passiveUnread = comments.filter(
      (c) => isForOwner(c) && !c.requiresAck && !autoReadSentRef.current.has(c.id),
    );
    if (passiveUnread.length === 0) return;
    for (const c of passiveUnread) {
      autoReadSentRef.current.add(c.id);
    }
    setJustReadIds((prev) => {
      const next = new Set(prev);
      for (const c of passiveUnread) next.add(c.id);
      return next;
    });
    for (const c of passiveUnread) {
      resolveComment(c.id);
    }
  }, [comments, resolveComment, target.kind, target.id]);

  const send = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const saved =
        target.kind === 'item'
          ? await addItemComment(target.id, body, to)
          : await addThreadComment({ kind: target.kind, id: target.id }, body, to);
      if (saved) {
        writeDraft(target, '');
        setDraft('');
      }
    } finally {
      setSending(false);
    }
  };

  const beginEdit = (entry: ThreadEntry) => {
    setEditingId(entry.id);
    setEditBody(entry.body);
    setEditTo(entry.to?.trim() || ALL_AGENTS);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditBody('');
    setEditTo(ALL_AGENTS);
  };

  const saveEdit = async (entry: ThreadEntry) => {
    const trimmed = editBody.trim();
    if (!trimmed || savingEdit) return;
    const prevTo = entry.to?.trim() || ALL_AGENTS;
    if (trimmed === entry.body && editTo === prevTo) {
      cancelEdit();
      return;
    }
    setSavingEdit(true);
    try {
      const ok = await updateComment(entry.id, trimmed, editTo);
      if (ok) cancelEdit();
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <section aria-label="Comments" data-comment-thread={target.kind}>
      <h3 className="ph-heading flex items-baseline gap-2">
        Comments
        {comments.length > 0 && (
          <span className="tabular font-normal" style={{ color: 'var(--mute)' }}>
            {comments.length}
          </span>
        )}
        {aside}
      </h3>
      {comments.length > 0 && (
        <div className="mt-1.5 border-b" style={{ borderColor: 'var(--line)' }}>
          {comments.map((c) => {
            const mark = recipientMark(c.to, c.author);
            const justRead = justReadIds.has(c.id);
            // A resolved comment steps back through the text colours, never by fading the card,
            // so its words and time keep their contrast. Comments auto-read during this visit
            // stay full ink with a blue dot until the next visit.
            const resolved = Boolean(c.resolvedAt) && !justRead;
            const waitingOnOwner = isForOwner(c);
            const needsExplicitAck = waitingOnOwner && Boolean(c.requiresAck);
            const showBlueDot = justRead || (waitingOnOwner && !c.requiresAck);
            const resolving = isPending(`comment:${c.id}`);
            const answered = answeredDecisionFor(target, c, data.decisions);
            const isOwnerComment = c.author.trim().toLowerCase() === 'owner';
            const isEditing = editingId === c.id;
            const timeTooltip = c.updatedAt
              ? `${formatClaimTime(c.createdAt)} · Edited ${formatClaimTime(c.updatedAt)}`
              : formatClaimTime(c.createdAt);
            return (
              <div
                key={c.id}
                data-comment={c.id}
                data-comment-resolved={resolved || undefined}
                data-comment-waiting={needsExplicitAck || undefined}
                title={answered ? answeredTooltip(answered) : undefined}
                className="border-t py-2.5"
                style={{
                  borderColor: 'var(--line)',
                  color: resolved ? 'var(--mute)' : 'var(--ink)',
                }}
              >
                <div className="flex items-center gap-2 text-small">
                  {showBlueDot && <UnreadMark title="New comment — marked read" />}
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <PersonMark name={c.author} decorative dataAttrs={{ 'data-comment-author': c.author }} />
                    <span className="font-semibold">{formatCommentAuthor(c.author)}</span>
                  </span>
                  {mark && (
                    <span
                      title={mark.label}
                      aria-label={mark.label}
                      role="img"
                      data-comment-to={c.to}
                      className="inline-flex items-center gap-1"
                    >
                      {mark.owner ? (
                        <span aria-hidden="true" className="inline-flex scale-[0.8]">
                          <PersonMark name="owner" decorative />
                        </span>
                      ) : (
                        <>
                          <AgentGlyph name={c.to ?? ''} />
                          {/* Which agent, at a glance: Claude, Gemini, Codex, All agents or Everyone */}
                          <span aria-hidden="true" style={{ color: 'var(--mute)' }}>
                            {mark.shortLabel ?? agentName(c.to ?? '')}
                          </span>
                        </>
                      )}
                    </span>
                  )}
                  <span className="flex-1" />
                  <span
                    className="tabular"
                    title={timeTooltip}
                    style={{ color: 'var(--faint)' }}
                  >
                    {formatRelativeTime(c.createdAt)}
                    {c.updatedAt ? ' · edited' : ''}
                  </span>
                  {isOwnerComment && !isEditing && (
                    <button
                      type="button"
                      onClick={() => beginEdit(c)}
                      data-comment-edit={c.id}
                      title="Edit comment"
                      aria-label="Edit comment"
                      className="ph-icon-btn w-ctl-sm px-0"
                    >
                      <Pencil className="h-3 w-3" aria-hidden="true" />
                    </button>
                  )}
                  {needsExplicitAck && (
                    <button
                      type="button"
                      onClick={() => resolveComment(c.id)}
                      disabled={resolving}
                      data-comment-resolve={c.id}
                      title="Confirm read — agent asked you to check this"
                      aria-label="Mark resolved"
                      className="inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-1.5 text-small font-semibold transition hover:opacity-85"
                      style={{
                        borderColor: 'var(--warn)',
                        background: 'var(--warn-soft)',
                        color: 'var(--warn)',
                      }}
                    >
                      {resolving ? (
                        <Spinner label="Saving" />
                      ) : (
                        <CheckCheck className="h-3 w-3 shrink-0" aria-hidden="true" />
                      )}
                      <span>Confirm read</span>
                    </button>
                  )}
                </div>
                {isEditing ? (
                  <div className="mt-1.5 space-y-1.5" data-comment-editor={c.id}>
                    <textarea
                      value={editBody}
                      maxLength={4000}
                      autoFocus
                      onChange={(e) => setEditBody(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          e.stopPropagation();
                          cancelEdit();
                        } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                          e.preventDefault();
                          void saveEdit(c);
                        }
                      }}
                      rows={2}
                      aria-label="Edit comment"
                      className="block min-h-[52px] w-full resize-y rounded-ctl border px-2.5 py-1.5 text-body outline-none focus:border-[var(--accent)]"
                      style={{
                        borderColor: 'var(--line-control)',
                        background: 'var(--bg)',
                        color: 'var(--ink)',
                      }}
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <RecipientButton value={editTo} onChange={setEditTo} />
                      <button
                        type="button"
                        onClick={cancelEdit}
                        disabled={savingEdit}
                        title="Cancel edit (Esc)"
                        aria-label="Cancel edit"
                        data-comment-edit-cancel=""
                        className="ph-icon-btn shrink-0"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void saveEdit(c)}
                        disabled={savingEdit || !editBody.trim()}
                        title="Save comment (Ctrl + Enter)"
                        aria-label="Save comment"
                        data-comment-edit-save=""
                        className="ph-icon-btn shrink-0"
                      >
                        {savingEdit ? (
                          <Spinner label="Saving" />
                        ) : (
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>
                ) : (
                  <CommentText body={c.body} projectId={targetProjectId} resolved={resolved} />
                )}
              </div>
            );
          })}
        </div>
      )}
      <div className="mt-2 space-y-1.5">
        <textarea
          value={draft}
          maxLength={4000}
          onChange={(e) => {
            setDraft(e.target.value);
            writeDraft(target, e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void send();
            }
          }}
          rows={2}
          placeholder="Add a comment"
          aria-label="Add a comment"
          className="block min-h-[52px] w-full resize-y rounded-ctl border px-2.5 py-1.5 text-body outline-none focus:border-[var(--accent)]"
          style={{ borderColor: 'var(--line-control)', background: 'var(--bg)', color: 'var(--ink)' }}
        />
        <div className="flex items-center justify-end gap-1.5">
          <RecipientButton value={to} onChange={setTo} />
          <button
            type="button"
            onClick={() => void send()}
            disabled={sending || !draft.trim()}
            title="Send comment (Ctrl + Enter)"
            aria-label="Send comment"
            className="ph-icon-btn shrink-0"
          >
            {sending ? <Spinner label="Saving" /> : <Send className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>
    </section>
  );
}
