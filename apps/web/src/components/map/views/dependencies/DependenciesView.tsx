import { useCallback, useEffect, useId, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Check, Circle, CirclePause, Clock } from 'lucide-react';
import { ChangedMark } from '../../../Marks';
import { personName } from '../../../TaskFields';
import { changedSinceTooltip } from '../../../../lib/changes';
import { computeFitViewport, MIN_MAP_ZOOM } from '../../../../lib/mapZoom';
import { formatShortDate } from '../../../../lib/theme';
import { useReducedMotion } from '../../../../lib/useReducedMotion';
import { isTypingTarget, useMapCamera, ZoomControls } from '../../camera';
import { DECISION_PANEL_W, EXPANDED_FIT_MAX, MAP_PAD_X, MAP_PAD_Y, PANEL_W } from '../../ui';
import type { MapItem, MapViewProps } from '../../types';
import { computeChains, type ChainEdge, type DependencyChains, type EdgeKind } from './chains';
import {
  COL_STEP,
  HEAD_H,
  NODE_H,
  ROW_STEP,
  NODE_W,
  SIDE_LABEL_W,
  SQUARE_GAP,
  SQUARES_W,
  layoutDependencies,
  type Box,
  type Heading,
} from './layout';

export const DEPENDENCIES_HELP =
  'Tasks joined by "waits on" links. The longest chain sits on top, in blue, with its last task and due date. Open chains still wait on unfinished work (dashed); finished chains come below. A red dotted link marks a task marked done before the task it waits on. On the right: the tasks on no chain, one square each by phase, and the ones not done as rows. No link written does not mean a task waits on nothing. Click a task to open it beside the map. Drag to move; Ctrl + wheel, pinch, or + / - / 0 / F zoom.';

/** A task's state as this view shows it. */
type Tone = 'done' | 'blocked' | 'waits' | 'progress' | 'open';

function toneOf(item: MapItem, chains: DependencyChains): Tone {
  if (item.status === 'done') return 'done';
  if (item.kind === 'blocker' || item.status === 'blocked') return 'blocked';
  if (chains.waiting.has(item.id)) return 'waits';
  if (item.status === 'in_progress') return 'progress';
  return 'open';
}

const TONE_WORD: Record<Tone, string> = {
  done: 'done',
  blocked: 'blocked',
  waits: 'waits on unfinished work',
  progress: 'in progress',
  open: 'not done',
};
const OUT_OF_ORDER_WORD = 'done before what it waits on';

/** The same marks the plan uses: done grey, blocked red, in progress blue, not done an outline. */
const SQUARE_LOOK: Record<Tone, React.CSSProperties> = {
  open: { border: '1px solid var(--ink)', background: 'var(--card)' },
  waits: { border: '1px solid var(--ink)', background: 'var(--card)' },
  progress: { background: 'var(--accent)' },
  done: { background: 'var(--mute)' },
  blocked: { background: 'var(--danger)' },
};

function ToneIcon({ tone }: { tone: Tone }) {
  if (tone === 'done') return <Check className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ok)' }} aria-hidden="true" />;
  if (tone === 'blocked')
    return <AlertTriangle className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--danger)' }} aria-hidden="true" />;
  if (tone === 'waits')
    return <CirclePause className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ink)' }} aria-hidden="true" />;
  if (tone === 'progress')
    return <Clock className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden="true" />;
  return <Circle className="h-3 w-3 shrink-0" style={{ color: 'var(--faint)' }} aria-hidden="true" />;
}

/** The colour on a card's top edge. */
function topEdge(tone: Tone): React.CSSProperties {
  if (tone === 'done') return { borderTopColor: 'var(--line-strong)' };
  if (tone === 'blocked') return { borderTopColor: 'var(--danger)' };
  if (tone === 'waits') return { borderTopColor: 'var(--ink)', borderTopStyle: 'dashed' };
  if (tone === 'progress') return { borderTopColor: 'var(--accent)' };
  return { borderTopColor: 'var(--ink)' };
}

