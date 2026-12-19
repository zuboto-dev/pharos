import { useMemo, useState, type ReactNode } from 'react';
import { CircleHelp, ExternalLink, FileText, ListChecks, Paperclip } from 'lucide-react';
import { Link, useInRouterContext } from 'react-router';
import {
  RESERVED_MENTION_HANDLES,
  findMentionTokenSpans,
  parseAgentIdentity,
  type MentionTokenSpan,
  type WorkspaceData,
} from '@pharos/schema';
import { agentsInWorkspace } from '../lib/people';
import { useWorkspace } from '../state/workspace';

const baseHandlesByWorkspace = new WeakMap<WorkspaceData, Map<string, Set<string>>>();

function getWorkspaceKnownHandles(data: WorkspaceData, projectId?: string): Set<string> {
  let byProject = baseHandlesByWorkspace.get(data);
  if (!byProject) {
    byProject = new Map();
    baseHandlesByWorkspace.set(data, byProject);
  }
  const cacheKey = projectId ?? '*';
  const cached = byProject.get(cacheKey);
  if (cached) return cached;

  const set = new Set<string>(RESERVED_MENTION_HANDLES);
  for (const a of agentsInWorkspace(data)) {
    if (a.handle) set.add(a.handle);
  }
  for (const item of data.items) {
    if (projectId && item.projectId !== projectId) continue;
    for (const raw of [item.assignee, item.claimedBy, ...(item.reviewers ?? [])]) {
      const clean = raw?.trim().toLowerCase();
      if (!clean) continue;
      const parsed = parseAgentIdentity(raw!);
      if (parsed.orchestrator && parsed.baseHandle) {
        set.add(parsed.baseHandle);
      } else {
        set.add(clean);
        set.add(clean.replace(/\s+/g, '-'));
      }
    }
  }
  byProject.set(cacheKey, set);
  return set;
}

/** Comments longer than this clamp in narrow panels with a Show more/less toggle. */
export const COMMENT_COLLAPSE_CHARS = 320;
export const COMMENT_COLLAPSE_LINES = 4;

type ResolvedRef =
  | { kind: 'document'; id: string; label: string; to: string; tip: string }
  | { kind: 'file'; id: string; label: string; tip: string }
  | { kind: 'item'; id: string; label: string; to: string; tip: string }
  | { kind: 'decision'; id: string; label: string; to: string; tip: string }
  | { kind: 'project'; id: string; label: string; to: string; tip: string };

export interface CommentLookup {
  byId: Map<string, ResolvedRef>;
  /** Exact titles (lowercased) for quoted or long-phrase auto-linking to reports/decisions. */
  byTitle: Map<string, ResolvedRef>;
  /** Unambiguous report titles (>= 10 chars, sorted longest first) for unquoted auto-linking. */
  plainTitles: Array<{ lower: string; ref: ResolvedRef }>;
}

