export * from './entities.js';
export * from './agents.js';
export * from './preferences.js';
export * from './review-mode.js';
export * from './contracts.js';
export * from './mentions.js';
export * from './calendar.js';
export * from './stage-version.js';
export * from './deployments.js';
export * from './html-safety.js';
export * from './report-meta.js';
export * from './report-diff.js';
export * from './connections.js';
export * from './diagrams/index.js';
export * from './charts/index.js';
export * from './motion/index.js';

import type {
  AttachedFile,
  Decision,
  Item,
  PharosDocument,
  Project,
  ReportRequest,
  ReviewConfirmation,
  ReviewPolicy,
  Stage,
} from './entities.js';

// ── Derived helpers ──────────────────────────────────────────────────────────

export const STALE_CLAIM_THRESHOLD_MS = 2 * 60 * 60 * 1000;

export interface ClaimAgeInfo {
  ageMs: number;
  stale: boolean;
}

/**
 * Computes claim age and staleness from an ISO timestamp.
 * Future or unparseable timestamps never throw; unparseable returns `null`,
 * and small clock skew clamps to `ageMs: 0`.
 */
export function getClaimAgeInfo(
  claimedAt: string | undefined | null,
  nowMs = Date.now(),
  thresholdMs = STALE_CLAIM_THRESHOLD_MS,
): ClaimAgeInfo | null {
  if (!claimedAt) return null;
  const parsed = Date.parse(claimedAt);
  if (Number.isNaN(parsed)) return null;
  const ageMs = Math.max(0, nowMs - parsed);
  return { ageMs, stale: ageMs >= thresholdMs };
}

export interface ReviewGateStatus {
  /** True when the task has one or more listed reviewers and therefore requires confirmation before done. */
  required: boolean;
  /** Effective policy ("any" by default when omitted on the item). */
  policy: ReviewPolicy;
  /** Deduplicated listed reviewers preserving canonical casing. */
  reviewers: string[];
  /** Valid confirmations matching currently listed reviewers. */
  confirmations: ReviewConfirmation[];
  /** Canonical reviewer names who have confirmed. */
  confirmedReviewers: string[];
  /** Canonical reviewer names who have not yet confirmed. */
  pendingReviewers: string[];
  /** True when done is permitted under the effective policy. */
  satisfied: boolean;
}

/**
 * Evaluates whether a task satisfies its reviewer confirmation gate (`any` = >=1 listed reviewer,
 * `all` = every listed reviewer). Shared between server enforcement, `list_inbox`, and web UI.
 */
export function evaluateItemReviewGate(item: {
  reviewers?: readonly string[];
  reviewPolicy?: ReviewPolicy;
  reviewConfirmations?: readonly ReviewConfirmation[];
}): ReviewGateStatus {
  const policy: ReviewPolicy = item.reviewPolicy ?? 'any';
  const reviewers: string[] = [];
  const canonicalByLower = new Map<string, string>();
  for (const raw of item.reviewers ?? []) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (canonicalByLower.has(key)) continue;
    canonicalByLower.set(key, trimmed);
    reviewers.push(trimmed);
  }

  if (reviewers.length === 0) {
    return {
      required: false,
      policy,
      reviewers: [],
      confirmations: [],
      confirmedReviewers: [],
      pendingReviewers: [],
      satisfied: true,
    };
  }

  const byReviewer = new Map<string, ReviewConfirmation>();
  for (const raw of item.reviewConfirmations ?? []) {
    const key = raw.reviewer.trim().toLowerCase();
    const canonical = canonicalByLower.get(key);
    if (!canonical) continue;
    byReviewer.set(key, {
      reviewer: canonical,
      confirmedAt: raw.confirmedAt,
      ...(raw.note ? { note: raw.note } : {}),
    });
  }

  const confirmations: ReviewConfirmation[] = [];
  const confirmedReviewers: string[] = [];
  const pendingReviewers: string[] = [];
  for (const reviewer of reviewers) {
    const conf = byReviewer.get(reviewer.toLowerCase());
    if (conf) {
      confirmations.push(conf);
      confirmedReviewers.push(reviewer);
    } else {
      pendingReviewers.push(reviewer);
    }
  }

  const satisfied =
    policy === 'all' ? pendingReviewers.length === 0 : confirmedReviewers.length > 0;

  return {
    required: true,
    policy,
    reviewers,
    confirmations,
    confirmedReviewers,
    pendingReviewers,
    satisfied,
  };
}

export interface ProjectProgressSummary {
  percent: number;
  completedStages: number;
  totalStages: number;
  completedItems: number;
  totalItems: number;
  blockedCount: number;
}

