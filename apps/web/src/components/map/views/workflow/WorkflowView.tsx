import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ArrowLeft, Check, Circle, CircleHelp, Clock, FileText, ListChecks, MessageSquare } from 'lucide-react';
import type { DecisionStatus } from '@pharos/schema';
import { ChangedMark } from '../../../Marks';
import { changedSinceTooltip } from '../../../../lib/changes';
import { useDecisionParam } from '../../../../lib/decisionDetails';
import { computeFitViewport, MIN_MAP_ZOOM } from '../../../../lib/mapZoom';
import { agentsInWorkspace } from '../../../../lib/people';
import { useWorkspace } from '../../../../state/workspace';
import { useReducedMotion } from '../../../../lib/useReducedMotion';
import { isTypingTarget, useMapCamera, ZoomControls } from '../../camera';
import type { MapDecision, MapDocument, MapItem, MapViewProps } from '../../types';
import { DECISION_PANEL_W, EXPANDED_FIT_MAX, ICON_BTN, MAP_PAD_X, MAP_PAD_Y, PANEL_W } from '../../ui';
import {
  computeOpenLayout,
  computeOverviewLayout,
  stepKeys,
  WF,
  workflowModel,
  type Box,
  type PileKind,
  type StepKind,
  type TaskRow,
  type WorkflowStep,
} from './workflowModel';

export const WORKFLOW_HELP =
  'The steps software work takes here, from your note to the task marked done, each with how many things are at it now. Each step says who does it: you (person), an agent (AI) or a program (no AI). Pharos keeps no record of the branch and the join into main. Click a step to see its decisions, reports and tasks; click one of them to open it. Esc goes back to all steps.';

const DECISION_WORD: Record<DecisionStatus, string> = {
  open: 'waits on you',
  decided: 'answered',
  deferred: 'put off',
  declined: 'declined',
};

const KIND_WORD: Record<StepKind, string> = { person: 'person', agent: 'agent (AI)', program: 'program (no AI)' };

/** The sign of who does a step: a ring for a person, a filled square for an agent, a dashed square for a program. */
function KindMark({ kind }: { kind: StepKind }) {
  if (kind === 'person') {
    return <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border" style={{ borderColor: 'var(--ink)' }} aria-hidden="true" />;
  }
  if (kind === 'agent') {
    return <span className="inline-block h-2.5 w-2.5 shrink-0" style={{ background: 'var(--ink)' }} aria-hidden="true" />;
  }
  return <span className="inline-block h-2.5 w-2.5 shrink-0 border border-dashed" style={{ borderColor: 'var(--ink)' }} aria-hidden="true" />;
}

function StepNumber({ n, on = true }: { n: number; on?: boolean }) {
  return (
    <span
      className="tabular inline-grid h-4 min-w-4 shrink-0 place-items-center rounded-ctl px-1 text-small font-bold"
      style={on ? { background: 'var(--ink)', color: 'var(--bg)' } : { background: 'var(--surface-2)', color: 'var(--ink)' }}
    >
      {n}
    </span>
  );
}

const PILE_WORD: Record<PileKind, string> = { decisions: 'Decisions', reports: 'Reports', tasks: 'Tasks' };
const CLICKABLE = 'button, a, input, textarea, select, [data-map-card]';
const ROW =
  'absolute flex cursor-pointer items-center gap-1.5 border border-t-2 px-1.5 text-left text-small font-semibold transition-[border-color] duration-150 ease-out hover:border-[var(--accent)]';

