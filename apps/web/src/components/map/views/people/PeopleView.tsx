import { useCallback, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Check, Circle, CircleHelp, Clock, MessageSquare } from 'lucide-react';
import { ChangedMark } from '../../../Marks';
import { PersonMark } from '../../../PersonMark';
import { changedSinceTooltip } from '../../../../lib/changes';
import { agentsInWorkspace } from '../../../../lib/people';
import { useWorkspace } from '../../../../state/workspace';
import { computeFitViewport, MIN_MAP_ZOOM } from '../../../../lib/mapZoom';
import { useDecisionParam } from '../../../../lib/decisionDetails';
import { useReducedMotion } from '../../../../lib/useReducedMotion';
import { isTypingTarget, useMapCamera, ZoomControls } from '../../camera';
import { DECISION_PANEL_W, EXPANDED_FIT_MAX, MAP_PAD_X, MAP_PAD_Y, PANEL_W } from '../../ui';
import type { MapItem, MapViewProps } from '../../types';
import { computePeopleLayout, HUB_H, OWNER, peopleModel, type Box, type Hub, type RowPlace } from './peopleLayout';

export const PEOPLE_HELP =
  'You and each agent named on a task: what each one holds (in progress, open, done), what you asked of it, and the notes waiting between them, counted by direction. A task belongs to its assignee, or to whoever claimed it. Click a task to open it beside the map; click a note row to open its task at the note. Drag to move, Ctrl + wheel or + / - / 0 / F to zoom. Archived tasks are left out.';

/** The plane's selector for one row, by its key. */
const rowSelector = (key: string) => `[data-people-row="${key.replace(/"/g, '\\"')}"]`;