/** Build a fast lookup of live Pharos entities for auto-linking comments. */
export function buildCommentLookup(data: WorkspaceData, projectId?: string): CommentLookup {
  const byId = new Map<string, ResolvedRef>();
  const byTitle = new Map<string, ResolvedRef>();
  const titleCounts = new Map<string, number>();

  const registerTitle = (rawTitle: string, ref: ResolvedRef, isSameProject: boolean) => {
    const key = rawTitle.trim().toLowerCase();
    if (key.length < 4) return;
    titleCounts.set(key, (titleCounts.get(key) ?? 0) + 1);
    if (!byTitle.has(key) || isSameProject) {
      byTitle.set(key, ref);
    }
  };

  for (const doc of data.documents) {
    if (doc.archivedAt) continue;
    const ref: ResolvedRef = {
      kind: 'document',
      id: doc.id,
      label: doc.title,
      to: `/projects/${doc.projectId}/docs/${doc.id}`,
      tip: `Open report: ${doc.title}`,
    };
    byId.set(doc.id, ref);
    registerTitle(doc.title, ref, Boolean(projectId && doc.projectId === projectId));
  }

  for (const file of data.files) {
    const ref: ResolvedRef = {
      kind: 'file',
      id: file.id,
      label: file.name,
      tip: `Preview file: ${file.name}`,
    };
    byId.set(file.id, ref);
    registerTitle(file.name, ref, Boolean(projectId && file.projectId === projectId));
  }

  for (const item of data.items) {
    if (item.archivedAt) continue;
    const params = new URLSearchParams({ task: item.id, find: `task:${item.id}` });
    const ref: ResolvedRef = {
      kind: 'item',
      id: item.id,
      label: item.title,
      to: `/projects/${item.projectId}?${params.toString()}`,
      tip: `Open task: ${item.title}`,
    };
    byId.set(item.id, ref);
    registerTitle(item.title, ref, Boolean(projectId && item.projectId === projectId));
  }

  for (const dec of data.decisions) {
    const params = new URLSearchParams({ decision: dec.id, find: `decision:${dec.id}` });
    const ref: ResolvedRef = {
      kind: 'decision',
      id: dec.id,
      label: dec.title,
      to: `/projects/${dec.projectId}?${params.toString()}`,
      tip: `Open decision: ${dec.title}`,
    };
    byId.set(dec.id, ref);
    registerTitle(dec.title, ref, Boolean(projectId && dec.projectId === projectId));
  }

  for (const proj of data.projects) {
    if (proj.archivedAt) continue;
    const ref: ResolvedRef = {
      kind: 'project',
      id: proj.id,
      label: proj.name,
      to: `/projects/${proj.id}`,
      tip: `Open project: ${proj.name}`,
    };
    byId.set(proj.id, ref);
    registerTitle(proj.name, ref, Boolean(projectId && proj.id === projectId));
  }

  const plainTitles: Array<{ lower: string; ref: ResolvedRef }> = [];
  for (const [lower, ref] of byTitle.entries()) {
    if (ref.kind !== 'document' && ref.kind !== 'file' && ref.kind !== 'item') continue;
    if (lower.length < 10) continue;
    // Only auto-link unquoted titles when unambiguous (or unique inside the active project)
    const count = titleCounts.get(lower) ?? 0;
    const inActiveProject =
      projectId &&
      ('to' in ref
        ? ref.to.startsWith(`/projects/${projectId}`)
        : data.files.some((f) => f.id === ref.id && f.projectId === projectId));
    if (count === 1 || inActiveProject) {
      plainTitles.push({ lower, ref });
    }
  }
  plainTitles.sort((a, b) => b.lower.length - a.lower.length);

  return { byId, byTitle, plainTitles };
}

/** Strip trailing sentence punctuation from a bare URL while keeping balanced parens. */
function splitTrailingPunctuation(rawUrl: string): { url: string; tail: string } {
  let url = rawUrl;
  let tail = '';
  while (url.length > 0) {
    const last = url[url.length - 1]!;
    if (/[.,;:!?'"`]/.test(last)) {
      tail = last + tail;
      url = url.slice(0, -1);
      continue;
    }
    if (last === ')' || last === ']') {
      const open = last === ')' ? '(' : '[';
      const opens = (url.match(new RegExp(`\\${open}`, 'g')) ?? []).length;
      const closes = (url.match(new RegExp(`\\${last}`, 'g')) ?? []).length;
      if (closes > opens) {
        tail = last + tail;
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return { url, tail };
}

/** Validate a URL target — strictly http:, https:, or app-internal /projects|/inbox path. */
function parseSafeUrl(raw: string): { internal: string } | { external: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/projects/') || trimmed.startsWith('/inbox')) {
    return { internal: trimmed };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (
      typeof window !== 'undefined' &&
      window.location?.origin &&
      parsed.origin === window.location.origin &&
      (parsed.pathname.startsWith('/projects/') || parsed.pathname.startsWith('/inbox'))
    ) {
      return { internal: `${parsed.pathname}${parsed.search}${parsed.hash}` };
    }
    return { external: parsed.href };
  } catch {
    return null;
  }
}

/** If a URL points at an existing Pharos document/task/decision in this workspace, resolve it. */
function matchPharosUrl(rawUrl: string, lookup: CommentLookup): ResolvedRef | null {
  try {
    const base = typeof window !== 'undefined' ? window.location.origin : 'https://pharos.local';
    const parsed = new URL(rawUrl, base);
    const docMatch = parsed.pathname.match(/^\/projects\/[^/]+\/docs\/([^/]+)/);
    if (docMatch?.[1]) {
      const hit = lookup.byId.get(decodeURIComponent(docMatch[1]));
      if (hit?.kind === 'document') return hit;
    }
    const taskId = parsed.searchParams.get('task');
    if (taskId) {
      const hit = lookup.byId.get(taskId);
      if (hit?.kind === 'item') return hit;
    }
    const decId = parsed.searchParams.get('decision');
    if (decId) {
      const hit = lookup.byId.get(decId);
      if (hit?.kind === 'decision') return hit;
    }
  } catch {
    // Ignore malformed URLs
  }
  return null;
}

/** Resolve a shorthand Pharos token like `doc_abc`, `report:doc_abc`, or `file_123`. */
function resolveShorthandRef(token: string, lookup: CommentLookup): ResolvedRef | null {
  const typed = token.match(/^(?:report|doc|file|task|item|decision|project):([A-Za-z0-9_-]+)$/i);
  const id = typed?.[1] ?? token;
  return lookup.byId.get(id) ?? null;
}

function RefIcon({ kind }: { kind: ResolvedRef['kind'] }) {
  if (kind === 'document') return <FileText className="h-3 w-3 shrink-0" aria-hidden="true" />;
  if (kind === 'file') return <Paperclip className="h-3 w-3 shrink-0" aria-hidden="true" />;
  if (kind === 'item') return <ListChecks className="h-3 w-3 shrink-0" aria-hidden="true" />;
  if (kind === 'decision') return <CircleHelp className="h-3 w-3 shrink-0" aria-hidden="true" />;
  return null;
}

const LINK_CLASS =
  'inline-flex max-w-full items-baseline gap-1 align-baseline font-semibold underline decoration-1 underline-offset-2 transition hover:opacity-80';

/** Primary inline token matcher: Markdown links, bare URLs, typed refs, bare IDs, quoted titles. */
const INLINE_TOKEN_RE =
  /\[([^\]\n]{1,120})\]\(([^)\s\n]{1,1000})\)|https?:\/\/[^\s<>]+|\b(?:report|doc|file|task|item|decision|project):[A-Za-z0-9_-]{3,80}\b|\b(?:doc|file|itm|dec|prj)_[A-Za-z0-9_-]{2,80}\b|(?:"([^"\n]{4,120})"|'([^'\n]{4,120})')/g;

