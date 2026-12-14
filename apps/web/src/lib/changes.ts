import {
  computeChangesSince,
  isUpdatedAfter,
  type PharosDocument,
  type Project,
  type ProjectChangesSummary,
  type WorkspaceData,
} from '@pharos/schema';

/**
 * "What changed since you last looked" in one place, for every screen.
 * Rule: nothing is marked on a first ever visit (no last-viewed time). A project shows the mark
 * when a task, report or decision of it changed after the project was last opened. A report
 * shows the mark when it changed after it was last opened (or, if it was never opened, after
 * its project was last opened).
 *
 * The Library has its own two marks per report (libraryReportMark): "not opened yet" for a
 * report the owner never opened (no per-report opened time, even on a first ever visit), and
 * "changed" only for a report opened before and changed since. The two never show together.
 */

/** "Dec 8, 3:10 pm" for a full time, "Dec 8" for a date-only stamp. */
export function formatSeenTime(iso: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const d = new Date(`${iso}T00:00:00Z`);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const time = d
    .toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    .replace(' AM', ' am')
    .replace(' PM', ' pm');
  return `${day}, ${time}`;
}

function countWord(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function joinWords(parts: string[]): string {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** e.g. "2 tasks and 1 report changed since Dec 8, 3:10 pm" */
export function changesTooltip(summary: ProjectChangesSummary, since: string): string {
  const parts: string[] = [];
  if (summary.updatedItems.length > 0)
    parts.push(countWord(summary.updatedItems.length, 'task', 'tasks'));
  if (summary.updatedDocuments.length > 0)
    parts.push(countWord(summary.updatedDocuments.length, 'report', 'reports'));
  if (summary.updatedDecisions.length > 0)
    parts.push(countWord(summary.updatedDecisions.length, 'decision', 'decisions'));
  return `${joinWords(parts)} changed since ${formatSeenTime(since)}`;
}

/** Tooltip for one changed thing (a task card, a report card). */
export function changedSinceTooltip(since: string): string {
  return `Changed since you last looked (${formatSeenTime(since)})`;
}

export function projectChanges(data: WorkspaceData, project: Project): ProjectChangesSummary {
  return computeChangesSince({
    lastViewedAt: project.lastViewedAt,
    documents: data.documents.filter((d) => d.projectId === project.id),
    items: data.items.filter((i) => i.projectId === project.id),
    decisions: data.decisions.filter((d) => d.projectId === project.id),
  });
}

/** The time a report counts as last seen, or undefined on a first ever visit. */
export function reportSeenAt(doc: PharosDocument, project?: Project): string | undefined {
  return doc.lastViewedAt ?? project?.lastViewedAt;
}

/** True when the report has a newer content revision than the one the owner last displayed. */
export function hasUnseenRevision(doc: PharosDocument): boolean {
  return doc.lastViewedRevision != null && (doc.revisionNumber ?? 1) > doc.lastViewedRevision;
}

export function isReportChanged(doc: PharosDocument, project?: Project): boolean {
  if (hasUnseenRevision(doc)) return true;
  const seen = reportSeenAt(doc, project);
  return Boolean(seen) && isUpdatedAfter(doc.updatedAt, seen);
}

/** What the Library marks on one report: never opened, opened and changed since, or nothing. */
export type LibraryReportMark = 'unread' | 'changed' | null;

export function isReportUnread(doc: PharosDocument): boolean {
  return !doc.lastViewedAt && doc.lastViewedRevision == null;
}

export function libraryReportMark(doc: PharosDocument): LibraryReportMark {
  if (!doc.lastViewedAt && doc.lastViewedRevision == null) return 'unread';
  if (hasUnseenRevision(doc)) return 'changed';
  return doc.lastViewedAt && isUpdatedAfter(doc.updatedAt, doc.lastViewedAt) ? 'changed' : null;
}

/** How many of these reports the owner has never opened. */
export function unreadReportCount(docs: readonly PharosDocument[]): number {
  return docs.filter(isReportUnread).length;
}

export const UNREAD_TOOLTIP = 'Not opened yet';

/** "3 reports not opened yet" */
export function unreadCountTooltip(n: number): string {
  return `${countWord(n, 'report', 'reports')} not opened yet`;
}