const EDGE_LOOK: Record<EdgeKind, { stroke: string; width: number; dash?: string }> = {
  longest: { stroke: 'var(--accent)', width: 2.2 },
  odd: { stroke: 'var(--danger)', width: 1.5, dash: '2 3' },
  wait: { stroke: 'var(--ink)', width: 1.25, dash: '4 3' },
  plain: { stroke: 'var(--line-control)', width: 1.25 },
};

/** Half the empty strip between two rows of cards, and half the gap between two columns. */
const STRIP = (ROW_STEP - NODE_H) / 2;
const LANE = (COL_STEP - NODE_W) / 2;
const BEND = 6;

/**
 * A link from the right side of the task waited on to the left side of the task that waits. A
 * link to the next column is one curve; a link that skips columns runs along the empty strip
 * between rows (beside the target's row) and turns only in the gaps between columns, so it never
 * passes under a card it does not belong to.
 */
export function edgePath(a: Box, b: Box, self: boolean): string {
  if (self) {
    const x = a.x + a.w;
    return `M${x},${a.y + 8} C${x + 28},${a.y - 14} ${x + 28},${a.y + a.h + 14} ${x + 2},${a.y + a.h - 8}`;
  }
  const x1 = a.x + a.w;
  const y1 = a.y + a.h / 2;
  const x2 = b.x - 2;
  const y2 = b.y + b.h / 2;
  if (x2 - x1 > COL_STEP) {
    const ys = a.y < b.y ? b.y - STRIP : b.y + b.h + STRIP;
    const g1 = x1 + LANE;
    const g2 = b.x - LANE;
    const d1 = Math.sign(ys - y1);
    const d2 = Math.sign(y2 - ys);
    return [
      `M${x1},${y1}`,
      `H${g1 - BEND}`,
      `Q${g1},${y1} ${g1},${y1 + d1 * BEND}`,
      `V${ys - d1 * BEND}`,
      `Q${g1},${ys} ${g1 + BEND},${ys}`,
      `H${g2 - BEND}`,
      `Q${g2},${ys} ${g2},${ys + d2 * BEND}`,
      `V${y2 - d2 * BEND}`,
      `Q${g2},${y2} ${g2 + BEND},${y2}`,
      `H${x2}`,
    ].join(' ');
  }
  const dx = Math.max(14, Math.abs(x2 - x1) / 2);
  return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
}

/** A phase's short name: the part before " · ". */
const shortStage = (title: string) => title.split(' · ')[0]!.trim();

