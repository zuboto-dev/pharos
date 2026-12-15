import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CircleHelp, FileText } from 'lucide-react';
import { computeFitViewport, MIN_MAP_ZOOM } from '../../../../lib/mapZoom';
import { useDecisionParam } from '../../../../lib/decisionDetails';
import { useReducedMotion } from '../../../../lib/useReducedMotion';
import { isTypingTarget, useMapCamera, ZoomControls } from '../../camera';
import { DECISION_PANEL_W, EXPANDED_FIT_MAX, MAP_PAD_X, MAP_PAD_Y, PANEL_W } from '../../ui';
import type { MapItem, MapViewProps } from '../../types';
import {
  AXIS_H,
  computeTimelineLayout,
  dayLabel,
  HOUR_W,
  LABEL_W,
  NO_STAGE,
  pickKey,
  refId,
  refTitle,
  resolveLocalTimeZone,
  timelineModel,
  whenLabel,
  type Box,
  type DayKey,
  type PlacedMark,
  type ThingRef,
} from './timelineLayout';

export const TIMELINE_HELP =
  'When things were done and when they are due, one lane per stage, in local time. Busy recent days are shown by the hour; click a day to show it by the hour or as one column. A done date with no hour is a bar across the day. Tasks not done with no due date sit in the column on the right. Click a mark to open it. Drag to move, Ctrl + wheel or + / - / 0 / F to zoom. Archived tasks are left out.';

/** How often today's line moves. */
const NOW_TICK_MS = 60_000;

function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), NOW_TICK_MS);
    return () => window.clearInterval(t);
  }, []);
  return now;
}

const STATUS_WORD: Record<MapItem['status'], string> = {
  done: 'done',
  in_progress: 'in progress',
  open: 'open',
  blocked: 'blocked',
};

