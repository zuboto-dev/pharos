import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Calendar, CircleHelp, FileText, Tag } from 'lucide-react';
import { ChangedMark, PHASE_WORD, PhaseMark } from '../../../Marks';
import { changedSinceTooltip } from '../../../../lib/changes';
import { computeFitViewport, MIN_MAP_ZOOM } from '../../../../lib/mapZoom';
import { formatShortDate } from '../../../../lib/theme';
import { useDecisionParam } from '../../../../lib/decisionDetails';
import { useReducedMotion } from '../../../../lib/useReducedMotion';
import { isTypingTarget, useMapCamera, ZoomControls } from '../../camera';
import type { MapViewProps } from '../../types';
import { DECISION_PANEL_W, EXPANDED_FIT_MAX, MAP_PAD_X, MAP_PAD_Y, PANEL_W } from '../../ui';
import {
  computeStagesGraphLayout,
  normalizeVersionKey,
  type Box,
  type StageGraphNode,
} from './stagesLayout';

export const STAGES_GRAPH_HELP =
  'Each stage in order with its release version, completion trajectory (0–100%), and stacked task status mix (done, in progress, open, blocked). Dashed vertical lines mark version transitions; click any stage node or card to open its tasks, reports, and decisions beside the graph. Drag to pan, Ctrl + wheel or + / - / 0 / F to zoom.';

function stageMatchesHighlight(
  node: StageGraphNode,
  highlight: MapViewProps['highlight'],
): boolean {
  if (highlight === 'all') return true;
  if (highlight === 'blockers') return node.counts.blocked > 0;
  if (highlight === 'deadlines') return node.hasDeadlines;
  if (highlight === 'decisions') return node.openDecisions > 0;
  if (highlight === 'reports') return node.reportCount > 0;
  return true;
}

function nodeRingColor(node: StageGraphNode): string {
  if (node.counts.blocked > 0) return 'var(--danger)';
  if (node.stage.status === 'done') return 'var(--ink)';
  if (node.stage.status === 'active' || node.isCurrent) return 'var(--accent)';
  return 'var(--line-control)';
}

function segmentColor(from: StageGraphNode, to: StageGraphNode): string {
  if (from.stage.status === 'done' && to.stage.status === 'done') return 'var(--ink)';
  if (to.counts.blocked > 0) return 'var(--danger)';
  if (
    from.stage.status === 'active' ||
    to.stage.status === 'active' ||
    to.counts.done > 0 ||
    to.counts.inProgress > 0
  ) {
    return 'var(--accent)';
  }
  return 'var(--line-control)';
}

const LEGEND_FOOTER_H = 34;

/**
 * Stage graph: release version bands, 0–100% completion trajectory curve,
 * aligned stacked task status bars, and clickable stage summary cards.
 */
