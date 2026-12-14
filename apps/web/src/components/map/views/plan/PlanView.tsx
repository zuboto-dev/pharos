import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowUpToLine,
  Calendar,
  Check,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleHelp,
  FileText,
  Layers,
  MapIcon,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Target,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import type { Decision } from '@pharos/schema';
import { PHASE_WORD, PhaseMark, UnreadMark, ChangedMark, WaitingCount, deadlineTone } from '../../../Marks';
import { HeldByMark } from '../../../TaskDetails';
import { AssigneeMark, PriorityMark } from '../../../TaskFields';
import { changedSinceTooltip, isReportUnread, UNREAD_TOOLTIP, unreadCountTooltip } from '../../../../lib/changes';
import { isDecisionLinkedToTask } from '../../../../lib/counts';
import {
  groupOnStages,
  parseFind,
  placeOf,
  waitingThings,
  type FindTarget,
  type MapContext,
  type WaitingThing,
} from '../../../../lib/mapPlaces';
import { computeFitViewport, MIN_MAP_ZOOM } from '../../../../lib/mapZoom';
import {
  FOCUS_OUTCOMES,
  LAYER_MOVE_MS,
  PILE_ORDER,
  STACK_OFFSET,
  computeLayerLayout,
  fitLayerView,
  restingTop,
  findLayer,
  layerOf,
  markKeyIn,
  parentPath,
  anchorPan,
  nudgeBounds,
  nudgeIntoView,
  rectOf,
  samePath,
  shownRectOf,
  spotlightKeys,
  type FreeArea,
  type LayerPath,
  type MapLayer,
  type MapLayout,
  type Pile,
  type Rect,
  type View,
} from '../../../../lib/mapDepth';
import { useReducedMotion } from '../../../../lib/useReducedMotion';
import { formatDeadlineCountdown, formatShortDate } from '../../../../lib/theme';
import { useDecisionParam } from '../../../../lib/decisionDetails';
import { useWorkspace } from '../../../../state/workspace';
import { isTypingTarget, useMapCamera, ZoomControls } from '../../camera';
import {
  DECISION_PANEL_W,
  EASE_OUT_CSS,
  EXPANDED_FIT_MAX,
  ICON_BTN,
  LOCATE_MS,
  MAP_PAD_X,
  MAP_PAD_Y,
  PANEL_W,
  PRESSED,
} from '../../ui';
import type { MapSelection, MapViewProps } from '../../types';
import {
  computePlanLayout,
  planRectOf,
  type PlanMapLayout,
  type PlanOverview,
  type PlanPile,
  type PlanPileKind,
} from './planLayout';

/** The layer shown: 1 the plan of all phases, 2 inside a phase, 3 inside a task. */
export type { MapLayer };

/** The kind of a card on the plan, from its key (`doc:<id>` is a report, which opens its page). */
type NodeKind = MapSelection['kind'] | 'doc';

/** Inside a phase, the list of all its tasks (by pile) can sit on the left of the map box. */
export const LIST_W = 288;
/** Whether that list is on, kept in this browser; off unless the person turned it on. */
export const MAP_LIST_KEY = 'pharos-v2-map-list';

function readListOn(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(MAP_LIST_KEY) === '1';
  } catch {
    return false;
  }
}

export const PLAN_HELP =
  'Drag the map to move it. The plan shows every phase with what is left in it: phases with open work get the most room; a pile of 3 or fewer shows its rows, a bigger one is a stack (one square per thing) that opens in place. Click a report to open its page; click a task, decision or file row to open it beside the map, a phase to go into it. Inside a phase its tasks sit in two piles, Not done and Done; tasks of other phases linked to them show faded with their phase. A decision or report of a task sits beside it; the rest are in their own piles. A pile of more than 3 (done tasks, answered decisions, reports, files) is a stack: click it to spread it out, its header to fold it. The list button shows all the tasks in a list on the left. Up one layer, Escape, Backspace or the trail go back. On a layer change the view moves smoothly to fit the new layer. Zoom only changes the size: Ctrl + wheel, pinch, double-click, or + / - / 0 / F and arrow keys while the map is focused. Point at a card to light up what it waits on and what waits on it.';

/**
 * Plan: the stage map. Layer 1 is the plan of all phases (what is left, stage by stage); a click
 * on a phase goes into it (layer 2), a click on a task into the task (layer 3).
 */