/** People: the owner and each agent as hubs, their tasks around them, the notes waiting between them. */
export function PeopleView({
  data,
  changed,
  onlyChanged,
  selected,
  select,
  enterRequest,
  arrivedBySwitch,
  box,
  fullScreen,
  bar,
}: MapViewProps) {
  const reducedMotion = useReducedMotion();
  const decisionPanel = useDecisionParam();
  const { data: workspaceData } = useWorkspace();
  const workspaceAgentHandles = useMemo(
    () => new Set(agentsInWorkspace(workspaceData).map((a) => a.handle)),
    [workspaceData],
  );
  const model = useMemo(
    () => peopleModel(data, workspaceAgentHandles),
    [data, workspaceAgentHandles],
  );
  const layout = useMemo(() => computePeopleLayout(model), [model]);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const selectedTaskId = selected?.kind === 'item' ? selected.id : null;

  const mapHeight = box.height;
  const fitScale = useMemo(() => {
    if (box.width <= 0) return 1;
    // The whole map, legend included, fits the box when it opens
    const w = (box.width - MAP_PAD_X * 2) / layout.width;
    const h = mapHeight > 0 ? (mapHeight - MAP_PAD_Y * 2) / layout.height : w;
    const s = Math.min(w, h);
    return Number(Math.max(MIN_MAP_ZOOM, fullScreen ? Math.min(EXPANDED_FIT_MAX, s) : Math.min(1, s)).toFixed(2));
  }, [box.width, fullScreen, layout.width, layout.height, mapHeight]);
  const centeredX = (s: number) => Math.max(MAP_PAD_X, Math.round((box.width - layout.width * s) / 2));
  const camera = useMapCamera({
    viewportRef,
    fitScale,
    initialPan: { x: MAP_PAD_X, y: MAP_PAD_Y },
    reducedMotion,
    visibleCenter: () => ({ x: box.width / 2, y: mapHeight / 2 }),
  });
  const { pan, scale, autoCenter, setPan } = camera;
  // Until the person moves it, the map sits in the middle across, at the top
  useEffect(() => {
    if (!autoCenter || box.width <= 0) return;
    const x = centeredX(scale);
    if (x !== pan.x || pan.y !== MAP_PAD_Y) setPan({ x, y: MAP_PAD_Y });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoCenter, box.width, layout.width, scale]);

  const resetNormalSize = useCallback(() => {
    camera.jumpTo({ scale: 1, pan: { x: centeredX(1), y: MAP_PAD_Y } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box.width, layout.width]);
  const fitToBox = useCallback(() => {
    const f = computeFitViewport({
      contentWidth: layout.width,
      contentHeight: layout.height,
      viewportWidth: box.width,
      viewportHeight: mapHeight,
      padX: MAP_PAD_X,
      padY: MAP_PAD_Y,
      maxScale: EXPANDED_FIT_MAX,
      fallbackScale: fitScale,
    });
    camera.jumpTo({ scale: f.scale, pan: { x: f.x, y: f.y } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box.width, fitScale, layout, mapHeight]);

  /** Brings a box to the middle of what the person sees (left of the panel), at the same zoom. */
  const centreOn = useCallback(
    (r: Box) => {
      const s = camera.viewRef.current.scale;
      const panelW = decisionPanel.openId ? DECISION_PANEL_W : selected ? PANEL_W : 0;
      const right = box.width > panelW + 120 ? box.width - panelW : box.width;
      camera.jumpTo({
        scale: s,
        pan: {
          x: Math.round(right / 2 - (r.x + r.w / 2) * s),
          y: Math.min(MAP_PAD_Y, Math.round(mapHeight / 2 - (r.y + r.h / 2) * s)),
        },
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [box.width, decisionPanel.openId, mapHeight, selected],
  );
  const firstRowOf = (taskId: string) => layout.rows.find((r) => r.item.id === taskId);

  // Switched to from another view: the selected task comes to the middle, once the box is measured
  const arrivalRef = useRef(arrivedBySwitch);
  useEffect(() => {
    if (!arrivalRef.current || box.width <= 0) return;
    arrivalRef.current = false;
    const row = selectedTaskId ? firstRowOf(selectedTaskId) : undefined;
    if (row) centreOn(row.box);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box.width]);
  // A task opened from inside the panel: the view goes to its row
  const enterSeen = useRef(enterRequest);
  useEffect(() => {
    if (!enterRequest || enterSeen.current === enterRequest) return;
    enterSeen.current = enterRequest;
    const row = firstRowOf(enterRequest.id);
    if (row) centreOn(row.box);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enterRequest]);

  // A note row opens its task and, once the panel shows it, the thread at that note
  const noteToShow = useRef<string | null>(null);
  useEffect(() => {
    const noteId = noteToShow.current;
    if (!noteId || !selectedTaskId) return;
    const show = () => {
      const el = document.querySelector<HTMLElement>(`aside[data-panel-kind="item"] [data-comment="${noteId}"]`);
      if (!el) return false;
      noteToShow.current = null;
      if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center' });
      return true;
    };
    if (show()) return;
    const timer = window.setTimeout(show, 60);
    return () => window.clearTimeout(timer);
  });
  const openRow = (row: RowPlace) => {
    noteToShow.current = row.firstNoteId ?? null;
    select({ kind: 'item', id: row.item.id });
  };

  const onViewportClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!camera.takeClick()) return;
    if ((e.target as HTMLElement).closest('button, a, [data-map-card]')) return;
    select(null);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isTypingTarget(e.target)) return;
    camera.onKey(e, { reset: resetNormalSize, fit: fitToBox });
  };

  const isChanged = (id: string) => Boolean(changed.since && changed.itemIds?.has(id));
  const hubFor = (key: string) => model.hubs.find((h) => h.key === key);

  const statusIcon = (item: MapItem) =>
    item.status === 'done' ? (
      <Check className="h-3.5 w-3.5 shrink-0 text-[var(--ok)]" aria-hidden="true" />
    ) : item.kind === 'blocker' || item.status === 'blocked' ? (
      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--danger)]" aria-hidden="true" />
    ) : item.status === 'in_progress' ? (
      <Clock className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
    ) : (
      <Circle className="h-3 w-3 shrink-0 text-[var(--faint)]" aria-hidden="true" />
    );
  /** The phase, short: its first part before a dot ("M5 · Ship Readiness" → "M5"); whole in the tooltip. */
  const stageTitle = (item: MapItem) => data.stages.find((s) => s.id === item.stageId)?.title.split(' · ')[0];

  const renderRow = (row: RowPlace) => {
    const { item } = row;
    const isNote = row.count !== undefined;
    const isSelected = selectedTaskId === item.id;
    const blocked = item.status !== 'done' && (item.kind === 'blocker' || item.status === 'blocked');
    const tail = isNote ? `${row.count} ${row.count === 1 ? 'note' : 'notes'}` : stageTitle(item);
    const phase = data.stages.find((s) => s.id === item.stageId)?.title;
    const label = isNote ? `${item.title}: ${tail} waiting` : item.title;
    return (
      <div
        key={row.key}
        role="group"
        aria-label={label}
        data-people-row={row.key}
        data-plan-pick={`task:${item.id}`}
        data-map-card=""
        data-selected={isSelected ? '' : undefined}
        data-waits-on-owner={row.waitsOnOwner ? String(row.waitsOnOwner) : undefined}
        onClick={() => {
          if (!camera.dragged()) openRow(row);
        }}
        className="absolute flex cursor-pointer items-center border-t-2 hover:border-[var(--accent)]"
        style={{
          left: row.box.x,
          top: row.box.y,
          width: row.box.w,
          height: row.box.h,
          opacity: onlyChanged && !isChanged(item.id) ? 0.28 : 1,
          background: 'var(--card)',
          borderTopColor: blocked ? 'var(--danger)' : item.status === 'done' ? 'var(--line-strong)' : 'var(--ink)',
          boxShadow: isSelected ? '0 0 0 2px var(--accent)' : 'inset 0 0 0 1px var(--line)',
        }}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            openRow(row);
          }}
          title={`${item.title}${phase ? ` · ${phase}` : ''} · click to open${isNote ? ' at the note' : ''}`}
          className={`flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 px-1.5 text-left text-small ${
            item.status === 'done' ? 'font-normal text-[var(--mute)]' : 'font-semibold'
          }`}
        >
          {statusIcon(item)}
          {isChanged(item.id) && <ChangedMark title={changedSinceTooltip(changed.since!)} />}
          <span className="min-w-0 flex-1 truncate">{item.title}</span>
          {tail && <span className="shrink-0 font-normal text-[var(--faint)]">{tail}</span>}
        </button>
      </div>
    );
  };

  const renderHub = (hub: Hub, b: Box) => {
    const isOwner = hub.key === OWNER;
    const waits = model.openDecisions.length;
    return (
      <div
        key={`hub:${hub.key}`}
        role="group"
        aria-label={hub.name}
        data-people-hub={hub.key}
        className="absolute flex flex-col gap-1 border-t-2 px-2.5 py-2"
        style={{
          left: b.x,
          top: b.y,
          width: b.w,
          height: HUB_H,
          background: 'var(--card)',
          borderTopColor: 'var(--ink)',
          boxShadow: 'inset 0 0 0 1px var(--line-strong)',
        }}
      >
        <div className="flex items-center gap-2">
          <PersonMark name={hub.raw} agent={hub.agent || undefined} label={hub.name} size="md" />
          <span className="truncate text-lead font-bold">{hub.name}</span>
          <span className="ml-auto shrink-0 text-small text-[var(--mute)]">{hub.agent ? 'agent (AI)' : 'person'}</span>
        </div>
        <div className="tabular flex flex-wrap items-center gap-x-2.5 text-small font-semibold" data-people-counts={hub.key}>
          <span data-count-kind="in-progress">{hub.inProgress} in progress</span>
          <span data-count-kind="open">{hub.open} open</span>
          <span data-count-kind="done">{hub.done} done</span>
          {isOwner && waits > 0 && (
            <button
              type="button"
              onClick={() => decisionPanel.open(model.openDecisions[0]!.id)}
              title={`${waits} ${waits === 1 ? 'decision waits' : 'decisions wait'} on you · click to open`}
              data-plan-pick={`decision:${model.openDecisions[0]!.id}`}
              data-people-decisions=""
              className="inline-flex cursor-pointer items-center gap-1 font-semibold text-[var(--warn)] hover:underline"
            >
              <CircleHelp className="h-3.5 w-3.5" aria-hidden="true" />
              {waits} {waits === 1 ? 'decision waits' : 'decisions wait'}
            </button>
          )}
        </div>
        {isOwner && model.decisionsAsked > 0 && (
          <div className="tabular text-small text-[var(--mute)]">
            {model.decisionsAsked} {model.decisionsAsked === 1 ? 'decision' : 'decisions'} asked · {model.answeredByOwner} answered in person
          </div>
        )}
        {hub.done > 0 && (
          <div className="flex min-h-0 flex-wrap gap-0.5 overflow-hidden" title={`${hub.done} done`} aria-hidden="true">
            {Array.from({ length: hub.done }, (_, n) => (
              <span key={n} className="inline-block h-2 w-2 shrink-0" style={{ background: 'var(--line-control)' }} />
            ))}
          </div>
        )}
      </div>
    );
  };

  const wireStroke = { asked: 'var(--ink)', notes: 'var(--ink)', owner: 'var(--warn)' } as const;
  const hasNotesBetween = layout.wires.some((w) => w.kind === 'notes');
  const hasOwnerWait = layout.wires.some((w) => w.kind === 'owner');
  const silent = model.hubs.filter((h) => h.key !== OWNER && h.notDone.length + h.done === 0);

  return (
    <>
      {bar.right && createPortal(<ZoomControls camera={camera} onReset={resetNormalSize} onFit={fitToBox} />, bar.right)}
      <div
        ref={viewportRef}
        tabIndex={0}
        role="region"
        aria-label="People map"
        data-people-view=""
        onPointerDown={camera.pointer.onPointerDown}
        onPointerMove={camera.pointer.onPointerMove}
        onPointerUp={camera.pointer.onPointerUp}
        onPointerCancel={camera.pointer.onPointerCancel}
        onClick={onViewportClick}
        onKeyDown={onKeyDown}
        className="relative min-w-0 flex-1 cursor-grab overflow-hidden focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[var(--accent)] active:cursor-grabbing"
        style={{ height: fullScreen ? '100%' : mapHeight, backgroundColor: 'var(--bg)' }}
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
          <svg className="pointer-events-none absolute inset-0 overflow-visible" width={layout.width} height={layout.height} aria-hidden="true">
            <defs>
              {(['asked', 'notes', 'owner'] as const).map((k) => (
                <marker key={k} id={`people-arrow-${k}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                  <path d="M0,0 L8,4 L0,8 z" style={{ fill: wireStroke[k] }} />
                </marker>
              ))}
            </defs>
            {layout.wires.map((w) => (
              <path
                key={w.key}
                d={w.d}
                data-people-wire={w.kind}
                fill="none"
                strokeWidth={w.kind === 'owner' ? 2 : 1.5}
                strokeDasharray={w.kind === 'notes' ? '4 3' : undefined}
                markerEnd={`url(#people-arrow-${w.kind})`}
                style={{ stroke: wireStroke[w.kind] }}
              />
            ))}
          </svg>

          {layout.hubs.map((p) => renderHub(p.hub, p.box))}

          {layout.headings.map((h) => (
            <div
              key={h.key}
              data-people-heading={h.key}
              className="absolute flex items-center gap-1.5 truncate text-small font-semibold text-[var(--mute)]"
              style={{ left: h.box.x, top: h.box.y, width: h.box.w, height: h.box.h }}
            >
              {h.flow && <MessageSquare className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
              <span className="truncate">{h.text}</span>
              {h.flow && (
                <span className="tabular shrink-0">
                  <b className="text-[var(--ink)]">{h.flow.count}</b> on {h.flow.tasks.length} {h.flow.tasks.length === 1 ? 'task' : 'tasks'}
                </span>
              )}
            </div>
          ))}

          {layout.rows.map(renderRow)}

          {layout.more.map((m) => (
            <div
              key={m.key}
              className="absolute flex items-center px-1.5 text-small text-[var(--faint)]"
              style={{ left: m.box.x, top: m.box.y, width: m.box.w, height: m.box.h }}
            >
              {m.text}
            </div>
          ))}

          {layout.wires
            .filter((w) => w.label && w.labelAt)
            .map((w) => (
              <span
                key={`label:${w.key}`}
                data-people-badge={w.kind}
                className="tabular absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap px-1.5 py-0.5 text-small font-semibold"
                style={{
                  left: w.labelAt!.x,
                  top: w.labelAt!.y,
                  background: w.kind === 'owner' ? 'var(--warn)' : w.kind === 'notes' ? 'var(--ink)' : 'var(--card)',
                  color: w.kind === 'asked' ? 'var(--ink)' : 'var(--card)',
                  boxShadow: w.kind === 'asked' ? 'inset 0 0 0 1px var(--line-strong)' : undefined,
                }}
              >
                {w.label}
              </span>
            ))}

          <div
            className="absolute flex items-center gap-4 whitespace-nowrap text-small text-[var(--mute)]"
            style={{ left: 0, top: layout.legendY }}
            data-people-legend=""
          >
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-0 w-5 border-t-2" style={{ borderTopColor: 'var(--ink)' }} />
              you asked for it
            </span>
            {hasNotesBetween && (
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-0 w-5 border-t-2 border-dashed" style={{ borderTopColor: 'var(--ink)' }} />
                notes waiting between them
              </span>
            )}
            {hasOwnerWait && (
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-0 w-5 border-t-2" style={{ borderTopColor: 'var(--warn)' }} />
                waits on you
              </span>
            )}
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2 w-2" style={{ background: 'var(--line-control)' }} />
              done
            </span>
            {silent.length > 0 && (
              <span>
                {silent.map((h) => hubFor(h.key)?.name).join(', ')} {silent.length === 1 ? 'holds' : 'hold'} no task here
              </span>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