function isWordBoundaryChar(ch: string | undefined): boolean {
  return !ch || !/[A-Za-z0-9_]/.test(ch);
}

function highlightMentions(
  text: string,
  sliceStart: number,
  mentionSpans: readonly MentionTokenSpan[],
  knownHandles: ReadonlySet<string>,
  keyPrefix: string,
): ReactNode[] {
  if (!text || mentionSpans.length === 0) return [text];
  const sliceEnd = sliceStart + text.length;
  const out: ReactNode[] = [];
  let cursor = 0;
  let seq = 0;
  for (const span of mentionSpans) {
    if (span.end <= sliceStart) continue;
    if (span.start >= sliceEnd) break;
    if (span.start < sliceStart || span.end > sliceEnd) continue;
    if (!knownHandles.has(span.token)) continue;
    const relStart = span.start - sliceStart;
    const relEnd = span.end - sliceStart;
    if (relStart < cursor) continue;
    if (relStart > cursor) {
      out.push(text.slice(cursor, relStart));
    }
    out.push(
      <span
        key={`${keyPrefix}-m-${seq++}`}
        data-comment-mention={span.token}
        className="font-semibold"
        style={{ color: 'var(--accent)' }}
      >
        {text.slice(relStart, relEnd)}
      </span>,
    );
    cursor = relEnd;
  }
  if (out.length === 0) return [text];
  if (cursor < text.length) out.push(text.slice(cursor));
  return out;
}