export function computeProjectProgress(
  stages: readonly Stage[],
  items: readonly Item[],
): ProjectProgressSummary {
  const totalStages = stages.length;
  const completedStages = stages.filter((s) => s.status === 'done').length;
  const totalItems = items.length;
  const completedItems = items.filter((i) => i.status === 'done').length;
  const blockedCount = items
    .filter((i) => i.status === 'blocked' || i.kind === 'blocker')
    .filter((i) => i.status !== 'done').length;

  let percent = 0;
  if (totalItems > 0 && totalStages > 0) {
    const itemRatio = completedItems / totalItems;
    const stageScore =
      (completedStages + stages.filter((s) => s.status === 'active').length * 0.45) / totalStages;
    percent = Math.round((itemRatio * 0.65 + stageScore * 0.35) * 100);
  } else if (totalItems > 0) {
    percent = Math.round((completedItems / totalItems) * 100);
  } else if (totalStages > 0) {
    percent = Math.round((completedStages / totalStages) * 100);
  }

  return {
    percent: Math.max(0, Math.min(100, percent)),
    completedStages,
    totalStages,
    completedItems,
    totalItems,
    blockedCount,
  };
}

export interface DeadlineInfo {
  title: string;
  dueDate: string;
  daysUntil: number;
  itemId?: string;
}

export function daysBetween(fromIso: string, toIso: string): number {
  const from = new Date(`${fromIso.slice(0, 10)}T00:00:00Z`).getTime();
  const to = new Date(`${toIso.slice(0, 10)}T00:00:00Z`).getTime();
  return Math.round((to - from) / 86_400_000);
}

export function findNextDeadline(
  items: readonly Item[],
  stages: readonly Stage[],
  referenceDateIso: string,
): DeadlineInfo | null {
  const candidates: DeadlineInfo[] = [];

  for (const item of items) {
    if (item.status === 'done' || !item.dueDate) continue;
    candidates.push({
      title: item.title,
      dueDate: item.dueDate,
      daysUntil: daysBetween(referenceDateIso, item.dueDate),
      itemId: item.id,
    });
  }

  for (const stage of stages) {
    if (stage.status === 'done' || !stage.targetDate) continue;
    candidates.push({
      title: `${stage.title} target`,
      dueDate: stage.targetDate,
      daysUntil: daysBetween(referenceDateIso, stage.targetDate),
    });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.daysUntil - b.daysUntil);
  return candidates[0] ?? null;
}

export interface FolderSummary {
  name: string;
  docCount: number;
  fileCount: number;
}

