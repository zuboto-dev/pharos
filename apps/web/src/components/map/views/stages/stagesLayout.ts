import { resolveStageVersion, type ResolvedStageVersion, type Stage } from '@pharos/schema';
import { groupOnStages } from '../../../../lib/mapPlaces';
import type { MapData } from '../../types';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface StageStatusCounts {
  done: number;
  inProgress: number;
  open: number;
  blocked: number;
  total: number;
}

export interface StageGraphNode {
  stage: Stage;
  /** 0-based position in the currently displayed (possibly version-filtered) list. */
  index: number;
  /** 1-based phase number in the full project stage sequence. */
  phaseNumber: number;
  version: ResolvedStageVersion | null;
  counts: StageStatusCounts;
  /** 0–100 task completion rate (or 100/0 for empty done/non-done stages). */
  percent: number;
  isCurrent: boolean;
  openDecisions: number;
  reportCount: number;
  /** Outstanding (non-completed) stage target or task due date. */
  hasDeadlines: boolean;
  /** Column bounds covering chart stem, status bar, and interactive card. */
  col: Box;
  /** Center of the completion dot on the trajectory graph. */
  cx: number;
  cy: number;
  /** Stacked task-status bar directly below the trajectory chart. */
  barBox: Box;
  /** Interactive stage summary card below the status bar. */
  cardBox: Box;
}

export interface VersionBand {
  key: string;
  label: string;
  source: 'explicit' | 'inferred';
  startIdx: number;
  endIdx: number;
  x: number;
  y: number;
  w: number;
  h: number;
  stageCount: number;
  allDone: boolean;
  hasActive: boolean;
  hasBlocked: boolean;
  doneTasks: number;
  totalTasks: number;
}

export interface VersionSummary {
  key: string;
  label: string;
  stageCount: number;
  doneStages: number;
  doneTasks: number;
  totalTasks: number;
}

export interface StagesGraphTotals extends StageStatusCounts {
  percent: number;
  completedStages: number;
  totalStages: number;
}

export interface StagesGraphLayout {
  width: number;
  height: number;
  compact: boolean;
  colWidth: number;
  colGap: number;
  summaryY: number;
  versionRailY: number;
  versionRailH: number;
  chartLeft: number;
  chartRight: number;
  chartTop: number;
  chartBottom: number;
  barTop: number;
  barH: number;
  cardTop: number;
  cardH: number;
  yTicks: ReadonlyArray<{ pct: number; y: number }>;
  nodes: StageGraphNode[];
  versionBands: VersionBand[];
  boundaryXs: number[];
  availableVersions: VersionSummary[];
  /** Normalized active version key (null if unfiltered or filter no longer exists). */
  activeVersionKey: string | null;
  totals: StagesGraphTotals;
  /** Consistently filtered non-archived data used for counts, associations, and change markers. */
  activeItemsByStage: Map<string, MapData['items']>;
  stageRelated: ReturnType<typeof groupOnStages>;
}

const AXIS_LEFT = 46;
const PAD_RIGHT = 24;
const SUMMARY_Y = 8;
const VERSION_RAIL_Y = 34;
const VERSION_RAIL_H = 26;
// Dedicated headroom below version rail (bottom 60px) so 100% node labels (cy - 12 = 82px) never collide
const CHART_TOP = 94;
const CHART_H = 140;
const CHART_BOTTOM = CHART_TOP + CHART_H;
const BAR_TOP = CHART_BOTTOM + 24;
const BAR_H = 12;
const CARD_TOP = BAR_TOP + BAR_H + 18;
const CARD_H = 136;
const BOTTOM_PAD = 20;
const TOTAL_HEIGHT = CARD_TOP + CARD_H + BOTTOM_PAD;

export const STAGE_COL_W = 200;
export const STAGE_COL_GAP = 24;
export const STAGE_COL_W_COMPACT = 144;
export const STAGE_COL_GAP_COMPACT = 14;
const COMPACT_STAGE_THRESHOLD = 10;
const BAR_INSET = 10;

export function normalizeVersionKey(label: string): string {
  return label.trim().toLowerCase();
}