/** Link unambiguous plain-text report titles inside residual plain segments. */
function linkPlainTitles(
  text: string,
  sliceStart: number,
  lookup: CommentLookup,
  renderRef: (ref: ResolvedRef, key: string, overrideLabel?: string) => ReactNode,
  mentionSpans: readonly MentionTokenSpan[],
  knownHandles: ReadonlySet<string>,
  keyPrefix: string,
): ReactNode[] {
  if (!text) return [text];
  if (lookup.plainTitles.length === 0) {
    return highlightMentions(text, sliceStart, mentionSpans, knownHandles, keyPrefix);
  }
  const lowerText = text.toLowerCase();
  const out: ReactNode[] = [];
  let cursor = 0;
  let seq = 0;

  while (cursor < text.length) {
    let bestStart = -1;
    let bestLen = 0;
    let bestRef: ResolvedRef | null = null;

    for (const entry of lookup.plainTitles) {
      const idx = lowerText.indexOf(entry.lower, cursor);
      if (idx === -1) continue;
      if (!isWordBoundaryChar(text[idx - 1]) || !isWordBoundaryChar(text[idx + entry.lower.length])) {
        continue;
      }
      if (bestStart === -1 || idx < bestStart || (idx === bestStart && entry.lower.length > bestLen)) {
        bestStart = idx;
        bestLen = entry.lower.length;
        bestRef = entry.ref;
      }
    }

    if (!bestRef || bestStart === -1) {
      out.push(
        ...highlightMentions(
          text.slice(cursor),
          sliceStart + cursor,
          mentionSpans,
          knownHandles,
          `${keyPrefix}-tail-${seq++}`,
        ),
      );
      break;
    }
    if (bestStart > cursor) {
      out.push(
        ...highlightMentions(
          text.slice(cursor, bestStart),
          sliceStart + cursor,
          mentionSpans,
          knownHandles,
          `${keyPrefix}-pre-${seq++}`,
        ),
      );
    }
    out.push(renderRef(bestRef, `${keyPrefix}-t-${seq++}`, text.slice(bestStart, bestStart + bestLen)));
    cursor = bestStart + bestLen;
  }

  return out;
}

/** Whether a comment is long enough to clamp by default in a narrow side panel. */
export function isLongComment(body: string): boolean {
  if (body.length > COMMENT_COLLAPSE_CHARS) return true;
  return body.split(/\r?\n/).length > COMMENT_COLLAPSE_LINES;
}

/**
 * Renders a comment body as safe React elements:
 * - Auto-links Pharos report/file/task/decision/project IDs (`doc_…`, `file_…`, `itm_…`, `dec_…`)
 *   and known report titles to in-app links or the file preview drawer.
 * - Supports Markdown `[label](url)` and bare `https://` hyperlinks safely.
 * - Clamps long comments with a quiet Show more / Show less toggle so side panels stay readable.
 */
