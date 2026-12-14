import { useCallback, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { CircleAlert, FileText, LayoutDashboard } from 'lucide-react';
import { changedSinceTooltip } from '../../../../lib/changes';
import { useDecisionParam } from '../../../../lib/decisionDetails';
import { computeFitViewport, MIN_MAP_ZOOM } from '../../../../lib/mapZoom';
import { formatShortDate } from '../../../../lib/theme';
import { useReducedMotion } from '../../../../lib/useReducedMotion';
import { useOptionalWorkspace } from '../../../../state/workspace';
import { isTypingTarget, useMapCamera, ZoomControls } from '../../camera';
import { DECISION_PANEL_W, EXPANDED_FIT_MAX, MAP_PAD_X, MAP_PAD_Y, PANEL_W } from '../../ui';
import type { MapSelection, MapViewProps } from '../../types';
import { BoardDrawing, BoardLegend } from './BoardDrawing';
import { layoutBoard, parseBoardFromDocument, resolveBoard, BOARD_TOP, type BoardRef, type BoardTone } from './board';

export const BOARD_HELP =
  'A board an agent drew for this project. Each box that points to a task, decision, report or file shows its state now: a report opens its page, a task, decision or file opens beside the map; the other boxes are the agent\'s own words. A dashed box points to something that is no longer in this project. Drag to move; Ctrl + wheel, pinch, or + / - / 0 / F zoom.';

/** The selection key a box carries (`task:<id>`, …), for the outline. */
function selectionKey(selected: MapSelection | null, openDecisionId?: string): string | null {
  if (openDecisionId) return `decision:${openDecisionId}`;
  if (!selected) return null;
  if (selected.kind === 'item') return `task:${selected.id}`;
  if (selected.kind === 'decision') return `decision:${selected.id}`;
  if (selected.kind === 'file') return `file:${selected.id}`;
  return null;
}

/** A board made by an agent, drawn on the map: `docId` is the report that carries it. */
export function BoardView({
  docId,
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
  panelWidth,
  bar,
}: MapViewProps & { docId: string }) {
  const workspace = useOptionalWorkspace();
  const doc = data.documents.find((d) => d.id === docId);
  useEffect(() => {
    if (
      doc?.htmlOmitted &&
      !doc.html &&
      !doc.boardJson &&
      workspace?.connectionMode === 'server'
    ) {
      void workspace.loadDocumentHtml(doc.id);
    }
  }, [doc?.id, doc?.htmlOmitted, doc?.html, doc?.boardJson, workspace]);
  const parsed = useMemo(() => (doc ? parseBoardFromDocument(doc) : null), [doc]);
  const board = parsed?.ok ? parsed.board : null;
  const stageNames = useMemo(
    () => new Map(data.stages.map((s) => [s.id, s.title.split(' · ')[0]!.trim()])),
    [data.stages],
  );
  const nodes = useMemo(() => (board ? resolveBoard(board, { ...data, stageNames }) : []), [board, data, stageNames]);
  const layout = useMemo(() => (board ? layoutBoard(board) : { width: 1, height: 1, boxes: new Map() }), [board]);
  const decisionPanel = useDecisionParam();
  const reducedMotion = useReducedMotion();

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

  // Until the person moves it, the board sits centred across, at the top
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

  const selectedKey = selectionKey(selected, openDecision?.id);

  // Switched to from another view: the selected thing, when it is on the board, comes to the middle
  const arrivalRef = useRef(arrivedBySwitch);
  useEffect(() => {
    if (!arrivalRef.current || box.width <= 0) return;
    arrivalRef.current = false;
    const r = nodes.find((n) => n.pick && n.pick === selectedKey);
    const b = r ? layout.boxes.get(r.node.id) : undefined;
    if (!b) return;
    const s = viewRef.current.scale;
    const panelW = openDecision ? DECISION_PANEL_W : PANEL_W;
    const right = box.width > panelW + 120 ? box.width - panelW : box.width;
    camera.jumpTo({
      scale: s,
      pan: { x: Math.round(right / 2 - (b.x + b.w / 2) * s), y: Math.min(MAP_PAD_Y, Math.round(box.height / 2 - (b.y + b.h / 2) * s)) },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box.width]);

  const open = (ref: BoardRef) => {
    if (ref.kind === 'task') select({ kind: 'item', id: ref.id });
    else if (ref.kind === 'report') openReport(ref.id);
    else if (ref.kind === 'file') select({ kind: 'file', id: ref.id });
    else decisionPanel.open(ref.id);
  };

  const changedKey = (key: string) => {
    if (!changed.since) return false;
    const at = key.indexOf(':');
    const kind = key.slice(0, at);
    const id = key.slice(at + 1);
    if (kind === 'task') return Boolean(changed.itemIds?.has(id));
    if (kind === 'report') return Boolean(changed.docIds?.has(id));
    if (kind === 'decision') return Boolean(changed.decisionIds?.has(id));
    return false;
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

  const tones = useMemo(() => new Set<BoardTone>(nodes.map((n) => n.tone)), [nodes]);
  const notes = board?.notes ?? [];
  const problem = !doc ? 'This board is no longer in this project' : parsed && !parsed.ok ? parsed.reason : !board ? 'This report holds no board' : null;

  return (
    <>
      {bar.right && board && createPortal(<ZoomControls camera={camera} onReset={resetNormalSize} onFit={fitToBox} />, bar.right)}
      <div
        ref={viewportRef}
        tabIndex={0}
        role="region"
        aria-label={doc?.title ?? 'Board'}
        data-board-view={docId}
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
        {problem ? (
          // Wordless: the sign says it in its tooltip
          <div className="grid h-full place-items-center" data-board-problem="">
            <span role="img" title={problem} aria-label={problem} style={{ color: 'var(--faint)' }}>
              <CircleAlert className="h-5 w-5" aria-hidden="true" />
            </span>
          </div>
        ) : (
          board && (
            <div
              className="map-plane absolute left-0 top-0 select-none"
              data-board-plane=""
              style={{
                width: layout.width,
                height: layout.height,
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
                transformOrigin: '0 0',
              }}
            >
              {/* The board's own line: its name, who drew it and when, and the report it is kept in */}
              <div
                data-board-heading=""
                className="absolute left-0 top-0 flex items-center gap-1.5 whitespace-nowrap text-small"
                style={{ height: BOARD_TOP / 2, color: 'var(--mute)' }}
              >
                <LayoutDashboard className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <b className="font-semibold" style={{ color: 'var(--ink)' }}>
                  {doc!.title}
                </b>
                <span>
                  · {board.by ? `drawn by ${board.by}, ` : ''}
                  {formatShortDate(doc!.updatedAt)}
                </span>
                <button
                  type="button"
                  className="ph-icon-btn"
                  data-board-open-report=""
                  title="Open the report this board is kept in"
                  aria-label="Open the report this board is kept in"
                  data-plan-pick={`report:${doc!.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!camera.dragged()) openReport(doc!.id);
                  }}
                >
                  <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                {notes.length > 0 && (
                  <span role="img" data-board-notes="" title={notes.join(' ')} aria-label={notes.join(' ')} style={{ color: 'var(--warn)' }}>
                    <CircleAlert className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                )}
              </div>
              <BoardDrawing
                board={board}
                nodes={nodes}
                layout={layout}
                selectedKey={selectedKey}
                onOpen={open}
                canClick={() => !camera.dragged()}
                changed={changedKey}
                changedTip={changed.since ? changedSinceTooltip(changed.since) : undefined}
                dimUnchanged={onlyChanged}
              />
            </div>
          )
        )}
        {board && (
          <div className="pointer-events-none absolute bottom-0 left-0 px-4 py-2" style={{ background: 'var(--bg)' }}>
            <BoardLegend tones={tones} />
          </div>
        )}
      </div>
    </>
  );
}
