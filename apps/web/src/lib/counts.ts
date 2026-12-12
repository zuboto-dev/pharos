import {
  findNextDeadline,
  type Decision,
  type DeadlineInfo,
  type Item,
  type Stage,
  type WorkspaceData,
} from '@pharos/schema';

/**
 * One count per meaning, used by every screen (sidebar, Portfolio, Inbox, project page, Library):
 * - "Waiting on you" (the Inbox count) = open decisions + unresolved
 *   comments an agent addressed to the owner. Report requests are not shown or counted.
 * - Decisions = open decisions only.
 * - Open tasks = tasks whose status is not 'done'.
 * And one colour per meaning: decisions use the warn colour.
 */
export const DECISION_TONE = { fg: 'var(--warn)', soft: 'var(--warn-soft)' } as const;

export function openTaskCount(items: readonly Item[], projectId?: string): number {
  return items.filter(
    (item) =>
      item.status !== 'done' && !item.archivedAt && (!projectId || item.projectId === projectId),
  ).length;
}

export function isTaskStuck(item: Item, itemById: ReadonlyMap<string, Item>): boolean {
  if (item.status === 'done') return false;
  if (item.status === 'blocked') return true;
  return item.dependsOnItemIds.some((depId) => itemById.get(depId)?.status !== 'done');
}

export interface WaitingCounts {
  decisions: number;
  comments: number;
  total: number;
}

interface AddressedComment {
  id: string;
  author: string;
  to?: string;
  body: string;
  requiresAck?: boolean;
  resolvedAt?: string;
  createdAt: string;
}

/**
 * True when a comment waits on the owner: not resolved, and addressed to the owner, or to
 * everyone by someone other than the owner. The same rule as the server's list_inbox for "owner".
 */
export function isForOwner(comment: Pick<AddressedComment, 'author' | 'to' | 'resolvedAt'>) {
  if (comment.resolvedAt) return false;
  const to = comment.to?.trim().toLowerCase();
  if (!to) return false;
  if (to === 'owner') return true;
  return to === 'all' && comment.author.trim().toLowerCase() !== 'owner';
}

/** One comment addressed to the owner, with the thing it was written on. */
export interface OwnerComment {
  id: string;
  projectId: string;
  kind: 'task' | 'decision' | 'report';
  targetId: string;
  targetTitle: string;
  author: string;
  body: string;
  requiresAck?: boolean;
  createdAt: string;
}

/** Every unresolved comment addressed to the owner, newest first. */
export function ownerComments(data: WorkspaceData, projectId?: string): OwnerComment[] {
  const out: OwnerComment[] = [];
  const add = (
    kind: OwnerComment['kind'],
    target: { id: string; projectId: string; title: string },
    comments: readonly AddressedComment[] | undefined,
  ) => {
    if (projectId && target.projectId !== projectId) return;
    for (const c of comments ?? []) {
      if (!isForOwner(c)) continue;
      out.push({
        id: c.id,
        projectId: target.projectId,
        kind,
        targetId: target.id,
        targetTitle: target.title,
        author: c.author,
        body: c.body,
        ...(c.requiresAck ? { requiresAck: true } : {}),
        createdAt: c.createdAt,
      });
    }
  };
  // An archived task or report waits on nobody: its comments leave the counts
  for (const item of data.items) if (!item.archivedAt) add('task', item, item.comments);
  for (const doc of data.documents) if (!doc.archivedAt) add('report', doc, doc.comments);
  for (const dec of data.decisions) add('decision', dec, dec.comments);
  return out.sort((a, b) =>
    a.createdAt !== b.createdAt ? (a.createdAt < b.createdAt ? 1 : -1) : a.id < b.id ? 1 : -1,
  );
}

export function waitingCounts(data: WorkspaceData, projectId?: string): WaitingCounts {
  const decisions = data.decisions.filter(
    (d) => d.status === 'open' && (!projectId || d.projectId === projectId),
  ).length;
  const comments = ownerComments(data, projectId).length;
  return { decisions, comments, total: decisions + comments };
}

export function waitingTooltip(counts: WaitingCounts): string {
  const d = `${counts.decisions} ${counts.decisions === 1 ? 'decision' : 'decisions'}`;
  const c = `${counts.comments} ${counts.comments === 1 ? 'comment' : 'comments'}`;
  return `Waiting on you: ${d} to answer, ${c} to read`;
}

/** Short form for the orange number: only the kinds that wait, e.g. "1 decision, 1 comment waiting on you". */
export function waitingShortTooltip(counts: WaitingCounts): string {
  const parts: string[] = [];
  if (counts.decisions > 0)
    parts.push(`${counts.decisions} ${counts.decisions === 1 ? 'decision' : 'decisions'}`);
  if (counts.comments > 0)
    parts.push(`${counts.comments} ${counts.comments === 1 ? 'comment' : 'comments'}`);
  return parts.length > 0 ? `${parts.join(', ')} waiting on you` : 'Nothing waiting on you';
}

/**
 * One rule for "this task is linked to this decision", used by the task panel and the map:
 * the decision was written on a report the task links to.
 */
export function isDecisionLinkedToTask(
  decision: Pick<Decision, 'documentId'>,
  item: Pick<Item, 'relatedDocumentIds'>,
): boolean {
  return Boolean(decision.documentId && (item.relatedDocumentIds ?? []).includes(decision.documentId));
}

/**
 * The project's current phase and its next cutoff. The cutoff comes from the current phase
 * when it has one; otherwise the project's nearest cutoff is used and `cutoffPhase` names the
 * phase it belongs to, so the row can say so instead of mixing two phases silently.
 */
export function currentPhaseCutoff(
  data: WorkspaceData,
  projectId: string,
  today: string,
): {
  phase: Stage | undefined;
  cutoff: DeadlineInfo | null;
  cutoffPhase: Stage | undefined;
} {
  const project = data.projects.find((p) => p.id === projectId);
  const stages = data.stages
    .filter((s) => s.projectId === projectId)
    .sort((a, b) => a.order - b.order);
  const items = data.items.filter((i) => i.projectId === projectId);
  const phase =
    stages.find((s) => s.id === project?.currentStageId) ??
    stages.find((s) => s.status === 'active') ??
    stages.find((s) => s.status !== 'done');
  if (phase) {
    const inPhase = findNextDeadline(
      items.filter((i) => i.stageId === phase.id),
      [phase],
      today,
    );
    if (inPhase) return { phase, cutoff: inPhase, cutoffPhase: phase };
  }
  const nearest = findNextDeadline(items, stages, today);
  if (!nearest) return { phase, cutoff: null, cutoffPhase: undefined };
  const item = nearest.itemId ? items.find((i) => i.id === nearest.itemId) : undefined;
  const cutoffPhase = item
    ? stages.find((s) => s.id === item.stageId)
    : stages.find((s) => nearest.title === `${s.title} target`);
  return { phase, cutoff: nearest, cutoffPhase };
}