/** Timeline: tasks, reports and decisions on a date line in local time, one lane per stage. */
export function TimelineView({
  data,
  changed,
  onlyChanged,
  selected,
  select,
  openReport,
  enterRequest,
  arrivedBySwitch,
  box,
  fullScreen,
  bar,
}: MapViewProps) {
  const reducedMotion = useReducedMotion();
  const decisionPanel = useDecisionParam();
  const now = useNow();
  const [override, setOverride] = useState<ReadonlyMap<DayKey, boolean>>(() => new Map());
  const timeZone = resolveLocalTimeZone();
  const model = useMemo(() => timelineModel(data, timeZone), [data, timeZone]);
  const selectedId = decisionPanel.openId ?? (selected ? selected.id : null);
  // The minute matters for today's line only; the rest is worked out again when the day changes
  const nowMinute = Math.floor(now.getTime() / NOW_TICK_MS);
  const layout = useMemo(
    () => computeTimelineLayout(model, { now, override, keepVisible: selectedId ?? undefined, timeZone }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [model, override, selectedId, nowMinute, timeZone],
  );
  const viewportRef = useRef<HTMLDivElement | null>(null);

  const mapHeight = box.height;
  const fitScale = useMemo(() => {
    if (box.width <= 0) return 1;
    const w = (box.width - MAP_PAD_X * 2) / layout.width;
    const h = mapHeight > 0 ? (mapHeight - MAP_PAD_Y * 2) / layout.height : w;
    const s = Math.min(w, h);
    return Number(Math.max(MIN_MAP_ZOOM, fullScreen ? Math.min(EXPANDED_FIT_MAX, s) : Math.min(1, s)).toFixed(2));
  }, [box.width, fullScreen, layout.width, layout.height, mapHeight]);
  const camera = useMapCamera({
    viewportRef,
    fitScale,
    initialPan: { x: MAP_PAD_X, y: MAP_PAD_Y },
    reducedMotion,
    visibleCenter: () => ({ x: box.width / 2, y: mapHeight / 2 }),
  });

  const resetNormalSize = useCallback(() => {
    camera.jumpTo({ scale: 1, pan: { x: MAP_PAD_X, y: MAP_PAD_Y } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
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
  /** Where a thing is drawn: its mark, its bar, or its square in the side column. */
  const placeOf = (id: string): Box | undefined =>
    layout.marks.find((m) => refId(m.mark.ref) === id)?.box ??
    layout.bars.find((b) => b.bar.item.id === id)?.box ??
    layout.lanes.flatMap((l) => l.undated).find((u) => u.item.id === id)?.box;

  // Switched to from another view: the selection comes to the middle, once the box is measured
  const arrivalRef = useRef(arrivedBySwitch);
  useEffect(() => {
    if (!arrivalRef.current || box.width <= 0) return;
    arrivalRef.current = false;
    const place = selectedId ? placeOf(selectedId) : undefined;
    if (place) centreOn(place);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box.width]);
  // A task opened from inside the panel: the view goes to it
  const enterSeen = useRef(enterRequest);
  useEffect(() => {
    if (!enterRequest || enterSeen.current === enterRequest) return;
    enterSeen.current = enterRequest;
    const place = placeOf(enterRequest.id);
    if (place) centreOn(place);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enterRequest]);

  const open = (ref: ThingRef) => {
    if (ref.kind === 'task') select({ kind: 'item', id: ref.item.id });
    else if (ref.kind === 'report') openReport(ref.doc.id);
    else decisionPanel.open(ref.decision.id);
  };
  const toggleDay = (day: DayKey, split: boolean) =>
    setOverride((prev) => {
      const next = new Map(prev);
      next.set(day, !split);
      return next;
    });

  const onViewportClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!camera.takeClick()) return;
    if ((e.target as HTMLElement).closest('button, a, [data-map-card]')) return;
    select(null);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isTypingTarget(e.target)) return;
    camera.onKey(e, { reset: resetNormalSize, fit: fitToBox });
  };

  const isChanged = (ref: ThingRef) =>
    Boolean(
      changed.since &&
        (ref.kind === 'task'
          ? changed.itemIds?.has(ref.item.id)
          : ref.kind === 'report'
            ? changed.docIds?.has(ref.doc.id)
            : changed.decisionIds?.has(ref.decision.id)),
    );
  const dim = (ref: ThingRef) => (onlyChanged && !isChanged(ref) ? 0.28 : 1);
  const ring = (id: string) => (selectedId === id ? '0 0 0 2px var(--accent)' : undefined);

  const tipOf = (pm: PlacedMark) => {
    const { mark } = pm;
    const title = refTitle(mark.ref);
    if (mark.ref.kind === 'task') {
      const when = whenLabel(mark.at);
      return mark.kind === 'done'
        ? `${title} · done ${when} · click to open`
        : `${title} · due ${when} · ${STATUS_WORD[mark.ref.item.status]} · click to open`;
    }
    if (mark.ref.kind === 'report') return `${title} · report, last changed ${whenLabel(mark.at)} · click to open`;
    const d = mark.ref.decision;
    return `${title} · decision${d.status === 'open' ? (d.dueDate ? `, due ${whenLabel(mark.at)}` : ', waits on you') : `, ${d.status} ${whenLabel(mark.at)}`} · click to open`;
  };

  /** One square mark (a task) or one small icon (a report or decision). */
  const renderMark = (pm: PlacedMark) => {
    const { mark, box: b } = pm;
    const id = refId(mark.ref);
    const common = {
      key: mark.key,
      type: 'button' as const,
      title: tipOf(pm),
      'aria-label': tipOf(pm),
      'data-plan-pick': pickKey(mark.ref),
      'data-map-card': '',
      'data-timeline-mark': mark.kind,
      'data-selected': selectedId === id ? '' : undefined,
      onClick: (e: React.MouseEvent) => {
        e.stopPropagation();
        if (!camera.dragged()) open(mark.ref);
      },
    };
    const place = { left: b.x, top: b.y, width: b.w, height: b.h, opacity: dim(mark.ref) };
    if (mark.ref.kind === 'task') {
      const item = mark.ref.item;
      const tone =
        item.status === 'blocked' || item.kind === 'blocker'
          ? 'var(--danger)'
          : item.status === 'in_progress'
            ? 'var(--accent)'
            : 'var(--ink)';
      return (
        <button
          {...common}
          className="absolute cursor-pointer hover:opacity-80"
          style={
            mark.kind === 'done'
              ? { ...place, background: 'var(--mute)', boxShadow: ring(id) }
              : {
                  ...place,
                  background: 'var(--card)',
                  boxShadow: [`inset 0 0 0 1.5px ${tone}`, ring(id)].filter(Boolean).join(', '),
                }
          }
        />
      );
    }
    const Icon = mark.ref.kind === 'report' ? FileText : CircleHelp;
    const tone = mark.ref.kind === 'decision' && mark.ref.decision.status === 'open' ? 'var(--warn)' : 'var(--mute)';
    return (
      <button
        {...common}
        className="absolute grid cursor-pointer place-items-center rounded-full hover:text-[var(--accent)]"
        style={{ ...place, color: tone, boxShadow: ring(id) }}
      >
        <Icon className="h-2.5 w-2.5" aria-hidden="true" />
      </button>
    );
  };

  const lastLane = layout.lanes[layout.lanes.length - 1];
  const linesBottom = lastLane ? lastLane.y + lastLane.h : AXIS_H;

  /** Day labels on the axis: each split day, and a day column when there is room since the last. */
  const dayHeads = useMemo(() => {
    const out: { key: string; x: number; w: number; text: string; name: string; day?: DayKey; split?: boolean; fold?: string }[] = [];
    let lastEnd = -Infinity;
    for (const c of layout.columns) {
      if (c.kind === 'hours') {
        out.push({ key: c.day, x: c.x, w: c.w, text: dayLabel(c.day, true), name: dayLabel(c.day, true), day: c.day, split: true });
        lastEnd = c.x + 64;
      } else if (c.kind === 'day') {
        // Every day can be clicked; its date shows when there is room since the last one
        const room = c.x >= lastEnd;
        out.push({ key: c.day, x: c.x, w: c.w, text: room ? dayLabel(c.day) : '', name: dayLabel(c.day), day: c.day, split: false });
        if (room) lastEnd = c.x + 48;
      } else {
        out.push({ key: `fold:${c.from}`, x: c.x, w: c.w, text: `${c.days} days`, name: '', fold: `${dayLabel(c.from)} to ${dayLabel(c.to)}: nothing dated` });
      }
    }
    return out;
  }, [layout.columns]);

  return (
    <>
      {bar.right && createPortal(<ZoomControls camera={camera} onReset={resetNormalSize} onFit={fitToBox} />, bar.right)}
      <div
        ref={viewportRef}
        tabIndex={0}
        role="region"
        aria-label="Timeline map"
        data-timeline-view=""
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
            transform: `translate(${camera.pan.x}px, ${camera.pan.y}px) scale(${camera.scale})`,
            transformOrigin: '0 0',
          }}
        >
          <svg className="pointer-events-none absolute inset-0 overflow-visible" width={layout.width} height={layout.height} aria-hidden="true">
            {layout.columns.map((c) =>
              c.kind === 'hours' ? (
                <g key={`grid:${c.day}`}>
                  <line x1={c.x} y1={0} x2={c.x} y2={linesBottom} style={{ stroke: 'var(--line-strong)' }} />
                  {[6, 12, 18].map((h) => (
                    <line key={h} x1={c.x + h * HOUR_W} y1={AXIS_H - 22} x2={c.x + h * HOUR_W} y2={linesBottom} style={{ stroke: 'var(--line)' }} />
                  ))}
                  <line x1={c.x + c.w} y1={0} x2={c.x + c.w} y2={linesBottom} style={{ stroke: 'var(--line-strong)' }} />
                </g>
              ) : c.kind === 'fold' ? (
                <rect key={`grid:fold:${c.from}`} x={c.x + 4} y={AXIS_H} width={c.w - 8} height={linesBottom - AXIS_H} style={{ fill: 'var(--surface-2)' }} />
              ) : (
                <line key={`grid:${c.day}`} x1={c.x} y1={AXIS_H - 22} x2={c.x} y2={linesBottom} style={{ stroke: 'var(--line)' }} />
              ),
            )}
            {layout.lanes.map((l) => (
              <line key={`lane:${l.lane.key}`} x1={0} y1={l.y} x2={layout.width} y2={l.y} style={{ stroke: 'var(--line)' }} />
            ))}
            <line x1={LABEL_W} y1={0} x2={LABEL_W} y2={linesBottom} style={{ stroke: 'var(--line-strong)' }} />
            <line
              data-timeline-today=""
              x1={layout.today.x}
              y1={AXIS_H - 28}
              x2={layout.today.x}
              y2={linesBottom}
              strokeWidth={1.5}
              style={{ stroke: 'var(--accent)' }}
            />
          </svg>

          {dayHeads.map((h) =>
            h.day ? (
              <button
                key={h.key}
                type="button"
                data-timeline-day={h.day}
                data-split={h.split ? '' : undefined}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleDay(h.day!, h.split!);
                }}
                title={h.split ? `${h.name} · click to show as one column` : `${h.name} · click to show by the hour`}
                aria-label={h.split ? `${h.name}, by the hour` : h.name}
                className={`absolute h-4 cursor-pointer overflow-visible whitespace-nowrap text-left text-small hover:text-[var(--accent)] ${h.split ? 'font-bold' : 'font-semibold'}`}
                style={{ left: h.x, top: 4, width: h.w }}
              >
                <span className="pointer-events-none pl-0.5">{h.text}</span>
              </button>
            ) : (
              <span
                key={h.key}
                title={h.fold}
                data-timeline-fold=""
                className="absolute whitespace-nowrap px-0.5 text-small text-[var(--faint)]"
                style={{ left: h.x + 2, top: AXIS_H - 44 }}
              >
                {h.text}
              </span>
            ),
          )}
          {layout.columns
            .filter((c) => c.kind === 'hours')
            .flatMap((c) =>
              (
                [
                  [6, '6 am'],
                  [12, 'noon'],
                  [18, '6 pm'],
                ] as const
              ).map(([h, text]) => (
                <span
                  key={`${c.kind === 'hours' ? c.day : ''}:${h}`}
                  className="absolute -translate-x-1/2 whitespace-nowrap text-small text-[var(--faint)]"
                  style={{ left: c.x + h * HOUR_W, top: AXIS_H - 44 }}
                >
                  {text}
                </span>
              )),
            )}
          {layout.axisMarks.map((m) => (
            <span
              key={m.key}
              data-timeline-axis={m.kind}
              title={`${m.kind === 'due' ? 'due' : 'stage target'} ${dayLabel(m.day)}`}
              className={`absolute h-2 w-2 ${m.kind === 'target' ? 'rotate-45' : ''}`}
              style={{
                left: m.x - 4,
                top: AXIS_H - 12,
                background: 'var(--card)',
                boxShadow: `inset 0 0 0 1.5px ${m.kind === 'target' ? 'var(--ink)' : 'var(--mute)'}`,
              }}
            />
          ))}
          <span
            data-timeline-now=""
            className="absolute whitespace-nowrap px-1 text-small font-semibold text-[var(--accent)]"
            style={{ left: layout.today.x + 3, top: AXIS_H - 28, background: 'var(--bg)' }}
          >
            {layout.today.label}
          </span>
          {layout.sideX !== undefined && (
            <span className="absolute whitespace-nowrap text-small font-semibold" style={{ left: layout.sideX, top: 4 }}>
              Not done, no due date
            </span>
          )}

          {layout.lanes.map((l) => (
            <div
              key={`head:${l.lane.key}`}
              data-timeline-lane={l.lane.key}
              className="absolute flex flex-col gap-0.5 overflow-hidden px-2 py-2"
              style={{ left: 0, top: l.y, width: LABEL_W - 8, height: l.h }}
            >
              <b className="truncate text-small font-semibold" title={l.lane.title}>
                {l.lane.title}
              </b>
              <span className="tabular text-small text-[var(--mute)]">
                {l.lane.key === NO_STAGE && l.lane.total === 0 ? 'reports and decisions' : `${l.lane.done}/${l.lane.total} done`}
              </span>
            </div>
          ))}

          {layout.lanes.map(
            (l) =>
              l.target && (
                <span
                  key={`target:${l.lane.key}`}
                  data-timeline-target={l.lane.key}
                  title={`${l.lane.title} · target ${dayLabel(l.lane.target!)}`}
                  className="absolute rotate-45"
                  style={{ left: l.target.x + 1, top: l.target.y + 1, width: l.target.w - 2, height: l.target.h - 2, background: 'var(--card)', boxShadow: 'inset 0 0 0 1.5px var(--ink)' }}
                />
              ),
          )}

          {layout.bars.map(({ bar: b, box: r }) => {
            const ref: ThingRef = { kind: 'task', item: b.item };
            return (
              <button
                key={b.key}
                type="button"
                title={`${b.item.title} · done ${dayLabel(b.day)} (no hour) · click to open`}
                aria-label={`${b.item.title} · done ${dayLabel(b.day)}`}
                data-plan-pick={`task:${b.item.id}`}
                data-map-card=""
                data-timeline-bar=""
                data-selected={selectedId === b.item.id ? '' : undefined}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!camera.dragged()) open(ref);
                }}
                className="absolute cursor-pointer hover:opacity-100"
                style={{ left: r.x, top: r.y, width: r.w, height: r.h, background: 'var(--mute)', opacity: dim(ref) * 0.55, boxShadow: ring(b.item.id) }}
              />
            );
          })}

          {layout.marks.map(renderMark)}

          {layout.overflow.map((o) =>
            o.hour || o.bars ? (
              <span
                key={o.key}
                data-timeline-more=""
                title={o.bars ? `${o.hidden} more done on ${dayLabel(o.day)}` : `${o.hidden} more in this hour`}
                className="tabular absolute text-center text-small font-semibold"
                style={{ left: o.box.x, top: o.box.y, width: o.box.w, height: o.box.h }}
              >
                + {o.hidden}
              </span>
            ) : (
              <button
                key={o.key}
                type="button"
                data-timeline-more=""
                title={`${o.hidden} more on ${dayLabel(o.day)} · click to show the day by the hour`}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleDay(o.day, false);
                }}
                className="tabular absolute cursor-pointer text-center text-small font-semibold hover:text-[var(--accent)]"
                style={{ left: o.box.x, top: o.box.y, width: o.box.w, height: o.box.h }}
              >
                + {o.hidden}
              </button>
            ),
          )}

          {layout.lanes.flatMap((l) =>
            l.undated.map(({ item, box: r }) => {
              const ref: ThingRef = { kind: 'task', item };
              const tone = item.status === 'blocked' || item.kind === 'blocker' ? 'var(--danger)' : item.status === 'in_progress' ? 'var(--accent)' : undefined;
              return (
                <button
                  key={`undated:${item.id}`}
                  type="button"
                  title={`${item.title} · ${STATUS_WORD[item.status]}, no due date · click to open`}
                  aria-label={`${item.title} · ${STATUS_WORD[item.status]}, no due date`}
                  data-plan-pick={`task:${item.id}`}
                  data-map-card=""
                  data-timeline-undated={l.lane.key}
                  data-selected={selectedId === item.id ? '' : undefined}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!camera.dragged()) open(ref);
                  }}
                  className="absolute cursor-pointer"
                  style={{
                    left: r.x,
                    top: r.y,
                    width: r.w,
                    height: r.h,
                    opacity: dim(ref),
                    background: tone ?? 'var(--card)',
                    boxShadow: [tone ? undefined : 'inset 0 0 0 1.5px var(--ink)', ring(item.id)].filter(Boolean).join(', ') || undefined,
                  }}
                />
              );
            }),
          )}
          {layout.lanes.map(
            (l) =>
              l.undatedLabel && (
                <span
                  key={`undated-count:${l.lane.key}`}
                  className="tabular absolute text-small text-[var(--mute)]"
                  style={{ left: l.undatedLabel.x, top: l.undatedLabel.y }}
                >
                  {l.lane.undated.length} {l.lane.undated.length === 1 ? 'task' : 'tasks'}
                </span>
              ),
          )}

          <div
            className="absolute flex items-center gap-4 whitespace-nowrap text-small text-[var(--mute)]"
            style={{ left: LABEL_W, top: layout.legendY }}
            data-timeline-legend=""
          >
            <span className="inline-flex items-center gap-1.5">
              <i className="inline-block h-2 w-2" style={{ background: 'var(--mute)' }} />
              done (hour known)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i className="inline-block h-1 w-4 opacity-50" style={{ background: 'var(--mute)' }} />
              done that day (no hour)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i className="inline-block h-2 w-2" style={{ background: 'var(--card)', boxShadow: 'inset 0 0 0 1.5px var(--ink)' }} />
              due or not done
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i className="inline-block h-2 w-2" style={{ background: 'var(--danger)' }} />
              blocked
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i className="inline-block h-2 w-2" style={{ background: 'var(--accent)' }} />
              in progress
            </span>
            <span className="inline-flex items-center gap-1.5">
              <FileText className="h-3 w-3" aria-hidden="true" />
              report
            </span>
            <span className="inline-flex items-center gap-1.5">
              <CircleHelp className="h-3 w-3" aria-hidden="true" />
              decision
            </span>
            <span className="inline-flex items-center gap-1.5">
              <i className="inline-block h-2 w-2 rotate-45" style={{ background: 'var(--card)', boxShadow: 'inset 0 0 0 1.5px var(--ink)' }} />
              stage target
            </span>
            <span className="inline-flex items-center gap-1.5" title={`Time zone: ${timeZone}`}>
              <i className="inline-block h-3 w-0.5" style={{ background: 'var(--accent)' }} />
              now (local time)
            </span>
          </div>
        </div>
      </div>
    </>
  );
}
