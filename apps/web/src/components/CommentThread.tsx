import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { AtSign, Check, CheckCheck, Pencil, Send, Users, X } from 'lucide-react';
import {
  extractMentionTokens,
  findMentionTokenSpans,
  formatAgentClaimLabel,
  isOrchestratorAgentIdentity,
  isRecipientOwnerOnly,
  normalizeAgentMentionHandle,
  parseAgentIdentity,
  parseRecipientTargets,
  resolveMentions,
  type MentionGroup,
} from '@pharos/schema';
import { AGENTS, agentLabel, agentName } from '../lib/askTargets';
import { isForOwner } from '../lib/counts';
import { agentsInWorkspace, type AgentSeen } from '../lib/people';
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
  /** Present when a comment stored on a decision is merged into a shared report/decision thread. */
  decisionId?: string;
  /** Optional muted context label shown in the comment header (e.g. linked decision title on a report page). */
  contextLabel?: string;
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

const ALL_AGENTS = 'all';

interface MentionOption {
  handle: string;
  label: string;
  detail?: string;
  kind: 'agent' | 'all' | 'group' | 'person';
  iconName?: string;
}

interface ActiveMentionQuery {
  start: number;
  end: number;
  query: string;
}

const ACTIVE_MENTION_RE = /(^|[\s(\[{,:;—–-])@([a-zA-Z0-9_-]*)$/;

function detectActiveMention(value: string, caret: number): ActiveMentionQuery | null {
  const before = value.slice(0, caret);
  const m = ACTIVE_MENTION_RE.exec(before);
  if (!m) return null;
  const query = m[2] ?? '';
  const start = caret - query.length - 1;
  // Extend end past any contiguous handle suffix right of the caret so completing `@co|dex`
  // replaces the whole token cleanly rather than leaving `@codex dex`.
  let end = caret;
  while (end < value.length && /[a-zA-Z0-9_-]/.test(value[end]!)) {
    end += 1;
  }
  return { start, end, query: query.toLowerCase() };
}

function buildMentionOptions(opts: {
  reviewers?: readonly string[];
  assignee?: string;
  claimedBy?: string;
  groups: readonly MentionGroup[];
  workspaceAgents?: readonly AgentSeen[];
}): MentionOption[] {
  const out: MentionOption[] = [];
  const seen = new Set<string>();
  const workerLabel = (w: string) =>
    isOrchestratorAgentIdentity(w) ? formatAgentClaimLabel(w) : agentName(w);

  const peerReviewers = (opts.reviewers ?? []).filter(
    (r) => r.trim() && r.trim().toLowerCase() !== 'owner',
  );
  if (peerReviewers.length > 0) {
    seen.add('reviewers');
    out.push({
      handle: 'reviewers',
      label: 'Reviewers',
      detail: peerReviewers.map(agentName).join(', '),
      kind: 'group',
    });
  }

  const workers = [...new Set([opts.assignee, opts.claimedBy].filter(Boolean) as string[])].filter(
    (w) => w.trim().toLowerCase() !== 'owner',
  );
  if (workers.length > 0) {
    seen.add('assignee');
    out.push({
      handle: 'assignee',
      label: 'Assignee',
      detail: workers.map(workerLabel).join(', '),
      kind: 'group',
    });
  }

  seen.add(ALL_AGENTS);
  out.push({
    handle: ALL_AGENTS,
    label: 'All agents',
    kind: 'all',
    iconName: ALL_AGENTS,
  });

  for (const g of opts.groups) {
    const h = g.handle.trim().toLowerCase();
    if (!h || seen.has(h)) continue;
    seen.add(h);
    out.push({
      handle: h,
      label: g.label,
      detail: g.members.map(agentName).join(', '),
      kind: 'group',
    });
  }

  for (const a of AGENTS) {
    if (a.value === ALL_AGENTS || seen.has(a.value)) continue;
    seen.add(a.value);
    out.push({
      handle: a.value,
      label: a.name,
      kind: 'agent',
      iconName: a.value,
    });
  }

  for (const a of opts.workspaceAgents ?? []) {
    const handle = normalizeAgentMentionHandle(a.handle || a.name);
    if (!handle || seen.has(handle)) continue;
    seen.add(handle);
    out.push({
      handle,
      label: a.name,
      kind: 'agent',
      iconName: a.name,
    });
  }

  for (const raw of [...peerReviewers, ...workers]) {
    const clean = raw.trim();
    const parsed = parseAgentIdentity(clean);
    if (parsed.orchestrator) {
      const handle = normalizeAgentMentionHandle(parsed.baseHandle);
      if (!handle || seen.has(handle)) continue;
      seen.add(handle);
      out.push({
        handle,
        label: parsed.groupDisplayName,
        kind: 'agent',
        iconName: parsed.groupDisplayName,
      });
      continue;
    }
    const handle = clean.toLowerCase().replace(/\s+/g, '-');
    if (!handle || seen.has(handle)) continue;
    seen.add(handle);
    out.push({
      handle,
      label: clean,
      kind: 'person',
      iconName: clean,
    });
  }

  return out;
}

/**
 * Textarea with inline `@tag` autocomplete and a quiet `@` trigger button.
 * Works identically for new comments and inline edits; Escape closes only the mention list first.
 */
function MentionComposer({
  value,
  onChange,
  onSubmit,
  onEscape,
  ariaLabel,
  placeholder,
  autoFocus = false,
  disabled = false,
  options,
  matchedHandles,
  resolvedTargets,
  actions,
}: {
  value: string;
  onChange: (next: string) => void;
  onSubmit: () => void;
  onEscape?: () => void;
  ariaLabel: string;
  placeholder: string;
  autoFocus?: boolean;
  disabled?: boolean;
  options: readonly MentionOption[];
  matchedHandles: readonly string[];
  resolvedTargets: readonly string[];
  actions: ReactNode;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [activeQuery, setActiveQuery] = useState<ActiveMentionQuery | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [isComposing, setIsComposing] = useState(false);

  const filtered = useMemo(() => {
    if (!activeQuery) return [];
    const q = activeQuery.query;
    if (!q) return [...options];
    // Rank exact/prefix handle matches ahead of group member-detail matches so typing `@codex`
    // never silently broadens to `@reviewers`.
    const scored: Array<{ opt: MentionOption; rank: number; idx: number }> = [];
    options.forEach((opt, idx) => {
      const handle = opt.handle.toLowerCase();
      const label = opt.label.toLowerCase();
      const detail = opt.detail?.toLowerCase() ?? '';
      let rank = -1;
      if (handle === q) rank = 0;
      else if (handle.startsWith(q)) rank = 1;
      else if (label === q || label.startsWith(q)) rank = 2;
      else if (handle.includes(q) || label.includes(q)) rank = 3;
      else if (detail.includes(q)) rank = 4;
      if (rank !== -1) scored.push({ opt, rank, idx });
    });
    scored.sort((a, b) => a.rank - b.rank || a.idx - b.idx);
    return scored.map((s) => s.opt);
  }, [activeQuery, options]);

  const menuOpen = activeQuery !== null && filtered.length > 0;

  useEffect(() => {
    setActiveIndex(0);
  }, [activeQuery?.query, filtered.length]);

  useEffect(() => {
    if (!menuOpen) return;
    document.getElementById(`${listId}-${activeIndex}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, listId, menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setActiveQuery(null);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  const syncQueryFromEl = (el: HTMLTextAreaElement, nextVal = el.value) => {
    const caret = el.selectionStart ?? nextVal.length;
    setActiveQuery(detectActiveMention(nextVal, caret));
  };

  const insertOption = (opt: MentionOption) => {
    const el = textareaRef.current;
    const range = activeQuery ?? {
      start: el?.selectionStart ?? value.length,
      end: el?.selectionEnd ?? value.length,
      query: '',
    };
    const before = value.slice(0, range.start);
    const after = value.slice(range.end);
    const insert = `@${opt.handle} `;
    const next = `${before}${insert}${after.startsWith(' ') ? after.slice(1) : after}`;
    const nextCaret = before.length + insert.length;
    onChange(next);
    setActiveQuery(null);
    window.requestAnimationFrame(() => {
      if (!textareaRef.current) return;
      textareaRef.current.focus();
      textareaRef.current.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const triggerMentionPicker = () => {
    const el = textareaRef.current;
    if (menuOpen) {
      setActiveQuery(null);
      el?.focus();
      return;
    }
    const caret = el?.selectionStart ?? value.length;
    const existing = detectActiveMention(value, caret);
    if (existing) {
      setActiveQuery(existing);
      el?.focus();
      return;
    }
    const before = value.slice(0, caret);
    const after = value.slice(caret);
    const needsSpace = before.length > 0 && !/[\s(\[{,:;—–-]$/.test(before);
    const prefix = needsSpace ? ' @' : '@';
    const next = `${before}${prefix}${after}`;
    const nextCaret = before.length + prefix.length;
    onChange(next);
    setActiveQuery({ start: nextCaret - 1, end: nextCaret, query: '' });
    window.requestAnimationFrame(() => {
      if (!textareaRef.current) return;
      textareaRef.current.focus();
      textareaRef.current.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      setActiveQuery(null);
      onSubmit();
      return;
    }
    if (menuOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((i) => Math.min(filtered.length - 1, i + 1));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((i) => Math.max(0, i - 1));
        return;
      }
      if (
        (e.key === 'Enter' || e.key === 'Tab') &&
        !e.shiftKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        const picked = filtered[activeIndex] ?? filtered[0];
        if (picked) {
          e.preventDefault();
          insertOption(picked);
          return;
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setActiveQuery(null);
        return;
      }
    }
    if (e.key === 'Escape' && onEscape) {
      e.preventDefault();
      e.stopPropagation();
      onEscape();
      return;
    }
  };

  const targetSummary =
    resolvedTargets.length === 0
      ? null
      : resolvedTargets.includes(ALL_AGENTS)
        ? 'All agents'
        : resolvedTargets.map(agentName).join(', ');

  // Mirror matched @mentions directly inside the input field using identical typography so the
  // owner immediately sees which @tags are live links without breaking native textarea behavior.
  const highlightedPreview = useMemo(() => {
    if (matchedHandles.length === 0 || !value.includes('@')) return null;
    const matchedSet = new Set(matchedHandles.map((h) => h.toLowerCase()));
    const spans = findMentionTokenSpans(value).filter((s) => matchedSet.has(s.token));
    if (spans.length === 0) return null;
    const nodes: ReactNode[] = [];
    let cursor = 0;
    for (const span of spans) {
      if (span.start < cursor) continue;
      if (span.start > cursor) {
        nodes.push(value.slice(cursor, span.start));
      }
      nodes.push(
        <mark
          key={`cm-${span.start}`}
          data-composer-mention={span.token}
          className="rounded-ctl"
          style={{
            color: 'var(--accent)',
            background: 'var(--accent-soft)',
          }}
        >
          {span.raw}
        </mark>,
      );
      cursor = span.end;
    }
    if (cursor < value.length) {
      nodes.push(value.slice(cursor));
    }
    if (value.endsWith('\n')) {
      nodes.push('\u200b');
    }
    return nodes;
  }, [value, matchedHandles]);

  const showHighlightOverlay = Boolean(highlightedPreview) && !isComposing;

  const syncBackdropGeometry = () => {
    const backdrop = backdropRef.current;
    const textarea = textareaRef.current;
    if (!backdrop || !textarea) return;
    // Apply measured inner width BEFORE scroll offsets so line wrapping finalizes before scrollTop clamps.
    if (textarea.clientWidth > 0) {
      backdrop.style.width = `${textarea.clientWidth}px`;
    }
    backdrop.scrollTop = textarea.scrollTop;
    backdrop.scrollLeft = textarea.scrollLeft;
  };

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncBackdropGeometry);
    observer.observe(textarea);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (showHighlightOverlay) syncBackdropGeometry();
  }, [value, showHighlightOverlay]);

  return (
    <div ref={rootRef} className="relative space-y-1.5">
      {menuOpen && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Tag an agent or group"
          data-mention-menu=""
          className="ph-panel ph-pop absolute bottom-full left-0 z-20 mb-1 max-h-52 w-60 overflow-y-auto p-1"
        >
          {filtered.map((opt, idx) => {
            const active = idx === activeIndex;
            return (
              <li
                key={opt.handle}
                id={`${listId}-${idx}`}
                role="option"
                aria-selected={active}
                data-mention-option={opt.handle}
                onMouseEnter={() => setActiveIndex(idx)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertOption(opt)}
                className="flex min-h-8 cursor-pointer items-center gap-2 rounded-ctl px-2 py-1 text-body"
                style={{
                  background: active ? 'var(--surface-2)' : undefined,
                  color: active ? 'var(--ink)' : 'var(--mute)',
                }}
              >
                {opt.kind === 'group' ? (
                  <Users className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                ) : (
                  <PersonMark
                    name={opt.iconName ?? opt.handle}
                    agent={opt.kind === 'agent' || opt.kind === 'all'}
                    label={opt.label}
                    decorative
                  />
                )}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-semibold" style={{ color: 'var(--ink)' }}>
                    @{opt.handle}
                  </span>
                  <span className="truncate text-small" style={{ color: 'var(--mute)' }}>
                    {opt.detail ? `${opt.label} · ${opt.detail}` : opt.label}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <div
        className="relative overflow-hidden rounded-ctl border border-[var(--line-control)] focus-within:border-[var(--accent)]"
        style={{
          background: 'var(--bg)',
        }}
      >
        {showHighlightOverlay && (
          <div
            ref={backdropRef}
            aria-hidden="true"
            data-composer-highlight-layer=""
            className="pointer-events-none absolute inset-y-0 left-0 overflow-hidden whitespace-pre-wrap break-words px-2.5 py-1.5 text-body"
            style={{ color: 'var(--ink)', width: '100%' }}
          >
            {highlightedPreview}
          </div>
        )}
        <textarea
          ref={textareaRef}
          value={value}
          maxLength={4000}
          autoFocus={autoFocus}
          disabled={disabled}
          onChange={(e) => {
            onChange(e.target.value);
            syncQueryFromEl(e.target, e.target.value);
          }}
          onCompositionStart={() => setIsComposing(true)}
          onCompositionEnd={(e) => {
            setIsComposing(false);
            syncQueryFromEl(e.currentTarget, e.currentTarget.value);
          }}
          onScroll={syncBackdropGeometry}
          onClick={(e) => syncQueryFromEl(e.currentTarget)}
          onKeyUp={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
              syncQueryFromEl(e.currentTarget);
            }
          }}
          onKeyDown={onKeyDown}
          rows={2}
          placeholder={placeholder}
          aria-label={ariaLabel}
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? listId : undefined}
          aria-activedescendant={menuOpen ? `${listId}-${activeIndex}` : undefined}
          className={`relative block min-h-[52px] w-full resize-y bg-transparent px-2.5 py-1.5 text-body outline-none ${
            showHighlightOverlay ? 'ph-mention-textarea-masked' : ''
          }`}
          style={{
            color: showHighlightOverlay ? 'transparent' : 'var(--ink)',
            caretColor: 'var(--ink)',
          }}
        />
      </div>
      <div className="flex items-center gap-1.5">
        <div
          className="min-w-0 flex-1 truncate text-small"
          style={{ color: 'var(--mute)' }}
          data-comment-targets={resolvedTargets.join(',')}
        >
          {targetSummary && (
            <span title={`Notifies ${targetSummary}`}>
              Notify <strong style={{ color: 'var(--ink)' }}>{targetSummary}</strong>
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={triggerMentionPicker}
          disabled={disabled}
          title="Tag an agent or group (@)"
          aria-label="Tag an agent or group"
          data-comment-mention-btn=""
          className="ph-icon-btn shrink-0"
        >
          <AtSign className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        {actions}
      </div>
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

/** The words and icon for a comment's recipient(s), as the thread shows them. */
export function recipientMark(
  to: string | undefined,
  author?: string,
): { label: string; owner: boolean; shortLabel?: string; targets: string[] } | null {
  const targets = parseRecipientTargets(to);
  if (targets.length === 0) return null;
  if (targets.length === 1) {
    const who = targets[0]!;
    if (who === 'owner') return { label: 'For the owner', owner: true, targets };
    if (who === ALL_AGENTS) {
      const fromOwner = author?.trim().toLowerCase() === 'owner';
      return fromOwner
        ? { label: 'For all agents', owner: false, shortLabel: 'All agents', targets }
        : { label: 'For everyone (includes you)', owner: false, shortLabel: 'Everyone', targets };
    }
    return { label: agentLabel(who), owner: false, targets };
  }
  const names = targets.map((t) => (t === 'owner' ? 'You' : agentName(t)));
  return {
    label: `For ${names.join(', ')}`,
    owner: false,
    shortLabel: names.join(', '),
    targets,
  };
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
 * owner's box with inline `@tag` mentions (plain note unless `@tagged`) and a send icon.
 * A draft survives closing the panel.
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
  const {
    addItemComment,
    addThreadComment,
    resolveComment,
    updateComment,
    isPending,
    data,
    mentionGroups,
  } = useWorkspace();
  const targetItem =
    target.kind === 'item' ? data.items.find((i) => i.id === target.id) : undefined;
  const targetProjectId =
    target.kind === 'item'
      ? targetItem?.projectId
      : target.kind === 'document'
        ? data.documents.find((d) => d.id === target.id)?.projectId
        : data.decisions.find((d) => d.id === target.id)?.projectId;

  const workspaceAgents = useMemo(() => agentsInWorkspace(data), [data]);

  const projectKnownTargets = useMemo(() => {
    const names: string[] = [];
    for (const item of data.items) {
      if (targetProjectId && item.projectId !== targetProjectId) continue;
      if (item.assignee) names.push(item.assignee);
      if (item.claimedBy) names.push(item.claimedBy);
      for (const r of item.reviewers ?? []) names.push(r);
    }
    for (const a of workspaceAgents) {
      names.push(a.target);
    }
    return names;
  }, [data.items, targetProjectId, workspaceAgents]);

  const mentionOptions = useMemo(
    () =>
      buildMentionOptions({
        reviewers: targetItem?.reviewers,
        assignee: targetItem?.assignee,
        claimedBy: targetItem?.claimedBy,
        groups: mentionGroups,
        workspaceAgents,
      }),
    [targetItem?.reviewers, targetItem?.assignee, targetItem?.claimedBy, mentionGroups, workspaceAgents],
  );

  const resolveTextMentions = (text: string) =>
    resolveMentions(text, {
      author: 'owner',
      reviewers: targetItem?.reviewers,
      assignee: targetItem?.assignee,
      claimedBy: targetItem?.claimedBy,
      knownTargets: projectKnownTargets,
      groups: mentionGroups,
    });

  const [draft, setDraft] = useState(() => readDraft(target));
  const [sending, setSending] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  // Passive comments (without requiresAck) clear like blue dots when opened, while staying
  // full-contrast with a blue dot during this visit so the owner immediately spots what was new.
  const autoReadSentRef = useRef<Set<string>>(new Set());
  const [justReadIds, setJustReadIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setDraft(readDraft(target));
    setSending(false);
    setEditingId(null);
    setEditBody('');
    setSavingEdit(false);
    setJustReadIds(new Set());
    // Only a new thread resets the box
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.kind, target.id]);

  useEffect(() => {
    // Only auto-resolve owner-only passive notes on open so mixed handoffs (`@owner @codex` or
    // `@all`) stay pending for other agents in `list_inbox`.
    const passiveUnread = comments.filter(
      (c) =>
        isForOwner(c) &&
        isRecipientOwnerOnly(c.to, c.author) &&
        !c.requiresAck &&
        !autoReadSentRef.current.has(c.id),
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

  const draftResolved = useMemo(() => resolveTextMentions(draft), [
    draft,
    targetItem?.reviewers,
    targetItem?.assignee,
    targetItem?.claimedBy,
    projectKnownTargets,
    mentionGroups,
  ]);
  const editResolved = useMemo(() => resolveTextMentions(editBody), [
    editBody,
    targetItem?.reviewers,
    targetItem?.assignee,
    targetItem?.claimedBy,
    projectKnownTargets,
    mentionGroups,
  ]);

  const send = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const saved =
        target.kind === 'item'
          ? await addItemComment(target.id, body, draftResolved.to)
          : await addThreadComment({ kind: target.kind, id: target.id }, body, draftResolved.to);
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
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditBody('');
  };

  const saveEdit = async (entry: ThreadEntry) => {
    const trimmed = editBody.trim();
    if (!trimmed || savingEdit) return;
    // Preserve legacy explicit recipients only when the original comment had no inline `@tag` tokens;
    // comments originally routed via `@group` (even if that group was later deleted) clear when untagged.
    const isLegacyUntagged =
      Boolean(entry.to?.trim()) && extractMentionTokens(entry.body).length === 0;
    const nextResolved = resolveTextMentions(trimmed);
    const nextTo: string | null =
      nextResolved.to !== undefined
        ? nextResolved.to
        : isLegacyUntagged
          ? entry.to!.trim()
          : null;
    const prevTo = entry.to?.trim() || null;
    if (trimmed === entry.body && nextTo === prevTo) {
      cancelEdit();
      return;
    }
    setSavingEdit(true);
    try {
      const ok = await updateComment(entry.id, trimmed, nextTo);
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
                      className="inline-flex min-w-0 items-center gap-1"
                    >
                      {mark.owner ? (
                        <span aria-hidden="true" className="inline-flex scale-[0.8]">
                          <PersonMark name="owner" decorative />
                        </span>
                      ) : mark.targets.length > 1 ? (
                        <>
                          <span aria-hidden="true" className="inline-flex items-center gap-0.5">
                            {mark.targets.slice(0, 3).map((t) => (
                              <AgentGlyph key={t} name={t} />
                            ))}
                          </span>
                          <span aria-hidden="true" className="truncate" style={{ color: 'var(--mute)' }}>
                            {mark.shortLabel}
                          </span>
                        </>
                      ) : (
                        <>
                          <AgentGlyph name={mark.targets[0] ?? ''} />
                          {/* Which agent, at a glance: Claude, Gemini, Codex, All agents or Everyone */}
                          <span aria-hidden="true" style={{ color: 'var(--mute)' }}>
                            {mark.shortLabel ?? agentName(mark.targets[0] ?? '')}
                          </span>
                        </>
                      )}
                    </span>
                  )}
                  {c.contextLabel && (
                    <span
                      data-comment-context={c.decisionId ?? ''}
                      title={`On decision: ${c.contextLabel}`}
                      className="min-w-0 truncate"
                      style={{ color: 'var(--faint)' }}
                    >
                      · {c.contextLabel}
                    </span>
                  )}
                  <span className="flex-1" />
                  <span
                    className="tabular shrink-0"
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
                  <div className="mt-1.5" data-comment-editor={c.id}>
                    <MentionComposer
                      value={editBody}
                      onChange={setEditBody}
                      onSubmit={() => void saveEdit(c)}
                      onEscape={cancelEdit}
                      ariaLabel="Edit comment"
                      placeholder="Edit comment (use @ to tag)"
                      autoFocus
                      disabled={savingEdit}
                      options={mentionOptions}
                      matchedHandles={editResolved.matchedHandles}
                      resolvedTargets={
                        editResolved.resolvedTargets.length > 0
                          ? editResolved.resolvedTargets
                          : Boolean(c.to?.trim()) && extractMentionTokens(c.body).length === 0
                            ? parseRecipientTargets(c.to)
                            : []
                      }
                      actions={
                        <>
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
                        </>
                      }
                    />
                  </div>
                ) : (
                  <CommentText body={c.body} projectId={targetProjectId} resolved={resolved} />
                )}
              </div>
            );
          })}
        </div>
      )}
      <div className="mt-2">
        <MentionComposer
          value={draft}
          onChange={(next) => {
            setDraft(next);
            writeDraft(target, next);
          }}
          onSubmit={() => void send()}
          ariaLabel="Add a comment"
          placeholder="Add a comment (use @ to tag)"
          disabled={sending}
          options={mentionOptions}
          matchedHandles={draftResolved.matchedHandles}
          resolvedTargets={draftResolved.resolvedTargets}
          actions={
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
          }
        />
      </div>
    </section>
  );
}
