import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, CircleDot, CircleHelp, FileText, FunnelX, Maximize2, Minimize2, SlidersHorizontal, X } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { resolveStageVersion, type AttachedFile, type Decision, type Item, type PharosDocument, type Project, type Stage } from '@pharos/schema';
import { PHASE_WORD } from '../Marks';
import { MapInfoButton } from '../MarkLegends';
import { STATUS_WORD, TaskDetails, TaskHeading, statusTone } from '../TaskDetails';
import { DecisionDetailsBody } from '../DecisionDetails';
import { CopyReferenceButton } from '../CopyReferenceButton';
import { OwnerMenu } from '../OwnerMenu';
import { FileOpenProvider, FilePreviewContent, FilePreviewHeading } from '../FilePreviewDrawer';
import { formatSeenTime } from '../../lib/changes';
import { DECISION_TONE } from '../../lib/counts';
import { groupOnStages, type MapContext } from '../../lib/mapPlaces';
import { formatShortDate } from '../../lib/theme';
import { useDecisionParam } from '../../lib/decisionDetails';
import { useReducedMotion } from '../../lib/useReducedMotion';
import { useWorkspace } from '../../state/workspace';
import { ViewPicker } from './ViewPicker';
import { availableViews, boardsFor, boardViews, resolveView, shownViews, viewById } from './registry';
import { useViewPrefs } from './prefs';
import {
  DECISION_PANEL_W,
  ICON_BTN,
  PANEL_W,
  PRESSED,
  normalBoxHeight,
  pageTop,
  reportPath,
  windowHeight,
} from './ui';
import type { MapData, MapHighlight, MapSelection, MapViewProps } from './types';

export interface MapFrameProps {
  project: Project;
  stages: Stage[];
  items: Item[];
  documents: PharosDocument[];
  decisions: Decision[];
  files: AttachedFile[];
  /** Last time the owner opened this project; with the two sets below, marks what changed since. */
  changedSince?: string;
  changedItemIds?: ReadonlySet<string>;
  changedDocIds?: ReadonlySet<string>;
  changedDecisionIds?: ReadonlySet<string>;
  /** Open this task in the panel (from outside the map); a new seq opens it again. */
  openTask?: { id: string; seq: number };
  /** Told which task the panel shows (null when it shows none), so the page can keep it in the address. */
  onTaskPanelChange?: (taskId: string | null, opts?: { dropDecision?: boolean }) => void;
  /** The view in the address (?view=<id>), when the page keeps it there; otherwise the frame keeps its own. */
  view?: string;
  onViewChange?: (view: string) => void;
}

const HIGHLIGHTS: ReadonlyArray<readonly [MapHighlight, string]> = [
  ['all', 'Everything'],
  ['blockers', 'Blocked'],
  ['deadlines', 'Due dates'],
  ['decisions', 'Decisions'],
  ['reports', 'Reports'],
];

/**
 * The project map: one bar, one box, one panel, and the view chosen in the bar's dropdown inside
 * the box. The frame keeps what every view shares (the selection and its panel, the chosen view
 * per project, full screen, "changed since I last looked", Highlight); each view draws only its
 * own content, and puts its own controls in the bar.
 */