/**
 * Computes pure deterministic geometry for the Roadmap Stage graph:
 *   1. Dedicated top summary line (zero vertical collision with 100% labels).
 *   2. Release-version bracket rail (contiguous stages sharing a version).
 *   3. 0–100% completion trajectory chart with status-colored stage nodes.
 *   4. Aligned proportional stacked status bars (done / in progress / open / blocked).
 *   5. Interactive stage cards underneath, clickable to open full stage details.
 */
export function computeStagesGraphLayout(
  data: MapData,
  versionFilter: string | null = null,
): StagesGraphLayout {
  const sortedStages = [...data.stages].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

  // Single consistently filtered non-archived dataset shared across counts, associations, and changed markers
  const activeItems = data.items.filter((i) => !i.archivedAt);
  const activeDocs = data.documents.filter((d) => !d.archivedAt);
  const activeData: MapData = {
    ...data,
    stages: sortedStages,
    items: activeItems,
    documents: activeDocs,
  };
  const stageRelated = groupOnStages(activeData);

  const activeItemsByStage = new Map<string, MapData['items']>();
  for (const item of activeItems) {
    if (!item.stageId) continue;
    const list = activeItemsByStage.get(item.stageId);
    if (list) list.push(item);
    else activeItemsByStage.set(item.stageId, [item]);
  }

  const allResolved = sortedStages.map((stage, fullIdx) => {
    const stageItems = activeItemsByStage.get(stage.id) ?? [];
    let done = 0;
    let inProgress = 0;
    let open = 0;
    let blocked = 0;
    let hasOutstandingDeadline = stage.status !== 'done' && Boolean(stage.targetDate);
    for (const item of stageItems) {
      if (item.status !== 'done' && item.dueDate) hasOutstandingDeadline = true;
      if (item.status === 'done') done += 1;
      else if (item.status === 'blocked' || item.kind === 'blocker') blocked += 1;
      else if (item.status === 'in_progress') inProgress += 1;
      else open += 1;
    }
    const total = stageItems.length;
    const percent = total > 0 ? Math.round((done / total) * 100) : stage.status === 'done' ? 100 : 0;
    const version = resolveStageVersion(stage);
    const rel = stageRelated.get(stage.id);
    const openDecisions = rel ? rel.decisions.filter((d) => d.status === 'open').length : 0;
    const reportCount = rel ? rel.docs.length : 0;
    const isCurrent =
      data.project.currentStageId === stage.id ||
      (!data.project.currentStageId && stage.status === 'active');

    return {
      stage,
      phaseNumber: fullIdx + 1,
      version,
      counts: { done, inProgress, open, blocked, total },
      percent,
      isCurrent,
      openDecisions,
      reportCount,
      hasDeadlines: hasOutstandingDeadline,
    };
  });

  const versionMap = new Map<string, VersionSummary>();
  for (const entry of allResolved) {
    if (!entry.version) continue;
    const key = normalizeVersionKey(entry.version.label);
    const existing = versionMap.get(key);
    if (existing) {
      existing.stageCount += 1;
      if (entry.stage.status === 'done') existing.doneStages += 1;
      existing.doneTasks += entry.counts.done;
      existing.totalTasks += entry.counts.total;
    } else {
      versionMap.set(key, {
        key,
        label: entry.version.label,
        stageCount: 1,
        doneStages: entry.stage.status === 'done' ? 1 : 0,
        doneTasks: entry.counts.done,
        totalTasks: entry.counts.total,
      });
    }
  }
  const availableVersions = [...versionMap.values()];

  const activeVersionKey =
    versionFilter && versionMap.has(normalizeVersionKey(versionFilter))
      ? normalizeVersionKey(versionFilter)
      : null;

  const visibleEntries = activeVersionKey
    ? allResolved.filter(
        (e) => e.version && normalizeVersionKey(e.version.label) === activeVersionKey,
      )
    : allResolved;

  const compact = visibleEntries.length > COMPACT_STAGE_THRESHOLD;
  const colWidth = compact ? STAGE_COL_W_COMPACT : STAGE_COL_W;
  const colGap = compact ? STAGE_COL_GAP_COMPACT : STAGE_COL_GAP;

  const nodes: StageGraphNode[] = visibleEntries.map((entry, idx) => {
    const x = AXIS_LEFT + idx * (colWidth + colGap);
    const cx = x + colWidth / 2;
    const cy = Math.round(CHART_BOTTOM - (entry.percent / 100) * CHART_H);
    return {
      ...entry,
      index: idx,
      col: { x, y: VERSION_RAIL_Y, w: colWidth, h: CARD_TOP + CARD_H - VERSION_RAIL_Y },
      cx,
      cy,
      barBox: {
        x: x + BAR_INSET,
        y: BAR_TOP,
        w: colWidth - BAR_INSET * 2,
        h: BAR_H,
      },
      cardBox: {
        x,
        y: CARD_TOP,
        w: colWidth,
        h: CARD_H,
      },
    };
  });

  const versionBands: VersionBand[] = [];
  const boundaryXs: number[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    const prev = i > 0 ? nodes[i - 1]! : null;
    const curKey = node.version ? normalizeVersionKey(node.version.label) : null;
    const prevKey = prev?.version ? normalizeVersionKey(prev.version.label) : null;

    if (i > 0 && curKey !== prevKey && (curKey !== null || prevKey !== null)) {
      boundaryXs.push(Math.round(node.col.x - colGap / 2));
    }

    if (!node.version || !curKey) continue;
    const lastBand = versionBands[versionBands.length - 1];
    if (lastBand && lastBand.key === curKey && lastBand.endIdx === i - 1) {
      lastBand.endIdx = i;
      lastBand.w = node.col.x + node.col.w - lastBand.x;
      lastBand.stageCount += 1;
      lastBand.allDone = lastBand.allDone && node.stage.status === 'done';
      lastBand.hasActive = lastBand.hasActive || node.stage.status === 'active';
      lastBand.hasBlocked = lastBand.hasBlocked || node.counts.blocked > 0;
      lastBand.doneTasks += node.counts.done;
      lastBand.totalTasks += node.counts.total;
      if (node.version.source === 'explicit') lastBand.source = 'explicit';
    } else {
      versionBands.push({
        key: curKey,
        label: node.version.label,
        source: node.version.source,
        startIdx: i,
        endIdx: i,
        x: node.col.x,
        y: VERSION_RAIL_Y,
        w: node.col.w,
        h: VERSION_RAIL_H,
        stageCount: 1,
        allDone: node.stage.status === 'done',
        hasActive: node.stage.status === 'active',
        hasBlocked: node.counts.blocked > 0,
        doneTasks: node.counts.done,
        totalTasks: node.counts.total,
      });
    }
  }

  let totalDone = 0;
  let totalInProgress = 0;
  let totalOpen = 0;
  let totalBlocked = 0;
  let completedStages = 0;
  for (const n of nodes) {
    totalDone += n.counts.done;
    totalInProgress += n.counts.inProgress;
    totalOpen += n.counts.open;
    totalBlocked += n.counts.blocked;
    if (n.stage.status === 'done') completedStages += 1;
  }
  const totalTasks = totalDone + totalInProgress + totalOpen + totalBlocked;
  const overallPercent =
    totalTasks > 0
      ? Math.round((totalDone / totalTasks) * 100)
      : nodes.length > 0
        ? Math.round((completedStages / nodes.length) * 100)
        : 0;

  const contentRight =
    nodes.length > 0
      ? nodes[nodes.length - 1]!.col.x + colWidth
      : AXIS_LEFT + colWidth;

  return {
    width: contentRight + PAD_RIGHT,
    height: TOTAL_HEIGHT,
    compact,
    colWidth,
    colGap,
    summaryY: SUMMARY_Y,
    versionRailY: VERSION_RAIL_Y,
    versionRailH: VERSION_RAIL_H,
    chartLeft: AXIS_LEFT,
    chartRight: contentRight,
    chartTop: CHART_TOP,
    chartBottom: CHART_BOTTOM,
    barTop: BAR_TOP,
    barH: BAR_H,
    cardTop: CARD_TOP,
    cardH: CARD_H,
    yTicks: [
      { pct: 100, y: CHART_TOP },
      { pct: 50, y: Math.round(CHART_TOP + CHART_H / 2) },
      { pct: 0, y: CHART_BOTTOM },
    ],
    nodes,
    versionBands,
    boundaryXs,
    availableVersions,
    activeVersionKey,
    totals: {
      done: totalDone,
      inProgress: totalInProgress,
      open: totalOpen,
      blocked: totalBlocked,
      total: totalTasks,
      percent: overallPercent,
      completedStages,
      totalStages: nodes.length,
    },
    activeItemsByStage,
    stageRelated,
  };
}