export function CommentText({
  body,
  projectId,
  resolved = false,
}: {
  body: string;
  projectId?: string;
  resolved?: boolean;
}) {
  const { data, openFilePreview, mentionGroups } = useWorkspace();
  const inRouter = useInRouterContext();
  const [expanded, setExpanded] = useState(false);

  const lookup = useMemo(() => buildCommentLookup(data, projectId), [data, projectId]);
  const knownHandles = useMemo(() => {
    const base = getWorkspaceKnownHandles(data, projectId);
    if (mentionGroups.length === 0) return base;
    const set = new Set<string>(base);
    for (const g of mentionGroups) set.add(g.handle.toLowerCase());
    return set;
  }, [data, mentionGroups, projectId]);
  const mentionSpans = useMemo(() => findMentionTokenSpans(body), [body]);
  const collapsible = isLongComment(body);

  const nodes = useMemo(() => {
    const renderInternalLink = (to: string, label: ReactNode, tip: string, key: string, refAttr?: string) =>
      inRouter ? (
        <Link
          key={key}
          to={to}
          title={tip}
          data-comment-link={refAttr}
          className={LINK_CLASS}
          style={{ color: 'var(--accent)' }}
        >
          {label}
        </Link>
      ) : (
        <a
          key={key}
          href={to}
          title={tip}
          data-comment-link={refAttr}
          className={LINK_CLASS}
          style={{ color: 'var(--accent)' }}
        >
          {label}
        </a>
      );

    const renderRef = (ref: ResolvedRef, key: string, overrideLabel?: string): ReactNode => {
      const text = overrideLabel ?? ref.label;
      const content = (
        <>
          <RefIcon kind={ref.kind} />
          <span className="break-words">{text}</span>
        </>
      );
      if (ref.kind === 'file') {
        return (
          <button
            key={key}
            type="button"
            onClick={() => openFilePreview(ref.id)}
            title={ref.tip}
            data-comment-link={`file:${ref.id}`}
            className={`${LINK_CLASS} cursor-pointer bg-transparent p-0 text-left`}
            style={{ color: 'var(--accent)' }}
          >
            {content}
          </button>
        );
      }
      return renderInternalLink(ref.to, content, ref.tip, key, `${ref.kind}:${ref.id}`);
    };

    const out: ReactNode[] = [];
    let lastIndex = 0;
    let seq = 0;
    INLINE_TOKEN_RE.lastIndex = 0;

    let match: RegExpExecArray | null;
    while ((match = INLINE_TOKEN_RE.exec(body)) !== null) {
      const full = match[0];
      const start = match.index;
      if (start > lastIndex) {
        out.push(
          ...linkPlainTitles(
            body.slice(lastIndex, start),
            lastIndex,
            lookup,
            renderRef,
            mentionSpans,
            knownHandles,
            `seg-${seq++}`,
          ),
        );
      }

      const mdLabel = match[1];
      const mdTarget = match[2];
      const dblQuoted = match[3];
      const sglQuoted = match[4];

      if (mdLabel !== undefined && mdTarget !== undefined) {
        // 1. Markdown link: [label](doc_... | /projects/... | https://...)
        const shorthand = resolveShorthandRef(mdTarget, lookup) ?? matchPharosUrl(mdTarget, lookup);
        if (shorthand) {
          out.push(renderRef(shorthand, `tok-${seq++}`, mdLabel));
        } else {
          const safe = parseSafeUrl(mdTarget);
          if (safe && 'internal' in safe) {
            out.push(renderInternalLink(safe.internal, mdLabel, safe.internal, `tok-${seq++}`, 'internal'));
          } else if (safe && 'external' in safe) {
            out.push(
              <a
                key={`tok-${seq++}`}
                href={safe.external}
                target="_blank"
                rel="noopener noreferrer"
                title={safe.external}
                data-comment-link="external"
                className={LINK_CLASS}
                style={{ color: 'var(--accent)' }}
              >
                <span className="break-words">{mdLabel}</span>
                <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
              </a>,
            );
          } else {
            out.push(full);
          }
        }
      } else if (full.startsWith('http://') || full.startsWith('https://')) {
        // 2. Bare URL
        const { url, tail } = splitTrailingPunctuation(full);
        const pharosRef = matchPharosUrl(url, lookup);
        if (pharosRef) {
          out.push(renderRef(pharosRef, `tok-${seq++}`));
        } else {
          const safe = parseSafeUrl(url);
          if (safe && 'internal' in safe) {
            out.push(renderInternalLink(safe.internal, safe.internal, safe.internal, `tok-${seq++}`, 'internal'));
          } else if (safe && 'external' in safe) {
            const display = safe.external.replace(/^https?:\/\//, '').replace(/\/$/, '');
            out.push(
              <a
                key={`tok-${seq++}`}
                href={safe.external}
                target="_blank"
                rel="noopener noreferrer"
                title={safe.external}
                data-comment-link="external"
                className={LINK_CLASS}
                style={{ color: 'var(--accent)' }}
              >
                <span className="break-all">{display}</span>
                <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
              </a>,
            );
          } else {
            out.push(url);
          }
        }
        if (tail) out.push(tail);
      } else if (dblQuoted !== undefined || sglQuoted !== undefined) {
        // 3. Quoted title matching a known Pharos report or decision
        const inner = (dblQuoted ?? sglQuoted)!;
        const hit = lookup.byTitle.get(inner.trim().toLowerCase());
        if (hit) {
          const q = dblQuoted !== undefined ? '"' : "'";
          out.push(q, renderRef(hit, `tok-${seq++}`, inner), q);
        } else {
          out.push(
            ...highlightMentions(full, start, mentionSpans, knownHandles, `qt-${seq++}`),
          );
        }
      } else {
        // 4. Bare Pharos ID or typed ref
        const hit = resolveShorthandRef(full, lookup);
        if (hit) {
          out.push(renderRef(hit, `tok-${seq++}`));
        } else {
          out.push(
            ...highlightMentions(full, start, mentionSpans, knownHandles, `qt-${seq++}`),
          );
        }
      }

      lastIndex = start + full.length;
    }

    if (lastIndex < body.length) {
      out.push(
        ...linkPlainTitles(
          body.slice(lastIndex),
          lastIndex,
          lookup,
          renderRef,
          mentionSpans,
          knownHandles,
          `seg-${seq++}`,
        ),
      );
    }

    return out;
  }, [body, inRouter, knownHandles, lookup, mentionSpans, openFilePreview]);

  return (
    <div className="mt-0.5">
      <p
        className={`whitespace-pre-wrap break-words text-body leading-snug ${
          collapsible && !expanded ? 'line-clamp-4' : ''
        }`}
        style={resolved ? { color: 'var(--mute)' } : undefined}
      >
        {nodes}
      </p>
      {collapsible && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          data-comment-toggle=""
          className="mt-1 cursor-pointer bg-transparent p-0 text-small font-semibold hover:underline"
          style={{ color: 'var(--accent)' }}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}