/** Workflow: the eleven steps of software work, each with its count; a step opens into its things. */
export function WorkflowView({
  data,
  changed,
  onlyChanged,
  selected,
  select,
  openReport,
  openDecision,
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
    () => workflowModel(data, workspaceAgentHandles),
    [data, workspaceAgentHandles],
  );
  const [openN, setOpenN] = useState<number | null>(null);
  const [unfolded, setUnfolded] = useState<ReadonlySet<PileKind>>(new Set());
  const openStep = openN !== null ? model.steps.find((s) => s.n === openN) : undefined;
  const overview = useMemo(() => computeOverviewLayout(), []);
  const opened = useMemo(() => (openStep ? computeOpenLayout(openStep, unfolded) : null), [openStep, unfolded]);
  const size = opened ?? overview;
  const viewportRef = useRef<HTMLDivElement | null>(null);

  const boxW = box.width;
  const boxH = box.height;
  const fitScale = useMemo(() => {
    if (boxW <= 0) return 1;
    const w = (boxW - MAP_PAD_X * 2) / size.width;
    const h = boxH > 0 ? (boxH - MAP_PAD_Y * 2) / size.height : w;
    const s = Math.min(w, opened ? Math.max(h, 0.7) : h);
    return Number(Math.max(MIN_MAP_ZOOM, fullScreen ? Math.min(EXPANDED_FIT_MAX, s) : Math.min(1, s)).toFixed(2));
  }, [boxW, boxH, fullScreen, opened, size.height, size.width]);
  const centeredX = (s: number) => Math.max(MAP_PAD_X, Math.round((boxW - size.width * s) / 2));
  const camera = useMapCamera({
    viewportRef,
    fitScale,
    initialPan: { x: MAP_PAD_X, y: MAP_PAD_Y },
    reducedMotion,
    visibleCenter: () => ({ x: boxW / 2, y: boxH / 2 }),
  });
  const { pan, scale, autoCenter, setPan } = camera;
  // Until the person moves it, the drawing sits in the middle across, at the top
  useEffect(() => {
    if (!autoCenter || boxW <= 0) return;
    const x = centeredX(scale);
    if (x !== pan.x || pan.y !== MAP_PAD_Y) setPan({ x, y: MAP_PAD_Y });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoCenter, boxW, size.width, scale]);
  // Opening a step, or going back to all steps, places the drawing again
  const openSeen = useRef(openN);
  const fullSeen = useRef(fullScreen);
  useEffect(() => {
    if (openSeen.current === openN && fullSeen.current === fullScreen) return;
    openSeen.current = openN;
    fullSeen.current = fullScreen;
    camera.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openN, fullScreen]);

  const resetNormalSize = useCallback(() => {
    camera.jumpTo({ scale: 1, pan: { x: centeredX(1), y: MAP_PAD_Y } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxW, size.width]);
  const fitToBox = useCallback(() => {
    const f = computeFitViewport({
      contentWidth: size.width,
      contentHeight: size.height,
      viewportWidth: boxW,
      viewportHeight: boxH,
      padX: MAP_PAD_X,
      padY: MAP_PAD_Y,
      maxScale: EXPANDED_FIT_MAX,
      fallbackScale: fitScale,
    });
    camera.jumpTo({ scale: f.scale, pan: { x: f.x, y: f.y } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxW, boxH, fitScale, size.width, size.height]);

  const selectedKey = openDecision
    ? `decision:${openDecision.id}`
    : selected?.kind === 'item'
      ? `task:${selected.id}`
      : selected?.kind === 'decision'
        ? `decision:${selected.id}`
        : null;
  const holdsSelected = (s: WorkflowStep) => Boolean(selectedKey && stepKeys(s).includes(selectedKey));

  /** Brings a box to the middle of what the person sees (left of the panel), at the same zoom. */
  const centreOn = useCallback(
    (r: Box) => {
      const s = camera.viewRef.current.scale;
      const panelW = decisionPanel.openId ? DECISION_PANEL_W : selected ? PANEL_W : 0;
      const right = boxW > panelW + 120 ? boxW - panelW : boxW;
      camera.jumpTo({
        scale: s,
        pan: {
          x: Math.round(right / 2 - (r.x + r.w / 2) * s),
          y: Math.min(MAP_PAD_Y, Math.round(boxH / 2 - (r.y + r.h / 2) * s)),
        },
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [boxW, boxH, decisionPanel.openId, selected],
  );

  /** Where a thing is drawn now: its row when its step is open, else the first step box that holds it. */
  const placeOf = (key: string): Box | undefined => {
    if (opened && openStep) {
      for (const p of opened.piles) {
        const keys =
          p.kind === 'decisions'
            ? openStep.decisions.map((d) => `decision:${d.id}`)
            : p.kind === 'reports'
              ? openStep.reports.map((d) => `report:${d.id}`)
              : openStep.tasks.map((t) => `task:${t.item.id}`);
        const k = keys.indexOf(key);
        if (k >= 0 && k < p.shown) return rowBox(p.x, p.y, k);
      }
      return undefined;
    }
    const s = model.steps.find((x) => stepKeys(x).includes(key));
    return s ? overview.boxes.get(s.n) : undefined;
  };

  // Switched to from another view: the step holding the selection comes to the middle
  const arrivalRef = useRef(arrivedBySwitch);
  useEffect(() => {
    if (!arrivalRef.current || boxW <= 0) return;
    arrivalRef.current = false;
    const r = selectedKey ? placeOf(selectedKey) : undefined;
    if (r) centreOn(r);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxW]);
  // A task opened from inside the panel: the view goes to it
  const enterSeen = useRef(enterRequest);
  useEffect(() => {
    if (!enterRequest || enterSeen.current === enterRequest) return;
    enterSeen.current = enterRequest;
    const r = placeOf(`task:${enterRequest.id}`);
    if (r) centreOn(r);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enterRequest]);

  // A row from step 2 opens its task and, once the panel shows it, the thread at the note
  const noteToShow = useRef<string | null>(null);
  const selectedTaskId = selected?.kind === 'item' ? selected.id : null;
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

  const openStepN = (n: number | null) => {
    setUnfolded(new Set());
    setOpenN(n);
  };
  const onViewportClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!camera.takeClick()) return;
    if ((e.target as HTMLElement).closest(CLICKABLE)) return;
    select(null);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isTypingTarget(e.target)) return;
    if (e.key === 'Escape' && openN !== null) {
      e.preventDefault();
      openStepN(null);
      return;
    }
    camera.stopMove();
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    camera.onKey(e, { reset: resetNormalSize, fit: fitToBox });
  };
  /** A click that was not the end of a drag does the thing. */
  const opener = (act: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!camera.dragged()) act();
  };

  const changedItem = (id: string) => Boolean(changed.since && changed.itemIds?.has(id));
  const changedDoc = (id: string) => Boolean(changed.since && changed.docIds?.has(id));
  const changedDecision = (id: string) => Boolean(changed.since && changed.decisionIds?.has(id));
  const mark = (on: boolean) => (on && changed.since ? <ChangedMark title={changedSinceTooltip(changed.since)} /> : null);
  const dim = (on: boolean) => (onlyChanged && !on ? 0.28 : 1);
  const outline = (key: string): React.CSSProperties =>
    key === selectedKey ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 1px var(--accent)' } : {};
  const at = (r: Box): React.CSSProperties => ({ left: r.x, top: r.y, width: r.w, height: r.h });
  const rowBox = (x: number, y: number, k: number): Box => ({ x, y: y + WF.headH + k * (WF.rowH + WF.rowGap), w: WF.pileW, h: WF.rowH });

  /* ---------------------------------------------------------------- the overview */

  const stepChanged = (s: WorkflowStep) =>
    s.decisions.some((d) => changedDecision(d.id)) || s.reports.some((d) => changedDoc(d.id)) || s.tasks.some((t) => changedItem(t.item.id));

  const renderStepBox = (s: WorkflowStep, r: Box, isOpen = false) => {
    const noRecord = s.count === null;
    const holds = holdsSelected(s);
    const content = (
      <>
        <span className="flex items-center gap-1.5">
          <StepNumber n={s.n} />
          <span className="truncate text-small text-[var(--mute)]">{s.short}</span>
        </span>
        <span className="line-clamp-2 text-body font-semibold leading-snug">{s.title}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-small text-[var(--mute)]" data-workflow-who={s.kind}>
          <KindMark kind={s.kind} />
          <span className="truncate">{s.who}</span>
        </span>
        <span
          className="mt-auto border-t pt-1.5 text-small"
          style={{ borderTopColor: 'var(--line)' }}
          data-workflow-count={s.n}
        >
          {noRecord ? (
            <span className="text-[var(--faint)]">No record in Pharos</span>
          ) : (
            <span className="tabular font-semibold">{s.countText}</span>
          )}
        </span>
      </>
    );
    const style: React.CSSProperties = {
      ...at(r),
      background: isOpen ? 'var(--surface-2)' : 'var(--card)',
      borderColor: isOpen ? 'var(--accent)' : 'var(--line)',
      borderTopColor: isOpen ? 'var(--accent)' : 'var(--ink)',
      borderTopStyle: s.kind === 'program' ? 'dashed' : 'solid',
      boxShadow: holds && !isOpen ? '0 0 0 2px var(--accent)' : undefined,
      opacity: isOpen ? 1 : dim(stepChanged(s)),
    };
    const cls = 'absolute flex flex-col gap-1 border border-t-2 px-2.5 py-2 text-left';
    if (noRecord || isOpen) {
      return (
        <div
          key={`step:${s.n}`}
          role="group"
          aria-label={`Step ${s.n}: ${s.title}`}
          data-workflow-step={s.n}
          data-no-record={noRecord ? '' : undefined}
          data-holds-selected={holds ? '' : undefined}
          className={cls}
          style={style}
        >
          {content}
        </div>
      );
    }
    return (
      <button
        key={`step:${s.n}`}
        type="button"
        data-workflow-step={s.n}
        data-map-card=""
        data-holds-selected={holds ? '' : undefined}
        aria-label={`Step ${s.n}: ${s.title}, ${s.countText}. Open its things`}
        title={`${s.title} · ${KIND_WORD[s.kind]} · click to see its things`}
        onClick={opener(() => openStepN(s.n))}
        className={`${cls} cursor-pointer transition-[border-color] duration-150 ease-out hover:border-[var(--accent)]`}
        style={style}
      >
        {content}
      </button>
    );
  };

  const wireStroke = 'var(--line-control)';
  const renderOverview = () => (
    <>
      <svg className="pointer-events-none absolute inset-0 overflow-visible" width={overview.width} height={overview.height} aria-hidden="true">
        <defs>
          <marker id="workflow-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0,0 L8,4 L0,8 z" style={{ fill: wireStroke }} />
          </marker>
        </defs>
        {overview.wires.map((w) => (
          <path
            key={w.key}
            d={w.d}
            data-workflow-wire={w.key}
            fill="none"
            strokeWidth={1.5}
            strokeDasharray={w.back ? '4 3' : undefined}
            markerEnd="url(#workflow-arrow)"
            style={{ stroke: wireStroke }}
          />
        ))}
      </svg>
      {overview.headings.map((h) => (
        <div key={h.key} className="absolute flex items-center text-small font-semibold" style={at(h.box)}>
          {h.text}
        </div>
      ))}
      {model.steps.map((s) => renderStepBox(s, overview.boxes.get(s.n)!))}
      {overview.wires
        .filter((w) => w.label && w.labelAt)
        .map((w) => (
          <span
            key={`label:${w.key}`}
            className="absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap px-1.5 text-small text-[var(--mute)]"
            style={{ left: w.labelAt!.x, top: w.labelAt!.y, background: 'var(--bg)' }}
          >
            {w.label}
          </span>
        ))}
      {renderLegend(overview.legendY)}
    </>
  );

  const renderLegend = (y: number) => {
    const other = model.otherWaiting;
    return (
      <div className="absolute flex items-center gap-4 whitespace-nowrap text-small text-[var(--mute)]" style={{ left: 0, top: y }} data-workflow-legend="">
        {(['person', 'agent', 'program'] as const).map((k) => (
          <span key={k} className="inline-flex items-center gap-1.5">
            <KindMark kind={k} />
            {KIND_WORD[k]}
          </span>
        ))}
        {other.length > 0 && (
          <button
            type="button"
            data-plan-pick={`decision:${other[0]!.id}`}
            data-workflow-other=""
            onClick={opener(() => decisionPanel.open(other[0]!.id))}
            title={`${other[0]!.title} · click to open`}
            className="inline-flex cursor-pointer items-center gap-1 font-semibold text-[var(--warn)] hover:underline"
          >
            <CircleHelp className="h-3.5 w-3.5" aria-hidden="true" />
            {other.length} {other.length === 1 ? 'decision of another kind waits' : 'decisions of another kind wait'} on you
          </button>
        )}
      </div>
    );
  };

  /* ---------------------------------------------------------------- an opened step */

  const taskIcon = (item: MapItem) =>
    item.status === 'done' ? (
      <Check className="h-3.5 w-3.5 shrink-0 text-[var(--ok)]" aria-hidden="true" />
    ) : item.kind === 'blocker' || item.status === 'blocked' ? (
      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--danger)]" aria-hidden="true" />
    ) : item.status === 'in_progress' ? (
      <Clock className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
    ) : (
      <Circle className="h-3 w-3 shrink-0 text-[var(--faint)]" aria-hidden="true" />
    );

  const renderDecisionRow = (d: MapDecision, r: Box) => {
    const key = `decision:${d.id}`;
    const waiting = d.status === 'open';
    return (
      <button
        key={key}
        type="button"
        data-plan-pick={key}
        data-workflow-row={key}
        data-map-card=""
        title={`${d.title} · click to open`}
        aria-label={`Decision, ${DECISION_WORD[d.status]}: ${d.title}`}
        onClick={opener(() => decisionPanel.open(d.id))}
        className={ROW}
        style={{
          ...at(r),
          background: 'var(--card)',
          borderColor: 'var(--line)',
          borderTopColor: waiting ? 'var(--warn)' : 'var(--line-strong)',
          opacity: dim(changedDecision(d.id)),
          ...outline(key),
        }}
      >
        <CircleHelp className="h-3.5 w-3.5 shrink-0" style={{ color: waiting ? 'var(--warn)' : 'var(--mute)' }} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{d.title}</span>
        {mark(changedDecision(d.id))}
        <span className={`shrink-0 ${waiting ? 'font-semibold' : 'font-normal'}`} style={{ color: waiting ? 'var(--warn)' : 'var(--faint)' }}>
          {DECISION_WORD[d.status]}
        </span>
      </button>
    );
  };
  const renderReportRow = (d: MapDocument, r: Box) => {
    const key = `report:${d.id}`;
    const folder = d.folder.split('/').filter(Boolean).pop() ?? '';
    const flagged = (d.qualityWarnings ?? []).length > 0;
    return (
      <button
        key={key}
        type="button"
        data-plan-pick={key}
        data-workflow-row={key}
        data-map-card=""
        title={`${d.title}${flagged ? ` · the wording check flagged ${d.qualityWarnings.length}` : ''} · click to open`}
        aria-label={`Report: ${d.title}`}
        onClick={opener(() => openReport(d.id))}
        className={ROW}
        style={{
          ...at(r),
          background: 'var(--card)',
          borderColor: 'var(--line)',
          borderTopColor: 'var(--ink)',
          opacity: dim(changedDoc(d.id)),
          ...outline(key),
        }}
      >
        <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{d.title}</span>
        {mark(changedDoc(d.id))}
        {flagged && <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--warn)]" aria-hidden="true" />}
        {folder && <span className="shrink-0 font-normal text-[var(--faint)]">{folder}</span>}
      </button>
    );
  };
  const renderTaskRow = (t: TaskRow, r: Box) => {
    const { item } = t;
    const key = `task:${item.id}`;
    const phase = data.stages.find((s) => s.id === item.stageId)?.title;
    const tail = t.notes !== undefined ? `${t.notes} ${t.notes === 1 ? 'note' : 'notes'}` : phase?.split(' · ')[0];
    return (
      <button
        key={key}
        type="button"
        data-plan-pick={key}
        data-workflow-row={key}
        data-map-card=""
        title={`${item.title}${phase ? ` · ${phase}` : ''} · click to open${t.firstNoteId ? ' at the note' : ''}`}
        aria-label={`Task: ${item.title}`}
        onClick={opener(() => {
          noteToShow.current = t.firstNoteId ?? null;
          select({ kind: 'item', id: item.id });
        })}
        className={`${ROW} ${item.status === 'done' ? 'font-normal text-[var(--mute)]' : ''}`}
        style={{
          ...at(r),
          background: 'var(--card)',
          borderColor: 'var(--line)',
          borderTopColor: item.status === 'done' ? 'var(--line-strong)' : 'var(--ink)',
          opacity: dim(changedItem(item.id)),
          ...outline(key),
        }}
      >
        {t.notes !== undefined ? <MessageSquare className="h-3.5 w-3.5 shrink-0 text-[var(--mute)]" aria-hidden="true" /> : taskIcon(item)}
        <span className="min-w-0 flex-1 truncate">{item.title}</span>
        {mark(changedItem(item.id))}
        {tail && <span className="shrink-0 font-normal text-[var(--faint)]">{tail}</span>}
      </button>
    );
  };

  const pileIcon: Record<PileKind, React.ReactNode> = {
    decisions: <CircleHelp className="h-3.5 w-3.5" aria-hidden="true" />,
    reports: <FileText className="h-3.5 w-3.5" aria-hidden="true" />,
    tasks: <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />,
  };

  const renderOpen = (s: WorkflowStep) => {
    const L = opened!;
    return (
      <>
        {model.steps.map((x) => {
          const r = L.chips.get(x.n)!;
          const on = x.n === s.n;
          const noRecord = x.count === null;
          return (
            <button
              key={`chip:${x.n}`}
              type="button"
              data-workflow-chip={x.n}
              data-map-card=""
              aria-current={on ? 'step' : undefined}
              disabled={noRecord}
              title={noRecord ? `${x.title} · No record in Pharos` : `${x.title} · ${x.countText}`}
              aria-label={`Step ${x.n}: ${x.short}`}
              onClick={opener(() => openStepN(x.n))}
              className={`absolute flex cursor-pointer items-center gap-1.5 overflow-hidden whitespace-nowrap border border-t-2 px-1.5 text-small disabled:cursor-default ${on ? 'font-semibold' : 'font-normal'}`}
              style={{
                ...at(r),
                background: on ? 'var(--surface-2)' : 'var(--card)',
                borderColor: 'var(--line)',
                borderTopColor: on ? 'var(--ink)' : 'var(--line-strong)',
                borderTopStyle: x.kind === 'program' ? 'dashed' : 'solid',
                color: on ? 'var(--ink)' : 'var(--mute)',
              }}
            >
              <StepNumber n={x.n} on={on} />
              <span className="truncate">{x.short}</span>
            </button>
          );
        })}
        {renderStepBox(s, L.box, true)}
        {L.piles.length === 0 && (
          <div className="absolute text-small text-[var(--faint)]" style={{ left: WF.pileX, top: L.box.y }} data-workflow-empty="">
            {s.count === null ? 'No record in Pharos' : 'nothing at this step now'}
          </div>
        )}
        {L.piles.map((p) => (
          <div key={`pile:${p.kind}`}>
            <div
              className="tabular absolute flex items-center gap-1.5 text-small font-semibold text-[var(--mute)]"
              style={{ left: p.x, top: p.y, width: WF.pileW, height: WF.headH }}
              data-workflow-pile={p.kind}
            >
              {pileIcon[p.kind]}
              {PILE_WORD[p.kind]} {p.total}
            </div>
            {p.kind === 'decisions' && s.decisions.slice(0, p.shown).map((d, k) => renderDecisionRow(d, rowBox(p.x, p.y, k)))}
            {p.kind === 'reports' && s.reports.slice(0, p.shown).map((d, k) => renderReportRow(d, rowBox(p.x, p.y, k)))}
            {p.kind === 'tasks' && s.tasks.slice(0, p.shown).map((t, k) => renderTaskRow(t, rowBox(p.x, p.y, k)))}
            {p.more > 0 && (
              <button
                type="button"
                data-workflow-more={p.kind}
                onClick={opener(() => setUnfolded((prev) => new Set([...prev, p.kind])))}
                title={`Show all ${p.total}`}
                className="absolute flex cursor-pointer items-center px-1.5 text-small text-[var(--mute)] hover:text-[var(--ink)] hover:underline"
                style={{ left: p.x, top: p.y + WF.headH + p.shown * (WF.rowH + WF.rowGap), height: WF.rowH }}
              >
                + {p.more} more
              </button>
            )}
          </div>
        ))}
      </>
    );
  };

  const crumb = openStep && (
    <span className="flex min-w-0 items-center gap-1.5" data-workflow-crumb="">
      <button
        type="button"
        className={ICON_BTN}
        onClick={() => openStepN(null)}
        title="All steps (Esc)"
        aria-label="All steps"
        data-workflow-back=""
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      </button>
      <StepNumber n={openStep.n} />
      <span className="truncate text-body font-semibold">{openStep.title}</span>
    </span>
  );

  return (
    <>
      {bar.left && crumb && createPortal(crumb, bar.left)}
      {bar.right && createPortal(<ZoomControls camera={camera} onReset={resetNormalSize} onFit={fitToBox} />, bar.right)}
      <div
        ref={viewportRef}
        tabIndex={0}
        role="region"
        aria-label="Workflow map"
        data-workflow-view=""
        data-workflow-open={openStep ? openStep.n : undefined}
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
            width: size.width,
            height: size.height,
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
            transformOrigin: '0 0',
          }}
        >
          {openStep ? renderOpen(openStep) : renderOverview()}
        </div>
      </div>
    </>
  );
}