/** Dependencies: tasks as cards, joined by "waits on" links. */
export function DependenciesView({
  data,
  changed,
  onlyChanged,
  selected,
  select,
  openDecision,
  enterRequest,
  taskRequest,
  arrivedBySwitch,
  box,
  fullScreen,
  panelWidth,
  bar,
}: MapViewProps) {
  const { items, stages } = data;
  const chains = useMemo(() => computeChains(data), [data]);
  const layout = useMemo(() => layoutDependencies(data, chains), [data, chains]);
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const stageName = useMemo(() => new Map(stages.map((s) => [s.id, shortStage(s.title)])), [stages]);
  const reducedMotion = useReducedMotion();
  const markerId = `dep-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const fitScale = useMemo(() => {
    if (box.width <= 0) return 1;
    const widthFit = (box.width - MAP_PAD_X * 2) / layout.width;
    const s = fullScreen ? Math.min(EXPANDED_FIT_MAX, widthFit) : Math.min(1, widthFit);
    return Number(Math.max(MIN_MAP_ZOOM, s).toFixed(2));
  }, [box.width, fullScreen, layout.width]);
  const visibleCenterRef = useRef(() => ({ x: 0, y: 0 }));
  const camera = useMapCamera({
    viewportRef,
    fitScale,
    initialPan: { x: MAP_PAD_X, y: MAP_PAD_Y },
    reducedMotion,
    visibleCenter: () => visibleCenterRef.current(),
  });
  const { pan, scale, autoCenter, setPan, viewRef } = camera;
  visibleCenterRef.current = () => ({ x: Math.max(1, box.width - panelWidth) / 2, y: box.height / 2 });

  // Until the person moves it, the map sits centred across, at the top
  const restingX = useCallback(
    (s: number) => (box.width > 0 ? Math.max(MAP_PAD_X, Math.round((box.width - layout.width * s) / 2)) : MAP_PAD_X),
    [box.width, layout.width],
  );
  useEffect(() => {
    if (box.width <= 0 || !autoCenter) return;
    setPan((prev) => {
      const x = restingX(scale);
      return prev.x === x && prev.y === MAP_PAD_Y ? prev : { x, y: MAP_PAD_Y };
    });
  }, [autoCenter, box.width, restingX, scale, setPan]);
  const fullSeen = useRef(fullScreen);
  useEffect(() => {
    if (fullSeen.current === fullScreen) return;
    fullSeen.current = fullScreen;
    camera.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullScreen]);

  const resetNormalSize = () => camera.jumpTo({ scale: 1, pan: { x: restingX(1), y: MAP_PAD_Y } });
  const fitToBox = () => {
    const fitted = computeFitViewport({
      contentWidth: layout.width,
      contentHeight: layout.height,
      viewportWidth: box.width,
      viewportHeight: box.height,
      padX: MAP_PAD_X,
      padY: MAP_PAD_Y,
      maxScale: EXPANDED_FIT_MAX,
      fallbackScale: fitScale,
    });
    camera.jumpTo({ scale: fitted.scale, pan: { x: fitted.x, y: fitted.y } });
  };

  /** Where a task sits on the plane: on a chain or in the side column. */
  const boxOf = (id: string): Box | undefined => layout.nodes.get(id) ?? layout.side.rows.get(id);

  /** Brings a task to the middle of the part of the box the panel leaves free, at the same zoom. */
  const centreOn = (id: string, panelW: number) => {
    const r = boxOf(id);
    if (!r || box.width <= 0) return;
    const s = viewRef.current.scale;
    const right = box.width > panelW + 120 ? box.width - panelW : box.width;
    const x = Math.round(right / 2 - (r.x + r.w / 2) * s);
    const y = Math.min(MAP_PAD_Y, Math.round(box.height / 2 - (r.y + r.h / 2) * s));
    camera.jumpTo({ scale: s, pan: { x, y } });
  };

  // Switched to from another view: the selected task comes to the middle, once the box is measured
  const arrivalRef = useRef(arrivedBySwitch);
  useEffect(() => {
    if (!arrivalRef.current || box.width <= 0) return;
    arrivalRef.current = false;
    if (selected?.kind !== 'item') return;
    centreOn(selected.id, openDecision ? DECISION_PANEL_W : PANEL_W);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box.width]);

  // A task opened from inside the panel, or asked for from outside the map: the view goes to it
  const enterSeen = useRef(enterRequest);
  useEffect(() => {
    if (!enterRequest || enterSeen.current === enterRequest) return;
    enterSeen.current = enterRequest;
    centreOn(enterRequest.id, PANEL_W);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enterRequest]);
  const taskSeen = useRef(taskRequest);
  useEffect(() => {
    if (!taskRequest || taskSeen.current === taskRequest) return;
    taskSeen.current = taskRequest;
    centreOn(taskRequest.id, PANEL_W);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskRequest]);

  const selectedTaskId = selected?.kind === 'item' ? selected.id : null;
  const isChanged = (id: string) => Boolean(changed.since && changed.itemIds?.has(id));
  const open = (id: string) => {
    if (!camera.dragged()) select({ kind: 'item', id });
  };

  const onViewportClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!camera.takeClick()) return;
    if ((e.target as HTMLElement).closest('button, a, input, textarea, select, [data-map-card]')) return;
    select(null);
  };
  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, a, input, textarea, select, [data-map-card]')) return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    camera.zoomStep(1, {
      x: (Number.isFinite(e.clientX) ? e.clientX : rect.left + rect.width / 2) - rect.left,
      y: (Number.isFinite(e.clientY) ? e.clientY : rect.top + rect.height / 2) - rect.top,
    });
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isTypingTarget(e.target)) return;
    camera.stopMove();
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    camera.onKey(e, { reset: resetNormalSize, fit: fitToBox });
  };

  // ---- Headings ----
  const openChains = chains.chains.filter((c) => c.kind === 'open');
  const waitingInOpen = openChains.reduce((n, c) => n + c.ids.filter((id) => chains.waiting.has(id)).length, 0);
  const end = chains.longest.length > 0 ? byId.get(chains.longest[chains.longest.length - 1]!) : undefined;
  const headingText = (h: Heading): React.ReactNode => {
    if (h.kind === 'longest') {
      return (
        <>
          Longest chain <b style={{ color: 'var(--ink)' }}>{chains.longest.length} tasks</b>
          {end && (
            <span className="min-w-0 truncate" data-dep-longest-end={end.id}>
              · ends at {end.title}
              {end.dueDate ? `, due ${formatShortDate(end.dueDate)}` : ''}
            </span>
          )}
        </>
      );
    }
    if (h.kind === 'open') {
      return waitingInOpen > 0 ? (
        <>
          Open chains <b style={{ color: 'var(--ink)' }}>{waitingInOpen === 1 ? '1 task' : `${waitingInOpen} tasks`}</b>
          {waitingInOpen === 1 ? 'waits' : 'wait'} on unfinished work
        </>
      ) : (
        <>
          Open chains <b style={{ color: 'var(--ink)' }}>{openChains.length}</b>
        </>
      );
    }
    if (h.kind === 'finished') {
      return (
        <>
          Finished chains <b style={{ color: 'var(--ink)' }}>{chains.chains.filter((c) => c.kind === 'finished').length}</b>
        </>
      );
    }
    if (h.kind === 'none') {
      return (
        <>
          On no chain{' '}
          <b style={{ color: 'var(--ink)' }}>
            {chains.onNoChain.length} of {items.length} tasks
          </b>
        </>
      );
    }
    return (
      <>
        Not done, on no chain <b style={{ color: 'var(--ink)' }}>{layout.side.notDone.length}</b>
      </>
    );
  };
  const headingWidth = (h: Heading) =>
    h.x === layout.side.x && (h.kind === 'none' || h.kind === 'notDone') ? layout.width - h.x : layout.side.x - 16;

  // ---- Cards ----
  const renderNode = (item: MapItem, r: Box, tall: boolean) => {
    const tone = toneOf(item, chains);
    const outOfOrder = chains.outOfOrder.has(item.id);
    const isSelected = selectedTaskId === item.id;
    const stage = item.stageId ? stageName.get(item.stageId) : undefined;
    const who = item.assignee ? personName(item.assignee) : undefined;
    const state = outOfOrder ? OUT_OF_ORDER_WORD : TONE_WORD[tone];
    // On a card the note "done before what it waits on" stands alone, so it is never cut off
    const sub = outOfOrder && tall ? state : [stage, who, tall ? state : undefined].filter(Boolean).join(' · ');
    const dim = onlyChanged && !isChanged(item.id);
    return (
      <div
        key={`${tall ? 'node' : 'row'}:${item.id}`}
        role="group"
        aria-label={`${item.title}, ${state}`}
        data-dep-node={tall ? item.id : undefined}
        data-dep-row={tall ? undefined : item.id}
        data-dep-tone={tone}
        data-dep-out-of-order={outOfOrder ? '' : undefined}
        data-plan-pick={`task:${item.id}`}
        data-map-card=""
        data-selected={isSelected ? '' : undefined}
        onClick={() => open(item.id)}
        title={`${item.title} · click to open`}
        className={`absolute flex cursor-pointer border border-t-2 hover:border-[var(--accent)] ${
          tall ? 'flex-col justify-center gap-0.5 px-2' : 'items-center gap-1.5 px-2'
        }`}
        style={{
          left: r.x,
          top: r.y,
          width: r.w,
          height: r.h,
          background: 'var(--card)',
          borderColor: 'var(--line)',
          ...topEdge(tone),
          outline: isSelected ? '2px solid var(--accent)' : undefined,
          zIndex: isSelected ? 2 : undefined,
          opacity: dim ? 0.28 : 1,
        }}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            open(item.id);
          }}
          className={`flex min-w-0 cursor-pointer items-center gap-1.5 text-left text-small ${
            tone === 'done' ? 'font-normal text-[var(--mute)]' : 'font-semibold'
          } ${tall ? 'w-full' : 'flex-1'}`}
        >
          <ToneIcon tone={tone} />
          <span className="min-w-0 flex-1 truncate">{item.title}</span>
          {isChanged(item.id) && changed.since && <ChangedMark title={changedSinceTooltip(changed.since)} />}
        </button>
        {sub && (
          <span
            className={`min-w-0 truncate text-small font-normal ${tall ? 'pl-5' : 'shrink-0'}`}
            style={{ color: outOfOrder && tall ? 'var(--danger)' : 'var(--faint)', maxWidth: tall ? undefined : '45%' }}
            data-dep-note={outOfOrder && tall ? '' : undefined}
          >
            {sub}
          </span>
        )}
      </div>
    );
  };

  const nodeBox = (id: string) => layout.nodes.get(id);
  const drawnEdges = chains.edges.filter((e) => nodeBox(e.from) && nodeBox(e.to));
  // Out of order and the longest chain are drawn last, so they lie on top
  const EDGE_ORDER: Record<EdgeKind, number> = { plain: 0, wait: 1, longest: 2, odd: 3 };
  drawnEdges.sort((a, b) => EDGE_ORDER[a.kind] - EDGE_ORDER[b.kind]);
  const edgeDim = (e: ChainEdge) => onlyChanged && !isChanged(e.from) && !isChanged(e.to);

  return (
    <>
      {bar.right && createPortal(<ZoomControls camera={camera} onReset={resetNormalSize} onFit={fitToBox} />, bar.right)}
      <div
        ref={viewportRef}
        tabIndex={0}
        role="region"
        aria-label="Dependencies"
        onPointerDown={camera.pointer.onPointerDown}
        onPointerMove={camera.pointer.onPointerMove}
        onPointerUp={camera.pointer.onPointerUp}
        onPointerCancel={camera.pointer.onPointerCancel}
        onClick={onViewportClick}
        onDoubleClick={onDoubleClick}
        onKeyDown={onKeyDown}
        className="relative min-w-0 flex-1 cursor-grab overflow-hidden focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[var(--accent)] active:cursor-grabbing"
        style={{ height: fullScreen ? '100%' : box.height, backgroundColor: 'var(--bg)' }}
      >
        <div
          className="map-plane absolute left-0 top-0 select-none"
          data-dep-plane=""
          style={{
            width: layout.width,
            height: layout.height,
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
            transformOrigin: '0 0',
          }}
        >
          <svg
            className="pointer-events-none absolute left-0 top-0 overflow-visible"
            width={layout.width}
            height={layout.height}
            aria-hidden="true"
          >
            <defs>
              {(Object.keys(EDGE_LOOK) as EdgeKind[]).map((k) => (
                <marker
                  key={k}
                  id={`${markerId}-${k}`}
                  viewBox="0 0 8 8"
                  refX="7"
                  refY="4"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto"
                >
                  <path d="M0,0 L8,4 L0,8 z" style={{ fill: EDGE_LOOK[k].stroke }} />
                </marker>
              ))}
            </defs>
            {drawnEdges.map((e) => {
              const look = EDGE_LOOK[e.kind];
              return (
                <path
                  key={`${e.from}>${e.to}`}
                  data-dep-edge={`${e.from}>${e.to}`}
                  data-dep-edge-kind={e.kind}
                  data-dep-edge-loop={e.loop ? '' : undefined}
                  d={edgePath(nodeBox(e.from)!, nodeBox(e.to)!, e.from === e.to)}
                  fill="none"
                  style={{ stroke: look.stroke, opacity: edgeDim(e) ? 0.28 : 1 }}
                  strokeWidth={look.width}
                  strokeDasharray={look.dash}
                  markerEnd={`url(#${markerId}-${e.kind})`}
                />
              );
            })}
          </svg>

          {layout.headings.map((h) => (
            <div
              key={`h:${h.kind}`}
              data-dep-heading={h.kind}
              className="absolute flex items-center gap-1.5 whitespace-nowrap text-small font-semibold text-[var(--mute)]"
              style={{ left: h.x, top: h.y, height: HEAD_H, maxWidth: headingWidth(h) }}
            >
              {headingText(h)}
            </div>
          ))}

          {[...layout.nodes].map(([id, r]) => {
            const item = byId.get(id);
            return item ? renderNode(item, r, true) : null;
          })}

          {/* Tasks on no chain: one square each, by phase */}
          {layout.side.stages.map((s) => (
            <div
              key={`side:${s.stageId}`}
              role="group"
              aria-label={`On no chain in ${s.stageId ? (stageName.get(s.stageId) ?? '') : 'no phase'}: ${s.ids.length}`}
              data-dep-side-stage={s.stageId || 'none'}
              className="absolute flex items-start gap-1"
              style={{ left: layout.side.x, top: s.y }}
            >
              <span
                className="truncate text-small text-[var(--faint)]"
                style={{ width: SIDE_LABEL_W, height: HEAD_H }}
                title={s.stageId ? stages.find((x) => x.id === s.stageId)?.title : 'No phase'}
              >
                {s.stageId ? stageName.get(s.stageId) : 'No phase'}
              </span>
              <span className="flex flex-wrap pt-1" style={{ width: SQUARES_W, gap: SQUARE_GAP }}>
                {s.ids.map((id) => {
                  const item = byId.get(id)!;
                  const tone = toneOf(item, chains);
                  const dim = onlyChanged && !isChanged(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      data-dep-square={tone}
                      data-plan-pick={`task:${id}`}
                      data-selected={selectedTaskId === id ? '' : undefined}
                      onClick={() => open(id)}
                      title={`${item.title} · ${TONE_WORD[tone]}`}
                      aria-label={`${item.title}, ${TONE_WORD[tone]}`}
                      className="block h-2 w-2 shrink-0 cursor-pointer"
                      style={{
                        ...SQUARE_LOOK[tone],
                        outline: selectedTaskId === id ? '2px solid var(--accent)' : undefined,
                        opacity: dim ? 0.28 : 1,
                      }}
                    />
                  );
                })}
              </span>
            </div>
          ))}

          {[...layout.side.rows].map(([id, r]) => {
            const item = byId.get(id);
            return item ? renderNode(item, r, false) : null;
          })}
        </div>

        <DependencyLegend />
      </div>
    </>
  );
}