export function PlanView({
  data: { project, stages, items, documents, decisions, files },
  changed: { since: changedSince, itemIds: changedItemIds, docIds: changedDocIds, decisionIds: changedDecisionIds },
  onlyChanged,
  highlight: filter,
  selected,
  select,
  openReport,
  setSelected,
  openDecision,
  enterRequest,
  taskRequest: openTask,
  arrivedBySwitch,
  box,
  fullScreen,
  bar,
}: MapViewProps) {
  const changedSet = (kind: 'item' | 'doc' | 'decision') =>
    kind === 'item' ? changedItemIds : kind === 'doc' ? changedDocIds : changedDecisionIds;
  const changedMark = (kind: 'item' | 'doc' | 'decision', id: string) =>
    changedSince && changedSet(kind)?.has(id) ? (
      <ChangedMark title={changedSinceTooltip(changedSince)} />
    ) : null;
  const { data, today } = useWorkspace();
  const decisionPanel = useDecisionParam();
  const reducedMotion = useReducedMotion();
  const selectedTaskId = selected?.kind === 'item' ? selected.id : null;
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  // Right after a layer opens the pointer rests on whatever card landed under it: that card does
  // not light its chain until the pointer moves.
  const hoverBlockedRef = useRef(false);
  const hoverKey = (key: string) => {
    if (!hoverBlockedRef.current) setHoveredKey(key);
  };

  // The map scales to the width of the whole box (never to the space left beside the panel),
  // so opening the panel does not shrink the map. The box keeps one height at every level.
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const wrapWidth = box.width;
  const mapHeight = box.height;

  // Map related works (docs, decisions, files) to their most relevant stage column for L3 spatial display
  const mapCtx = useMemo<MapContext>(
    () => ({ project, stages, items, documents, decisions, files }),
    [decisions, documents, files, items, project, stages],
  );
  const stageRelated = useMemo(() => groupOnStages(mapCtx), [mapCtx]);
  const itemsByStage = useMemo(() => {
    const by = new Map<string, typeof items>();
    for (const item of items) {
      if (!item.stageId) continue;
      const list = by.get(item.stageId);
      if (list) list.push(item);
      else by.set(item.stageId, [item]);
    }
    return by;
  }, [items]);

  // Layers entered by clicking: all phases, inside a phase, inside a task. Zoom only scales.
  // A link that opens the page on a task opens its layer; a view switched to opens on the plan,
  // with the selection outlined where it sits there.
  const [rawPath, setPath] = useState<LayerPath>(() => {
    const task = openTask && !arrivedBySwitch ? items.find((i) => i.id === openTask.id) : undefined;
    return task?.stageId ? { stageId: task.stageId, taskId: task.id } : {};
  });
  // A phase or task that is no longer on the map falls back a layer
  const path = useMemo<LayerPath>(() => {
    if (!rawPath.stageId || !stages.some((s) => s.id === rawPath.stageId)) return {};
    if (rawPath.taskId && !items.some((i) => i.id === rawPath.taskId && i.stageId === rawPath.stageId)) {
      return { stageId: rawPath.stageId };
    }
    return rawPath;
  }, [items, rawPath, stages]);
  const level: MapLayer = layerOf(path);
  // Folding piles opened by the person (Done, answered decisions): only in the phase they were
  // opened in; every other phase opens with them folded.
  const [pileState, setPileState] = useState<{ stageId?: string; open: ReadonlySet<string> }>(() => ({
    open: new Set<string>(),
  }));
  const openPiles = useMemo<ReadonlySet<string>>(
    () => (pileState.stageId && pileState.stageId === path.stageId ? pileState.open : new Set<string>()),
    [pileState, path.stageId],
  );
  // The list of the phase's tasks beside the map: off unless turned on, remembered in this browser
  const [listOn, setListOn] = useState(readListOn);
  const toggleList = () => {
    setListOn((on) => {
      const next = !on;
      try {
        if (next) window.localStorage.setItem(MAP_LIST_KEY, '1');
        else window.localStorage.removeItem(MAP_LIST_KEY);
      } catch {
        // Kept for this visit only
      }
      return next;
    });
  };
  // On the plan (layer 1): the piles opened in place, by `<stageId>:<pile>`
  const [planOpen, setPlanOpen] = useState<ReadonlySet<string>>(() => new Set<string>());
  // Completed prior stages folded into the left-edge Completed history stack unless expanded inline
  const [planHistoryOpen, setPlanHistoryOpen] = useState(false);
  useEffect(() => {
    setPlanHistoryOpen(false);
  }, [project.id]);

  // Safety guard: never auto-fold a completed prior stage that holds waiting owner items,
  // unread reports, currently selected/open entities, or changed items when filtering by changes.
  const unsafeStageIds = useMemo(() => {
    const unsafe = new Set<string>();
    for (const thing of waitingThings(data, project.id)) {
      const place = placeOf(thing.find, mapCtx);
      if (place?.stageId) unsafe.add(place.stageId);
    }
    for (const [stageId, rel] of stageRelated.entries()) {
      if (rel.docs.some((doc) => !doc.archivedAt && isReportUnread(doc))) {
        unsafe.add(stageId);
      }
      if (rel.decisions.some((dec) => dec.status === 'open')) {
        unsafe.add(stageId);
      }
    }
    if (selected) {
      if (selected.kind === 'stage') {
        unsafe.add(selected.id);
      } else {
        const selKind = selected.kind === 'item' ? 'task' : selected.kind;
        const place = placeOf({ kind: selKind, id: selected.id }, mapCtx);
        if (place?.stageId) unsafe.add(place.stageId);
      }
    }
    if (openDecision) {
      const place = placeOf({ kind: 'decision', id: openDecision.id }, mapCtx);
      if (place?.stageId) unsafe.add(place.stageId);
    }
    if (onlyChanged && changedSince) {
      for (const item of items) {
        if (item.stageId && changedItemIds?.has(item.id)) unsafe.add(item.stageId);
      }
      for (const [stageId, rel] of stageRelated.entries()) {
        if (rel.docs.some((d) => changedDocIds?.has(d.id))) unsafe.add(stageId);
        if (rel.decisions.some((d) => changedDecisionIds?.has(d.id))) unsafe.add(stageId);
      }
    }
    return unsafe;
  }, [
    changedDecisionIds,
    changedDocIds,
    changedItemIds,
    changedSince,
    data,
    items,
    mapCtx,
    onlyChanged,
    openDecision,
    project.id,
    selected,
    stageRelated,
  ]);

  const layoutInput = useMemo(
    () => ({
      stages,
      items,
      documents,
      decisions,
      files,
      stageRelated,
      openPiles,
      planOpen,
      planHistoryOpen,
      unsafeStageIds,
      currentStageId: project.currentStageId ?? undefined,
    }),
    [
      decisions,
      documents,
      files,
      items,
      stageRelated,
      stages,
      openPiles,
      planOpen,
      planHistoryOpen,
      unsafeStageIds,
      project.currentStageId,
    ],
  );
  const layout = useMemo<PlanMapLayout>(() => layoutOf(path, layoutInput), [layoutInput, path]);
  const plan: PlanOverview | undefined = layout.plan;
  const mapWidth = layout.width;
  /**
   * The part of the box a layer may use: on layer 3 the task's panel opens on the right, so
   * placement leaves room for it (opening or closing a panel never moves the map); on layer 2 the
   * list of the phase's tasks, when it is on, takes the left.
   */
  const freeFor = (lay: MapLayout, boxW = wrapWidth, list = listOn): { left: number; right: number } => ({
    left: lay.layer === 2 && list && boxW > LIST_W + 240 ? LIST_W : 0,
    right: lay.layer === 3 && boxW > PANEL_W + 240 ? boxW - PANEL_W : boxW,
  });
  const free = freeFor(layout);
  const listLeft = free.left;
  const placeW = free.right - free.left;
  const fitScale = useMemo(() => {
    if (placeW <= 0) return 1;
    const widthFit = (placeW - MAP_PAD_X * 2) / mapWidth;
    const s = fullScreen ? Math.min(EXPANDED_FIT_MAX, widthFit) : Math.min(1, widthFit);
    return Number(Math.max(MIN_MAP_ZOOM, s).toFixed(2));
  }, [mapWidth, placeW, fullScreen]);

  const visibleCenterRef = useRef(() => ({ x: 0, y: 0 }));
  const camera = useMapCamera({
    viewportRef,
    fitScale,
    initialPan: { x: MAP_PAD_X, y: MAP_PAD_Y },
    reducedMotion,
    visibleCenter: () => visibleCenterRef.current(),
  });
  const { pan, scale, autoCenter, setPan, setZoom, setAutoCenter, viewRef, stopMove } = camera;
  // Entering or leaving full screen places the map again
  const fullSeen = useRef(fullScreen);
  useEffect(() => {
    if (fullSeen.current === fullScreen) return;
    fullSeen.current = fullScreen;
    camera.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullScreen]);

  /** A new layer's cards fade in briefly (opacity only; none with reduced motion). */
  const [fadeSeq, setFadeSeq] = useState(0);

  /**
   * Everything waiting on the owner (decisions, and comments addressed to the owner), each on
   * exactly one card per layer, so the marks add up to the header number: its own box when the
   * layer shows it, else its task card, else its phase (a big card on layer 1, its spot in the
   * row of phases deeper in). A phase's mark on layer 1 is the sum of the marks inside it.
   */
  const waitingByKey = useMemo(() => {
    const byKey = new Map<string, WaitingThing[]>();
    for (const thing of waitingThings(data, project.id)) {
      const place = placeOf(thing.find, mapCtx);
      if (!place || !place.stageId) continue;
      const key = markKeyIn(layout, thing.find, place, items);
      const list = byKey.get(key);
      if (list) list.push(thing);
      else byKey.set(key, [thing]);
    }
    return byKey;
  }, [data, items, layout, mapCtx, project.id]);

  // The chain lit by pointing at a card (pointing wins), else by the card shown in the panel
  const selectedKey = selected ? `${selected.kind}:${selected.id}` : null;
  const focusKey = hoveredKey ?? (selectedKey && rectOf(layout, selectedKey) ? selectedKey : null);

  const highlightedKeys = useMemo(
    () => spotlightKeys(focusKey, { items, documents, decisions, files, stageRelated }),
    [decisions, documents, files, focusKey, items, stageRelated],
  );

  // Filter matching
  const matchesFilter = (kind: NodeKind, id: string): boolean => {
    if (filter === 'all') return true;
    if (kind === 'stage') {
      const rel = stageRelated.get(id);
      if (filter === 'blockers') {
        return items.some(
          (i) => i.stageId === id && (i.kind === 'blocker' || i.status === 'blocked'),
        );
      }
      if (filter === 'deadlines') {
        return items.some((i) => i.stageId === id && Boolean(i.dueDate) && i.status !== 'done');
      }
      if (filter === 'decisions') return Boolean(rel && rel.decisions.length > 0);
      if (filter === 'reports') return Boolean(rel && rel.docs.length > 0);
    }
    if (kind === 'item') {
      const item = items.find((i) => i.id === id);
      if (!item) return false;
      if (filter === 'blockers') return item.kind === 'blocker' || item.status === 'blocked';
      if (filter === 'deadlines') return Boolean(item.dueDate) && item.status !== 'done';
      if (filter === 'reports') return item.relatedDocumentIds.length > 0;
      if (filter === 'decisions') {
        return decisions.some((d) => isDecisionLinkedToTask(d, item));
      }
    }
    if (kind === 'doc') return filter === 'reports';
    if (kind === 'decision') return filter === 'decisions';
    return false;
  };

  // "Changed since I last looked": tasks, reports and decisions changed after the last visit;
  // a phase counts when one of its tasks, reports or decisions changed.
  const isChanged = (kind: NodeKind, id: string): boolean => {
    if (!changedSince) return false;
    if (kind === 'item') return Boolean(changedItemIds?.has(id));
    if (kind === 'doc') return Boolean(changedDocIds?.has(id));
    if (kind === 'decision') return Boolean(changedDecisionIds?.has(id));
    if (kind === 'stage') {
      const rel = stageRelated.get(id);
      return (
        items.some((i) => i.stageId === id && changedItemIds?.has(i.id)) ||
        Boolean(rel?.docs.some((d) => changedDocIds?.has(d.id))) ||
        Boolean(rel?.decisions.some((d) => changedDecisionIds?.has(d.id)))
      );
    }
    return false;
  };

  const nodeOpacity = (kind: NodeKind, id: string): number => {
    const key = `${kind}:${id}`;
    if (focusKey) return highlightedKeys.has(key) ? 1 : 0.28;
    if (filter !== 'all' && !matchesFilter(kind, id)) return 0.28;
    if (onlyChanged && !isChanged(kind, id)) return 0.28;
    return 1;
  };

  // Build SVG edges
  const edges = useMemo(() => {
    const list: Array<{
      id: string;
      d: string;
      kind: 'stage' | 'dep' | 'rel';
      active: boolean;
      dim: boolean;
    }> = [];

    // 1. Stage-to-stage arrows in the row of phases (the plan draws its own progress line)
    for (let i = 0; i < (level > 1 ? stages.length - 1 : 0); i++) {
      const a = layout.stageRects.get(stages[i]!.id);
      const b = layout.stageRects.get(stages[i + 1]!.id);
      if (!a || !b) continue;
      const y = a.y + a.h / 2;
      list.push({
        id: `stg-${stages[i]!.id}-${stages[i + 1]!.id}`,
        d: `M ${a.x + a.w} ${y} L ${b.x - 4} ${y}`,
        kind: 'stage',
        active:
          Boolean(focusKey) &&
          highlightedKeys.has(`stage:${stages[i]!.id}`) &&
          highlightedKeys.has(`stage:${stages[i + 1]!.id}`),
        dim: Boolean(focusKey),
      });
    }

    // 2. Dependency lines between the tasks this layer shows (faded ones too); a line to a task in
    // a folded pile ends at the pile, once
    if (level >= 2) {
      const drawn = new Set<string>();
      const endOf = (id: string) =>
        layout.itemRects.has(id) ? `item:${id}` : (layout.foldedInto.get(`item:${id}`) ?? null);
      for (const item of items) {
        const toKey = endOf(item.id);
        const to = toKey ? shownRectOf(layout, toKey) : undefined;
        if (!toKey || !to) continue;
        for (const depId of item.dependsOnItemIds) {
          const fromKey = endOf(depId);
          const from = fromKey ? shownRectOf(layout, fromKey) : undefined;
          if (!fromKey || !from || fromKey === toKey) continue;
          const lineKey = `${fromKey}>${toKey}`;
          if (drawn.has(lineKey)) continue;
          drawn.add(lineKey);
          // Only lines that touch this layer: inside a phase never one between two faded tasks of
          // other phases; inside a task only the lines to and from it
          if (layout.outside.has(depId) && layout.outside.has(item.id)) continue;
          if (level === 3 && depId !== path.taskId && item.id !== path.taskId) continue;
          const active =
            Boolean(focusKey) &&
            highlightedKeys.has(`item:${depId}`) &&
            highlightedKeys.has(`item:${item.id}`);
          const y1 = from.y + from.h / 2;
          const y2 = to.y + to.h / 2;
          let d: string;
          if (Math.abs(from.x - to.x) < 4) {
            // Same column: an arc on the right side
            const xRight = from.x + from.w;
            d = `M ${xRight} ${y1} C ${xRight + 22} ${y1}, ${xRight + 22} ${y2}, ${xRight + 4} ${y2}`;
          } else if (from.x < to.x) {
            const x1 = from.x + from.w;
            const x2 = to.x - 4;
            const midX = x1 + (x2 - x1) * 0.5;
            d = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;
          } else {
            // A line back to an earlier column (a loop in the data): from the left side
            const x1 = from.x;
            const x2 = to.x + to.w + 4;
            const midX = x1 + (x2 - x1) * 0.5;
            d = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;
          }
          list.push({ id: `dep-${lineKey}`, d, kind: 'dep', active, dim: Boolean(focusKey) && !active });
        }
      }
      // A decision or report beside its task: a short line from the task to its chip
      const chip = (key: string, taskId: string, to: Rect) => {
        const from = layout.itemRects.get(taskId);
        if (!from) return;
        const y1 = Math.min(from.y + from.h - 8, Math.max(from.y + 8, to.y + to.h / 2));
        const active = Boolean(focusKey) && highlightedKeys.has(key) && highlightedKeys.has(`item:${taskId}`);
        list.push({
          id: `att-${key}`,
          d: `M ${from.x + from.w} ${y1} L ${to.x} ${to.y + to.h / 2}`,
          kind: 'rel',
          active,
          dim: Boolean(focusKey) && !active,
        });
      };
      for (const [key, taskId] of layout.attachedTo) {
        const to = rectOf(layout, key);
        if (to) chip(key, taskId, to);
      }
      for (const [taskId, more] of layout.moreRects) chip(`more:${taskId}`, taskId, more.rect);
    }

    // 3. Inside a task: a dashed line from it to each report, decision and file connected to it
    if (level === 3 && path.taskId) {
      const from = layout.itemRects.get(path.taskId);
      if (from) {
        const boxes: Array<[string, Rect]> = [
          ...[...layout.decRects].map(([id, r]): [string, Rect] => [`decision:${id}`, r]),
          ...[...layout.docRects].map(([id, r]): [string, Rect] => [`doc:${id}`, r]),
          ...[...layout.fileRects].map(([id, r]): [string, Rect] => [`file:${id}`, r]),
        ];
        for (const [key, to] of boxes) {
          const active = Boolean(focusKey) && highlightedKeys.has(key);
          const x1 = from.x + from.w;
          const y1 = from.y + Math.min(from.h / 2, 40);
          const x2 = to.x;
          const y2 = to.y + to.h / 2;
          const midX = x1 + (x2 - x1) * 0.5;
          list.push({
            id: `rel-${path.taskId}-${key}`,
            d: `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`,
            kind: 'rel',
            active,
            dim: Boolean(focusKey) && !active,
          });
        }
      }
    }

    return list;
  }, [focusKey, highlightedKeys, items, layout, level, path.taskId, stages]);

  // Automatic placement (on load, on resize, on every new layer): as wide as the box allows, at
  // most 100%, centred across, from the top.
  useEffect(() => {
    if (wrapWidth <= 0 || !autoCenter) return;
    setPan((prev) => {
      const x = listLeft + Math.max(MAP_PAD_X, Math.round((placeW - layout.width * scale) / 2));
      const y = restingTop(layout.layer, mapHeight, layout.height * scale, MAP_PAD_Y);
      return prev.x === x && prev.y === y ? prev : { x, y };
    });
  }, [wrapWidth, listLeft, placeW, layout.width, layout.height, layout.layer, mapHeight, scale, autoCenter, setPan]);

  // Choosing a node in the panel never moves, pans or rescales the map; entering a layer does.

  const visibleCenter = useCallback(() => {
    const availW = selected && wrapWidth > PANEL_W ? wrapWidth - PANEL_W : wrapWidth;
    return {
      x: availW > 0 ? (listLeft + availW) / 2 : mapWidth / 2,
      y: mapHeight / 2,
    };
  }, [listLeft, mapWidth, mapHeight, selected, wrapWidth]);
  visibleCenterRef.current = visibleCenter;
  const zoomStep = camera.zoomStep;

  const resetNormalSize = useCallback(() => {
    const x =
      wrapWidth > 0 ? listLeft + Math.max(MAP_PAD_X, Math.round((placeW - layout.width) / 2)) : MAP_PAD_X;
    const y =
      wrapWidth > 0 ? restingTop(layout.layer, mapHeight, layout.height, MAP_PAD_Y) : MAP_PAD_Y;
    camera.jumpTo({ scale: 1, pan: { x, y } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, listLeft, mapHeight, placeW, wrapWidth]);

  // Fit shows the whole layer in the box
  const fitToBox = useCallback(() => {
    const fitted = computeFitViewport({
      contentWidth: layout.width,
      contentHeight: layout.height,
      viewportWidth: placeW,
      viewportHeight: mapHeight,
      padX: MAP_PAD_X,
      padY: MAP_PAD_Y,
      maxScale: EXPANDED_FIT_MAX,
      fallbackScale: fitScale,
    });
    camera.jumpTo({ scale: fitted.scale, pan: { x: fitted.x + listLeft, y: fitted.y } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitScale, layout, listLeft, mapHeight, placeW]);

  // ---- Layers: a click goes down into a phase or a task; Up, Escape, Backspace or the trail come back ----
  const pathRef = useRef(path);
  pathRef.current = path;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  type Anchor = { key: string; screen?: { x: number; y: number } };
  // Card clicks are drawn once per layer (see planeContent), so what they read must be current
  const liveRef = useRef({ wrapWidth, mapHeight, layoutInput, reducedMotion, listOn });
  liveRef.current = { wrapWidth, mapHeight, layoutInput, reducedMotion, listOn };

  const applyView = (v: View) => {
    viewRef.current = v;
    setZoom(v.scale);
    setPan(v.pan);
  };
  const moveView = camera.moveView;

  /** The layout a path will have: its piles as opened in this phase, folded in another. */
  const layoutFor = (next: LayerPath, open?: ReadonlySet<string>) => {
    const input = liveRef.current.layoutInput;
    if (open) return layoutOf(next, { ...input, openPiles: open });
    return layoutOf(
      next,
      next.stageId === pathRef.current.stageId ? input : { ...input, openPiles: new Set<string>() },
    );
  };
  /**
   * Where a new layer starts and ends. It starts at the zoom the person has now with the thing
   * clicked at its spot on screen (a phase card becomes its spot in the row of phases, a task
   * card the task the layer is about; going up, the card you came from comes back under the same
   * spot). It ends at the view that fits the layer, never past 100%.
   */
  const placeLayer = (next: LayerPath, anchors: Anchor[], open?: ReadonlySet<string>) => {
    const live = liveRef.current;
    const nextLayout = layoutFor(next, open);
    const { scale: s, pan: p } = viewRef.current;
    const start = anchorPan(p, s, layoutRef.current, nextLayout, anchors);
    const anchorKey = anchors.find((a) => rectOf(nextLayout, a.key))?.key;
    const f = freeFor(nextLayout, live.wrapWidth, live.listOn);
    const area: FreeArea = { left: f.left, right: f.right, top: 0, bottom: live.mapHeight };
    const pad = { x: MAP_PAD_X, y: MAP_PAD_Y };
    return {
      layout: nextLayout,
      start: { scale: s, pan: start },
      // At the same zoom, moved only as much as needed to stay in view (a link from outside the map)
      nudged: { scale: s, pan: nudgeIntoView(start, s, nudgeBounds(nextLayout), area, pad) },
      target: fitLayerView(nextLayout, area, pad, MIN_MAP_ZOOM),
      anchor: anchorKey ? rectOf(nextLayout, anchorKey) : undefined,
    };
  };
  /**
   * Shows a layer: the view moves from where it is to the layer's fit. `instant` (a link from
   * outside the map, "show me where") keeps the zoom and moves only what falls off, at once.
   */
  const showLayer = (next: LayerPath, anchors: Anchor[], opts?: { instant?: boolean; open?: ReadonlySet<string> }) => {
    if (liveRef.current.wrapWidth <= 0) {
      // Not drawn yet (a link that opens the page on a layer): that layer is the opening view
      pathRef.current = next;
      setPath(next);
      setZoom(null);
      setAutoCenter(true);
      return;
    }
    const placed = placeLayer(next, anchors, opts?.open);
    pathRef.current = next;
    layoutRef.current = placed.layout;
    setPath(next);
    if (opts?.instant) {
      stopMove();
      setAutoCenter(false);
      applyView(placed.nudged);
    } else {
      moveView(placed.start, placed.target, placed.anchor);
    }
    if (!liveRef.current.reducedMotion) setFadeSeq((n) => n + 1);
  };


  // The list turned on or off inside a phase: the view moves (eased) to fit the space left, so
  // the list never covers the Not done cards
  const listSeen = useRef(listOn);
  useEffect(() => {
    if (listSeen.current === listOn) return;
    listSeen.current = listOn;
    if (level !== 2 || wrapWidth <= 0) return;
    const f = freeFor(layout, wrapWidth, listOn);
    const target = fitLayerView(
      layout,
      { left: f.left, right: f.right, top: 0, bottom: mapHeight },
      { x: MAP_PAD_X, y: MAP_PAD_Y },
      MIN_MAP_ZOOM,
    );
    moveView(viewRef.current, target, undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listOn]);

  /** Opens another layer from a card (its key), or from a spot on screen given with it. */
  const goTo = (next: LayerPath, from?: Anchor) => {
    const cur = pathRef.current;
    if (samePath(next, cur)) return;
    const anchors: Anchor[] = [];
    if (from) anchors.push(from);
    if (layerOf(next) < layerOf(cur)) {
      // The card you came from: the task (inside its phase), else the phase
      if (layerOf(next) === 2 && cur.taskId) anchors.push({ key: `item:${cur.taskId}` });
      if (cur.stageId) anchors.push({ key: `stage:${cur.stageId}` });
    }
    if (next.stageId) anchors.push({ key: `stage:${next.stageId}` });
    // Leaving a phase folds its piles again: every phase opens with Done folded
    if (next.stageId !== cur.stageId) setPileState({ open: new Set<string>() });
    setHoveredKey(null);
    hoverBlockedRef.current = true;
    // The panel goes with the task: above layer 3 it closes, so it never covers the layer
    if (layerOf(next) < 3 && (selected || decisionPanel.openId)) select(null);
    showLayer(next, anchors);
  };
  const enterStage = (stageId: string, from?: Anchor) => goTo({ stageId }, from ?? { key: `stage:${stageId}` });
  /** Into a task: its details on the map, and its panel alongside (the task's one home). */
  const enterTask = (itemId: string, from?: Anchor) => {
    const item = items.find((i) => i.id === itemId);
    if (item?.stageId && stages.some((s) => s.id === item.stageId)) {
      goTo({ stageId: item.stageId, taskId: item.id }, from ?? { key: `item:${item.id}` });
    }
    select({ kind: 'item', id: itemId });
  };
  const goUp = () => goTo(parentPath(pathRef.current));

  // A task opened from inside the panel: the view goes into it (the frame shows its panel)
  const enterSeen = useRef(enterRequest);
  useEffect(() => {
    if (!enterRequest || enterSeen.current === enterRequest) return;
    enterSeen.current = enterRequest;
    const item = items.find((i) => i.id === enterRequest.id);
    if (item?.stageId && stages.some((s) => s.id === item.stageId)) {
      goTo({ stageId: item.stageId, taskId: item.id }, { key: `item:${item.id}` });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enterRequest]);

  // A task opened from outside the map (a link, the Inbox, the list) opens its layer too, calmly
  const selectedTaskRef = useRef(selectedTaskId);
  selectedTaskRef.current = selectedTaskId;
  const openTaskSeen = useRef(openTask);
  useEffect(() => {
    if (!openTask || openTaskSeen.current === openTask) return;
    openTaskSeen.current = openTask;
    if (openTask.id === selectedTaskRef.current) return;
    const item = items.find((i) => i.id === openTask.id);
    if (item?.stageId && stages.some((s) => s.id === item.stageId)) {
      const next = { stageId: item.stageId, taskId: item.id };
      // Seen at once by a "show me where" that comes in the same address change
      if (!samePath(next, pathRef.current)) {
        showLayer(next, [{ key: `item:${item.id}` }, { key: `stage:${item.stageId}` }], { instant: true });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openTask]);

  /** A card's place on the plane at the layer shown, by its key. */
  const rectForKey = (key: string): Rect | undefined => rectOf(layout, key);

  /** Opens a waiting thing's home in the panel (a mark click: the map stays where it is). */
  const openThing = (find: FindTarget) => {
    if (find.kind === 'decision') decisionPanel.open(find.id);
    else if (find.kind === 'task') select({ kind: 'item', id: find.id });
    else if (find.kind === 'file') select({ kind: 'file', id: find.id });
    else openReport(find.id);
  };

  // ---- "Show me where" (?find=<kind>:<id>), set only by the waiting list and the Inbox ----
  // A click on a mark opens the thing and leaves the map where it is; this request opens the
  // layer that shows the thing, brings it into view at once (no glide) and outlines it for a moment.
  const [searchParams, setSearchParams] = useSearchParams();
  const findParam = searchParams.get('find');
  const [located, setLocated] = useState<{ keys: string[]; seq: number } | null>(null);
  const pendingPanRef = useRef<{ keys: string[]; path: LayerPath } | null>(null);
  const [panSeq, setPanSeq] = useState(0);
  useEffect(() => {
    if (!findParam) return;
    const target = parseFind(findParam);
    const place = target ? placeOf(target, mapCtx) : null;
    const found = Boolean(target && place && place.stageId);
    // A report is only outlined here (its home is its page); a file opens in the panel
    const opensHere = found && target?.kind === 'file';
    // One address change (two in one tick would undo each other): the request is used up, and a
    // decision gives way to what opens here. (Another view gives way to this one in the frame.)
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('find');
        if (opensHere) next.delete('decision');
        return next;
      },
      { replace: true },
    );
    if (!target || !place || !found) return;
    if (target.kind === 'file') setSelected({ kind: 'file', id: target.id });
    // Open the layer that shows the thing as a card of its own, then bring it into view and outline it
    const { path: nextPath, keys, open } = findLayer(target, place, layoutInput, pathRef.current);
    // A thing in a folded pile (a done task, an answered decision): that pile opens
    let opened: ReadonlySet<string> | undefined;
    if (open.length > 0 && nextPath.stageId) {
      const base = nextPath.stageId === pathRef.current.stageId ? openPiles : new Set<string>();
      opened = new Set([...base, ...open]);
      setPileState({ stageId: nextPath.stageId, open: opened });
    }
    if (!samePath(nextPath, pathRef.current) || opened) {
      setHoveredKey(null);
      showLayer(nextPath, [...keys.map((key) => ({ key })), { key: `stage:${place.stageId}` }], {
        instant: true,
        open: opened,
      });
    }
    pendingPanRef.current = { keys, path: nextPath };
    setPanSeq((n) => n + 1);
    setLocated((prev) => ({ keys, seq: (prev?.seq ?? 0) + 1 }));
    // Only a new address value starts this
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findParam]);

  // Once the layer is drawn: if the outlined cards are off screen, the least move that shows them
  // (at once, at the same zoom); a task in the list beside the map scrolls into view there.
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const pending = pendingPanRef.current;
    if (!pending || !samePath(pending.path, path)) return;
    pendingPanRef.current = null;
    for (const key of pending.keys) {
      const row = listRef.current?.querySelector<HTMLElement>(`[data-map-list-task="${key.slice(5)}"]`);
      if (row && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' });
    }
    if (wrapWidth <= 0) return;
    const rects = pending.keys.map(rectForKey).filter((r): r is Rect => Boolean(r));
    if (rects.length === 0) return;
    const minX = Math.min(...rects.map((r) => r.x));
    const minY = Math.min(...rects.map((r) => r.y));
    const maxX = Math.max(...rects.map((r) => r.x + r.w));
    const maxY = Math.max(...rects.map((r) => r.y + r.h));
    const panelW = openDecision ? DECISION_PANEL_W : selected ? PANEL_W : 0;
    const right = wrapWidth > panelW + 120 ? wrapWidth - panelW : wrapWidth;
    const s = viewRef.current.scale;
    // Still in the opening view: start from where automatic placement puts the layer
    const p = autoCenter
      ? {
          x: listLeft + Math.max(MAP_PAD_X, Math.round((placeW - layout.width * s) / 2)),
          y: restingTop(layout.layer, mapHeight, layout.height * s, MAP_PAD_Y),
        }
      : viewRef.current.pan;
    // The outlined cards as one block: moved the least so they are inside the free area
    const nudged = nudgeIntoView(
      { x: p.x + minX * s, y: p.y + minY * s },
      s,
      { width: maxX - minX, height: maxY - minY },
      { left: listLeft, right, top: 0, bottom: mapHeight },
      { x: MAP_PAD_X, y: MAP_PAD_Y },
    );
    const overflowsX = (maxX - minX) * s > right - listLeft - MAP_PAD_X * 2;
    const overflowsY = (maxY - minY) * s > mapHeight - MAP_PAD_Y * 2;
    const nextPan = {
      x: Math.round((overflowsX ? listLeft + MAP_PAD_X : nudged.x) - minX * s),
      y: Math.round((overflowsY ? MAP_PAD_Y : nudged.y) - minY * s),
    };
    if (!autoCenter && Math.abs(nextPan.x - p.x) < 1 && Math.abs(nextPan.y - p.y) < 1) return;
    viewRef.current = { ...viewRef.current, pan: nextPan };
    setAutoCenter(false);
    setPan(nextPan);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panSeq, path, layout, wrapWidth, mapHeight]);

  // The outline lasts about two seconds
  useEffect(() => {
    if (!located) return;
    const timer = window.setTimeout(() => setLocated(null), LOCATE_MS);
    return () => window.clearTimeout(timer);
  }, [located]);

  // Switched to from another view: the selection, outlined where the plan shows it, comes to the
  // middle of what the person sees (at once, at the same zoom), once the box is measured.
  const arrivalRef = useRef(arrivedBySwitch);
  useEffect(() => {
    if (!arrivalRef.current || wrapWidth <= 0) return;
    arrivalRef.current = false;
    const sel = openDecision ? `decision:${openDecision.id}` : selectedKey;
    const r = sel ? (planRectOf(layout, sel) ?? rectOf(layout, sel)) : undefined;
    if (!r) return;
    const s = viewRef.current.scale;
    const panelW = openDecision ? DECISION_PANEL_W : selected ? PANEL_W : 0;
    const right = wrapWidth > panelW + 120 ? wrapWidth - panelW : wrapWidth;
    // Across: the plan stays centred when it fits; down: never lower than its resting top
    const fitsX = layout.width * s <= right - listLeft - MAP_PAD_X * 2;
    const x = fitsX
      ? listLeft + Math.max(MAP_PAD_X, Math.round((placeW - layout.width * s) / 2))
      : Math.round((listLeft + right) / 2 - (r.x + r.w / 2) * s);
    const y = Math.min(MAP_PAD_Y, Math.round(mapHeight / 2 - (r.y + r.h / 2) * s));
    camera.jumpTo({ scale: s, pan: { x, y } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wrapWidth]);

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    hoverBlockedRef.current = false;
    camera.pointer.onPointerMove(e);
  };

  const onViewportClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!camera.takeClick()) return;
    if ((e.target as HTMLElement).closest('button, a, input, textarea, select, [data-map-card], [data-map-list]')) return;
    select(null);
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest('button, a, input, textarea, select, [data-map-card], [data-map-list]')) return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    zoomStep(1, {
      x: (Number.isFinite(e.clientX) ? e.clientX : rect.left + rect.width / 2) - rect.left,
      y: (Number.isFinite(e.clientY) ? e.clientY : rect.top + rect.height / 2) - rect.top,
    });
  };

  const onMapKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isTypingTarget(e.target)) return;
    stopMove();
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    if ((e.key === 'Escape' || e.key === 'Backspace') && level > 1) {
      // Up one layer; at the top, Escape is left to full screen
      e.preventDefault();
      goUp();
    } else {
      camera.onKey(e, { reset: resetNormalSize, fit: fitToBox });
    }
  };

  // A decision's one home is the decision details panel (?decision=<id>) on this page
  const decisionLink = (dec: Decision) => decisionPanel.hrefFor(dec.id);

  // ---- Cards on the canvas ----
  /** Cards ease their border and light; with reduced motion nothing moves. */
  const cardMotion = reducedMotion
    ? 'transition-none'
    : 'transition-[opacity,border-color] duration-150 ease-out';
  /** A task of another phase shown for a dependency: faded, dashed, with its phase on it. */
  const FADED = 0.55;

  const renderTaskCard = (item: (typeof items)[number], rect: Rect) => {
    const isSelected = selected?.kind === 'item' && selected.id === item.id;
    const isBlocked = item.kind === 'blocker' || item.status === 'blocked';
    const isDone = item.status === 'done';
    const isFocus = level === 3 && path.taskId === item.id;
    const outsideStageId = layout.outside.get(item.id);
    const outsideIdx = outsideStageId ? stages.findIndex((st) => st.id === outsideStageId) : -1;
    const outsideStage = outsideIdx >= 0 ? stages[outsideIdx] : undefined;
    const days =
      item.dueDate && !isDone
        ? (() => {
            const n = Math.round(
              (new Date(`${item.dueDate}T00:00:00Z`).getTime() -
                new Date(`${today}T00:00:00Z`).getTime()) /
                86_400_000,
            );
            return { ...formatDeadlineCountdown(n), tone: deadlineTone(n) };
          })()
        : null;
    // A click goes into the task (its panel opens alongside); a faded task of another phase on
    // layer 2 goes into that phase; the task a layer is about opens its panel again.
    const open = () => {
      if (isFocus) select({ kind: 'item', id: item.id });
      else if (outsideStage && level === 2) enterStage(outsideStage.id, { key: `item:${item.id}` });
      else enterTask(item.id);
    };
    const openTip = isFocus
      ? item.title
      : outsideStage && level === 2
        ? `${item.title} · in phase ${outsideIdx + 1}, ${outsideStage.title}: click to open that phase`
        : `${item.title} · click to open`;
    const outcomes = (item.outcomes ?? []).slice(0, FOCUS_OUTCOMES);
    const dim = nodeOpacity('item', item.id);
    const style = {
      left: rect.x,
      top: rect.y,
      width: rect.w,
      height: rect.h,
      opacity: outsideStage ? Math.min(dim, FADED) : dim,
      borderColor: isSelected ? 'var(--accent)' : isBlocked ? 'var(--danger)' : 'var(--ink)',
      borderStyle: outsideStage ? ('dashed' as const) : undefined,
      background: outsideStage ? 'var(--surface-2)' : 'var(--card)',
    };
    return (
      <div
        key={item.id}
        role="group"
        aria-label={outsideStage ? `${item.title} (phase ${outsideIdx + 1}, ${outsideStage.title})` : item.title}
        data-map-task={item.id}
        data-map-outside={outsideStage?.id}
        data-map-focus={isFocus ? '' : undefined}
        data-pile-member={level === 2 && isDone && !outsideStage ? 'done' : undefined}
        data-map-card=""
        data-spotlight={focusKey ? (highlightedKeys.has(`item:${item.id}`) ? 'on' : 'off') : undefined}
        onClick={() => {
          if (!camera.dragged()) open();
        }}
        onMouseEnter={() => hoverKey(`item:${item.id}`)}
        onMouseLeave={() => setHoveredKey(null)}
        style={style}
        className={`ph-map-card absolute flex flex-col justify-between overflow-hidden px-2 pb-2 pt-1 text-left cursor-pointer hover:border-[var(--accent)] ${cardMotion}`}
      >
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              open();
            }}
            title={openTip}
            className="flex h-ctl-sm min-w-0 cursor-pointer items-center gap-1.5 rounded-ctl px-1 text-left text-body font-semibold"
          >
            {statusIcon(item)}
            <span className="truncate">{item.title}</span>
            {changedMark('item', item.id)}
          </button>
          {days && (
            <span
              className="tabular shrink-0 text-small font-semibold"
              title={`Due ${formatShortDate(item.dueDate)} · ${days.tone.word}`}
              style={{ color: days.tone.fg }}
            >
              {days.label}
            </span>
          )}
        </div>

        {isFocus && (outcomes.length > 0 || item.doneWhen) && (
          <div className="min-h-0 space-y-1.5 px-1" data-map-task-details={item.id}>
            {outcomes.length > 0 && (
              <ul className="space-y-0.5" aria-label="Outcomes">
                {outcomes.map((o, i) => (
                  <li key={i} className="flex min-w-0 items-center gap-1.5 text-small" title={o}>
                    <Target className="h-3 w-3 shrink-0 text-[var(--ok)]" aria-hidden="true" />
                    <span className="truncate">{o}</span>
                  </li>
                ))}
              </ul>
            )}
            {item.doneWhen && item.doneWhen.trim() && (
              <div
                className="flex min-w-0 items-start gap-1.5 text-small text-[var(--mute)]"
                title={`Done when: ${item.doneWhen}`}
                data-map-done-when=""
              >
                <CircleCheck className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="line-clamp-3">{item.doneWhen}</span>
              </div>
            )}
          </div>
        )}

        {outsideStage ? (
          <div
            className="flex min-w-0 items-center gap-1.5 px-1 text-small text-[var(--mute)]"
            data-map-outside-phase={outsideStage.id}
          >
            <PhaseMark status={outsideStage.status} number={outsideIdx + 1} />
            <span className="truncate">{outsideStage.title}</span>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 px-1 text-small text-[var(--mute)]">
            <span className="flex min-w-0 items-center gap-1.5">
              {item.assignee && <AssigneeMark name={item.assignee} />}
              <PriorityMark priority={item.priority} />
              <span className="shrink-0 capitalize">{item.kind}</span>
              <HeldByMark item={item} size="sm" />
            </span>
            <span className="tabular flex shrink-0 items-center gap-2">
              {item.relatedDocumentIds.length > 0 && (
                <span className="inline-flex items-center gap-0.5" title="Reports">
                  <FileText className="h-3 w-3" aria-hidden="true" /> {item.relatedDocumentIds.length}
                </span>
              )}
              {item.evidenceFileIds.length > 0 && (
                <span className="inline-flex items-center gap-0.5" title="Sources">
                  <Paperclip className="h-3 w-3" aria-hidden="true" /> {item.evidenceFileIds.length}
                </span>
              )}
            </span>
          </div>
        )}
      </div>
    );
  };

  /** The status icon a task shows on its card and in the list. */
  const statusIcon = (item: (typeof items)[number]) =>
    item.status === 'done' ? (
      <Check className="h-3.5 w-3.5 shrink-0 text-[var(--ok)]" aria-hidden="true" />
    ) : item.kind === 'blocker' || item.status === 'blocked' ? (
      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--danger)]" aria-hidden="true" />
    ) : item.kind === 'deadline' ? (
      <Calendar className="h-3.5 w-3.5 shrink-0 text-[var(--warn)]" aria-hidden="true" />
    ) : (
      <Circle className="h-3 w-3 shrink-0 text-[var(--faint)]" aria-hidden="true" />
    );

  /** The orange number's own data and tooltip, the same on a map card and on a list row. */
  const waitingMarkProps = (key: string, things: WaitingThing[]) => {
    const tip = things.map((t) => t.tip).join('; ');
    const attrs = {
      type: 'button' as const,
      'data-map-waiting': key,
      'data-waiting-keys': things.map((t) => t.key).join(' '),
      'data-decision-ids':
        things
          .filter((t) => t.kind === 'decision')
          .map((t) => t.find.id)
          .join(' ') || undefined,
      title: tip,
      'aria-label': tip,
      onClick: (e: React.MouseEvent) => {
        e.stopPropagation();
        openThing(things[0]!.find);
      },
    };
    return { tip, attrs };
  };

  /** Opens or folds a pile (Done, answered decisions) in the phase shown. */
  const setPileOpen = (kind: string, on: boolean) =>
    setPileState((prev) => {
      const stageId = pathRef.current.stageId;
      const next = new Set(prev.stageId === stageId ? prev.open : []);
      if (on) next.add(kind);
      else next.delete(kind);
      return { stageId, open: next };
    });
  const planeRef = useRef<HTMLDivElement | null>(null);
  /** Where a pile's cards come from when it opens (the stack), for the move into their places. */
  const fanFromRef = useRef<{ kind: string; x: number; y: number } | null>(null);
  const memberEls = (kind: string) => [
    ...(planeRef.current?.querySelectorAll<HTMLElement>(`[data-pile-member="${kind}"]`) ?? []),
  ];
  /** A click on a folded pile: its cards spread out from the stack into their places. */
  const fanPile = (pile: Pile) => {
    if (pile.stack) fanFromRef.current = { kind: pile.kind, x: pile.stack.x, y: pile.stack.y };
    setPileOpen(pile.kind, true);
  };
  /** A click on an open pile's header: its cards gather back into the stack, then it folds. */
  const foldPile = (pile: Pile) => {
    const els = memberEls(pile.kind);
    const to = { x: pile.head.x, y: pile.head.y + pile.head.h + 8 };
    if (liveRef.current.reducedMotion || els.length === 0 || typeof els[0]!.animate !== 'function') {
      setPileOpen(pile.kind, false);
      return;
    }
    const runs = els.map((el) =>
      el.animate(
        [
          { transform: 'none', opacity: 1 },
          {
            transform: `translate(${to.x - parseFloat(el.style.left)}px, ${to.y - parseFloat(el.style.top)}px)`,
            opacity: 0.4,
          },
        ],
        { duration: LAYER_MOVE_MS, easing: EASE_OUT_CSS, fill: 'forwards' },
      ),
    );
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      setPileOpen(pile.kind, false);
    };
    Promise.all(runs.map((r) => r.finished)).then(finish, finish);
    window.setTimeout(finish, LAYER_MOVE_MS + 80);
  };
  // Once an opened pile is drawn: each card moves from the stack to its place
  useLayoutEffect(() => {
    const from = fanFromRef.current;
    fanFromRef.current = null;
    if (!from || reducedMotion) return;
    for (const el of memberEls(from.kind)) {
      if (typeof el.animate !== 'function') return;
      el.animate(
        [
          {
            transform: `translate(${from.x - parseFloat(el.style.left)}px, ${from.y - parseFloat(el.style.top)}px)`,
            opacity: 0.4,
          },
          { transform: 'none', opacity: 1 },
        ],
        { duration: LAYER_MOVE_MS, easing: EASE_OUT_CSS },
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pileState]);

  /** A pile's icon and name, the same on the map and in the list. */
  const PILE_LOOK: Record<Pile['kind'], { name: string; icon: React.ReactNode }> = {
    notdone: { name: 'Not done', icon: <Circle className="h-3 w-3 shrink-0" aria-hidden="true" /> },
    done: { name: 'Done', icon: <CircleCheck className="h-3.5 w-3.5 shrink-0 text-[var(--ok)]" aria-hidden="true" /> },
    decisions: { name: 'Decisions', icon: <CircleHelp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> },
    answered: { name: 'Answered', icon: <Check className="h-3.5 w-3.5 shrink-0 text-[var(--ok)]" aria-hidden="true" /> },
    reports: { name: 'Reports', icon: <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> },
    files: { name: 'Files', icon: <Paperclip className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> },
  };

  /**
   * Inside a phase, when turned on: all its tasks, one line each, by the same piles as the map,
   * in a list on the left of the map box. Text stays full size at any zoom; a line opens its task
   * the same way a card does.
   */
  const renderTaskList = () => {
    const groups = (
      [
        ['notdone', layout.stageTasks.notDone],
        ['done', layout.stageTasks.done],
      ] as const
    )
      .map(([kind, ids]) => ({
        kind,
        rows: ids
          .map((id) => items.find((i) => i.id === id))
          .filter((i): i is (typeof items)[number] => Boolean(i)),
      }))
      .filter((g) => g.rows.length > 0);
    return (
      <div
        ref={listRef}
        data-map-list=""
        className={`ph-scroll absolute inset-y-0 left-0 z-[5] overflow-y-auto border-r ${
          fadeSeq > 0 && !reducedMotion ? `ph-layer-fade-${fadeSeq % 2}` : ''
        }`}
        style={{ width: LIST_W, borderColor: 'var(--line)', background: 'var(--card)' }}
      >
        {groups.map((g) => (
          <section key={g.kind} data-map-list-pile={g.kind} aria-label={`${PILE_LOOK[g.kind].name}: ${g.rows.length}`}>
            <div
              className="sticky top-0 z-[1] flex h-ctl items-center gap-1.5 border-b px-3 text-small font-semibold text-[var(--mute)]"
              style={{ borderColor: 'var(--line)', background: 'var(--card)' }}
              title={`${PILE_LOOK[g.kind].name}: ${g.rows.length} ${g.rows.length === 1 ? 'task' : 'tasks'}\n${PILE_ORDER[g.kind]}`}
            >
              {PILE_LOOK[g.kind].icon}
              <span>{PILE_LOOK[g.kind].name}</span>
              <span className="tabular" data-map-list-count="">
                {g.rows.length}
              </span>
            </div>
            <ul aria-label={PILE_LOOK[g.kind].name} className="space-y-0.5 p-1.5">
              {g.rows.map((item) => {
                const key = `item:${item.id}`;
                const isSelected = selected?.kind === 'item' && selected.id === item.id;
                const open = (el: HTMLElement) => {
                  const box = viewportRef.current?.getBoundingClientRect();
                  const r = el.getBoundingClientRect();
                  enterTask(item.id, {
                    key,
                    screen: box ? { x: r.left - box.left, y: r.top - box.top } : undefined,
                  });
                };
                return (
                  <li
                    key={item.id}
                    data-map-list-task={item.id}
                    data-archived={item.archivedAt ? '' : undefined}
                    data-spotlight={focusKey ? (highlightedKeys.has(key) ? 'on' : 'off') : undefined}
                    onMouseEnter={() => hoverKey(key)}
                    onMouseLeave={() => setHoveredKey(null)}
                    className={`relative flex items-center gap-1 rounded-ctl ${cardMotion}`}
                    style={{
                      opacity: nodeOpacity('item', item.id),
                      background: isSelected ? 'var(--accent-soft)' : undefined,
                    }}
                  >
                    <button
                      type="button"
                      onClick={(e) => open(e.currentTarget)}
                      title={`${item.title} · click to open`}
                      className="flex h-ctl-sm min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-ctl px-1.5 text-left text-body hover:bg-[var(--surface-2)]"
                    >
                      {statusIcon(item)}
                      <span className="min-w-0 flex-1 truncate">{item.title}</span>
                      {changedMark('item', item.id)}
                      {item.assignee && <AssigneeMark name={item.assignee} />}
                    </button>
                    {located?.keys.includes(key) && (
                      <span
                        key={`located:${located.seq}`}
                        data-map-located-row={key}
                        aria-hidden="true"
                        className="ph-locate-ring pointer-events-none absolute -inset-0.5"
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    );
  };

  /** A pile's quiet header: icon, name and count; a folding pile's header folds or opens it. */
  const renderPileHead = (pile: Pile) => {
    const look = PILE_LOOK[pile.kind];
    const words = `${look.name}: ${pile.count}`;
    // The tooltip's second line: how the pile is ordered
    const order = PILE_ORDER[pile.kind];
    const inner = (
      <>
        {look.icon}
        <span>{look.name}</span>
        <span className="tabular" data-pile-count="">
          {pile.count}
        </span>
      </>
    );
    const style = {
      left: pile.head.x,
      top: pile.head.y,
      width: pile.head.w,
      height: pile.head.h,
      borderColor: 'var(--line)',
    };
    const cls = 'absolute flex items-center border-b text-small font-semibold text-[var(--mute)]';
    if (!pile.foldable) {
      return (
        <div key={pile.key} data-map-pile-head={pile.kind} title={`${words}\n${order}`} style={style} className={`${cls} gap-1.5 px-1`}>
          {inner}
        </div>
      );
    }
    const tip = pile.folded ? `${words} · click to spread out` : `${words} · click to fold`;
    return (
      <div
        key={pile.key}
        data-map-pile-head={pile.kind}
        data-pile-folded={pile.folded ? '' : undefined}
        style={style}
        className={cls}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (pile.folded) fanPile(pile);
            else foldPile(pile);
          }}
          aria-expanded={!pile.folded}
          aria-label={tip}
          title={`${tip}\n${order}`}
          className="flex h-ctl-sm min-w-0 cursor-pointer items-center gap-1.5 rounded-ctl px-1 hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
        >
          {inner}
          <ChevronRight
            className={`h-3 w-3 shrink-0 ${reducedMotion ? '' : 'transition-transform duration-150'} ${pile.folded ? '' : 'rotate-90'}`}
            aria-hidden="true"
          />
        </button>
      </div>
    );
  };

  /** A folded pile: the top card with offset cards under it, its count and the top card's title. */
  const renderStack = (pile: Pile) => {
    const r = pile.stack!;
    const top = pile.members[0] ?? '';
    const at = top.indexOf(':');
    const topKind = top.slice(0, at);
    const topId = top.slice(at + 1);
    const title =
      topKind === 'item'
        ? (items.find((i) => i.id === topId)?.title ?? '')
        : topKind === 'doc'
          ? (documents.find((d) => d.id === topId)?.title ?? '')
          : topKind === 'file'
            ? (files.find((f) => f.id === topId)?.name ?? '')
            : (decisions.find((d) => d.id === topId)?.title ?? '');
    // Reports not opened yet: their number on the stack, in the same blue as the Library tab
    const unread =
      pile.kind === 'reports'
        ? pile.members.filter((k) => {
            const doc = documents.find((d) => `doc:${d.id}` === k);
            return doc ? isReportUnread(doc) : false;
          }).length
        : 0;
    const look = PILE_LOOK[pile.kind];
    const tip = `${look.name}: ${pile.count} · click to spread out`;
    const lit = focusKey ? pile.members.some((k) => highlightedKeys.has(k)) : null;
    const face = { borderColor: 'var(--ink)', background: 'var(--card)' };
    const faceH = r.h - 2 * STACK_OFFSET;
    return (
      <div
        key={`stack:${pile.key}`}
        role="group"
        aria-label={`${look.name}: ${pile.count}`}
        data-map-pile={pile.kind}
        data-map-card=""
        data-spotlight={lit === null ? undefined : lit ? 'on' : 'off'}
        onClick={() => {
          if (!camera.dragged()) fanPile(pile);
        }}
        title={tip}
        style={{ left: r.x, top: r.y, width: r.w, height: r.h, opacity: lit === false ? 0.28 : 1 }}
        className={`group absolute cursor-pointer ${cardMotion}`}
      >
        {[2, 1].map((n) => (
          <div
            key={n}
            aria-hidden="true"
            className="ph-map-card absolute"
            style={{ ...face, left: n * 3, right: n * 3, top: n * STACK_OFFSET, height: faceH }}
          />
        ))}
        <div
          className="ph-map-card absolute inset-x-0 top-0 flex flex-col justify-between px-2 pb-2 pt-1 group-hover:border-[var(--accent)]"
          style={{ ...face, height: faceH }}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              fanPile(pile);
            }}
            aria-label={tip}
            title={tip}
            className="flex h-ctl-sm min-w-0 cursor-pointer items-center gap-1.5 rounded-ctl px-1 text-left text-body font-semibold"
          >
            {look.icon}
            <span className="truncate" data-pile-top="">
              {title}
            </span>
          </button>
          <div className="flex items-center gap-1.5 px-1 text-small text-[var(--mute)]">
            <Layers className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="tabular font-semibold" data-pile-stack-count="">
              {pile.count}
            </span>
            {unread > 0 && (
              <span
                data-pile-unread=""
                title={unreadCountTooltip(unread)}
                aria-label={unreadCountTooltip(unread)}
                className="tabular ml-auto inline-flex items-center gap-1 text-small font-semibold"
                style={{ color: 'var(--accent)' }}
              >
                <UnreadMark title={unreadCountTooltip(unread)} />
                {unread}
              </span>
            )}
          </div>
        </div>
      </div>
    );
  };

  /** More decisions and reports than fit beside a task: a short stack that opens the task. */
  const renderMore = (taskId: string, more: { rect: Rect; count: number }) => {
    const tip = `${more.count} more reports and decisions · click to open the task`;
    return (
      <div
        key={`more:${taskId}`}
        role="group"
        aria-label={tip}
        data-map-more={taskId}
        data-map-card=""
        style={{
          left: more.rect.x,
          top: more.rect.y,
          width: more.rect.w,
          height: more.rect.h,
          opacity: nodeOpacity('item', taskId),
        }}
        className={`absolute ${cardMotion}`}
      >
        <div
          aria-hidden="true"
          className="absolute inset-0 translate-x-[3px] translate-y-[3px] rounded-ctl border"
          style={{ borderColor: 'var(--line)', background: 'var(--card)' }}
        />
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            enterTask(taskId);
          }}
          title={tip}
          aria-label={tip}
          className="relative flex h-ctl-sm w-full cursor-pointer items-center gap-1.5 rounded-ctl border px-2 text-small font-semibold text-[var(--mute)] hover:border-[var(--accent)]"
          style={{ borderColor: 'var(--line)', background: 'var(--card)' }}
        >
          <Layers className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="tabular">+{more.count}</span>
        </button>
      </div>
    );
  };

  /**
   * Inside a phase, a decision, report or file in one style: beside its task as a small chip,
   * or as a card in its pile. The pile header names the kind, so the card does not.
   */
  const renderStageThing = (
    key: string,
    rect: Rect,
    open: () => void,
    look: {
      icon: React.ReactNode;
      title: string;
      sub?: React.ReactNode;
      mark?: React.ReactNode;
      border?: string;
      soft?: string;
      attrs: Record<string, string | undefined>;
      label: string;
      selected: boolean;
    },
  ) => {
    const chip = layout.attachedTo.has(key);
    const at = key.indexOf(':');
    const kind = key.slice(0, at) as NodeKind;
    // The folding pile it is spread out from, if any (an answered decision: Answered, not Decisions)
    const member = layout.piles.find((p) => p.foldable && p.members.includes(key));
    return (
      <div
        key={key}
        role="group"
        aria-label={look.label}
        {...look.attrs}
        data-map-chip={chip ? layout.attachedTo.get(key) : undefined}
        data-pile-member={member && !chip ? member.kind : undefined}
        data-map-card=""
        data-spotlight={focusKey ? (highlightedKeys.has(key) ? 'on' : 'off') : undefined}
        onClick={() => {
          if (!camera.dragged()) open();
        }}
        onMouseEnter={() => hoverKey(key)}
        onMouseLeave={() => setHoveredKey(null)}
        style={{
          left: rect.x,
          top: rect.y,
          width: rect.w,
          height: rect.h,
          opacity: nodeOpacity(kind, key.slice(at + 1)),
          borderColor: look.selected ? 'var(--accent)' : (look.border ?? (chip ? 'var(--line)' : 'var(--ink)')),
          background: look.soft ?? 'var(--card)',
        }}
        className={`absolute flex cursor-pointer items-center gap-1 pl-1 pr-2 text-left hover:border-[var(--accent)] ${
          chip ? 'rounded-ctl border' : 'ph-map-card'
        } ${cardMotion}`}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            open();
          }}
          title={look.title}
          className={`flex h-ctl-sm min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-ctl px-1 text-left ${
            chip ? 'text-small font-normal' : 'text-body font-semibold'
          }`}
        >
          {look.icon}
          <span className="min-w-0 truncate">{look.title}</span>
          {look.mark}
        </button>
        {!chip && look.sub}
      </div>
    );
  };

  /** Inside a phase: decisions and reports beside their tasks; the rest in their piles. */
  const renderStageEvidence = () => (
    <>
      {decisions.map((dec) => {
        const rect = layout.decRects.get(dec.id);
        if (!rect) return null;
        const waiting = dec.status === 'open';
        return renderStageThing(`decision:${dec.id}`, rect, () => decisionPanel.open(dec.id), {
          icon: (
            <CircleHelp
              className="h-3.5 w-3.5 shrink-0"
              style={{ color: waiting ? 'var(--warn)' : 'var(--mute)' }}
              aria-hidden="true"
            />
          ),
          title: dec.title,
          mark: changedMark('decision', dec.id),
          border: waiting ? 'var(--warn)' : undefined,
          attrs: { 'data-map-decision': dec.id, 'data-decision-state': waiting ? 'waiting' : 'answered' },
          label: `${waiting ? 'Decision waiting on you' : 'Decision, answered'}: ${dec.title}`,
          selected: openDecision?.id === dec.id,
        });
      })}
      {documents.map((doc) => {
        const rect = layout.docRects.get(doc.id);
        if (!rect) return null;
        const unread = isReportUnread(doc);
        return renderStageThing(`doc:${doc.id}`, rect, () => openReport(doc.id), {
          icon: <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />,
          title: doc.title,
          mark: unread ? <UnreadMark title={UNREAD_TOOLTIP} /> : changedMark('doc', doc.id),
          sub: (
            <span className="max-w-18 shrink-0 truncate text-small text-[var(--mute)]" title={doc.folder}>
              {doc.folder}
            </span>
          ),
          attrs: { 'data-map-report': doc.id, 'data-report-unread': unread ? '' : undefined },
          label: `Report: ${doc.title}`,
          selected: false,
        });
      })}
      {files.map((file) => {
        const rect = layout.fileRects.get(file.id);
        if (!rect) return null;
        return renderStageThing(`file:${file.id}`, rect, () => select({ kind: 'file', id: file.id }), {
          icon: <Paperclip className="h-3 w-3 shrink-0 text-[var(--mute)]" aria-hidden="true" />,
          title: file.name,
          sub: <span className="shrink-0 text-small text-[var(--faint)]">{file.sizeLabel}</span>,
          attrs: { 'data-map-file': file.id },
          label: `File: ${file.name}`,
          selected: selected?.kind === 'file' && selected.id === file.id,
        });
      })}
      {layout.piles.map(renderPileHead)}
      {layout.piles.filter((p) => p.folded && p.stack).map(renderStack)}
      {[...layout.moreRects].map(([taskId, more]) => renderMore(taskId, more))}
    </>
  );


  /** Decisions, reports and files: a phase's (layer 2, by pile) or a task's (layer 3). */
  const renderEvidence = () => {
    if (level === 2) return renderStageEvidence();
    const box = `absolute flex items-center justify-between gap-2 border text-left ${cardMotion}`;
    return (
      <>
        {decisions.map((dec) => {
          const rect = layout.decRects.get(dec.id);
          if (!rect) return null;
          const isSelected = openDecision?.id === dec.id;
          const open = dec.status === 'open';
          // A decision's one home is its details panel (?decision=<id>), shown beside the map
          return (
            <Link
              key={dec.id}
              to={decisionLink(dec)}
              data-map-decision={dec.id}
              data-spotlight={focusKey ? (highlightedKeys.has(`decision:${dec.id}`) ? 'on' : 'off') : undefined}
              onMouseEnter={() => hoverKey(`decision:${dec.id}`)}
              onMouseLeave={() => setHoveredKey(null)}
              style={{
                left: rect.x,
                top: rect.y,
                width: rect.w,
                height: rect.h,
                opacity: nodeOpacity('decision', dec.id),
                borderColor: isSelected ? 'var(--accent)' : open ? 'var(--warn)' : 'var(--line)',
                background: 'var(--card)',
              }}
              className={`${box} cursor-pointer rounded-ctl px-3 text-inherit no-underline hover:border-[var(--accent)]`}
            >
              <div className="min-w-0">
                <div
                  className={`text-small ${open ? 'ph-status' : ''}`}
                  style={{ color: open ? 'var(--warn)' : 'var(--mute)' }}
                >
                  {open ? 'Decision waiting on you' : 'Decision answered'}
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="min-w-0 truncate text-body font-semibold">{dec.title}</span>
                  {changedMark('decision', dec.id)}
                </div>
              </div>
            </Link>
          );
        })}

        {documents.map((doc) => {
          const rect = layout.docRects.get(doc.id);
          if (!rect) return null;
          const openDoc = () => openReport(doc.id);
          return (
            <div
              key={doc.id}
              role="group"
              aria-label={`Report: ${doc.title}`}
              data-map-report={doc.id}
              data-map-card=""
              data-spotlight={focusKey ? (highlightedKeys.has(`doc:${doc.id}`) ? 'on' : 'off') : undefined}
              onClick={() => {
                if (!camera.dragged()) openDoc();
              }}
              onMouseEnter={() => hoverKey(`doc:${doc.id}`)}
              onMouseLeave={() => setHoveredKey(null)}
              style={{
                left: rect.x,
                top: rect.y,
                width: rect.w,
                height: rect.h,
                opacity: nodeOpacity('doc', doc.id),
                borderColor: 'var(--line)',
                background: 'var(--card)',
              }}
              className={`${box} cursor-pointer rounded-ctl pl-2 pr-3 hover:border-[var(--accent)]`}
            >
              <div className="min-w-0">
                <div className="flex gap-2 px-1 text-small text-[var(--mute)]">
                  <span>Report</span>
                  <span className="truncate">{doc.folder}</span>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    openDoc();
                  }}
                  title={doc.title}
                  className="flex h-ctl-sm min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-ctl px-1 text-left text-body font-semibold"
                >
                  <span className="truncate">{doc.title}</span>
                  {changedMark('doc', doc.id)}
                </button>
              </div>
            </div>
          );
        })}

        {files.map((file) => {
          const rect = layout.fileRects.get(file.id);
          if (!rect) return null;
          const openFile = () => select({ kind: 'file', id: file.id });
          return (
            <div
              key={file.id}
              role="group"
              aria-label={`File: ${file.name}`}
              data-map-file={file.id}
              data-map-card=""
              data-spotlight={focusKey ? (highlightedKeys.has(`file:${file.id}`) ? 'on' : 'off') : undefined}
              onClick={() => {
                if (!camera.dragged()) openFile();
              }}
              onMouseEnter={() => hoverKey(`file:${file.id}`)}
              onMouseLeave={() => setHoveredKey(null)}
              title={file.name}
              style={{
                left: rect.x,
                top: rect.y,
                width: rect.w,
                height: rect.h,
                opacity: nodeOpacity('file', file.id),
                borderColor: 'var(--line)',
                background: 'var(--card)',
              }}
              className={`${box} cursor-pointer rounded-ctl px-1.5 hover:border-[var(--accent)]`}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  openFile();
                }}
                className="flex h-ctl-sm min-w-0 cursor-pointer items-center gap-1.5 rounded-ctl px-1 text-left text-small font-normal"
              >
                <Paperclip className="h-3 w-3 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                <span className="truncate">{file.name}</span>
              </button>
              <span className="shrink-0 text-small text-[var(--faint)]">{file.sizeLabel}</span>
            </div>
          );
        })}
      </>
    );
  };

  // ---- The plan (layer 1): rows open beside the map, stacks open in place ----
  const setPlanPileOpen = (key: string, on: boolean) =>
    setPlanOpen((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const PLAN_PILE_NAME: Record<PlanPileKind, string> = {
    notdone: 'Not done',
    done: 'Done',
    decisions: 'Decisions',
    reports: 'Reports',
  };
  /** One square per thing in a stack: its state as a colour (see the key under the plan). */
  const squareTone = (key: string): { tone: PlanTone; title: string } => {
    const at = key.indexOf(':');
    const kind = key.slice(0, at);
    const id = key.slice(at + 1);
    if (kind === 'item') {
      const item = items.find((i) => i.id === id);
      if (!item) return { tone: 'open', title: '' };
      const tone: PlanTone =
        item.status === 'done'
          ? 'done'
          : item.kind === 'blocker' || item.status === 'blocked'
            ? 'blocked'
            : item.status === 'in_progress'
              ? 'progress'
              : 'open';
      return { tone, title: item.title };
    }
    if (kind === 'decision') {
      const dec = decisions.find((d) => d.id === id);
      return { tone: dec?.status === 'open' ? 'waiting' : 'answered', title: dec?.title ?? '' };
    }
    const doc = documents.find((d) => d.id === id);
    return { tone: doc?.certainty === 'draft' ? 'open' : 'answered', title: doc?.title ?? '' };
  };
  const stackNote = (kind: PlanPileKind, members: string[]): string => {
    if (kind === 'decisions') {
      const waiting = members.filter((k) => squareTone(k).tone === 'waiting').length;
      return waiting > 0 ? `${waiting} open` : 'all answered';
    }
    if (kind === 'reports') {
      const drafts = members.filter((k) => squareTone(k).tone === 'open').length;
      return drafts > 0 ? `${drafts} draft` : '';
    }
    return '';
  };
  /** A row's opacity: lit with its phase when pointing at a phase; else by Highlight and Changed. */
  const rowOpacity = (key: string, stageId: string): number => {
    const at = key.indexOf(':');
    const kind = key.slice(0, at) as NodeKind;
    const id = key.slice(at + 1);
    if (focusKey) return highlightedKeys.has(`stage:${stageId}`) || highlightedKeys.has(key) ? 1 : 0.28;
    if (filter !== 'all' && !matchesFilter(kind, id)) return 0.28;
    if (onlyChanged && !isChanged(kind, id)) return 0.28;
    return 1;
  };

  const renderPlanRow = (key: string, rect: Rect, stageId: string) => {
    const at = key.indexOf(':');
    const kind = key.slice(0, at);
    const id = key.slice(at + 1);
    let icon: React.ReactNode = null;
    let title = '';
    let who: React.ReactNode = null;
    let mark: React.ReactNode = null;
    let border = 'var(--line)';
    let isSelected = false;
    let open = () => {};
    let label = '';
    if (kind === 'item') {
      const item = items.find((i) => i.id === id);
      if (!item) return null;
      const blocked = item.status !== 'done' && (item.kind === 'blocker' || item.status === 'blocked');
      icon = statusIcon(item);
      title = item.title;
      who = item.assignee ? <AssigneeMark name={item.assignee} /> : null;
      mark = changedMark('item', item.id);
      border = blocked ? 'var(--danger)' : 'var(--line)';
      isSelected = selected?.kind === 'item' && selected.id === item.id;
      open = () => select({ kind: 'item', id: item.id });
      label = item.title;
    } else if (kind === 'decision') {
      const dec = decisions.find((d) => d.id === id);
      if (!dec) return null;
      const waiting = dec.status === 'open';
      icon = (
        <CircleHelp className="h-3.5 w-3.5 shrink-0" style={{ color: waiting ? 'var(--warn)' : 'var(--mute)' }} aria-hidden="true" />
      );
      title = dec.title;
      mark = changedMark('decision', dec.id);
      border = waiting ? 'var(--warn)' : 'var(--line)';
      isSelected = openDecision?.id === dec.id;
      open = () => decisionPanel.open(dec.id);
      label = `${waiting ? 'Decision waiting on you' : 'Decision, answered'}: ${dec.title}`;
    } else {
      const doc = documents.find((d) => d.id === id);
      if (!doc) return null;
      icon = <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />;
      title = doc.title;
      mark = isReportUnread(doc) ? <UnreadMark title={UNREAD_TOOLTIP} /> : changedMark('doc', doc.id);
      open = () => openReport(doc.id);
      label = `Report: ${doc.title}`;
    }
    return (
      <div
        key={`row:${key}`}
        role="group"
        aria-label={label}
        data-plan-row={key}
        data-plan-pick={`${kind === 'item' ? 'task' : kind === 'doc' ? 'report' : 'decision'}:${id}`}
        data-map-card=""
        data-selected={isSelected ? '' : undefined}
        onClick={() => {
          if (!camera.dragged()) open();
        }}
        style={{
          left: rect.x,
          top: rect.y,
          width: rect.w,
          height: rect.h,
          opacity: rowOpacity(key, stageId),
          borderColor: isSelected ? 'var(--accent)' : border,
          boxShadow: isSelected ? '0 0 0 1px var(--accent)' : undefined,
          background: 'var(--card)',
        }}
        className={`absolute flex cursor-pointer items-center gap-1 border pl-0.5 pr-1.5 hover:border-[var(--accent)] ${cardMotion}`}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            open();
          }}
          title={`${title} · click to open`}
          className={`flex h-ctl-sm min-w-0 flex-1 cursor-pointer items-center gap-1.5 px-1 text-left text-small ${
            kind === 'item' && squareTone(key).tone === 'done' ? 'font-normal text-[var(--mute)]' : 'font-semibold'
          }`}
        >
          {icon}
          <span className="min-w-0 truncate">{title}</span>
          {mark}
        </button>
        {who}
      </div>
    );
  };

  const renderPlanStack = (pile: PlanPile) => {
    const st = pile.stack!;
    const r = st.rect;
    const more = pile.kind === 'notdone';
    const look = PILE_LOOK[pile.kind];
    const name = more ? `${st.members.length} more not done` : `${PLAN_PILE_NAME[pile.kind]} ${pile.count}`;
    const tip = `${more ? name : `${PLAN_PILE_NAME[pile.kind]}: ${pile.count}`} · click to open`;
    const note = stackNote(pile.kind, st.members);
    const lit = focusKey ? highlightedKeys.has(`stage:${pile.stageId}`) : null;
    const face = { borderColor: 'var(--ink)', background: 'var(--card)' };
    const faceH = r.h - 2 * STACK_OFFSET;
    return (
      <div
        key={`plan-stack:${pile.key}`}
        role="group"
        aria-label={`${PLAN_PILE_NAME[pile.kind]}: ${pile.count}`}
        data-plan-stack={pile.key}
        data-map-card=""
        data-spotlight={lit === null ? undefined : lit ? 'on' : 'off'}
        onClick={() => {
          if (!camera.dragged()) setPlanPileOpen(pile.key, true);
        }}
        title={tip}
        style={{ left: r.x, top: r.y, width: r.w, height: r.h, opacity: lit === false ? 0.28 : 1 }}
        className={`group absolute cursor-pointer ${cardMotion}`}
      >
        {[2, 1].map((n) => (
          <div
            key={n}
            aria-hidden="true"
            className="ph-map-card absolute"
            style={{ ...face, left: n * 3, right: n * 3, top: n * STACK_OFFSET, height: faceH }}
          />
        ))}
        <div
          className="ph-map-card absolute inset-x-0 top-0 flex flex-col gap-1 px-1.5 pb-1.5 group-hover:border-[var(--accent)]"
          style={{ ...face, height: faceH }}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setPlanPileOpen(pile.key, true);
            }}
            aria-label={tip}
            title={tip}
            aria-expanded={false}
            className="flex h-ctl-sm min-w-0 cursor-pointer items-center gap-1.5 px-0.5 text-left text-small font-semibold"
          >
            {look.icon}
            <span className="min-w-0 flex-1 truncate">{name}</span>
            {note && <span className="shrink-0 font-normal text-[var(--mute)]">{note}</span>}
          </button>
          <div className="flex flex-wrap gap-0.5 px-0.5" data-plan-squares={st.members.length}>
            {st.members.map((key) => {
              const { tone, title } = squareTone(key);
              return <PlanSquare key={key} tone={tone} title={title} />;
            })}
          </div>
        </div>
      </div>
    );
  };

  const renderPlanPileHead = (pile: PlanPile) => {
    const h = pile.head!;
    const look = PILE_LOOK[pile.kind];
    const inner = (
      <>
        {look.icon}
        <span>{PLAN_PILE_NAME[pile.kind]}</span>
        <span className="tabular font-bold text-[var(--ink)]" data-pile-count="">
          {pile.count}
        </span>
      </>
    );
    const style = { left: h.x, top: h.y, width: h.w, height: h.h };
    if (!pile.foldable || !pile.open) {
      return (
        <div
          key={`plan-head:${pile.key}`}
          data-plan-pile-head={pile.key}
          title={`${PLAN_PILE_NAME[pile.kind]}: ${pile.count}\n${PILE_ORDER[pile.kind]}`}
          style={style}
          className="absolute flex items-center gap-1.5 text-small font-semibold text-[var(--mute)]"
        >
          {inner}
        </div>
      );
    }
    const tip = `${PLAN_PILE_NAME[pile.kind]}: ${pile.count} · click to fold`;
    return (
      <div key={`plan-head:${pile.key}`} data-plan-pile-head={pile.key} style={style} className="absolute flex items-center">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setPlanPileOpen(pile.key, false);
          }}
          aria-expanded
          aria-label={tip}
          title={`${tip}\n${PILE_ORDER[pile.kind]}`}
          className="flex h-ctl-sm min-w-0 cursor-pointer items-center gap-1.5 rounded-ctl text-small font-semibold text-[var(--mute)] hover:text-[var(--ink)]"
        >
          {inner}
          <ChevronRight
            className={`h-3 w-3 shrink-0 rotate-90 ${reducedMotion ? '' : 'transition-transform duration-150'}`}
            aria-hidden="true"
          />
        </button>
      </div>
    );
  };

  const renderPlanHistory = () => {
    const history = plan?.history;
    if (!history) return null;
    if (!history.folded) {
      const btnRect = history.foldButtonRect;
      if (!btnRect) return null;
      return (
        <button
          key="plan-history-fold"
          type="button"
          data-plan-history-fold=""
          aria-expanded
          onClick={(e) => {
            e.stopPropagation();
            if (!camera.dragged()) setPlanHistoryOpen(false);
          }}
          title={`Fold ${history.stageIds.length} completed prior phases back into a compact history stack`}
          style={{ left: btnRect.x, top: btnRect.y, height: btnRect.h }}
          className="absolute inline-flex cursor-pointer items-center gap-1 rounded-ctl px-1.5 text-small font-semibold text-[var(--mute)] transition hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
        >
          <ChevronRight className="h-3 w-3 rotate-180" aria-hidden="true" />
          <span>Fold {history.stageIds.length} completed</span>
        </button>
      );
    }

    const r = history.rect;
    const faceH = r.h - STACK_OFFSET * 2;
    const face: React.CSSProperties = { borderColor: 'var(--ink)', background: 'var(--surface-2)' };
    const previewTitles = history.stageTitles.slice(0, 4);
    const extraCount = Math.max(0, history.stageTitles.length - previewTitles.length);
    const detailParts = [
      `${history.stageIds.length} completed ${history.stageIds.length === 1 ? 'phase' : 'phases'}`,
      `${history.doneCount} ${history.doneCount === 1 ? 'task' : 'tasks'} done`,
      ...(history.reportCount > 0
        ? [`${history.reportCount} ${history.reportCount === 1 ? 'report' : 'reports'}`]
        : []),
      ...(history.decisionCount > 0
        ? [`${history.decisionCount} ${history.decisionCount === 1 ? 'decision' : 'decisions'}`]
        : []),
    ];
    const tip = `${detailParts.join(' · ')} — click to expand inline`;
    const lit = focusKey
      ? history.stageIds.some((id) => highlightedKeys.has(`stage:${id}`))
      : null;

    return (
      <div
        key="plan-history-stack"
        data-plan-history=""
        data-plan-history-count={history.stageIds.length}
        data-map-card=""
        data-spotlight={lit === null ? undefined : lit ? 'on' : 'off'}
        onClick={() => {
          if (!camera.dragged()) setPlanHistoryOpen(true);
        }}
        title={tip}
        style={{ left: r.x, top: r.y, width: r.w, height: r.h, opacity: lit === false ? 0.28 : 1 }}
        className={`group absolute cursor-pointer ${cardMotion}`}
      >
        {[2, 1].map((n) => (
          <div
            key={n}
            aria-hidden="true"
            className="ph-map-card absolute"
            style={{ ...face, left: n * 3, right: n * 3, top: n * STACK_OFFSET, height: faceH }}
          />
        ))}
        <div
          className="ph-map-card absolute inset-x-0 top-0 flex flex-col justify-between px-2 pb-2 pt-1.5 group-hover:border-[var(--accent)]"
          style={{ ...face, height: faceH }}
        >
          <div className="space-y-1">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setPlanHistoryOpen(true);
              }}
              aria-expanded={false}
              aria-label={tip}
              title={tip}
              className="flex w-full cursor-pointer items-center justify-between gap-1 text-left text-small font-semibold text-[var(--ink)]"
            >
              <span className="inline-flex min-w-0 items-center gap-1">
                <CircleCheck className="h-3.5 w-3.5 shrink-0 text-[var(--ink)]" aria-hidden="true" />
                <span className="truncate">Completed</span>
              </span>
              <span className="tabular shrink-0 text-small font-bold text-[var(--mute)]">
                {history.stageIds.length}
              </span>
            </button>
            <div className="tabular text-small text-[var(--mute)]">
              {history.doneCount} {history.doneCount === 1 ? 'task' : 'tasks'} done
            </div>
            <ul className="space-y-0.5 pt-0.5 text-small text-[var(--mute)]">
              {previewTitles.map((title, idx) => (
                <li key={history.stageIds[idx]} className="flex items-center gap-1 truncate" title={title}>
                  <Check className="h-2.5 w-2.5 shrink-0 text-[var(--faint)]" aria-hidden="true" />
                  <span className="truncate">{title}</span>
                </li>
              ))}
              {extraCount > 0 && (
                <li className="tabular pl-3.5 text-small font-medium text-[var(--faint)]">
                  +{extraCount} more
                </li>
              )}
            </ul>
          </div>
          <div className="flex items-center justify-between pt-1 text-small font-semibold text-[var(--accent)]">
            <span>Expand</span>
            <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />
          </div>
        </div>
      </div>
    );
  };

  const renderPlan = () => {
    if (!plan) return null;
    const { spine, total } = plan;
    const pct = total.all > 0 ? Math.round((total.done / total.all) * 100) : 0;
    return (
      <>
        <svg width={layout.width} height={spine.y + 12} className="pointer-events-none absolute left-0 top-0" data-plan-spine="">
          {spine.marks.slice(0, -1).map((m, i) => {
            const next = spine.marks[i + 1]!;
            return (
              <line
                key={m.stageId}
                x1={m.x + 12}
                y1={spine.y}
                x2={next.x - 12}
                y2={spine.y}
                stroke={m.complete ? 'var(--ink)' : 'var(--line-strong)'}
                strokeWidth={m.complete ? 3 : 1.5}
                data-plan-line={m.complete ? 'done' : 'open'}
              />
            );
          })}
        </svg>
        {spine.marks.map((m) => {
          if (m.stageId === '__history__') {
            return (
              <div
                key="mark:__history__"
                className="absolute"
                style={{ left: m.x - 10, top: spine.y - 10 }}
                data-plan-history-mark={String(m.historyCount ?? 0)}
                title={`${m.historyCount ?? 0} completed prior phases`}
              >
                <span
                  className="inline-flex h-5 w-5 items-center justify-center rounded-full text-small font-bold"
                  style={{ background: 'var(--ink)', color: 'var(--bg)' }}
                >
                  <Check className="h-3 w-3" aria-hidden="true" />
                </span>
              </div>
            );
          }
          const stage = stages.find((s) => s.id === m.stageId);
          if (!stage) return null;
          return (
            <div key={`mark:${m.stageId}`} className="absolute" style={{ left: m.x - 10, top: spine.y - 10 }} data-plan-mark={m.stageId}>
              <PhaseMark status={stage.status} number={m.number} />
              {stage.targetDate && (
                <span
                  className="tabular absolute bottom-full left-full mb-0.5 ml-1 whitespace-nowrap text-small text-[var(--mute)]"
                  title={`Target ${formatShortDate(stage.targetDate)}`}
                >
                  target {formatShortDate(stage.targetDate)}
                </span>
              )}
            </div>
          );
        })}
        {spine.here && (
          <span
            className="absolute whitespace-nowrap text-small font-semibold text-[var(--accent)]"
            style={{ left: spine.here.x + 12, top: spine.y + 2 }}
            data-plan-here={spine.here.stageId}
          >
            you are here
          </span>
        )}
        <div
          className="tabular absolute truncate text-right text-small font-semibold"
          style={{ left: total.rect.x, top: total.rect.y, width: total.rect.w }}
          data-plan-total=""
        >
          {total.done} of {total.all} tasks done · {pct}%
        </div>
        {renderPlanHistory()}
        {plan.piles.map((pile) => (
          <PlanPileFragment key={pile.key}>
            {pile.head && renderPlanPileHead(pile)}
            {pile.rows.map((row) => renderPlanRow(row.key, row.rect, pile.stageId))}
            {pile.stack && renderPlanStack(pile)}
          </PlanPileFragment>
        ))}
        <div
          className="absolute flex items-center gap-3 text-small text-[var(--mute)]"
          style={{ left: plan.legend.x, top: plan.legend.y, width: plan.legend.w, height: plan.legend.h }}
          data-plan-legend=""
        >
          {PLAN_TONES.map(([tone, word]) => (
            <span key={tone} className="inline-flex items-center gap-1">
              <PlanSquare tone={tone} title={word} />
              {word}
            </span>
          ))}
        </div>
      </>
    );
  };

  const trailStageIdx = path.stageId ? stages.findIndex((st) => st.id === path.stageId) : -1;
  const trailStage = trailStageIdx >= 0 ? { stage: stages[trailStageIdx]!, idx: trailStageIdx } : null;
  const trailTask = path.taskId ? items.find((i) => i.id === path.taskId) ?? null : null;

  // Everything on the canvas. A zoom or drag changes only the plane's transform, so the cards
  // are not drawn again while the map moves; they are when what they show changes.
  const searchKey = searchParams.toString();
  const planeContent = useMemo(
    () => (
      <>
              <svg
                width={layout.width}
                height={layout.height}
                className="pointer-events-none absolute inset-0"
              >
                <defs>
                  <marker id="arr-muted" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M0,1 L9,5 L0,9 z" fill="var(--line-strong)" />
                  </marker>
                  <marker id="arr-accent" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M0,1 L9,5 L0,9 z" fill="var(--accent)" />
                  </marker>
                </defs>
                {edges.map((edge) => (
                  <path
                    key={edge.id}
                    d={edge.d}
                    fill="none"
                    stroke={edge.active ? 'var(--accent)' : 'var(--line-strong)'}
                    strokeWidth={edge.active ? 2 : edge.kind === 'stage' ? 1.5 : 1.25}
                    strokeDasharray={edge.kind === 'rel' ? '4 3' : undefined}
                    opacity={edge.dim ? 0.2 : edge.active ? 1 : 0.85}
                    markerEnd={
                      edge.kind === 'rel' ? undefined : edge.active ? 'url(#arr-accent)' : 'url(#arr-muted)'
                    }
                  />
                ))}
              </svg>

              {/* Phases: big cards on layer 1; deeper in, a small row on top that keeps the context */}
              {stages.map((stage, idx) => {
                const rect = layout.stageRects.get(stage.id);
                if (!rect) return null;
                const sItems = itemsByStage.get(stage.id) ?? [];
                const total = sItems.length;
                const doneCount = sItems.filter((i) => i.status === 'done').length;
                const blockedCount = sItems
                  .filter((i) => i.status === 'blocked' || i.kind === 'blocker')
                  .filter((i) => i.status !== 'done').length;
                const isSelected = selected?.kind === 'stage' && selected.id === stage.id;
                const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;
                const big = level === 1;
                const isHere = !big && path.stageId === stage.id;
                // A click goes into the phase; the phase you are in opens its panel
                const open = () => (isHere ? select({ kind: 'stage', id: stage.id }) : enterStage(stage.id));
                const tip = isHere
                  ? `${stage.title} · ${PHASE_WORD[stage.status]} · you are here: click for its summary`
                  : `${stage.title} · ${PHASE_WORD[stage.status]} · click to open its tasks`;
                const common = {
                  role: 'group',
                  'aria-label': `Phase ${idx + 1}: ${stage.title}`,
                  'data-map-phase': stage.id,
                  'data-map-here': isHere ? '' : undefined,
                  'data-map-card': '',
                  'data-spotlight': focusKey ? (highlightedKeys.has(`stage:${stage.id}`) ? 'on' : 'off') : undefined,
                  onClick: () => {
                    if (!camera.dragged()) open();
                  },
                  onMouseEnter: () => hoverKey(`stage:${stage.id}`),
                  onMouseLeave: () => setHoveredKey(null),
                  title: tip,
                } as const;
                const titleButton = (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      open();
                    }}
                    aria-label={stage.title}
                    title={tip}
                    className="flex h-ctl-sm min-w-0 cursor-pointer items-center gap-1.5 rounded-ctl px-1 text-left text-body"
                  >
                    <PhaseMark status={stage.status} number={idx + 1} />
                    {!big && <span className={`truncate ${isHere ? 'font-bold' : 'font-normal'}`}>{stage.title}</span>}
                  </button>
                );

                if (!big) {
                  return (
                    <div
                      key={stage.id}
                      {...common}
                      style={{
                        left: rect.x,
                        top: rect.y,
                        width: rect.w,
                        height: rect.h,
                        opacity: isHere ? 1 : Math.min(nodeOpacity('stage', stage.id), 0.75),
                        borderColor: isHere || isSelected ? 'var(--accent)' : 'var(--ink)',
                        background: isHere ? 'var(--surface-2)' : 'var(--card)',
                      }}
                      className={`ph-map-card absolute flex cursor-pointer items-center justify-between gap-1 px-1.5 text-left hover:border-[var(--accent)] ${cardMotion}`}
                    >
                      {titleButton}
                      {total > 0 && (
                        <span
                          className="tabular shrink-0 pr-1 text-small text-[var(--mute)]"
                          title={`${doneCount} of ${total} tasks done`}
                        >
                          {doneCount}/{total}
                        </span>
                      )}
                    </div>
                  );
                }

                // The plan: a phase's header, with its progress; the rows and stacks sit under it
                return (
                  <div
                    key={stage.id}
                    {...common}
                    style={{
                      left: rect.x,
                      top: rect.y,
                      width: rect.w,
                      height: rect.h,
                      opacity: nodeOpacity('stage', stage.id),
                      borderColor: isSelected ? 'var(--accent)' : 'var(--ink)',
                      background: 'var(--card)',
                    }}
                    className={`ph-map-card absolute flex cursor-pointer flex-col justify-between px-2 pb-2 pt-1 text-left hover:border-[var(--accent)] ${cardMotion}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      {titleButton}
                      <span className="tabular shrink-0 pr-1 text-small font-normal text-[var(--mute)]">
                        {stage.targetDate ? formatShortDate(stage.targetDate) : '–'}
                      </span>
                    </div>
                    <h3 className="truncate px-1 text-body font-bold" title={stage.title}>
                      {stage.title}
                    </h3>
                    <div className="px-1">
                      <div className="flex items-center justify-between gap-2 text-small">
                        <span className="tabular min-w-0 truncate font-semibold text-[var(--ink)]">
                          {total === 0 ? 'No tasks' : `${doneCount}/${total} tasks`}
                          {blockedCount > 0 && (
                            <span className="font-semibold text-[var(--danger)]"> · {blockedCount} blocked</span>
                          )}
                        </span>
                        {total > 0 && <span className="tabular shrink-0 text-[var(--faint)]">{pct}%</span>}
                      </div>
                      {total > 0 ? (
                        <div
                          className="mt-1 h-1 overflow-hidden bg-[var(--surface-2)]"
                          role="img"
                          aria-label={`${doneCount} of ${total} tasks done`}
                          data-plan-progress={pct}
                        >
                          <div
                            className="h-full"
                            style={{ width: `${pct}%`, background: doneCount === total ? 'var(--ink)' : 'var(--accent)' }}
                          />
                        </div>
                      ) : (
                        <div className="mt-1 h-1" aria-hidden="true" />
                      )}
                    </div>
                  </div>
                );
              })}

              {/* The plan: the progress line, each phase's rows and stacks, the key to the squares */}
              {level === 1 && renderPlan()}

              {/* Tasks: inside a phase, its tasks and the linked tasks of other phases; inside a task, its chain */}
              {items.map((item) => {
                const rect = layout.itemRects.get(item.id);
                return rect ? renderTaskCard(item, rect) : null;
              })}

              {/* "Show me where" from the waiting list: an outline that pulses for a moment */}
              {located?.keys.map((key) => {
                const rect = rectForKey(key);
                if (!rect) return null;
                return (
                  <div
                    key={`located:${located.seq}:${key}`}
                    data-map-located={key}
                    aria-hidden="true"
                    className="ph-locate-ring pointer-events-none absolute z-[9]"
                    style={{ left: rect.x - 4, top: rect.y - 4, width: rect.w + 8, height: rect.h + 8 }}
                  />
                );
              })}

              {/* A phase's own reports, decisions and files (layer 2); a task's (layer 3) */}
              {level > 1 && renderEvidence()}
      </>
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      level,
      path,
      layout,
      edges,
      selected,
      openDecision,
      focusKey,
      highlightedKeys,
      filter,
      onlyChanged,
      located,
      reducedMotion,
      items,
      itemsByStage,
      stages,
      stageRelated,
      documents,
      decisions,
      files,
      changedSince,
      changedItemIds,
      changedDocIds,
      changedDecisionIds,
      today,
      searchKey,
      pileState,
      openPiles,
      listOn,
      planOpen,
      planHistoryOpen,
    ],
  );

  // The orange marks are drawn on every zoom (each undoes the zoom to stay a 28 px target)
  const waitingMarks = (
    <>
              {/* What waits on the owner: the orange number on the card it belongs to */}
              {[...waitingByKey].map(([key, things]) => {
                const rect = rectForKey(key);
                if (!rect || things.length === 0) return null;
                const at = key.indexOf(':');
                const kind = key.slice(0, at) as NodeKind;
                const id = key.slice(at + 1);
                const { tip, attrs } = waitingMarkProps(key, things);
                return (
                  <button
                    key={`waiting:${key}`}
                    {...attrs}
                    onMouseEnter={() => hoverKey(key)}
                    onMouseLeave={() => setHoveredKey(null)}
                    className={`absolute z-10 grid h-ctl-sm min-w-ctl-sm cursor-pointer place-items-center rounded-ctl p-0 hover:opacity-85 ${cardMotion}`}
                    style={{
                      // A 28 px target (the shared icon-button size) centred on the card's corner
                      left: rect.x + rect.w - 16,
                      top: rect.y - 14,
                      opacity: (kind === 'stage' && level > 1) || (kind as string) === 'pile' ? 1 : nodeOpacity(kind, id),
                      // Stays a 28 px target on screen at every zoom, like the other buttons
                      transform: scale === 1 ? undefined : `scale(${1 / scale})`,
                    }}
                  >
                    <span className="inline-flex rounded-ctl" style={{ boxShadow: '0 0 0 2px var(--card)' }}>
                      <WaitingCount count={things.length} title={tip} />
                    </span>
                  </button>
                );
              })}
    </>
  );

  // The plan's own controls in the map bar: Up, where you are, the list beside a phase; zoom
  const leftTools = (
    <>
      <div role="group" aria-label="Map layers" data-layer-controls={level} className="inline-flex items-center">
        <button
          type="button"
          onClick={goUp}
          disabled={level === 1}
          aria-label="Up one layer"
          title={level === 1 ? 'Up one layer: this is the top, all phases' : 'Up one layer (Esc)'}
          data-layer-up=""
          className={ICON_BTN}
          style={{ color: 'var(--mute)' }}
        >
          <ArrowUpToLine className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Where you are: all phases › phase › task; each step goes back to it */}
      <nav aria-label="Where you are" data-layer-trail="" className="flex items-center">
        <button
          type="button"
          onClick={() => goTo({})}
          aria-label="All phases"
          title="All phases"
          aria-current={level === 1 ? 'location' : undefined}
          data-trail-step="1"
          className={ICON_BTN}
          style={{ color: level === 1 ? 'var(--ink)' : 'var(--mute)' }}
        >
          <MapIcon className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        {trailStage && (
          <>
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--faint)]" aria-hidden="true" />
            <button
              type="button"
              onClick={() => goTo({ stageId: trailStage.stage.id })}
              aria-label={`Phase ${trailStage.idx + 1}: ${trailStage.stage.title}`}
              title={`Phase ${trailStage.idx + 1}: ${trailStage.stage.title}`}
              aria-current={level === 2 ? 'location' : undefined}
              data-trail-step="2"
              className={ICON_BTN}
            >
              <PhaseMark status={trailStage.stage.status} number={trailStage.idx + 1} />
            </button>
          </>
        )}
        {trailTask && (
          <>
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--faint)]" aria-hidden="true" />
            <button
              type="button"
              onClick={() => select({ kind: 'item', id: trailTask.id })}
              aria-label={`Task: ${trailTask.title}`}
              title={`Task: ${trailTask.title}`}
              aria-current="location"
              data-trail-step="3"
              className={ICON_BTN}
              style={{ color: 'var(--ink)' }}
            >
              <Circle className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </>
        )}
      </nav>

      {/* Inside a phase: the list of all its tasks on the left of the map, off unless turned on */}
      {level === 2 && (
        <button
          type="button"
          onClick={toggleList}
          aria-pressed={listOn}
          aria-label={listOn ? 'Hide list' : 'Show list'}
          title={listOn ? 'Hide list' : 'Show list'}
          data-map-list-toggle=""
          className="ph-icon-btn"
          style={listOn ? PRESSED : undefined}
        >
          {listOn ? (
            <PanelLeftClose className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <PanelLeftOpen className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      )}
    </>
  );

  return (
    <>
      {bar.left && createPortal(leftTools, bar.left)}
      {bar.right && createPortal(<ZoomControls camera={camera} onReset={resetNormalSize} onFit={fitToBox} />, bar.right)}
      <div
        ref={viewportRef}
        tabIndex={0}
        role="region"
        aria-label="Project map"
        onPointerDown={camera.pointer.onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={camera.pointer.onPointerUp}
        onPointerCancel={camera.pointer.onPointerCancel}
        onClick={onViewportClick}
        onDoubleClick={onDoubleClick}
        onKeyDown={onMapKeyDown}
        className="relative min-w-0 flex-1 cursor-grab overflow-hidden focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[var(--accent)] active:cursor-grabbing"
        style={{
          height: fullScreen ? '100%' : mapHeight,
          backgroundColor: 'var(--bg)',
        }}
      >
        <div
          // No fade here: on a layer change the cards stay in sight and the view moves, so
          // the clicked card is seen growing from its own spot
          className="absolute inset-0"
        >
          <div
            style={{
              width: `${layout.width}px`,
              height: `${layout.height}px`,
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
              transformOrigin: '0 0',
            }}
            ref={planeRef}
            data-map-layer={level}
            className="map-plane absolute left-0 top-0 select-none"
          >
            {planeContent}
            {waitingMarks}
          </div>
        </div>
        {level === 2 && listOn && renderTaskList()}
      </div>
    </>
  );
}

/** Each layer's layout: the plan on layer 1, inside a phase or a task deeper in. */
function layoutOf(path: LayerPath, input: Parameters<typeof computePlanLayout>[0]): PlanMapLayout {
  return layerOf(path) === 1 ? computePlanLayout(input) : computeLayerLayout(path, input);
}

const PlanPileFragment = Fragment;

/** A thing's state on the plan, as one small square. */
type PlanTone = 'open' | 'progress' | 'done' | 'blocked' | 'answered' | 'waiting';
const PLAN_TONES: ReadonlyArray<readonly [PlanTone, string]> = [
  ['open', 'not done'],
  ['progress', 'in progress'],
  ['done', 'done'],
  ['blocked', 'blocked'],
  ['answered', 'answered or published'],
  ['waiting', 'waits on you'],
];
const SQUARE_LOOK: Record<PlanTone, React.CSSProperties> = {
  open: { border: '1px solid var(--ink)', background: 'var(--card)' },
  progress: { background: 'var(--accent)' },
  done: { background: 'var(--mute)' },
  blocked: { background: 'var(--danger)' },
  answered: { background: 'var(--ink)' },
  waiting: { border: '1px solid var(--warn)', background: 'var(--card)' },
};
function PlanSquare({ tone, title }: { tone: PlanTone; title: string }) {
  return (
    <span
      aria-hidden="true"
      title={title}
      data-plan-square={tone}
      className="inline-block h-2 w-2 shrink-0"
      style={SQUARE_LOOK[tone]}
    />
  );
}
