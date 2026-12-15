import type { MapData } from './types';

/**
 * When each map view appears: only when the project has the data it draws. One place for every
 * rule, so the views built later (Dependencies, Evidence, People, Timeline, Workflow) use the
 * rule written here with the study's counts, not one of their own.
 *
 *   Plan          the project has stages
 *   Dependencies  a task waits on another task ("waits on" links)
 *   Evidence      a report or a decision exists
 *   People        a task is for someone (an assignee)
 *   Timeline      a task has a done or due date, or a stage has a target date
 *   Workflow      a software project (see `isSoftwareProject`)
 *   List          always (the page falls back to it)
 */

export const hasStages = (d: Pick<MapData, 'stages'>) => d.stages.length > 0;

export const hasDependencies = (d: Pick<MapData, 'items'>) =>
  d.items.some((i) => (i.dependsOnItemIds ?? []).length > 0);

export const hasEvidence = (d: Pick<MapData, 'documents' | 'decisions'>) =>
  d.documents.length > 0 || d.decisions.length > 0;

/** Evidence: the project has a report (archived ones left out). */
export const hasReports = (d: Pick<MapData, 'documents'>) => d.documents.some((x) => !x.archivedAt);

export const hasPeople = (d: Pick<MapData, 'items'>) =>
  d.items.some((i) => Boolean(i.assignee && i.assignee.trim()));

export const hasDates = (d: Pick<MapData, 'items' | 'stages'>) =>
  d.items.some((i) => Boolean(i.doneAt || i.dueDate)) || d.stages.some((s) => Boolean(s.targetDate));

/** Project categories that name software work (compared without case). */
export const SOFTWARE_CATEGORIES = ['product', 'engineering', 'software'] as const;
/** Decision titles that ask to merge code. */
const MERGE_DECISION = /^merge\b/i;
/** Report titles of merge reviews. */
const MERGE_REPORT = /^(ready to merge|merge review|merged)\b/i;

/**
 * A software project, for the Workflow view. Either of:
 *  1. it has a merge record: a decision whose title starts with "Merge", or a report whose title
 *     starts with "Ready to merge", "Merge review" or "Merged" (the study's title rule);
 *  2. its category is Product, Engineering or Software.
 * For example, this selects Pharos Product (merge decisions and reports, category Product) but
 * not Studio Permit Launch (Legal) or Accessibility Audit (Compliance).
 */
export function isSoftwareProject(d: Pick<MapData, 'project' | 'documents' | 'decisions'>): boolean {
  if (d.decisions.some((x) => MERGE_DECISION.test(x.title.trim()))) return true;
  if (d.documents.some((x) => MERGE_REPORT.test(x.title.trim()))) return true;
  const category = (d.project.category ?? '').trim().toLowerCase();
  return (SOFTWARE_CATEGORIES as readonly string[]).includes(category);
}

/** A decision that asks to merge code (its title starts with "Merge"), the Workflow view's step 8. */
export const isMergeDecision = (d: { title: string }) => MERGE_DECISION.test(d.title.trim());

/** A merge review report ("Ready to merge", "Merge review", "Merged"), the Workflow view's step 6. */
export const isMergeReport = (d: { title: string }) => MERGE_REPORT.test(d.title.trim());

/** Deployments: software projects or any project with recorded deployment stages. */
export const hasDeploymentsView = (d: Pick<MapData, 'project' | 'documents' | 'decisions'>): boolean =>
  Boolean(d.project.deployments && d.project.deployments.length > 0) || isSoftwareProject(d);

/** People: a task (not archived) is for someone, or has a note on it. */
export const hasPeopleOrNotes = (d: Pick<MapData, 'items'>) =>
  d.items.some((i) => !i.archivedAt && (Boolean(i.assignee && i.assignee.trim()) || (i.comments ?? []).length > 0));