/** What the lines and squares mean: pinned to the box's lower left, the same at every zoom. */
function DependencyLegend() {
  const line = (k: EdgeKind) => (
    <svg width={22} height={NODE_H / 5} aria-hidden="true" className="shrink-0">
      <line
        x1={0}
        y1={NODE_H / 10}
        x2={22}
        y2={NODE_H / 10}
        style={{ stroke: EDGE_LOOK[k].stroke }}
        strokeWidth={EDGE_LOOK[k].width}
        strokeDasharray={EDGE_LOOK[k].dash}
      />
    </svg>
  );
  const square = (tone: Tone) => <span aria-hidden="true" className="inline-block h-2 w-2 shrink-0" style={SQUARE_LOOK[tone]} />;
  const entries: Array<[React.ReactNode, string]> = [
    [line('longest'), 'longest chain'],
    [line('wait'), 'waits on unfinished work'],
    [line('odd'), OUT_OF_ORDER_WORD],
    [square('blocked'), 'blocked'],
    [square('progress'), 'in progress'],
    [square('open'), 'not done'],
    [square('done'), 'done'],
  ];
  return (
    <div
      data-dep-legend=""
      className="pointer-events-none absolute bottom-0 left-0 flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-small text-[var(--mute)]"
      style={{ background: 'var(--bg)', maxWidth: NODE_W * 6 }}
    >
      {entries.map(([mark, word]) => (
        <span key={word} className="inline-flex items-center gap-1.5">
          {mark}
          {word}
        </span>
      ))}
    </div>
  );
}
