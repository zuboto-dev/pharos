import { useCallback, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { CircleHelp, File, Files, FileText, Image } from 'lucide-react';
import type { DecisionStatus } from '@pharos/schema';
import { ChangedMark } from '../../../Marks';
import { STATUS_WORD } from '../../../TaskDetails';
import { changedSinceTooltip } from '../../../../lib/changes';
import { useDecisionParam } from '../../../../lib/decisionDetails';
import { computeFitViewport, MIN_MAP_ZOOM } from '../../../../lib/mapZoom';
import { useReducedMotion } from '../../../../lib/useReducedMotion';
import { isTypingTarget, useMapCamera, ZoomControls } from '../../camera';
import type { MapDecision, MapItem, MapViewProps } from '../../types';
import { DECISION_PANEL_W, EXPANDED_FIT_MAX, MAP_PAD_X, MAP_PAD_Y, PANEL_W } from '../../ui';
import { computeEvidenceLayout, EV, taskTone, type EvidenceRow, type EvidenceTone, type Rect } from './evidenceLayout';

export const EVIDENCE_HELP =
  'One row per report: the tasks that point to it, the report, the decision it backs and the files it cites. Click any of them to open it.';

/** A decision's state in plain words; only an open one waits on the owner. */
const DECISION_WORD: Record<DecisionStatus, string> = {
  open: 'waits on you',
  decided: 'answered',
  deferred: 'put off',
  declined: 'declined',
};

const SQUARE_LOOK: Record<EvidenceTone, React.CSSProperties> = {
  open: { border: '1px solid var(--ink)', background: 'var(--card)' },
  progress: { background: 'var(--accent)' },
  done: { background: 'var(--mute)' },
  blocked: { background: 'var(--danger)' },
};

/** The first fit stops shrinking here so titles stay readable; F fits everything. */
const READABLE_FIT = 0.7;

const CLICKABLE = 'button, a, input, textarea, select, [data-map-card]';

/** Evidence: reports with the tasks behind them, the decisions they back and the files they cite. */
export function EvidenceView({
  data,
  changed,
  onlyChanged,
  selected,
  select,
  openReport,
  openDecision,
  arrivedBySwitch,
  box,
  fullScreen,
  bar,
}: MapViewProps) {
  const layout = useMemo(() => computeEvidenceLayout(data), [data]);
  const decisionPanel = useDecisionParam();
  const reducedMotion = useReducedMotion();
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const boxW = box.width;
  const boxH = box.height;

  // As wide as the box allows (at most 100%), smaller so more rows show, never below a readable size
  const fitScale = useMemo(() => {
    if (boxW <= 0) return 1;
    const widthFit = (boxW - MAP_PAD_X * 2) / layout.width;
    const heightFit = boxH > 0 ? Math.max(READABLE_FIT, (boxH - MAP_PAD_Y * 2) / layout.height) : 1;
    const s = Math.min(fullScreen ? EXPANDED_FIT_MAX : 1, widthFit, heightFit);
    return Number(Math.max(MIN_MAP_ZOOM, s).toFixed(2));
  }, [boxH, boxW, fullScreen, layout.height, layout.width]);
  const centreRef = useRef(() => ({ x: boxW / 2, y: boxH / 2 }));
  centreRef.current = () => ({ x: boxW / 2, y: boxH / 2 });
  const camera = useMapCamera({
    viewportRef,
    fitScale,
    initialPan: { x: MAP_PAD_X, y: MAP_PAD_Y },
    reducedMotion,
    visibleCenter: () => centreRef.current(),
  });
  const { pan, scale, autoCenter, setPan, viewRef } = camera;

  // Placed by itself until the person moves it: centred across, from the top
  useEffect(() => {
    if (boxW <= 0 || !autoCenter) return;
    setPan((prev) => {
      const x = Math.max(MAP_PAD_X, Math.round((boxW - layout.width * scale) / 2));
      const y = MAP_PAD_Y;
      return prev.x === x && prev.y === y ? prev : { x, y };
    });
  }, [autoCenter, boxW, layout.width, scale, setPan]);
  // Entering or leaving full screen places the map again
  const fullSeen = useRef(fullScreen);
  useEffect(() => {
    if (fullSeen.current === fullScreen) return;
    fullSeen.current = fullScreen;
    camera.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullScreen]);

  const selectedKey = openDecision
    ? `decision:${openDecision.id}`
    : selected?.kind === 'item'
      ? `task:${selected.id}`
      : selected?.kind === 'decision'
        ? `decision:${selected.id}`
        : selected?.kind === 'file'
          ? `file:${selected.id}`
          : null;

  // Switched to from another view: the selection comes to the middle of what is in sight (same zoom)
  const arrivalRef = useRef(arrivedBySwitch);
  useEffect(() => {
    if (!arrivalRef.current || boxW <= 0) return;
    arrivalRef.current = false;
    const r = selectedKey ? layout.rects.get(selectedKey) : undefined;
    if (!r) return;
    const s = viewRef.current.scale;
    const panelW = openDecision ? DECISION_PANEL_W : selected ? PANEL_W : 0;
    const right = boxW > panelW + 120 ? boxW - panelW : boxW;
    camera.jumpTo({
      scale: s,
      pan: {
        x: Math.round(right / 2 - (r.x + r.w / 2) * s),
        y: Math.min(MAP_PAD_Y, Math.round(boxH / 2 - (r.y + r.h / 2) * s)),
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxW]);

  const resetNormalSize = useCallback(() => {
    camera.jumpTo({ scale: 1, pan: { x: Math.max(MAP_PAD_X, Math.round((boxW - layout.width) / 2)), y: MAP_PAD_Y } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxW, layout.width]);
  const fitToBox = useCallback(() => {
    const f = computeFitViewport({
      contentWidth: layout.width,
      contentHeight: layout.height,
      viewportWidth: boxW,
      viewportHeight: boxH,
      padX: MAP_PAD_X,
      padY: MAP_PAD_Y,
      maxScale: EXPANDED_FIT_MAX,
      fallbackScale: fitScale,
    });
    camera.jumpTo({ scale: f.scale, pan: { x: f.x, y: f.y } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxH, boxW, fitScale, layout.height, layout.width]);

  const onViewportClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!camera.takeClick()) return;
    if ((e.target as HTMLElement).closest(CLICKABLE)) return;
    select(null);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isTypingTarget(e.target)) return;
    camera.stopMove();
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    camera.onKey(e, { reset: resetNormalSize, fit: fitToBox });
  };
  /** A click that was not the end of a drag opens the thing. */
  const opener = (open: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!camera.dragged()) open();
  };

  // "Changed" in the bar: rows with nothing changed step back
  const changedReport = (id?: string) => Boolean(id && changed.since && changed.docIds?.has(id));
  const changedDecision = (id?: string) => Boolean(id && changed.since && changed.decisionIds?.has(id));
  const rowDimmed = (row: EvidenceRow) =>
    onlyChanged && !changedReport(row.reportId) && !changedDecision(row.decision?.id);
  const mark = (on: boolean) => (on && changed.since ? <ChangedMark title={changedSinceTooltip(changed.since)} /> : null);

  const outline = (key: string): React.CSSProperties =>
    key === selectedKey ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 1px var(--accent)' } : {};
  const at = (r: Rect): React.CSSProperties => ({ left: r.x, top: r.y, width: r.w, height: r.h });
  const ROW =
    'absolute flex cursor-pointer items-center gap-1.5 border border-t-2 px-1.5 text-left text-small font-semibold transition-[border-color] duration-150 ease-out hover:border-[var(--accent)]';

  const renderTasks = (row: EvidenceRow) => {
    if (!row.report) return null;
    if (row.tasks.length === 0) {
      return (
        <span
          className="absolute text-right text-small text-[var(--faint)]"
          style={{ left: EV.taskX, top: row.y, width: EV.repX - 14 - EV.taskX, lineHeight: `${EV.rowH}px` }}
        >
          no task
        </span>
      );
    }
    const shown = row.tasks.slice(0, EV.squaresMax);
    const more = row.tasks.length - shown.length;
    return (
      <>
        {shown.map((t) => renderSquare(t, row))}
        {more > 0 && (
          <span
            className="absolute text-right text-small text-[var(--faint)]"
            style={{
              left: EV.taskX,
              top: row.y,
              width: EV.repX - 14 - EV.square - EV.squaresMax * (EV.square + EV.squareGap) - EV.taskX,
              lineHeight: `${EV.rowH}px`,
            }}
            title={`${more} more tasks point to this report`}
          >
            +{more}
          </span>
        )}
      </>
    );
  };
  const renderSquare = (t: MapItem, row: EvidenceRow) => {
    const key = `task:${t.id}`;
    // A task pointing to two reports sits on both rows (its first one is where a switch brings it)
    const k = row.tasks.indexOf(t);
    const x = EV.repX - 14 - EV.square - k * (EV.square + EV.squareGap);
    const y = row.y + (EV.rowH - EV.square) / 2;
    const label = `Task, ${STATUS_WORD[t.status].toLowerCase()}: ${t.title}`;
    return (
      <button
        key={`${row.key}:${t.id}`}
        type="button"
        data-plan-pick={key}
        data-evidence-task={t.id}
        data-map-card=""
        title={label}
        aria-label={label}
        onClick={opener(() => select({ kind: 'item', id: t.id }))}
        className="absolute cursor-pointer p-0"
        style={{
          left: x,
          top: y,
          width: EV.square,
          height: EV.square,
          ...SQUARE_LOOK[taskTone(t)],
          outline: key === selectedKey ? '2px solid var(--accent)' : undefined,
          outlineOffset: 1,
        }}
      />
    );
  };

  const renderReport = (row: EvidenceRow) => {
    if (row.report) {
      const doc = row.report;
      const key = `report:${doc.id}`;
      const folder = doc.folder.split('/').filter(Boolean).pop() ?? '';
      const draft = doc.certainty === 'draft';
      return (
        <button
          key={`r:${row.key}`}
          type="button"
          data-plan-pick={key}
          data-evidence-report={doc.id}
          data-map-card=""
          title={`${doc.title} · click to open`}
          aria-label={`Report: ${doc.title}`}
          onClick={opener(() => openReport(doc.id))}
          className={ROW}
          style={{
            ...at({ x: EV.repX, y: row.y, w: EV.repW, h: EV.rowH }),
            background: 'var(--card)',
            borderColor: 'var(--line)',
            borderTopColor: 'var(--ink)',
            borderTopStyle: draft ? 'dashed' : 'solid',
            ...outline(key),
          }}
        >
          <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{doc.title}</span>
          {mark(changedReport(doc.id))}
          {folder && <span className="shrink-0 font-normal text-[var(--faint)]">{folder}</span>}
        </button>
      );
    }
    if (row.sameReport) {
      return (
        <span
          key={`r:${row.key}`}
          className="absolute truncate text-small text-[var(--faint)]"
          style={{ left: EV.repX + 20, top: row.y, width: EV.repW - 20, lineHeight: `${EV.rowH}px` }}
        >
          same report, another decision
        </span>
      );
    }
    return (
      <span
        key={`r:${row.key}`}
        data-evidence-empty="report"
        className="absolute flex items-center border-t-2 border-dashed px-1.5 text-small text-[var(--faint)]"
        style={{ ...at({ x: EV.repX, y: row.y, w: EV.repW, h: EV.rowH }), borderColor: 'var(--line-strong)' }}
      >
        no report behind this decision
      </span>
    );
  };

  const renderDecision = (row: EvidenceRow) => {
    if (!row.decision) {
      return (
        <span
          key={`d:${row.key}`}
          data-evidence-empty="decision"
          className="absolute flex items-center border-t-2 border-dashed px-1.5 text-small text-[var(--faint)]"
          style={{ ...at({ x: EV.decX, y: row.y, w: EV.decW, h: EV.rowH }), borderColor: 'var(--line-strong)' }}
        >
          no decision
        </span>
      );
    }
    const dec: MapDecision = row.decision;
    const key = `decision:${dec.id}`;
    const waiting = dec.status === 'open';
    const word = DECISION_WORD[dec.status];
    return (
      <button
        key={`d:${row.key}`}
        type="button"
        data-plan-pick={key}
        data-evidence-decision={dec.id}
        data-map-card=""
        title={`${dec.title} · click to open`}
        aria-label={`Decision, ${word}: ${dec.title}`}
        onClick={opener(() => decisionPanel.open(dec.id))}
        className={ROW}
        style={{
          ...at({ x: EV.decX, y: row.y, w: EV.decW, h: EV.rowH }),
          background: 'var(--card)',
          borderColor: 'var(--line)',
          borderTopColor: waiting ? 'var(--warn)' : 'var(--line-strong)',
          ...outline(key),
        }}
      >
        <CircleHelp
          className="h-3.5 w-3.5 shrink-0"
          style={{ color: waiting ? 'var(--warn)' : 'var(--mute)' }}
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1 truncate">{dec.title}</span>
        {mark(changedDecision(dec.id))}
        <span
          data-decision-state={dec.status}
          className={`shrink-0 ${waiting ? 'font-semibold' : 'font-normal'}`}
          style={{ color: waiting ? 'var(--warn)' : 'var(--faint)' }}
        >
          {word}
        </span>
      </button>
    );
  };

  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const groupLabel = (g: 'backed' | 'unbacked', n: number) =>
    g === 'backed'
      ? `${plural(n, 'report backs', 'reports back')} a decision`
      : `${plural(n, 'report backs', 'reports back')} no decision`;

  const head = (x: number, icon: React.ReactNode, word: string, n?: number) => (
    <div
      className="absolute flex items-center gap-1.5 text-small font-semibold text-[var(--mute)]"
      style={{ left: x, top: 0, height: EV.headH }}
    >
      {icon}
      {word}
      {n !== undefined && <span className="tabular text-[var(--ink)]">{n}</span>}
    </div>
  );

  const c = layout.counts;
  const wireEnd = EV.decX + EV.decW;
  return (
    <>
      {bar.right && createPortal(<ZoomControls camera={camera} onReset={resetNormalSize} onFit={fitToBox} />, bar.right)}
      <div
        ref={viewportRef}
        tabIndex={0}
        role="region"
        aria-label="Evidence map"
        data-evidence-map=""
        onPointerDown={camera.pointer.onPointerDown}
        onPointerMove={camera.pointer.onPointerMove}
        onPointerUp={camera.pointer.onPointerUp}
        onPointerCancel={camera.pointer.onPointerCancel}
        onClick={onViewportClick}
        onKeyDown={onKeyDown}
        className="relative min-w-0 flex-1 cursor-grab overflow-hidden focus:outline-none focus:ring-2 focus:ring-inset focus:ring-[var(--accent)] active:cursor-grabbing"
        style={{ height: fullScreen ? '100%' : boxH, backgroundColor: 'var(--bg)' }}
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
          <svg
            className="pointer-events-none absolute left-0 top-0"
            width={layout.width}
            height={layout.height}
            aria-hidden="true"
          >
            <defs>
              <marker id="ev-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                <path d="M0,0 L8,4 L0,8 z" style={{ fill: 'var(--line-control)' }} />
              </marker>
            </defs>
            {layout.rows.map((row) => {
              const cy = row.y + EV.rowH / 2;
              const dim = rowDimmed(row) ? 0.35 : 1;
              return (
                <g key={`w:${row.key}`} opacity={dim}>
                  {row.report && row.tasks.length > 0 && (
                    <line x1={EV.repX - 10} y1={cy} x2={EV.repX} y2={cy} style={{ stroke: 'var(--ink)' }} />
                  )}
                  {row.decision && row.reportId && (
                    <line x1={EV.repX + EV.repW} y1={cy} x2={EV.decX} y2={cy} style={{ stroke: 'var(--line-control)' }} />
                  )}
                </g>
              );
            })}
            {layout.files.map((n) =>
              n.fromY.map((fy, k) => {
                const ty = n.y + EV.fileH / 2;
                const mx = (wireEnd + EV.fileX) / 2;
                return (
                  <path
                    key={`f:${n.file.id}:${k}`}
                    data-evidence-wire={n.file.id}
                    d={`M${wireEnd},${fy} C${mx},${fy} ${mx},${ty} ${EV.fileX - 2},${ty}`}
                    fill="none"
                    strokeWidth={1.25}
                    markerEnd="url(#ev-arrow)"
                    style={{ stroke: 'var(--line-strong)' }}
                  />
                );
              }),
            )}
            {layout.moreFiles &&
              layout.moreFiles.fromY.map((fy, k) => {
                const ty = layout.moreFiles!.y + EV.fileH / 2;
                const mx = (wireEnd + EV.fileX) / 2;
                return (
                  <path
                    key={`more:${k}`}
                    data-evidence-wire="more"
                    d={`M${wireEnd},${fy} C${mx},${fy} ${mx},${ty} ${EV.fileX - 2},${ty}`}
                    fill="none"
                    strokeWidth={1.25}
                    strokeDasharray="3 3"
                    markerEnd="url(#ev-arrow)"
                    style={{ stroke: 'var(--line-strong)' }}
                  />
                );
              })}
          </svg>

          {head(EV.taskX, null, 'Tasks')}
          {head(EV.repX, <FileText className="h-3.5 w-3.5" aria-hidden="true" />, 'Report', c.reports)}
          {head(EV.decX, <CircleHelp className="h-3.5 w-3.5" aria-hidden="true" />, 'Decision it backs', c.decisions)}
          {head(EV.fileX, <File className="h-3.5 w-3.5" aria-hidden="true" />, 'Files it cites', c.files)}

          {layout.labels.map((l) => (
            <div
              key={l.group}
              role="heading"
              aria-level={3}
              data-evidence-group={l.group}
              className="absolute flex items-end pb-1 text-small font-semibold text-[var(--ink)]"
              style={{ left: EV.repX, top: l.y, height: EV.groupH }}
            >
              {groupLabel(l.group, l.count)}
            </div>
          ))}

          {layout.rows.map((row) => (
            <div
              key={row.key}
              data-evidence-row={row.group}
              className="absolute left-0 top-0"
              style={{ opacity: rowDimmed(row) ? 0.35 : 1 }}
            >
              {renderTasks(row)}
              {renderReport(row)}
              {renderDecision(row)}
            </div>
          ))}

          {layout.files.map((n) => {
            const key = `file:${n.file.id}`;
            const r = layout.rects.get(key)!;
            const parts = [
              plural(n.reports, 'report', 'reports'),
              n.decisions > 0 ? plural(n.decisions, 'decision', 'decisions') : '',
              n.tasks > 0 ? plural(n.tasks, 'task', 'tasks') : '',
            ].filter(Boolean);
            const Icon = n.file.fileType === 'image' ? Image : File;
            return (
              <button
                key={key}
                type="button"
                data-plan-pick={key}
                data-evidence-file={n.file.id}
                data-map-card=""
                title={`${n.file.name} · click to open`}
                aria-label={`File: ${n.file.name}`}
                onClick={opener(() => select({ kind: 'file', id: n.file.id }))}
                className="absolute flex cursor-pointer flex-col justify-center gap-0.5 border border-t-2 px-1.5 text-left transition-[border-color] duration-150 ease-out hover:border-[var(--accent)]"
                style={{
                  ...at(r),
                  background: 'var(--card)',
                  borderColor: 'var(--line)',
                  borderTopColor: 'var(--line-control)',
                  ...outline(key),
                }}
              >
                <span className="flex min-w-0 items-center gap-1.5 text-small font-semibold">
                  <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                  <span className="min-w-0 truncate">{n.file.name}</span>
                </span>
                <span className="truncate pl-5 text-small font-normal text-[var(--faint)]">cited by {parts.join(' · ')}</span>
              </button>
            );
          })}

          {layout.moreFiles && (
            <div
              data-evidence-more-files={layout.moreFiles.count}
              title={`${layout.moreFiles.count} more cited files, all in Sources`}
              className="absolute flex flex-col justify-center gap-0.5 border-t-2 border-dashed px-1.5"
              style={{
                ...at({ x: EV.fileX, y: layout.moreFiles.y, w: EV.fileW, h: EV.fileH }),
                borderColor: 'var(--line-control)',
              }}
            >
              <span className="flex min-w-0 items-center gap-1.5 text-small font-semibold">
                <Files className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                <span className="min-w-0 truncate">{plural(layout.moreFiles.count, 'more file', 'more files')}</span>
              </span>
              <span className="truncate pl-5 text-small font-normal text-[var(--faint)]">
                cited by {plural(layout.moreFiles.reports, 'report', 'reports')}
              </span>
            </div>
          )}

          <div
            data-evidence-footer=""
            className="absolute text-small text-[var(--faint)]"
            style={{ left: EV.fileX, top: layout.footerY, width: EV.fileW }}
          >
            <span className="font-semibold text-[var(--ink)]">
              {c.reportsCitingNoFile} of {c.reports}
            </span>{' '}
            {c.reportsCitingNoFile === 1 ? 'report cites' : 'reports cite'} no file ·{' '}
            <span className="font-semibold text-[var(--ink)]">{c.reportsWithNoTask}</span>{' '}
            {c.reportsWithNoTask === 1 ? 'has' : 'have'} no task pointing to {c.reportsWithNoTask === 1 ? 'it' : 'them'}
          </div>
        </div>
      </div>
    </>
  );
}
