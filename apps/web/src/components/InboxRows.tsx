import type { ReactNode } from 'react';
import {
  CheckCheck,
  CircleHelp,
  FileText,
  ListChecks,
  MessageSquareText,
  X,
} from 'lucide-react';
import { Link } from 'react-router';
import type { Project, TidySuggestion } from '@pharos/schema';
import type { OwnerComment } from '../lib/counts';
import { useDecisionParam } from '../lib/decisionDetails';
import { useWorkspace } from '../state/workspace';
import { DateChip } from './DateChip';
import { UnreadMark } from './Marks';
import { ProjectIcon } from './ProjectIcon';
import { Spinner } from './WorkingSign';

/** Comments use the same blue as other things that come from agents. */
export const COMMENT_TONE = { fg: 'var(--accent)' } as const;

const ROW =
  'relative flex min-h-[44px] items-center gap-2 px-2 py-2 transition hover:bg-[var(--surface-2)] sm:gap-3';

/**
 * The project an Inbox row belongs to: its icon and its name in one fixed-width slot, so the
 * titles after it start on the same line whatever the project. A long name is cut with an
 * ellipsis; the full name is in the tooltip. The slot narrows on small screens.
 */
export function InboxProjectTag({
  project,
  to,
}: {
  project: Project | undefined;
  /** The row's own link: the slot sits above the row's click area (so its tooltip shows) and opens the same place. */
  to?: string;
}) {
  const className =
    'relative z-10 inline-flex w-20 shrink-0 items-center gap-1.5 text-inherit no-underline sm:w-32 lg:w-40';
  const content = project && (
    <>
      <ProjectIcon project={project} size="sm" />
      <span
        data-inbox-project-name=""
        className="min-w-0 flex-1 truncate text-small"
        style={{ color: 'var(--mute)' }}
      >
        {project.name}
      </span>
    </>
  );
  // The row's own link is the one stop for keyboards and screen readers; it starts with the
  // project's name (ProjectNameForReaders), so this pointer-only copy stays out of both
  return to && project ? (
    <Link
      to={to}
      tabIndex={-1}
      aria-hidden="true"
      data-inbox-project={project.id}
      title={project.name}
      className={className}
    >
      {content}
    </Link>
  ) : (
    <span data-inbox-project={project?.id ?? ''} title={project?.name} className={className}>
      {content}
    </span>
  );
}

/**
 * The project's name for screen readers, placed first inside a row's own link: the visible
 * project slot is a pointer-only copy of that link (out of the Tab order and the reading order),
 * so the row is still one stop that says which project it belongs to.
 */
export function ProjectNameForReaders({ project }: { project: Project | undefined }) {
  if (!project) return null;
  return (
    <span data-inbox-project-reader="" className="sr-only">
      {`${project.name}: `}
    </span>
  );
}

/** The leading icon of a row; the words are in its tooltip. */
function KindIcon({ label, color, children }: { label: string; color: string; children: ReactNode }) {
  return (
    <span title={label} aria-label={label} role="img" className="inline-flex shrink-0" style={{ color }}>
      {children}
    </span>
  );
}

const KIND_WORD: Record<OwnerComment['kind'], string> = {
  task: 'Task',
  decision: 'Decision',
  report: 'Report',
};

function KindOfThing({ kind }: { kind: OwnerComment['kind'] }) {
  const Icon = kind === 'task' ? ListChecks : kind === 'report' ? FileText : CircleHelp;
  return <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
}

/** Where a comment's thing lives: the task panel, the decision panel, or the report's comments. */
export function commentHome(
  comment: OwnerComment,
  decisionHref: (id: string) => string,
): string {
  if (comment.kind === 'decision') return decisionHref(comment.targetId);
  if (comment.kind === 'report') {
    return `/projects/${comment.projectId}/docs/${comment.targetId}#comments`;
  }
  // The task's panel on the project page, and the map shows where the task is (?find=)
  const params = new URLSearchParams({ task: comment.targetId, find: `task:${comment.targetId}` });
  return `/projects/${comment.projectId}?${params.toString()}`;
}