export function computeProjectFolders(
  documents: readonly PharosDocument[],
  files: readonly AttachedFile[],
): FolderSummary[] {
  const map = new Map<string, FolderSummary>();
  for (const doc of documents) {
    const entry = map.get(doc.folder) ?? { name: doc.folder, docCount: 0, fileCount: 0 };
    entry.docCount += 1;
    map.set(doc.folder, entry);
  }
  for (const file of files) {
    const entry = map.get(file.folder) ?? { name: file.folder, docCount: 0, fileCount: 0 };
    entry.fileCount += 1;
    map.set(file.folder, entry);
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export type TopicSummary = FolderSummary;
export const computeProjectTopics = computeProjectFolders;

export interface SubprojectRollupInput {
  id: string;
  name: string;
  status: Project['status'];
  progressPercent: number;
  openDecisions: number;
  openRequests: number;
  nextDeadline: { title: string; dueDate: string; daysUntil: number } | null;
}

export interface SubprojectRollup {
  subprojectCount: number;
  activeCount: number;
  completedCount: number;
  attentionCount: number;
  averageProgressPercent: number;
  openDecisions: number;
  openRequests: number;
  nearestDeadline: {
    projectId: string;
    projectName: string;
    title: string;
    dueDate: string;
    daysUntil: number;
  } | null;
}

/**
 * Computes rolled-up status, progress, open counts, and nearest deadline across a
 * parent project's 1-level child subprojects. Returns null when there are no children.
 */
export function computeSubprojectRollup(
  children: readonly SubprojectRollupInput[],
): SubprojectRollup | null {
  if (children.length === 0) return null;
  let activeCount = 0;
  let completedCount = 0;
  let attentionCount = 0;
  let progressSum = 0;
  let openDecisions = 0;
  let openRequests = 0;
  let nearestDeadline: SubprojectRollup['nearestDeadline'] = null;

  for (const child of children) {
    if (child.status === 'completed') completedCount += 1;
    else if (child.status !== 'paused') activeCount += 1;
    if (child.status === 'attention' || child.status === 'at_risk') attentionCount += 1;

    progressSum += child.progressPercent;
    openDecisions += child.openDecisions;
    openRequests += child.openRequests;

    if (child.nextDeadline) {
      if (
        !nearestDeadline ||
        child.nextDeadline.daysUntil < nearestDeadline.daysUntil ||
        (child.nextDeadline.daysUntil === nearestDeadline.daysUntil &&
          child.nextDeadline.dueDate < nearestDeadline.dueDate)
      ) {
        nearestDeadline = {
          projectId: child.id,
          projectName: child.name,
          title: child.nextDeadline.title,
          dueDate: child.nextDeadline.dueDate,
          daysUntil: child.nextDeadline.daysUntil,
        };
      }
    }
  }

  return {
    subprojectCount: children.length,
    activeCount,
    completedCount,
    attentionCount,
    averageProgressPercent: Math.round(progressSum / children.length),
    openDecisions,
    openRequests,
    nearestDeadline,
  };
}

export interface ProjectChangesSummary {
  hasUnseen: boolean;
  updatedDocuments: PharosDocument[];
  updatedItems: Item[];
  updatedDecisions: Decision[];
  totalChanges: number;
}

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseComparisonTimestampMs(stamp: string, dateOnlyAs: 'start' | 'end'): number {
  const m = DATE_ONLY_RE.exec(stamp);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
    // Start (00:00:00.000) or end (23:59:59.999) of that calendar day in local time
    return dateOnlyAs === 'start'
      ? new Date(y, mo, d).getTime()
      : new Date(y, mo, d, 23, 59, 59, 999).getTime();
  }
  return Date.parse(stamp);
}

/**
 * Compares timestamps (`YYYY-MM-DD` or full ISO-8601) to detect items, reports, or
 * decisions updated after `lastViewedAt`.
 *
 * Date-only rule: a date-only stamp (`YYYY-MM-DD`) has no time of day, so it is treated
 * as the START of that day in local time (`00:00:00.000`). A date-only update therefore
 * counts as changed only if `lastViewedAt` is strictly earlier than the moment that day
 * began; any visit during that day (from 00:00 local on) means it is not changed. This
 * keeps a task stamped with today's date from showing as changed all day after a visit.
 * Visit times are written as full timestamps; a date-only `lastViewedAt` (older data) is
 * read as the end of that day, so it never makes same-day updates look new.
 */
export function isUpdatedAfter(updatedAt: string, lastViewedAt?: string): boolean {
  if (!lastViewedAt) return false;
  const u = parseComparisonTimestampMs(updatedAt, 'start');
  const v = parseComparisonTimestampMs(lastViewedAt, 'end');
  if (Number.isNaN(u) || Number.isNaN(v)) return updatedAt > lastViewedAt;
  return u > v;
}

export function computeChangesSince(params: {
  lastViewedAt?: string;
  documents: readonly PharosDocument[];
  items: readonly Item[];
  decisions: readonly Decision[];
}): ProjectChangesSummary {
  const { lastViewedAt, documents, items, decisions } = params;
  if (!lastViewedAt) {
    return {
      hasUnseen: false,
      updatedDocuments: [],
      updatedItems: [],
      updatedDecisions: [],
      totalChanges: 0,
    };
  }
  const updatedDocuments = documents.filter(
    (d) =>
      isUpdatedAfter(d.updatedAt, lastViewedAt) ||
      (d.lastViewedRevision != null && (d.revisionNumber ?? 1) > d.lastViewedRevision),
  );
  const updatedItems = items.filter((i) => isUpdatedAfter(i.updatedAt, lastViewedAt));
  const updatedDecisions = decisions.filter((d) => isUpdatedAfter(d.updatedAt, lastViewedAt));
  const totalChanges = updatedDocuments.length + updatedItems.length + updatedDecisions.length;
  return {
    hasUnseen: totalChanges > 0,
    updatedDocuments,
    updatedItems,
    updatedDecisions,
    totalChanges,
  };
}

export function formatRequestBrief(params: {
  request: ReportRequest;
  project: Project;
  files: readonly AttachedFile[];
  sourceDocument?: PharosDocument;
}): string {
  const { request, project, files, sourceDocument } = params;
  const kindLabel =
    request.kind === 'new_report'
      ? 'New visual report'
      : request.kind === 'update_report'
        ? 'Update existing report'
        : 'Focused visual answer';
  const lines = [
    `Pharos Report Request (${request.id})`,
    `Project: ${project.name} (${project.category})`,
    `Type: ${kindLabel}`,
    `Target folder: ${request.targetFolder}`,
  ];
  if (sourceDocument) {
    lines.push(`Follow-up on report: "${sourceDocument.title}" (${sourceDocument.id})`);
  }
  lines.push('', `Request:`, request.prompt);
  if (files.length > 0) {
    lines.push('', `Reference files to inspect and cite:`);
    for (const file of files) {
      lines.push(`- ${file.name} (${file.folder} · ${file.fileType})`);
    }
  }
  lines.push(
    '',
    'Output instructions:',
    '- Produce a bespoke, self-contained interactive HTML/CSS/SVG visual report (never rendered Markdown walls).',
    '- Open with 1 clear conclusion headline (without repeating KPI counts) + 3–5 key numbers (.kpis/.kpi), then readable data-section sections. Build it on the Swiss Base Kit, the base for every new report: add class=\"page pharos-editorial\" on <main> and use its classes (.lead, .kpis/.kpi, section.sec, .sec-grid, aside.side, open table, .st/.dot); it gives light and dark through html.dark, so add little or no CSS of your own.',
    '- Avoid AI-slop templates: no boxed card soup, thick left-stripe callout boxes, ALL-CAPS eyebrows above <h1>, spaced capitals, rounded boxes above 4 px, pill walls, rainbow chart palettes, or step-circle cards. Use 1 accent color + orange only for what waits on the owner, direct chart labels, data-file-id source buttons, and data-explain (short term) + data-tip (plain explanation) for unfamiliar terms.',
    '- If publish_document returns qualityWarnings / revisionNeeded: true, fix every warning and re-publish with the same id (at most 2 revision rounds, then report any remaining notes).',
  );
  return lines.join('\n');
}
