import type { ReactNode } from 'react';
import {
  CheckCheck,
  CircleHelp,
  FileText,
  ListChecks,
  MessageSquareText,
} from 'lucide-react';
import { Link } from 'react-router';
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
  'relative flex min-h-[44px] items-center gap-3 px-2 py-2 transition hover:bg-[var(--surface-2)]';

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
      {project && (
        <span title={project.name} className="inline-flex shrink-0">
          <ProjectIcon project={project} size="sm" />
        </span>
      )}
      <Link
        to={commentHome(comment, details.hrefFor)}
        title={`Open ${thing}`}
        className="flex min-w-0 flex-1 items-center gap-2 text-body text-inherit no-underline after:absolute after:inset-0 hover:text-[var(--accent)]"
      >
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