/** One thing an agent suggests to tidy away: its title, why, and a button that keeps it. */
export function TidyRow({
  suggestion,
  onKeep,
}: {
  suggestion: TidySuggestion;
  onKeep: () => void;
}) {
  const { getProject } = useWorkspace();
  const details = useDecisionParam();
  const project = getProject(suggestion.projectId);
  const isReport = suggestion.kind === 'report';
  const to = isReport
    ? `/projects/${suggestion.projectId}/docs/${suggestion.targetId}`
    : details.hrefFor(suggestion.targetId);
  const outcome = isReport ? 'Report: will be archived' : 'Decision: will be dismissed';

  return (
    <div data-tidy-row={suggestion.id} data-tidy-kind={suggestion.kind} className={ROW}>
      <InboxProjectTag project={project} to={to} />
      <KindIcon label={outcome} color="var(--mute)">
        <KindOfThing kind={suggestion.kind} />
      </KindIcon>
      <Link
        to={to}
        className="min-w-0 flex-1 text-body text-inherit no-underline after:absolute after:inset-0 hover:text-[var(--accent)]"
      >
        <ProjectNameForReaders project={project} />
        <span className="block truncate font-semibold">{suggestion.targetTitle}</span>
        <span
          className="block break-words text-small [overflow-wrap:anywhere]"
          style={{ color: 'var(--mute)' }}
          title={`Suggested by ${suggestion.suggestedBy}`}
        >
          {suggestion.reason}
        </span>
      </Link>
      <button
        type="button"
        data-tidy-keep=""
        onClick={onKeep}
        title="Keep it here"
        aria-label={`Keep ${suggestion.targetTitle}`}
        className="ph-icon-btn relative z-10 shrink-0"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

/** One comment an agent addressed to the owner: who, on which thing, its first line. */
export function CommentRow({ comment }: { comment: OwnerComment }) {
  const { getProject, today, resolveComment, isPending } = useWorkspace();
  const details = useDecisionParam();
  const project = getProject(comment.projectId);
  const busy = isPending(`comment:${comment.id}`);
  const firstLine = comment.body.split(/\r?\n/).find((l) => l.trim())?.trim() ?? comment.body;
  const thing = `${KIND_WORD[comment.kind]}: ${comment.targetTitle}`;

  return (
    <div data-comment-row={comment.id} data-comment-on={comment.kind} className={ROW}>
      <InboxProjectTag project={project} to={commentHome(comment, details.hrefFor)} />
      <Link
        to={commentHome(comment, details.hrefFor)}
        title={`Open ${thing}`}
        className="flex min-w-0 flex-1 items-center gap-2 text-body text-inherit no-underline after:absolute after:inset-0 hover:text-[var(--accent)]"
      >
        <ProjectNameForReaders project={project} />
        <span className="shrink-0 font-semibold">{comment.author}</span>
        <span
          className="flex min-w-0 max-w-[40%] shrink items-center gap-1 text-small"
          style={{ color: 'var(--mute)' }}
          title={thing}
        >
          <KindOfThing kind={comment.kind} />
          <span className="truncate">{comment.targetTitle}</span>
        </span>
        <span className="min-w-0 flex-1 truncate" style={{ color: 'var(--ink)' }}>
          {firstLine}
        </span>
      </Link>
      <DateChip date={comment.createdAt} today={today} kind="written" />
      {comment.requiresAck ? (
        <button
          type="button"
          onClick={() => resolveComment(comment.id)}
          disabled={busy}
          title="Confirm read — agent asked you to check this"
          aria-label="Mark resolved"
          className="ph-icon-btn relative z-10 shrink-0"
        >
          {busy ? <Spinner label="Saving" /> : <CheckCheck className="h-3.5 w-3.5" />}
        </button>
      ) : (
        <span className="inline-flex w-7 shrink-0 items-center justify-center">
          <UnreadMark title="Unread comment — opens and marks read" />
        </span>
      )}
    </div>
  );
}