export function MapFrame({
  project,
  stages,
  items: rawItems,
  documents: rawDocuments,
  decisions: rawDecisions,
  files,
  changedSince,
  changedItemIds,
  changedDocIds,
  changedDecisionIds,
  openTask,
  onTaskPanelChange,
  view,
  onViewChange,
}: MapFrameProps) {
  // Archived tasks are hidden unless the owner shows them (the list view's archive toggle)
  const [showArchived, setShowArchived] = useState(false);
  const archivedCount = useMemo(() => rawItems.filter((i) => i.archivedAt).length, [rawItems]);
  const items = useMemo(
    () =>
      rawItems.filter((i) => showArchived || !i.archivedAt).map((i) => ({
        ...i,
        dependsOnItemIds: i.dependsOnItemIds ?? [],
        relatedDocumentIds: i.relatedDocumentIds ?? [],
        evidenceFileIds: i.evidenceFileIds ?? [],
      })),
    [rawItems, showArchived],
  );
  const documents = useMemo(
    () => rawDocuments.map((d) => ({ ...d, sourceFileIds: d.sourceFileIds ?? [] })),
    [rawDocuments],
  );
  const decisions = useMemo(
    () => rawDecisions.map((d) => ({ ...d, sourceFileIds: d.sourceFileIds ?? [] })),
    [rawDecisions],
  );
  const data = useMemo<MapData>(
    () => ({ project, stages, items, documents, decisions, files }),
    [decisions, documents, files, items, project, stages],
  );
  const { getFile } = useWorkspace();
  const reducedMotion = useReducedMotion();
  const decisionPanel = useDecisionParam();
  // A decision opened through ?decision=<id> shows in the same panel, over whatever was chosen
  const openDecision = decisionPanel.openId ? decisions.find((d) => d.id === decisionPanel.openId) : undefined;

  // ---- The view: the address first, then the choice kept for this project, then Plan ----
  const [prefs, updatePrefs] = useViewPrefs(project.id);
  const [ownView, setOwnView] = useState<string | undefined>(undefined);
  const available = useMemo(() => availableViews(data), [data]);
  const shown = useMemo(() => shownViews(available, prefs.hidden), [available, prefs.hidden]);
  const boards = useMemo(() => boardsFor(data), [data]);
  const def = resolveView([...shown, ...boardViews(boards)], view ?? ownView, prefs.view);
  const choose = useCallback(
    (id: string) => {
      updatePrefs({ view: id });
      if (onViewChange) onViewChange(id);
      else setOwnView(id);
    },
    [onViewChange, updatePrefs],
  );
  // A view that was switched to (not the one the page opened on) shows the selection where it is now
  const firstViewRef = useRef(def?.id);
  const switchedRef = useRef(false);
  if (def?.id !== firstViewRef.current) switchedRef.current = true;
  const [switchSeq, setSwitchSeq] = useState(0);
  const lastViewRef = useRef(def?.id);
  useEffect(() => {
    if (lastViewRef.current === def?.id) return;
    lastViewRef.current = def?.id;
    if (!reducedMotion) setSwitchSeq((n) => n + 1);
  }, [def?.id, reducedMotion]);

  // ---- The shared selection, shown in the panel ----
  const [selected, setSelected] = useState<MapSelection | null>(() =>
    openTask ? { kind: 'item', id: openTask.id } : null,
  );
  const selectedTaskId = selected?.kind === 'item' ? selected.id : null;
  // When the task in the address changes too, the decision is dropped in that same address
  // change (two changes in one click would race and the decision would stay).
  const dropDecisionRef = useRef(false);
  const select = useCallback(
    (node: MapSelection | null) => {
      if (decisionPanel.openId) {
        const nextTaskId = node?.kind === 'item' ? node.id : null;
        if (onTaskPanelChange && nextTaskId !== selectedTaskId) dropDecisionRef.current = true;
        else decisionPanel.close();
      }
      setSelected(node);
    },
    [decisionPanel, onTaskPanelChange, selectedTaskId],
  );
  // A report's home is its page in the Library: a click on one anywhere in the map goes there in
  // one step (no panel). Back returns to the map; the view is kept in the address and this browser.
  const navigate = useNavigate();
  const openReport = useCallback(
    (docId: string) => navigate(reportPath(project.id, docId)),
    [navigate, project.id],
  );
  // Files opened anywhere inside the map (cards, task panel, decision panel) show in the panel
  const openFileInPanel = (fileId: string) => select({ kind: 'file', id: fileId });
  useEffect(() => {
    if (openTask) setSelected({ kind: 'item', id: openTask.id });
  }, [openTask]);
  const onTaskPanelChangeRef = useRef(onTaskPanelChange);
  onTaskPanelChangeRef.current = onTaskPanelChange;
  useEffect(() => {
    const dropDecision = dropDecisionRef.current;
    dropDecisionRef.current = false;
    onTaskPanelChangeRef.current?.(selectedTaskId, { dropDecision });
  }, [selectedTaskId]);
  /** A task opened from inside the panel: its home, and the view goes to it. */
  const [enterRequest, setEnterRequest] = useState<{ id: string; seq: number } | undefined>(undefined);
  const openTaskInView = useCallback(
    (taskId: string) => {
      setEnterRequest((prev) => ({ id: taskId, seq: (prev?.seq ?? 0) + 1 }));
      select({ kind: 'item', id: taskId });
    },
    [select],
  );

  // ---- "Show me where" (?find=…) belongs to a view that answers it; else Plan opens for it ----
  const [searchParams] = useSearchParams();
  const findParam = searchParams.get('find');
  useEffect(() => {
    if (!findParam || !def || def.handlesFind) return;
    const plan = viewById('plan', shown);
    if (plan) choose(plan.id);
    // Only a new request or another view starts this
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findParam, def?.id]);

  // ---- Bar options ----
  const [highlight, setHighlight] = useState<MapHighlight>('all');
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const optionsRef = useRef<HTMLDivElement | null>(null);
  const optionsOpenRef = useRef(false);
  optionsOpenRef.current = optionsOpen;
  useEffect(() => {
    if (!optionsOpen) return;
    const onDown = (e: MouseEvent) => {
      if (optionsRef.current && !optionsRef.current.contains(e.target as Node)) setOptionsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOptionsOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [optionsOpen]);

  // ---- The box: one height at every level, down to the bottom of the window ----
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [wrapWidth, setWrapWidth] = useState(0);
  const [wrapHeight, setWrapHeight] = useState(0);
  const [winH, setWinH] = useState(windowHeight);
  const [boxTop, setBoxTop] = useState(0);
  // Normal: a fixed-height box. Full screen: the map covers the whole window. Not remembered.
  const [fullScreen, setFullScreen] = useState(false);
  const enterFullScreen = useCallback(() => {
    setFullScreen(true);
    // Fill the screen too where the browser allows it; the overlay alone covers the window otherwise.
    // The whole page goes full screen (not only the map) so drawers and dialogs still show.
    const root = typeof document !== 'undefined' ? document.documentElement : null;
    if (root && typeof root.requestFullscreen === 'function' && !document.fullscreenElement) {
      try {
        root.requestFullscreen().catch(() => undefined);
      } catch {
        // The overlay still covers the window
      }
    }
  }, []);
  const exitFullScreen = useCallback(() => {
    setFullScreen(false);
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      try {
        document.exitFullscreen?.().catch(() => undefined);
      } catch {
        // Already left
      }
    }
  }, []);
  const toggleFullScreen = () => (fullScreen ? exitFullScreen() : enterFullScreen());
  useEffect(() => {
    const onResize = () => setWinH(windowHeight());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  // While full screen: Escape leaves; leaving the browser's full screen leaves too; the page under
  // the map does not scroll.
  useEffect(() => {
    if (!fullScreen) return;
    const onKey = (e: KeyboardEvent) => {
      // The first Escape closes an open menu; the next one leaves full screen
      if (e.key !== 'Escape' || e.defaultPrevented || optionsOpenRef.current) return;
      exitFullScreen();
    };
    // In the browser's full screen, Escape never reaches the page: leaving it is the signal
    const onFsChange = () => {
      if (!document.fullscreenElement) exitFullScreen();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('fullscreenchange', onFsChange);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', onFsChange);
      document.body.style.overflow = prevOverflow;
    };
  }, [exitFullScreen, fullScreen]);
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      setWrapWidth(el.clientWidth);
      setWrapHeight(el.clientHeight);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const boxHeight = fullScreen && wrapHeight > 0 ? wrapHeight : normalBoxHeight(winH, boxTop);
  // Measured after every drawing (what sits above the map can change height); never in full
  // screen, where the box covers the window from its top
  useLayoutEffect(() => {
    if (fullScreen) return;
    const el = wrapRef.current;
    if (!el) return;
    const top = Math.round(pageTop(el));
    if (top !== boxTop) setBoxTop(top);
  });

  // ---- Places in the bar for the view's own controls ----
  const [barLeft, setBarLeft] = useState<HTMLElement | null>(null);
  const [barRight, setBarRight] = useState<HTMLElement | null>(null);

  const mapCtx = useMemo<MapContext>(
    () => ({ project, stages, items, documents, decisions, files }),
    [decisions, documents, files, items, project, stages],
  );
  const stageRelated = useMemo(() => groupOnStages(mapCtx), [mapCtx]);

  const canvas = def?.canvas ?? true;
  const panelWidth = openDecision ? DECISION_PANEL_W : selected ? PANEL_W : 0;

  const viewProps: MapViewProps = {
    data,
    changed: { since: changedSince, itemIds: changedItemIds, docIds: changedDocIds, decisionIds: changedDecisionIds },
    onlyChanged,
    highlight: def?.highlight ? highlight : 'all',
    archived: { shown: showArchived, count: archivedCount, toggle: () => setShowArchived((v) => !v) },
    selected,
    select,
    setSelected,
    openReport,
    openDecision,
    openTask: openTaskInView,
    enterRequest,
    taskRequest: openTask,
    arrivedBySwitch: switchedRef.current,
    box: { width: wrapWidth, height: boxHeight },
    fullScreen,
    panelWidth,
    bar: { left: barLeft, right: barRight },
  };

  // ---- One panel beside the map for whatever is chosen ----
  const ROW =
    'flex w-full cursor-pointer items-center justify-between gap-2 rounded-ctl border px-2.5 py-1.5 text-left text-body font-normal text-inherit no-underline transition hover:border-[var(--accent)]';
  const ROW_STYLE = { borderColor: 'var(--line)', background: 'var(--bg)' };
  const sectionLabel = 'mb-1.5 text-small font-semibold text-[var(--mute)]';
  const renderPanel = () => {
    // Over the right side of a drawn view (the map never moves); beside a list
    const panelClass = `flex shrink-0 flex-col border-l ${canvas ? 'absolute inset-y-0 right-0 z-10' : ''}`;
    if (openDecision) {
      return (
        <aside
          aria-label="Selection details"
          data-panel-kind="decision"
          className={panelClass}
          style={{ width: DECISION_PANEL_W, borderColor: 'var(--line)', background: 'var(--card)' }}
        >
          <div
            role="region"
            aria-label={`Decision details: ${openDecision.title}`}
            data-decision-details={openDecision.id}
            className="flex min-h-0 flex-1 flex-col"
          >
            <DecisionDetailsBody key={openDecision.id} decision={openDecision} onClose={decisionPanel.close} />
          </div>
        </aside>
      );
    }
    if (!selected) return null;

    let heading: React.ReactNode = null;
    let content: React.ReactNode = null;
    const selectedTask = selected.kind === 'item' ? items.find((i) => i.id === selected.id) : undefined;

    if (selected.kind === 'item') {
      const item = items.find((i) => i.id === selected.id);
      if (!item) return null;
      const stage = stages.find((s) => s.id === item.stageId);
      heading = <TaskHeading item={item} phaseTitle={stage?.title} />;
      content = <TaskDetails itemId={item.id} onSelectItem={(id) => openTaskInView(id)} />;
    } else if (selected.kind === 'stage') {
      const stageIdx = stages.findIndex((s) => s.id === selected.id);
      const stage = stageIdx >= 0 ? stages[stageIdx] : undefined;
      if (!stage) return null;
      const sItems = items.filter((i) => i.stageId === stage.id);
      const rel = stageRelated.get(stage.id);
      const resolvedVer = resolveStageVersion(stage);
      heading = (
        <div className="min-w-0">
          <div className="mb-1 flex flex-wrap items-center gap-1.5 text-small" style={{ color: 'var(--mute)' }}>
            <span>
              Phase {stageIdx + 1} · {PHASE_WORD[stage.status]}
              {stage.targetDate && <span className="tabular"> · {formatShortDate(stage.targetDate)}</span>}
            </span>
            {resolvedVer && (
              <span
                data-stage-panel-version={resolvedVer.label}
                title={
                  resolvedVer.source === 'explicit'
                    ? `Version ${resolvedVer.label}`
                    : `Version ${resolvedVer.label} (detected from stage title)`
                }
                className="tabular max-w-28 truncate rounded-ctl border px-1.5 py-0.5 text-small font-semibold"
                style={{
                  borderColor: 'var(--line-strong)',
                  borderStyle: resolvedVer.source === 'inferred' ? 'dashed' : 'solid',
                  color: 'var(--ink)',
                  background: 'var(--surface-2)',
                }}
              >
                {resolvedVer.label}
              </span>
            )}
          </div>
          <h3 className="text-lead font-bold leading-snug">{stage.title}</h3>
        </div>
      );
      content = (
        <div className="space-y-4 px-4 py-4">
          <p className="text-body leading-relaxed">{stage.summary}</p>
          <div>
            <div className={sectionLabel}>Tasks</div>
            {sItems.length === 0 ? (
              <p className="text-body" style={{ color: 'var(--faint)' }}>
                No tasks
              </p>
            ) : (
              <div className="space-y-1">
                {sItems.map((it) => (
                  <button key={it.id} type="button" onClick={() => openTaskInView(it.id)} className={ROW} style={ROW_STYLE}>
                    <span className="truncate">{it.title}</span>
                    <span className="shrink-0 text-small" style={{ color: statusTone(it.status).fg }}>
                      {STATUS_WORD[it.status]}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {rel && rel.docs.length > 0 && (
            <div>
              <div className={sectionLabel}>Reports</div>
              <div className="space-y-1">
                {rel.docs.map((doc) => (
                  <Link
                    key={doc.id}
                    to={reportPath(project.id, doc.id)}
                    title={doc.takeaway}
                    data-report-link={doc.id}
                    className={ROW}
                    style={ROW_STYLE}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                      <span className="truncate">{doc.title}</span>
                    </span>
                    <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                  </Link>
                ))}
              </div>
            </div>
          )}
          {rel && rel.decisions.length > 0 && (
            <div>
              <div className={sectionLabel}>Decisions</div>
              <div className="space-y-1">
                {rel.decisions.map((dec) => (
                  <Link key={dec.id} to={decisionPanel.hrefFor(dec.id)} className={ROW} style={ROW_STYLE}>
                    <span className="flex min-w-0 items-center gap-1.5">
                      <CircleHelp
                        className="h-3.5 w-3.5 shrink-0"
                        style={{ color: dec.status === 'open' ? DECISION_TONE.fg : 'var(--ok)' }}
                        aria-hidden="true"
                      />
                      <span className="truncate">{dec.title}</span>
                    </span>
                    <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />
                  </Link>
                ))}
              </div>
            </div>
          )}
        </div>
      );
    } else if (selected.kind === 'file') {
      // The same preview as the file drawer elsewhere, inside this panel
      const file = files.find((f) => f.id === selected.id) ?? getFile(selected.id);
      if (!file) return null;
      heading = <FilePreviewHeading file={file} />;
      content = (
        <div className="px-4 py-4">
          <FilePreviewContent file={file} />
        </div>
      );
    } else {
      return null;
    }

    return (
      <aside
        aria-label="Selection details"
        data-panel-kind={selected.kind}
        className={panelClass}
        style={{ width: PANEL_W, borderColor: 'var(--line)', background: 'var(--card)' }}
      >
        <div className="flex shrink-0 items-start justify-between gap-2 border-b px-4 py-3" style={{ borderColor: 'var(--line)' }}>
          {heading}
          <div className="flex shrink-0 items-center gap-0.5">
            {selected.kind !== 'stage' && (
              <CopyReferenceButton
                kind={selected.kind === 'item' ? 'task' : 'file'}
                id={selected.id}
                className={ICON_BTN}
              />
            )}
            {selectedTask && (
              <OwnerMenu
                kind="task"
                id={selectedTask.id}
                title={selectedTask.title}
                archived={Boolean(selectedTask.archivedAt)}
                buttonClassName={ICON_BTN}
                onDeleted={() => select(null)}
              />
            )}
            <button
              type="button"
              onClick={() => select(null)}
              aria-label="Close details"
              title="Close"
              className={ICON_BTN}
              style={{ color: 'var(--mute)' }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        <div className="ph-scroll min-h-0 flex-1 overflow-y-auto">{content}</div>
      </aside>
    );
  };

  const highlightLabel = HIGHLIGHTS.find(([v]) => v === highlight)?.[1] ?? '';
  const View = def?.Component;
  const Info = def?.Info;

  return (
    <FileOpenProvider open={openFileInPanel}>
      <section
        data-map-full-screen={fullScreen ? '' : undefined}
        data-map-view={def?.id}
        className={fullScreen ? 'ph-panel fixed inset-0 z-[45] !m-0 flex flex-col !rounded-none' : 'border-b border-[var(--line)]'}
      >
        {/* One bar for every view: the view dropdown, the view's own controls, and the shared ones */}
        <div
          className={`flex shrink-0 items-center gap-2 border-b py-2 ${fullScreen ? 'px-3' : ''}`}
          style={{ borderColor: 'var(--line)', background: 'var(--card)' }}
        >
          {def && (
            <ViewPicker
              value={def.id}
              views={shown}
              available={available}
              hidden={prefs.hidden}
              boards={boards}
              onChange={choose}
              onHiddenChange={(hidden) => updatePrefs({ hidden })}
            />
          )}
          <div ref={setBarLeft} className="contents" data-map-bar="left" />

          {/* What changed since the last visit: dims the rest on a drawn view, hides it in a list */}
          <button
            type="button"
            onClick={() => setOnlyChanged((v) => !v)}
            disabled={!changedSince}
            aria-pressed={onlyChanged}
            aria-label="Changed since I last looked"
            title={
              !changedSince
                ? 'Changed since I last looked: nothing is marked on a first visit'
                : onlyChanged
                  ? `Showing what changed since ${formatSeenTime(changedSince)}. Show everything again`
                  : `Changed since I last looked (${formatSeenTime(changedSince)})`
            }
            data-changed-toggle=""
            className="ph-icon-btn"
            style={onlyChanged ? PRESSED : undefined}
          >
            <CircleDot className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          {def?.highlight && highlight !== 'all' && (
            <button
              type="button"
              onClick={() => setHighlight('all')}
              title={`Highlighting: ${highlightLabel}. Show everything again`}
              aria-label={`Highlighting: ${highlightLabel}. Show everything again`}
              data-filter-chip={highlight}
              className="ph-icon-btn"
              style={PRESSED}
            >
              <FunnelX className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}

          <div className="ml-auto flex items-center gap-1">
            <div ref={setBarRight} className="contents" data-map-bar="right" />
            <button
              type="button"
              onClick={toggleFullScreen}
              disabled={!canvas && !fullScreen}
              aria-label={fullScreen ? 'Leave full screen' : 'Full screen'}
              aria-pressed={fullScreen}
              title={fullScreen ? 'Leave full screen (Esc)' : 'Full screen'}
              className={ICON_BTN}
              style={{ color: fullScreen ? 'var(--ink)' : 'var(--mute)' }}
            >
              {fullScreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </button>
            {def?.highlight && (
              <div ref={optionsRef} className="relative">
                <button
                  type="button"
                  onClick={() => setOptionsOpen((v) => !v)}
                  aria-label="View options"
                  aria-expanded={optionsOpen}
                  aria-haspopup="true"
                  title="View options"
                  className={ICON_BTN}
                  style={optionsOpen ? { background: 'var(--card)', color: 'var(--ink)' } : { color: 'var(--mute)' }}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                </button>
                {optionsOpen && (
                  <div className="ph-panel absolute right-0 top-9 z-40 w-56 p-2" style={{ boxShadow: 'var(--shadow-pop)' }}>
                    <div className="px-1.5 pb-1 pt-0.5 text-small font-semibold text-[var(--mute)]">Highlight</div>
                    {HIGHLIGHTS.map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => {
                          setHighlight(val);
                          setOptionsOpen(false);
                        }}
                        aria-pressed={highlight === val}
                        className={`flex h-ctl w-full cursor-pointer items-center justify-between rounded-ctl px-1.5 text-left text-body hover:bg-[var(--surface-2)] ${
                          highlight === val ? 'font-semibold' : 'font-normal'
                        }`}
                        style={{ color: highlight === val ? 'var(--ink)' : 'var(--mute)' }}
                      >
                        {label}
                        {highlight === val && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {Info ? <Info /> : <MapInfoButton helpText={def?.help ?? ''} />}
          </div>
        </div>

        {/* The view, with the panel beside it at full height */}
        <div
          ref={wrapRef}
          className={`relative flex items-stretch ${fullScreen ? 'min-h-0 flex-1' : ''} ${
            fullScreen && !canvas ? 'overflow-y-auto' : 'overflow-hidden'
          }`}
        >
          {View && (
            <div
              key={def.id}
              data-map-view-body={def.id}
              className={`flex min-w-0 flex-1 ${switchSeq > 0 ? `ph-layer-fade-${switchSeq % 2}` : ''}`}
            >
              <View {...viewProps} />
            </div>
          )}
          {renderPanel()}
        </div>
      </section>
    </FileOpenProvider>
  );
}