export function StagesGraphView({
  data,
  changed,
  onlyChanged,
  highlight,
  selected,
  select,
  enterRequest,
  taskRequest,
  arrivedBySwitch,
  box,
  fullScreen,
  panelWidth,
  bar,
}: MapViewProps) {
  const reducedMotion = useReducedMotion();
  const decisionPanel = useDecisionParam();
  // Always store normalized lowercase version keys in filter state
  const [versionFilterKey, setVersionFilterKey] = useState<string | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);

  const layout = useMemo(
    () => computeStagesGraphLayout(data, versionFilterKey),
    [data, versionFilterKey],
  );
  const activeFilterKey = layout.activeVersionKey;

  // Clear filter on project switch
  useEffect(() => {
    setVersionFilterKey(null);
  }, [data.project.id]);

  // Clear stale version filter automatically when live data removes that version
  useEffect(() => {
    if (versionFilterKey !== null && activeFilterKey === null) {
      setVersionFilterKey(null);
    }
  }, [activeFilterKey, versionFilterKey]);

  // Clear stage selection if filtering hides the selected stage
  useEffect(() => {
    if (selected?.kind === 'stage' && !layout.nodes.some((n) => n.stage.id === selected.id)) {
      select(null);
    }
  }, [layout.nodes, select, selected]);

  // Use the exact same consistently filtered non-archived dataset as layout counts
  const changedStageIds = useMemo(() => {
    const set = new Set<string>();
    if (!changed.since) return set;
    for (const [stageId, stageItems] of layout.activeItemsByStage.entries()) {
      if (stageItems.some((item) => changed.itemIds?.has(item.id))) {
        set.add(stageId);
      }
    }
    for (const [stageId, rel] of layout.stageRelated.entries()) {
      if (rel.docs.some((d) => changed.docIds?.has(d.id))) set.add(stageId);
      if (rel.decisions.some((d) => changed.decisionIds?.has(d.id))) set.add(stageId);
    }
    return set;
  }, [
    changed.decisionIds,
    changed.docIds,
    changed.itemIds,
    changed.since,
    layout.activeItemsByStage,
    layout.stageRelated,
  ]);

  const selectedStageId = useMemo(() => {
    if (!selected) return null;
    if (selected.kind === 'stage') return selected.id;
    if (selected.kind === 'item') {
      return data.items.find((i) => !i.archivedAt && i.id === selected.id)?.stageId ?? null;
    }
    return null;
  }, [data.items, selected]);

  const canvasHeight = Math.max(220, box.height - LEGEND_FOOTER_H);
  const effectivePanelW = panelWidth || (decisionPanel.openId ? DECISION_PANEL_W : selected ? PANEL_W : 0);
  const visibleWidth =
    box.width > effectivePanelW + 160 ? box.width - effectivePanelW : box.width;

  const fitScale = useMemo(() => {
    if (box.width <= 0) return 1;
    const w = (visibleWidth - MAP_PAD_X * 2) / layout.width;
    const h = canvasHeight > 0 ? (canvasHeight - MAP_PAD_Y * 2) / layout.height : w;
    const s = Math.min(w, h);
    return Number(
      Math.max(MIN_MAP_ZOOM, fullScreen ? Math.min(EXPANDED_FIT_MAX, s) : Math.min(1, s)).toFixed(
        2,
      ),
    );
  }, [box.width, canvasHeight, fullScreen, layout.height, layout.width, visibleWidth]);

  const centeredX = (s: number) =>
    Math.max(MAP_PAD_X, Math.round((visibleWidth - layout.width * s) / 2));

  const camera = useMapCamera({
    viewportRef,
    fitScale,
    initialPan: { x: MAP_PAD_X, y: MAP_PAD_Y },
    reducedMotion,
    visibleCenter: () => ({ x: visibleWidth / 2, y: canvasHeight / 2 }),
  });
  const { pan, scale, autoCenter, setPan } = camera;

  // Reset displaced camera cleanly when switching project or changing the active version filter
  const prevScopeRef = useRef<string>(`${data.project.id}:${activeFilterKey ?? ''}`);
  useEffect(() => {
    const scope = `${data.project.id}:${activeFilterKey ?? ''}`;
    if (prevScopeRef.current !== scope) {
      prevScopeRef.current = scope;
      camera.reset();
    }
  }, [activeFilterKey, camera, data.project.id]);

  useEffect(() => {
    if (!autoCenter || box.width <= 0) return;
    const x = centeredX(scale);
    if (x !== pan.x || pan.y !== MAP_PAD_Y) setPan({ x, y: MAP_PAD_Y });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoCenter, box.width, layout.width, scale, visibleWidth]);

  const resetNormalSize = useCallback(() => {
    camera.jumpTo({ scale: 1, pan: { x: centeredX(1), y: MAP_PAD_Y } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box.width, layout.width, visibleWidth]);

  const fitToBox = useCallback(() => {
    const f = computeFitViewport({
      contentWidth: layout.width,
      contentHeight: layout.height,
      viewportWidth: Math.max(240, visibleWidth),
      viewportHeight: canvasHeight,
      padX: MAP_PAD_X,
      padY: MAP_PAD_Y,
      maxScale: EXPANDED_FIT_MAX,
      fallbackScale: fitScale,
    });
    camera.jumpTo({ scale: f.scale, pan: { x: f.x, y: f.y } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasHeight, fitScale, layout.height, layout.width, visibleWidth]);

  const centreOn = useCallback(
    (r: Box) => {
      const s = camera.viewRef.current.scale;
      camera.jumpTo({
        scale: s,
        pan: {
          x: Math.round(visibleWidth / 2 - (r.x + r.w / 2) * s),
          y: Math.min(MAP_PAD_Y, Math.round(canvasHeight / 2 - (r.y + r.h / 2) * s)),
        },
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canvasHeight, visibleWidth],
  );

  // Center on selected stage when arriving via view switch
  const arrivalRef = useRef(arrivedBySwitch);
  useEffect(() => {
    if (!arrivalRef.current || box.width <= 0) return;
    arrivalRef.current = false;
    const hit = selectedStageId
      ? layout.nodes.find((n) => n.stage.id === selectedStageId)
      : undefined;
    if (hit) centreOn(hit.col);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box.width]);

  // Handle both enterRequest and external taskRequest; reveal filtered-out target stage before consuming
  const pendingNavTaskIdRef = useRef<string | null>(null);
  const enterSeen = useRef(enterRequest);
  const taskSeen = useRef(taskRequest);
  useEffect(() => {
    let targetTaskId: string | null = pendingNavTaskIdRef.current;
    if (enterRequest && enterSeen.current !== enterRequest) {
      enterSeen.current = enterRequest;
      targetTaskId = enterRequest.id;
    } else if (taskRequest && taskSeen.current !== taskRequest) {
      taskSeen.current = taskRequest;
      targetTaskId = taskRequest.id;
    }
    if (!targetTaskId) return;
    const stageId = data.items.find((i) => !i.archivedAt && i.id === targetTaskId)?.stageId;
    if (!stageId) {
      pendingNavTaskIdRef.current = null;
      return;
    }
    const hit = layout.nodes.find((n) => n.stage.id === stageId);
    if (hit) {
      pendingNavTaskIdRef.current = null;
      centreOn(hit.col);
    } else if (activeFilterKey !== null) {
      // Reveal the hidden stage first, then center on next render
      pendingNavTaskIdRef.current = targetTaskId;
      setVersionFilterKey(null);
    } else {
      pendingNavTaskIdRef.current = null;
    }
  }, [activeFilterKey, centreOn, data.items, enterRequest, layout.nodes, taskRequest]);

  const onViewportClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!camera.takeClick()) return;
    if ((e.target as HTMLElement).closest('button, a, select, input, [data-map-card]')) return;
    if (selected) select(null);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isTypingTarget(e.target)) return;
    // Never hijack browser shortcuts (Cmd/Ctrl+F, Ctrl+0, Alt+Arrows, etc.)
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape' && selected) {
      e.preventDefault();
      select(null);
      return;
    }
    camera.onKey(e, { reset: resetNormalSize, fit: fitToBox });
  };

  const isDimmed = (node: StageGraphNode) => {
    if (!stageMatchesHighlight(node, highlight)) return true;
    if (onlyChanged && changed.since && !changedStageIds.has(node.stage.id)) return true;
    return false;
  };

  // Use dropdown when > 4 versions, long version labels, or narrow toolbar; always show while a filter is active
  const showVersionControl = layout.availableVersions.length >= 2 || activeFilterKey !== null;
  const useVersionSelect =
    layout.availableVersions.length > 4 ||
    layout.availableVersions.some((v) => v.label.length > 12) ||
    (box.width > 0 && box.width < 760);

  const leftControls = showVersionControl ? (
    useVersionSelect ? (
      <label className="inline-flex min-w-0 items-center gap-1.5 text-small" style={{ color: 'var(--mute)' }}>
        <Tag className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <select
          aria-label="Filter by release version"
          data-stages-version-select=""
          value={activeFilterKey ?? ''}
          onChange={(e) => setVersionFilterKey(e.target.value ? normalizeVersionKey(e.target.value) : null)}
          className="h-ctl-sm max-w-44 cursor-pointer truncate rounded-ctl border px-2 text-small font-semibold focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]"
          style={{
            borderColor: 'var(--line-control)',
            background: 'var(--bg)',
            color: 'var(--ink)',
          }}
        >
          <option value="">All versions ({layout.availableVersions.length})</option>
          {layout.availableVersions.map((ver) => (
            <option key={ver.key} value={ver.key}>
              {ver.label} ({ver.doneTasks}/{ver.totalTasks})
            </option>
          ))}
        </select>
      </label>
    ) : (
      <div
        role="group"
        aria-label="Filter by release version"
        data-stages-version-filter=""
        className="inline-flex max-w-full items-center gap-0.5 rounded-ctl border p-0.5"
        style={{ borderColor: 'var(--line)', background: 'var(--surface-2)' }}
      >
        <button
          type="button"
          data-version-chip="all"
          aria-pressed={activeFilterKey === null}
          onClick={() => setVersionFilterKey(null)}
          className={`h-6 cursor-pointer rounded-ctl px-2 text-small transition focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${
            activeFilterKey === null ? 'font-semibold' : 'font-normal'
          }`}
          style={
            activeFilterKey === null
              ? { background: 'var(--card)', color: 'var(--ink)' }
              : { color: 'var(--mute)' }
          }
        >
          All
        </button>
        {layout.availableVersions.map((ver) => {
          const on = activeFilterKey === ver.key;
          return (
            <button
              key={ver.key}
              type="button"
              data-version-chip={ver.label}
              aria-pressed={on}
              title={`${ver.label} · ${ver.doneTasks}/${ver.totalTasks} tasks done`}
              onClick={() => setVersionFilterKey(on ? null : ver.key)}
              className={`tabular h-6 max-w-28 cursor-pointer truncate rounded-ctl px-2 text-small transition focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${
                on ? 'font-semibold' : 'font-normal'
              }`}
              style={
                on
                  ? { background: 'var(--ink)', color: 'var(--bg)' }
                  : { color: 'var(--mute)' }
              }
            >
              {ver.label}
            </button>
          );
        })}
      </div>
    )
  ) : null;

  const summaryText =
    layout.totals.total > 0
      ? `${layout.totals.completedStages} of ${layout.totals.totalStages} stages done · ${layout.totals.done} of ${layout.totals.total} tasks (${layout.totals.percent}%)`
      : `${layout.totals.completedStages} of ${layout.totals.totalStages} stages done (${layout.totals.percent}%) · No tasks`;

  const activateStage = (e: React.MouseEvent<HTMLButtonElement>, stageId: string) => {
    e.stopPropagation();
    // Only suppress pointer clicks after a real drag; never suppress keyboard activation (detail === 0)
    if (e.detail > 0 && camera.dragged()) return;
    select({ kind: 'stage', id: stageId });
  };

  return (
    <>
      {bar.left && leftControls && createPortal(leftControls, bar.left)}
      {bar.right &&
        createPortal(
          <ZoomControls camera={camera} onReset={resetNormalSize} onFit={fitToBox} />,
          bar.right,
        )}

      <div
        className="flex min-w-0 flex-1 flex-col"
        style={{ height: fullScreen ? '100%' : box.height, backgroundColor: 'var(--bg)' }}
      >
        <div
          ref={viewportRef}
          tabIndex={0}
          role="region"
          aria-label="Stage status and versions graph"
          data-stages-graph=""
          onKeyDown={onKeyDown}
          onPointerDown={camera.pointer.onPointerDown}
          onPointerMove={camera.pointer.onPointerMove}
          onPointerUp={camera.pointer.onPointerUp}
          onPointerCancel={camera.pointer.onPointerCancel}
          onClick={onViewportClick}
          className="relative min-h-0 flex-1 cursor-grab select-none overflow-hidden focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[var(--accent)] active:cursor-grabbing"
          style={{ backgroundColor: 'var(--bg)' }}
        >
          <div
            className="map-plane absolute left-0 top-0 select-none"
            style={{
              width: layout.width,
              height: layout.height,
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
              transformOrigin: '0 0',
            }}
          >
            {/* Dedicated summary row above version rail — zero overlap with 100% node labels */}
            <div
              data-stages-graph-total=""
              className="tabular pointer-events-none absolute truncate text-right text-small font-semibold"
              style={{
                left: layout.chartLeft,
                top: layout.summaryY,
                width: layout.chartRight - layout.chartLeft,
                color: 'var(--mute)',
              }}
            >
              {summaryText}
            </div>

            {/* SVG Layer: Y-axis grid, version boundary hairlines, completion trajectory curve, and stage nodes */}
            <svg
              width={layout.width}
              height={layout.barTop + layout.barH + 8}
              className="pointer-events-none absolute left-0 top-0 overflow-visible"
              data-stages-graph-svg=""
              aria-hidden="true"
            >
              {layout.yTicks.map((tick) => (
                <g key={tick.pct}>
                  <line
                    x1={layout.chartLeft}
                    y1={tick.y}
                    x2={layout.chartRight}
                    y2={tick.y}
                    stroke={tick.pct === 0 ? 'var(--line-control)' : 'var(--line)'}
                    strokeWidth={1}
                    strokeDasharray={tick.pct === 50 ? '3 3' : undefined}
                  />
                  <text
                    x={layout.chartLeft - 8}
                    y={tick.y + 4}
                    textAnchor="end"
                    fill="var(--faint)"
                    className="tabular text-small"
                  >
                    {tick.pct}%
                  </text>
                </g>
              ))}

              {layout.boundaryXs.map((bx) => (
                <line
                  key={`bnd:${bx}`}
                  x1={bx}
                  y1={layout.versionRailY}
                  x2={bx}
                  y2={layout.barTop + layout.barH}
                  stroke="var(--line-control)"
                  strokeWidth={1}
                  strokeDasharray="3 3"
                  data-version-boundary={String(bx)}
                />
              ))}

              {layout.nodes.map((node) => {
                const dimmed = isDimmed(node);
                return (
                  <line
                    key={`stem:${node.stage.id}`}
                    x1={node.cx}
                    y1={node.cy + 7}
                    x2={node.cx}
                    y2={layout.barTop}
                    stroke="var(--line)"
                    strokeWidth={1}
                    opacity={dimmed ? 0.25 : 1}
                  />
                );
              })}

              {layout.nodes.slice(0, -1).map((from, i) => {
                const to = layout.nodes[i + 1]!;
                const dimmed = isDimmed(from) && isDimmed(to);
                return (
                  <line
                    key={`seg:${from.stage.id}:${to.stage.id}`}
                    x1={from.cx}
                    y1={from.cy}
                    x2={to.cx}
                    y2={to.cy}
                    stroke={segmentColor(from, to)}
                    strokeWidth={2}
                    opacity={dimmed ? 0.28 : 1}
                    data-trajectory-seg={`${from.stage.id}:${to.stage.id}`}
                  />
                );
              })}

              {layout.nodes.map((node) => {
                const dimmed = isDimmed(node);
                const isSelected = selectedStageId === node.stage.id;
                const ring = nodeRingColor(node);
                const filled = node.stage.status === 'done';
                return (
                  <g
                    key={`node:${node.stage.id}`}
                    opacity={dimmed ? 0.3 : 1}
                    data-stage-node={node.stage.id}
                  >
                    {isSelected && (
                      <circle
                        cx={node.cx}
                        cy={node.cy}
                        r={11}
                        fill="none"
                        stroke="var(--accent)"
                        strokeWidth={1.5}
                      />
                    )}
                    <circle
                      cx={node.cx}
                      cy={node.cy}
                      r={6.5}
                      fill={filled ? ring : 'var(--bg)'}
                      stroke={ring}
                      strokeWidth={2}
                    />
                    {node.stage.status === 'active' && !filled && (
                      <circle cx={node.cx} cy={node.cy} r={2.5} fill={ring} />
                    )}
                    <text
                      x={node.cx}
                      y={node.cy - 12}
                      textAnchor="middle"
                      fill={node.counts.blocked > 0 ? 'var(--danger)' : 'var(--ink)'}
                      className="tabular text-small font-bold"
                    >
                      {node.percent}%
                    </text>
                  </g>
                );
              })}
            </svg>

            {/* Release Version Bracket Rail */}
            {layout.versionBands.map((band) => {
              const bandTone = band.hasBlocked
                ? { borderColor: 'var(--danger)', color: 'var(--danger)', background: 'var(--danger-soft)' }
                : band.hasActive
                  ? { borderColor: 'var(--accent)', color: 'var(--accent)', background: 'var(--bg)' }
                  : band.allDone
                    ? { borderColor: 'var(--ink)', color: 'var(--ink)', background: 'var(--surface-2)' }
                    : { borderColor: 'var(--line-control)', color: 'var(--mute)', background: 'var(--bg)' };
              const tip = `${band.label} (${band.source === 'explicit' ? 'stage version' : 'detected from title'}) · ${band.doneTasks} of ${band.totalTasks} tasks done across ${band.stageCount} ${band.stageCount === 1 ? 'stage' : 'stages'}`;
              return (
                <div
                  key={`band:${band.key}:${band.startIdx}`}
                  data-version-band={band.label}
                  data-version-source={band.source}
                  title={tip}
                  className="absolute flex items-center justify-between gap-2 rounded-ctl border px-2 text-small"
                  style={{
                    left: band.x,
                    top: band.y,
                    width: band.w,
                    height: band.h,
                    borderStyle: band.source === 'inferred' ? 'dashed' : 'solid',
                    ...bandTone,
                  }}
                >
                  <span className="inline-flex min-w-0 items-center gap-1 font-bold">
                    <Tag className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="truncate">{band.label}</span>
                  </span>
                  <span className="tabular shrink-0 font-normal" style={{ color: 'var(--mute)' }}>
                    {band.totalTasks > 0 ? `${band.doneTasks}/${band.totalTasks}` : `${band.stageCount} stg`}
                  </span>
                </div>
              );
            })}

            {/* Per-stage clickable node hit targets, stacked status bars, and summary cards */}
            {layout.nodes.map((node) => {
              const dimmed = isDimmed(node);
              const isSelected = selectedStageId === node.stage.id;
              const stageChanged = changedStageIds.has(node.stage.id);
              const { done, inProgress, open, blocked, total } = node.counts;
              const pctOf = (n: number) => (total > 0 ? `${(n / total) * 100}%` : '0%');
              const barTitle =
                total > 0
                  ? `${node.stage.title}: ${done} done, ${inProgress} in progress, ${open} open, ${blocked} blocked`
                  : `${node.stage.title}: no tasks yet (${PHASE_WORD[node.stage.status]})`;

              return (
                <div key={node.stage.id}>
                  <button
                    type="button"
                    data-stage-point-btn={node.stage.id}
                    aria-label={`Phase ${node.phaseNumber} ${node.stage.title}: ${node.percent}% done${node.version ? `, ${node.version.label}` : ''}`}
                    title={`${node.stage.title}${node.version ? ` · ${node.version.label}` : ''} · ${node.percent}%${total > 0 ? ` (${done}/${total} tasks)` : ' (no tasks)'}`}
                    onClick={(e) => activateStage(e, node.stage.id)}
                    className="absolute h-6 w-6 -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full bg-transparent outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    style={{ left: node.cx, top: node.cy }}
                  />

                  <div
                    data-stage-bar={node.stage.id}
                    role="img"
                    aria-label={barTitle}
                    title={barTitle}
                    className="absolute flex overflow-hidden rounded-ctl border"
                    style={{
                      left: node.barBox.x,
                      top: node.barBox.y,
                      width: node.barBox.w,
                      height: node.barBox.h,
                      borderColor: 'var(--line-control)',
                      background: 'var(--surface-2)',
                      opacity: dimmed ? 0.3 : 1,
                    }}
                  >
                    {total > 0 ? (
                      <>
                        {done > 0 && (
                          <span
                            data-bar-seg="done"
                            style={{ width: pctOf(done), background: 'var(--ink)' }}
                          />
                        )}
                        {inProgress > 0 && (
                          <span
                            data-bar-seg="in_progress"
                            style={{ width: pctOf(inProgress), background: 'var(--accent)' }}
                          />
                        )}
                        {open > 0 && (
                          <span
                            data-bar-seg="open"
                            style={{ width: pctOf(open), background: 'var(--line-control)' }}
                          />
                        )}
                        {blocked > 0 && (
                          <span
                            data-bar-seg="blocked"
                            style={{ width: pctOf(blocked), background: 'var(--danger)' }}
                          />
                        )}
                      </>
                    ) : (
                      node.stage.status === 'done' && (
                        <span data-bar-seg="done" style={{ width: '100%', background: 'var(--ink)' }} />
                      )
                    )}
                  </div>

                  <button
                    type="button"
                    data-stage-card={node.stage.id}
                    data-stage-status={node.stage.status}
                    data-stage-version={node.version?.label ?? ''}
                    data-map-card=""
                    aria-pressed={isSelected}
                    onClick={(e) => activateStage(e, node.stage.id)}
                    className="absolute flex cursor-pointer flex-col justify-between rounded-box border p-3 text-left transition hover:border-[var(--accent)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                    style={{
                      left: node.cardBox.x,
                      top: node.cardBox.y,
                      width: node.cardBox.w,
                      height: node.cardBox.h,
                      borderColor: isSelected
                        ? 'var(--accent)'
                        : node.counts.blocked > 0
                          ? 'var(--danger)'
                          : 'var(--line-strong)',
                      background: 'var(--card)',
                      opacity: dimmed ? 0.32 : 1,
                    }}
                  >
                    <div className="min-w-0">
                      <div className="mb-1 flex min-w-0 items-center justify-between gap-1.5">
                        <span className="inline-flex min-w-0 items-center gap-1.5 text-small" style={{ color: 'var(--mute)' }}>
                          <PhaseMark status={node.stage.status} number={node.phaseNumber} />
                          <span className="truncate font-semibold">{PHASE_WORD[node.stage.status]}</span>
                          {stageChanged && changed.since && (
                            <ChangedMark title={changedSinceTooltip(changed.since)} />
                          )}
                        </span>
                        {node.version ? (
                          <span
                            data-stage-card-version={node.version.label}
                            title={
                              node.version.source === 'explicit'
                                ? `Version ${node.version.label}`
                                : `Version ${node.version.label} (detected from stage title)`
                            }
                            className="tabular max-w-20 shrink-0 truncate rounded-ctl border px-1.5 py-0.5 text-small font-semibold"
                            style={{
                              borderColor:
                                node.version.source === 'explicit'
                                  ? 'var(--line-control)'
                                  : 'var(--line-strong)',
                              borderStyle: node.version.source === 'inferred' ? 'dashed' : 'solid',
                              color: 'var(--ink)',
                              background: 'var(--surface-2)',
                            }}
                          >
                            {node.version.label}
                          </span>
                        ) : (
                          <span className="shrink-0 text-small" style={{ color: 'var(--faint)' }}>
                            —
                          </span>
                        )}
                      </div>

                      <div
                        className="line-clamp-2 text-body font-bold leading-snug"
                        style={{ color: 'var(--ink)' }}
                        title={node.stage.title}
                      >
                        {node.stage.title}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="tabular flex flex-wrap items-center gap-x-2 gap-y-0.5 text-small">
                        {total > 0 ? (
                          <>
                            <span className="font-semibold" style={{ color: 'var(--ink)' }}>
                              {done}/{total} done
                            </span>
                            {inProgress > 0 && (
                              <span className="font-semibold" style={{ color: 'var(--accent)' }}>
                                {inProgress} active
                              </span>
                            )}
                            {open > 0 && (
                              <span style={{ color: 'var(--mute)' }}>{open} open</span>
                            )}
                            {blocked > 0 && (
                              <span
                                className="inline-flex items-center gap-0.5 font-semibold"
                                style={{ color: 'var(--danger)' }}
                              >
                                <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                                {blocked}
                              </span>
                            )}
                          </>
                        ) : (
                          <span style={{ color: 'var(--faint)' }}>No tasks</span>
                        )}
                      </div>

                      <div
                        className="tabular flex items-center justify-between gap-2 border-t pt-1 text-small"
                        style={{ borderColor: 'var(--line)', color: 'var(--mute)' }}
                      >
                        <span className="inline-flex min-w-0 items-center gap-1 truncate">
                          {node.stage.targetDate ? (
                            <>
                              <Calendar className="h-3 w-3 shrink-0" aria-hidden="true" />
                              <span className="truncate">{formatShortDate(node.stage.targetDate)}</span>
                            </>
                          ) : (
                            <span>Phase {node.phaseNumber}</span>
                          )}
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-2">
                          {node.openDecisions > 0 && (
                            <span
                              className="inline-flex items-center gap-0.5 font-semibold"
                              style={{ color: 'var(--warn)' }}
                              title={`${node.openDecisions} open ${node.openDecisions === 1 ? 'decision' : 'decisions'}`}
                            >
                              <CircleHelp className="h-3 w-3" aria-hidden="true" />
                              {node.openDecisions}
                            </span>
                          )}
                          {node.reportCount > 0 && (
                            <span
                              className="inline-flex items-center gap-0.5"
                              title={`${node.reportCount} ${node.reportCount === 1 ? 'report' : 'reports'}`}
                            >
                              <FileText className="h-3 w-3" aria-hidden="true" />
                              {node.reportCount}
                            </span>
                          )}
                        </span>
                      </div>
                    </div>
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* Fixed quiet legend strip outside the transformed canvas so text stays crisp at any zoom and wraps cleanly */}
        <div
          data-stages-graph-legend=""
          className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t px-3 py-1.5 text-small"
          style={{ borderColor: 'var(--line)', background: 'var(--card)', color: 'var(--mute)' }}
        >
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-ctl" style={{ background: 'var(--ink)' }} />
            Done
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-ctl" style={{ background: 'var(--accent)' }} />
            In progress
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-ctl" style={{ background: 'var(--line-control)' }} />
            Open
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-ctl" style={{ background: 'var(--danger)' }} />
            Blocked
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-2.5 w-4 rounded-ctl border"
              style={{ borderColor: 'var(--line-control)' }}
            />
            Stage version
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-2.5 w-4 rounded-ctl border border-dashed"
              style={{ borderColor: 'var(--line-control)' }}
            />
            Detected from title
          </span>
        </div>
      </div>
    </>
  );
}
