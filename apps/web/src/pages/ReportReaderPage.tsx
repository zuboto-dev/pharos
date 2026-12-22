import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  CircleHelp,
  History,
  List,
  Mail,
  Pin,
  FolderOpen,
  Tag,
} from 'lucide-react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import {
  computeConnections,
  type Decision,
  type DocumentDiffResponse,
  type DocumentRevisionsResponse,
  type DocumentRevisionSummary,
  type ReportRevisionDiff,
  type ReportSectionDiff,
} from '@pharos/schema';
import { CommentThread } from '../components/CommentThread';
import { ConnectedStrip } from '../components/ConnectedStrip';
import { CopyReferenceButton } from '../components/CopyReferenceButton';
import { DecisionDetailsDrawer } from '../components/DecisionDetails';
import { mergeThreadComments } from '../components/DecisionNote';
import { DecisionRow } from '../components/DecisionRow';
import { useOpenFile } from '../components/FilePreviewDrawer';
import {
  HtmlReportFrame,
  type ReportChangeTarget,
} from '../components/HtmlReportFrame';
import { BoardOnReport } from '../components/map/views/board/BoardOnReport';
import { OwnerMenu } from '../components/OwnerMenu';
import { FillMark, WaitingCount } from '../components/Marks';
import { ReportChangesBar } from '../components/ReportChangesBar';
import { TaskDetailsDrawer } from '../components/TaskDetails';
import { Spinner } from '../components/WorkingSign';
import { projectCrumb } from '../components/ProjectHeader';
import { Chip, PAGE_COLUMN, TopBar } from '../components/TopBar';
import { DECISION_TONE } from '../lib/counts';
import { useDecisionParam } from '../lib/decisionDetails';
import { scrollBehavior } from '../lib/motion';
import type { FieldSaveStatus } from '../lib/reportFields';
import {
  answeredLabel,
  computeActiveSectionIndex,
  computeSectionScrollTarget,
  FIELD_SCROLL_OFFSET_PX,
  type ReportFieldTotals,
  type ReportSection,
} from '../lib/reportToc';
import { certaintyMeta, formatShortDate } from '../lib/theme';
import { useWorkspace } from '../state/workspace';

/** One overall line above the section list: a thin bar and "38 / 95"; the word is in the tooltip. */
function FillOverall({ totals }: { totals: ReportFieldTotals }) {
  const share = totals.total > 0 ? Math.min(totals.answered / totals.total, 1) : 0;
  const done = totals.answered >= totals.total;
  return (
    <div
      role="progressbar"
      aria-label={answeredLabel(totals.answered, totals.total)}
      aria-valuemin={0}
      aria-valuemax={totals.total}
      aria-valuenow={totals.answered}
      title="answered"
      data-fill-overall=""
      className="flex items-center gap-2"
    >
      <span
        className="relative h-[3px] min-w-0 flex-1 overflow-hidden"
        style={{ background: 'var(--line)' }}
        aria-hidden="true"
      >
        <span
          className="absolute inset-y-0 left-0 transition-[width] duration-300"
          style={{ width: `${share * 100}%`, background: done ? 'var(--ok)' : 'var(--accent)' }}
        />
      </span>
      <span
        className="tabular shrink-0 text-small"
        style={{ color: 'var(--mute)' }}
        aria-hidden="true"
      >
        {totals.answered} / {totals.total}
      </span>
    </div>
  );
}

/** The sign slot at the end of a section entry; empty but kept when the section has no fields. */
function SectionFillSlot({ section }: { section: ReportSection }) {
  return (
    <span className="mt-[3px] inline-flex h-3.5 w-3.5 shrink-0">
      {section.fields && (
        <FillMark answered={section.fields.answered} total={section.fields.total} />
      )}
    </span>
  );
}

/** Quiet square mark in the table of contents for a new or updated section. */
function SectionChangeMark({ diff }: { diff: ReportSectionDiff }) {
  const isAdded = diff.kind === 'added';
  const label = isAdded ? 'New section' : 'Updated section';
  return (
    <span
      title={label}
      data-toc-section-change={diff.kind}
      className="inline-flex h-3 w-3 shrink-0 items-center justify-center"
    >
      <span
        className={isAdded ? 'inline-block h-1.5 w-1.5' : 'inline-block h-1.5 w-1.5 border'}
        style={isAdded ? { background: 'var(--accent)' } : { borderColor: 'var(--accent)' }}
        aria-hidden="true"
      />
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** Normalized title + occurrence key matching `computeReportRevisionDiff` & bridge `buildDomSectionKey`. */
function buildTocSectionKey(title: string, seen: Map<string, number>): string {
  const base = title.toLowerCase().replace(/\s+/g, ' ').trim();
  const occ = (seen.get(base) ?? 0) + 1;
  seen.set(base, occ);
  return occ === 1 ? base : `${base}#${occ}`;
}

function findScrollableAncestor(el: HTMLElement | null): HTMLElement | null {
  let cur = el?.parentElement ?? null;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const overflowY = window.getComputedStyle(cur).overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll') {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function findActiveScrollContainer(el: HTMLElement | null): HTMLElement | null {
  let cur = el?.parentElement ?? null;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const overflowY = window.getComputedStyle(cur).overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

/** Shallow equality check so unchanged pharos:sections echoes never churn the sticky TOC listeners. */
function sectionsEqual(a: readonly ReportSection[], b: readonly ReportSection[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.title !== y.title || x.titleKey !== y.titleKey || Math.abs(x.top - y.top) > 1) {
      return false;
    }
    if (
      x.fields?.total !== y.fields?.total ||
      x.fields?.answered !== y.fields?.answered ||
      x.fields?.openKey !== y.fields?.openKey
    ) {
      return false;
    }
  }
  return true;
}

function fieldTotalsEqual(a: ReportFieldTotals | null, b: ReportFieldTotals | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.total !== b.total || a.answered !== b.answered || a.keys.length !== b.keys.length) {
    return false;
  }
  for (let i = 0; i < a.keys.length; i += 1) {
    if (a.keys[i] !== b.keys[i]) return false;
  }
  return true;
}

export function ReportReaderPage() {
  const { projectId, docId } = useParams();
  const {
    data,
    getProject,
    getDocument,
    togglePinDocument,
    markDocumentViewed,
    markDocumentUnread,
    subscribeDocumentUnread,
    isPending,
    connectionMode,
    demoSandbox,
  } = useWorkspace();
  const navigate = useNavigate();

  const [sections, setSections] = useState<ReportSection[]>([]);
  const [fieldTotals, setFieldTotals] = useState<ReportFieldTotals | null>(null);
  const [activeSectionIndex, setActiveSectionIndex] = useState(0);
  const [showTocMenu, setShowTocMenu] = useState(false);
  const [fieldSaveStatus, setFieldSaveStatus] = useState<FieldSaveStatus>('idle');
  const [savedFading, setSavedFading] = useState(false);
  const frameElRef = useRef<HTMLIFrameElement | null>(null);
  const tocMenuRef = useRef<HTMLDivElement | null>(null);
  const fadeTimersRef = useRef<{ fade?: number; hide?: number }>({});

  const project = projectId ? getProject(projectId) : undefined;
  const doc = docId ? getDocument(docId) : undefined;
  const activeDocId = doc?.id;
  const currentRevision = doc?.revisionNumber ?? 1;
  const canFetchRevisions = Boolean(
    activeDocId && connectionMode === 'server' && !demoSandbox && currentRevision > 1,
  );
  const hasToc = sections.length >= 2;

  // Report revision history & "What changed" highlight state
  const [initialLastViewedRevision, setInitialLastViewedRevision] = useState<number | null>(
    () => doc?.lastViewedRevision ?? null,
  );
  const [revisions, setRevisions] = useState<DocumentRevisionSummary[]>([]);
  const [activeDiff, setActiveDiff] = useState<ReportRevisionDiff | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [showChangesBar, setShowChangesBar] = useState(() =>
    Boolean(doc?.lastViewedRevision != null && (doc.revisionNumber ?? 1) > doc.lastViewedRevision),
  );
  // Keep in-report update highlights off on initial open so the reading surface stays calm
  // until the reader explicitly toggles "Highlight updates", clicks "Jump to change", or compares.
  const [highlightsEnabled, setHighlightsEnabled] = useState(false);
  const [compareFromRevision, setCompareFromRevision] = useState<number | null>(null);
  const [viewingRevision, setViewingRevision] = useState<number | null>(null);
  const [changeTargets, setChangeTargets] = useState<ReportChangeTarget[]>([]);
  const [activeJumpIndex, setActiveJumpIndex] = useState(-1);
  const [jumpAnnouncement, setJumpAnnouncement] = useState('');
  const [diffRetryNonce, setDiffRetryNonce] = useState(0);
  const [revisionsRefreshNonce, setRevisionsRefreshNonce] = useState(0);
  const pendingJumpRef = useRef<{ diffKey: string; targetKey: string } | null>(null);
  const activeDiffKeyRef = useRef<string | null>(null);
  const displayedLiveRevisionRef = useRef<number | null>(null);
  const hasExplicitRevisionRef = useRef<boolean>(doc?.revisionNumber !== undefined);
  hasExplicitRevisionRef.current = doc?.revisionNumber !== undefined;
  const viewingRevisionRef = useRef<number | null>(viewingRevision);
  viewingRevisionRef.current = viewingRevision;
  const compareFromRevisionRef = useRef<number | null>(compareFromRevision);
  compareFromRevisionRef.current = compareFromRevision;
  const prunedRetryKeyRef = useRef<string | null>(null);
  const trackedDocRef = useRef<{ id?: string; revision: number }>({
    id: activeDocId,
    revision: currentRevision,
  });

  // Reset revision state when switching reports, or surface live updates without ejecting historical readers
  useEffect(() => {
    const prev = trackedDocRef.current;
    if (prev.id !== activeDocId) {
      trackedDocRef.current = { id: activeDocId, revision: currentRevision };
      displayedLiveRevisionRef.current = null;
      const baseline = doc?.lastViewedRevision ?? null;
      const unseen = baseline !== null && currentRevision > baseline;
      setInitialLastViewedRevision(baseline);
      setRevisions([]);
      setActiveDiff(null);
      setDiffError(null);
      setLoadingDiff(false);
      setCompareFromRevision(null);
      setViewingRevision(null);
      setChangeTargets([]);
      setActiveJumpIndex(-1);
      setJumpAnnouncement('');
      pendingJumpRef.current = null;
      setShowChangesBar(unseen);
      setHighlightsEnabled(false);
      return;
    }
    if (activeDocId && currentRevision > prev.revision) {
      const priorRev = prev.revision;
      trackedDocRef.current = { id: activeDocId, revision: currentRevision };
      // Only move the read baseline forward to `priorRev` if the reader actually displayed it
      // and had no older unseen baseline waiting.
      setInitialLastViewedRevision((curBaseline) => {
        if (curBaseline !== null && curBaseline < priorRev) return curBaseline;
        return displayedLiveRevisionRef.current ?? curBaseline ?? priorRev;
      });
      // Never eject a reader inspecting a historical snapshot or an explicit comparison baseline.
      // Surface the quiet changes bar without forcing highlights on if the reader hasn't enabled them.
      if (viewingRevisionRef.current === null) {
        pendingJumpRef.current = null;
        setActiveJumpIndex(-1);
        setShowChangesBar(true);
      }
    }
  }, [activeDocId, currentRevision, doc?.lastViewedRevision]);

  const handleLiveLoaded = useCallback((loadedRev: number) => {
    displayedLiveRevisionRef.current = Math.max(displayedLiveRevisionRef.current ?? 0, loadedRev);
  }, []);

  const handleSelectViewRevision = useCallback((revNum: number | null) => {
    pendingJumpRef.current = null;
    setViewingRevision(revNum);
    setActiveJumpIndex(-1);
    setJumpAnnouncement('');
  }, []);

  // Fetch compact revision metadata list whenever the report has > 1 revisions on the server
  useEffect(() => {
    if (!canFetchRevisions || !activeDocId) {
      setRevisions([]);
      return;
    }
    const ctrl = new AbortController();
    void fetch(`/api/documents/${encodeURIComponent(activeDocId)}/revisions`, {
      signal: ctrl.signal,
    })
      .then((res) => (res.ok ? (res.json() as Promise<DocumentRevisionsResponse>) : null))
      .then((json) => {
        if (ctrl.signal.aborted || !json) return;
        setRevisions(json.revisions);
        const retained = new Set(json.revisions.map((r) => r.revisionNumber));
        // If a live publish or another tab pruned an explicitly selected baseline, fall back cleanly.
        if (compareFromRevisionRef.current !== null && !retained.has(compareFromRevisionRef.current)) {
          setCompareFromRevision(null);
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [activeDocId, canFetchRevisions, currentRevision, doc?.lastViewedRevision, revisionsRefreshNonce]);

  // Fetch structural diff whenever the "What changed" bar is open on the latest revision
  useEffect(() => {
    if (!canFetchRevisions || !activeDocId || !showChangesBar || viewingRevision !== null) {
      setLoadingDiff(false);
      return;
    }
    const ctrl = new AbortController();
    const params = new URLSearchParams();
    // Explicit baseline is strict; automatic baseline passes the locally observed baseline
    // with `fallback=1` so first-visit live jumps (v1 -> v3) keep v1 while pruned baselines
    // gracefully fall back to the oldest retained snapshot instead of 404ing.
    if (compareFromRevision !== null) {
      params.set('from', String(compareFromRevision));
    } else if (initialLastViewedRevision !== null && initialLastViewedRevision < currentRevision) {
      params.set('from', String(initialLastViewedRevision));
      params.set('fallback', '1');
    }
    params.set('to', String(currentRevision));
    const qs = params.toString();
    // Clear prior diff immediately so a failed replacement request can never retain stale highlights
    pendingJumpRef.current = null;
    setActiveDiff(null);
    setDiffError(null);
    setActiveJumpIndex(-1);
    setLoadingDiff(true);
    void fetch(`/api/documents/${encodeURIComponent(activeDocId)}/diff${qs ? `?${qs}` : ''}`, {
      signal: ctrl.signal,
    })
      .then((res) => {
        if (!res.ok) {
          // If an explicit baseline was pruned by another tab, refresh the revisions list immediately
          if (res.status === 404 && compareFromRevision !== null) {
            setRevisionsRefreshNonce((n) => n + 1);
          }
          throw new Error(`HTTP ${res.status}`);
        }
        return res.json() as Promise<DocumentDiffResponse>;
      })
      .then((json) => {
        if (ctrl.signal.aborted) return;
        setActiveDiff(json.diff);
        setDiffError(null);
        setActiveJumpIndex(-1);
        setLoadingDiff(false);
      })
      .catch(() => {
        if (ctrl.signal.aborted) return;
        setActiveDiff(null);
        setDiffError('Could not compare revisions');
        setLoadingDiff(false);
      });
    return () => ctrl.abort();
  }, [
    activeDocId,
    canFetchRevisions,
    compareFromRevision,
    currentRevision,
    diffRetryNonce,
    initialLastViewedRevision,
    showChangesBar,
    viewingRevision,
  ]);

  // Reconcile automatic comparison regardless of whether /revisions or /diff arrives first:
  // if the automatic baseline was pruned, re-fetch once with fallback=1 so diff & selector agree.
  useEffect(() => {
    if (
      !showChangesBar ||
      viewingRevision !== null ||
      compareFromRevision !== null ||
      !activeDiff ||
      revisions.length === 0
    ) {
      return;
    }
    if (revisions.some((r) => r.revisionNumber === activeDiff.fromRevision)) {
      prunedRetryKeyRef.current = null;
      return;
    }
    const retryKey = `${activeDocId ?? ''}|${currentRevision}|${activeDiff.fromRevision}|${revisions
      .map((r) => r.revisionNumber)
      .join(',')}`;
    if (prunedRetryKeyRef.current === retryKey) return;
    prunedRetryKeyRef.current = retryKey;
    setDiffRetryNonce((n) => n + 1);
  }, [activeDiff, activeDocId, compareFromRevision, currentRevision, revisions, showChangesBar, viewingRevision]);

  const isUnseenUpdate =
    initialLastViewedRevision !== null && currentRevision > initialLastViewedRevision;

  const changeHighlights = useMemo(
    () =>
      showChangesBar && viewingRevision === null && activeDiff
        ? { enabled: highlightsEnabled, diff: activeDiff }
        : { enabled: false, diff: null },
    [activeDiff, highlightsEnabled, showChangesBar, viewingRevision],
  );

  // Match TOC markers strictly by normalized titleKey when present (never falling back to raw index)
  const sectionDiffByIndex = useMemo(() => {
    const map = new Map<number, ReportSectionDiff>();
    if (!showChangesBar || !highlightsEnabled || viewingRevision !== null || !activeDiff) {
      return map;
    }
    const byTitleKey = new Map<string, ReportSectionDiff>();
    const byRawIndex = new Map<number, ReportSectionDiff>();
    for (const secDiff of activeDiff.sections) {
      if (secDiff.titleKey) byTitleKey.set(secDiff.titleKey, secDiff);
      else byRawIndex.set(secDiff.sectionIndex, secDiff);
    }
    const hasExplicitKeys = sections.some((s) => s.titleKey !== undefined);
    const seen = new Map<string, number>();
    sections.forEach((section, idx) => {
      if (hasExplicitKeys && !section.titleKey) return;
      const key = hasExplicitKeys ? section.titleKey! : buildTocSectionKey(section.title, seen);
      const hit = byTitleKey.get(key) ?? byRawIndex.get(idx);
      if (hit) map.set(idx, hit);
    });
    return map;
  }, [activeDiff, highlightsEnabled, sections, showChangesBar, viewingRevision]);

  const activeDiffKey =
    activeDocId && activeDiff
      ? `${activeDocId}|${activeDiff.fromRevision}|${activeDiff.toRevision}`
      : null;
  activeDiffKeyRef.current = activeDiffKey;

  const effectiveJumpTargets = useMemo<ReportChangeTarget[]>(() => {
    if (!showChangesBar || viewingRevision !== null || !activeDiff?.hasChanges) return [];
    if (changeTargets.length > 0) return changeTargets;
    const hasExplicitKeys = sections.some((s) => s.titleKey !== undefined);
    const seen = new Map<string, number>();
    const tocByTitleKey = new Map<string, { idx: number; section: ReportSection }>();
    sections.forEach((section, idx) => {
      if (hasExplicitKeys && !section.titleKey) return;
      const key = hasExplicitKeys ? section.titleKey! : buildTocSectionKey(section.title, seen);
      tocByTitleKey.set(key, { idx, section });
    });
    const fallback: ReportChangeTarget[] = [];
    if (activeDiff.introChanged) {
      fallback.push({
        key: 'intro',
        label: sections.length > 0 ? 'Summary & KPIs' : 'Updated content',
        kind: 'modified',
        sectionIndex: -1,
        top: 0,
      });
    }
    for (const secDiff of activeDiff.sections) {
      const fallbackSection = sections[secDiff.sectionIndex];
      const matched = secDiff.titleKey
        ? tocByTitleKey.get(secDiff.titleKey)
        : fallbackSection && (!hasExplicitKeys || Boolean(fallbackSection.titleKey))
          ? { idx: secDiff.sectionIndex, section: fallbackSection }
          : undefined;
      if (!matched) continue;
      fallback.push({
        key: `sec:${matched.idx}`,
        label: secDiff.title,
        kind: secDiff.kind,
        sectionIndex: matched.idx,
        top: matched.section.top,
      });
    }
    return fallback;
  }, [activeDiff, changeTargets, sections, showChangesBar, viewingRevision]);

  const priorRevisions = useMemo(
    () => revisions.filter((r) => r.revisionNumber < currentRevision),
    [currentRevision, revisions],
  );
  const selectedCompareFrom = useMemo(() => {
    if (compareFromRevision !== null) return compareFromRevision;
    if (
      activeDiff?.fromRevision !== undefined &&
      (priorRevisions.length === 0 ||
        priorRevisions.some((r) => r.revisionNumber === activeDiff.fromRevision))
    ) {
      return activeDiff.fromRevision;
    }
    if (
      initialLastViewedRevision !== null &&
      initialLastViewedRevision < currentRevision &&
      priorRevisions.some((r) => r.revisionNumber === initialLastViewedRevision)
    ) {
      return initialLastViewedRevision;
    }
    return priorRevisions[0]?.revisionNumber ?? currentRevision;
  }, [activeDiff?.fromRevision, compareFromRevision, currentRevision, initialLastViewedRevision, priorRevisions]);

  const activeJumpTarget =
    activeJumpIndex >= 0 && activeJumpIndex < effectiveJumpTargets.length
      ? effectiveJumpTargets[activeJumpIndex]
      : undefined;

  // A link to the report's comments (…/docs/<id>#comments) lands on the thread
  const { hash } = useLocation();
  useEffect(() => {
    if (hash !== '#comments' || !activeDocId) return;
    document.getElementById('comments')?.scrollIntoView?.({ block: 'start' });
  }, [hash, activeDocId]);

  const handleSectionsChange = useCallback((next: ReportSection[]) => {
    setSections((prev) => (sectionsEqual(prev, next) ? prev : next));
  }, []);

  const handleFieldTotalsChange = useCallback((next: ReportFieldTotals | null) => {
    setFieldTotals((prev) => (fieldTotalsEqual(prev, next) ? prev : next));
  }, []);

  const handleFrameElement = useCallback((el: HTMLIFrameElement | null) => {
    frameElRef.current = el;
  }, []);

  const getScrollMetrics = useCallback(() => {
    const iframe = frameElRef.current;
    if (!iframe) return null;
    const scroller = findActiveScrollContainer(iframe);
    if (scroller) {
      const scrollerRect = scroller.getBoundingClientRect();
      const iframeRect = iframe.getBoundingClientRect();
      const scrollY = scroller.scrollTop;
      return {
        scroller,
        scrollY,
        iframeTop: iframeRect.top - scrollerRect.top + scrollY,
      };
    }
    const scrollY = window.scrollY || window.pageYOffset || 0;
    return {
      scroller: null,
      scrollY,
      iframeTop: iframe.getBoundingClientRect().top + scrollY,
    };
  }, []);

  const clearFadeTimers = useCallback(() => {
    if (fadeTimersRef.current.fade !== undefined) {
      window.clearTimeout(fadeTimersRef.current.fade);
      fadeTimersRef.current.fade = undefined;
    }
    if (fadeTimersRef.current.hide !== undefined) {
      window.clearTimeout(fadeTimersRef.current.hide);
      fadeTimersRef.current.hide = undefined;
    }
  }, []);

  const handleFieldSaveStatusChange = useCallback(
    (next: FieldSaveStatus) => {
      clearFadeTimers();
      setFieldSaveStatus(next);
      setSavedFading(false);
      if (next === 'saved') {
        fadeTimersRef.current.fade = window.setTimeout(() => {
          setSavedFading(true);
        }, 1600);
        fadeTimersRef.current.hide = window.setTimeout(() => {
          setFieldSaveStatus('idle');
          setSavedFading(false);
        }, 2200);
      }
    },
    [clearFadeTimers],
  );

  // Reset table of contents and field save sign when switching reports
  useEffect(() => {
    clearFadeTimers();
    setSections([]);
    setFieldTotals(null);
    setActiveSectionIndex(0);
    setShowTocMenu(false);
    setFieldSaveStatus('idle');
    setSavedFading(false);
    return () => {
      clearFadeTimers();
    };
  }, [activeDocId, clearFadeTimers]);

  // Follow scroll and resize (rAF-throttled) to highlight the current section
  useEffect(() => {
    if (!hasToc) return;
    let rafId: number | null = null;

    const updateActive = () => {
      rafId = null;
      const metrics = getScrollMetrics();
      if (!metrics) return;
      const next = computeActiveSectionIndex({
        sections,
        iframeTop: metrics.iframeTop,
        scrollY: metrics.scrollY,
      });
      if (next >= 0) {
        setActiveSectionIndex((prev) => (prev === next ? prev : next));
      }
    };

    const scheduleUpdate = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(updateActive);
    };

    updateActive();

    const scrollAncestor = findScrollableAncestor(frameElRef.current);
    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    scrollAncestor?.addEventListener('scroll', scheduleUpdate, { passive: true });

    return () => {
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
      scrollAncestor?.removeEventListener('scroll', scheduleUpdate);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [getScrollMetrics, hasToc, sections]);

  // Close the narrow-screen section menu on outside click or Escape
  useEffect(() => {
    if (!showTocMenu) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (tocMenuRef.current && !tocMenuRef.current.contains(ev.target as Node)) {
        setShowTocMenu(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setShowTocMenu(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [showTocMenu]);

  const jumpToSection = useCallback(
    (index: number, toOpenField = false) => {
      const section = sections[index];
      const metrics = getScrollMetrics();
      if (!section || !metrics) return;
      // From the section list, an unfinished section opens at its first unanswered field,
      // which the report outlines briefly; a link to a section still lands at its start
      const open =
        toOpenField && section.fields?.openKey !== undefined ? section.fields : undefined;
      const top = computeSectionScrollTarget({
        iframeTop: metrics.iframeTop,
        sectionTop: open?.openTop ?? section.top,
        offset: open ? FIELD_SCROLL_OFFSET_PX : undefined,
      });
      if (open?.openKey) {
        frameElRef.current?.contentWindow?.postMessage(
          { type: 'pharos:outline-field', key: open.openKey },
          '*',
        );
      }
      setActiveSectionIndex(index);
      setShowTocMenu(false);
      // No glide when the person asked their system for less motion
      const behavior = scrollBehavior();
      if (metrics.scroller) {
        metrics.scroller.scrollTo({ top, behavior });
      } else {
        window.scrollTo({ top, behavior });
      }
    },
    [getScrollMetrics, sections],
  );

  const jumpToNextChange = useCallback(() => {
    if (effectiveJumpTargets.length === 0) return;
    const wasEnabled = highlightsEnabled;
    if (!wasEnabled) setHighlightsEnabled(true);
    const nextIdx = (activeJumpIndex + 1) % effectiveJumpTargets.length;
    const target = effectiveJumpTargets[nextIdx];
    if (!target) return;
    setActiveJumpIndex(nextIdx);
    setJumpAnnouncement(
      `Jumped to change ${nextIdx + 1} of ${effectiveJumpTargets.length}: ${target.label} (${target.kind === 'added' ? 'New' : 'Updated'})`,
    );
    const metrics = getScrollMetrics();
    if (metrics) {
      const top = computeSectionScrollTarget({
        iframeTop: metrics.iframeTop,
        sectionTop: target.top,
      });
      const behavior = scrollBehavior();
      if (metrics.scroller) {
        metrics.scroller.scrollTo({ top, behavior });
      } else {
        window.scrollTo({ top, behavior });
      }
    }
    if (wasEnabled) {
      frameElRef.current?.contentWindow?.postMessage(
        { type: 'pharos:pulse-change', key: target.key },
        '*',
      );
    } else if (activeDiffKeyRef.current) {
      pendingJumpRef.current = { diffKey: activeDiffKeyRef.current, targetKey: target.key };
    }
  }, [activeJumpIndex, effectiveJumpTargets, getScrollMetrics, highlightsEnabled]);

  const handleChangeTargetsChange = useCallback(
    (next: ReportChangeTarget[]) => {
      setChangeTargets(next);
      const pending = pendingJumpRef.current;
      if (!pending || next.length === 0) return;
      if (pending.diffKey !== activeDiffKeyRef.current) {
        pendingJumpRef.current = null;
        return;
      }
      pendingJumpRef.current = null;
      const matchedIdx = next.findIndex((t) => t.key === pending.targetKey);
      const resolvedIdx = matchedIdx >= 0 ? matchedIdx : 0;
      const resolved = next[resolvedIdx]!;
      setActiveJumpIndex(resolvedIdx);
      setJumpAnnouncement(
        `Jumped to change ${resolvedIdx + 1} of ${next.length}: ${resolved.label} (${resolved.kind === 'added' ? 'New' : 'Updated'})`,
      );
      const metrics = getScrollMetrics();
      if (metrics) {
        const top = computeSectionScrollTarget({
          iframeTop: metrics.iframeTop,
          sectionTop: resolved.top,
        });
        const behavior = scrollBehavior();
        if (metrics.scroller) {
          metrics.scroller.scrollTo({ top, behavior });
        } else {
          window.scrollTo({ top, behavior });
        }
      }
      frameElRef.current?.contentWindow?.postMessage(
        { type: 'pharos:pulse-change', key: resolved.key },
        '*',
      );
    },
    [getScrollMetrics],
  );

  // ?section=<title> (from a decision's details) opens the report at that section, once
  const [searchParams, setSearchParams] = useSearchParams();
  const sectionParam = searchParams.get('section');
  useEffect(() => {
    if (!sectionParam || sections.length === 0) return;
    const index = sections.findIndex((section) => section.title === sectionParam);
    if (index >= 0) jumpToSection(index);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('section');
        return next;
      },
      { replace: true },
    );
  }, [jumpToSection, sectionParam, sections, setSearchParams]);
  const decisionPanel = useDecisionParam();
  // ?task=<id> opens a linked task in a drawer over the report; one drawer at a time
  const taskParam = searchParams.get('task');
  const openTaskPanel = useCallback(
    (taskId: string) =>
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.set('task', taskId);
        next.delete('decision');
        return next;
      }),
    [setSearchParams],
  );
  const closeTaskPanel = useCallback(
    () =>
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete('task');
        return next;
      }),
    [setSearchParams],
  );
  // Closing a decision also drops a task left under it, so no hidden task drawer pops up after
  const closeDecisionPanel = useCallback(
    () =>
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete('decision');
        next.delete('task');
        return next;
      }),
    [setSearchParams],
  );
  const decisionHrefFor = useCallback(
    (dec: Decision) => {
      const next = new URLSearchParams(searchParams);
      next.set('decision', dec.id);
      next.delete('task');
      return `?${next.toString()}`;
    },
    [searchParams],
  );
  const openFile = useOpenFile();
  // The tasks, decisions and sources connected to this report, from the one connection graph
  const connections = useMemo(
    () => computeConnections(data, { kind: 'report', id: activeDocId ?? '' }),
    [data, activeDocId],
  );
  // Shared thread for the report and any comments stored directly on its linked decisions
  const reportComments = useMemo(
    () =>
      mergeThreadComments(
        doc?.comments,
        ...connections.decisions.map((d) =>
          (d.comments ?? []).map((c) => ({ ...c, contextLabel: d.title })),
        ),
      ),
    [doc?.comments, connections.decisions],
  );

  // Record lastViewedAt & acknowledged displayed revision when leaving or closing the tab.
  // Versioned server documents require the live iframe to actually finish loading first so
  // an unloaded revision is never marked read.
  // After the owner chose "Mark unread", leaving the page must not mark it read again.
  const keptUnreadDocRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeDocId) return;
    if (keptUnreadDocRef.current !== activeDocId) keptUnreadDocRef.current = null;
    const acknowledgeViewed = () => {
      if (keptUnreadDocRef.current === activeDocId) return;
      const displayedRev = displayedLiveRevisionRef.current;
      if (hasExplicitRevisionRef.current) {
        if (displayedRev !== null) {
          markDocumentViewed(activeDocId, displayedRev);
        }
      } else {
        markDocumentViewed(activeDocId);
      }
    };
    window.addEventListener('pagehide', acknowledgeViewed);
    return () => {
      window.removeEventListener('pagehide', acknowledgeViewed);
      acknowledgeViewed();
    };
  }, [activeDocId, markDocumentViewed]);

  // Marked unread elsewhere (another tab, or a live update from the server) while this page is
  // open: suppress pagehide/unmount auto-acknowledgement synchronously on SSE (even before the
  // debounced workspace refresh completes and even if this tab opened the report unread), and
  // also guard via read->unread state transition for non-SSE refreshes.
  useEffect(() => {
    if (!activeDocId) return;
    return subscribeDocumentUnread(activeDocId, () => {
      keptUnreadDocRef.current = activeDocId;
    });
  }, [activeDocId, subscribeDocumentUnread]);

  const docWasReadRef = useRef<{ id: string; read: boolean } | null>(null);
  const docIsRead = doc ? doc.lastViewedAt != null || doc.lastViewedRevision != null : false;
  useEffect(() => {
    if (!activeDocId || !doc || doc.id !== activeDocId) return;
    const seen = docWasReadRef.current;
    if (!seen || seen.id !== activeDocId) {
      docWasReadRef.current = { id: activeDocId, read: docIsRead };
      return;
    }
    if (seen.read && !docIsRead) keptUnreadDocRef.current = activeDocId;
    docWasReadRef.current = { id: activeDocId, read: docIsRead };
  }, [activeDocId, doc, docIsRead]);

  if (!project || !doc) {
    return (
      <div className="p-10">
        <p className="text-lead font-semibold">Report not found.</p>
        <Link to="/" className="mt-2 inline-block text-body text-[var(--accent)]">
          ← Back to Portfolio
        </Link>
      </div>
    );
  }

  const cert = certaintyMeta(doc.certainty);
  // One connection graph for the Connected strip, the waiting count and the decision rows below
  const linkedDecisions = connections.decisions;
  const openLinked = linkedDecisions.filter((d) => d.status === 'open').length;
  const panelDecision = decisionPanel.openId
    ? data.decisions.find((d) => d.id === decisionPanel.openId)
    : undefined;
  const panelTask = taskParam ? data.items.find((i) => i.id === taskParam) : undefined;
  const pinBusy = isPending(`pin:${doc.id}`);
  const safeActiveIndex = Math.min(
    Math.max(activeSectionIndex, 0),
    Math.max(sections.length - 1, 0),
  );
  const currentSection = sections[safeActiveIndex];

  return (
    <div className="min-h-full">
      <TopBar
        crumbs={[
          { label: 'Portfolio', to: '/' },
          projectCrumb(project),
          {
            label: 'Library',
            to: `/projects/${project.id}/docs`,
            title: 'Open the Library',
          },
          { label: doc.title },
        ]}
        chips={
          <>
            <Chip kind="kind" title={`Topic: ${doc.folder}`}>
              <span className="max-w-36 truncate">{doc.folder}</span>
            </Chip>
            <Chip kind="state" fg={cert.fg} mark={false} title={cert.hint}>
              {cert.label}
            </Chip>
            <Chip kind="date" title={`Written on ${formatShortDate(doc.updatedAt)}`}>
              {formatShortDate(doc.updatedAt)}
            </Chip>
          </>
        }
        actions={
          <>
            {fieldSaveStatus === 'saving' && (
              <span
                data-field-save-status="saving"
                className="grid h-ctl-sm w-ctl-sm shrink-0 place-items-center rounded-ctl"
                style={{ color: 'var(--mute)' }}
              >
                <Spinner label="Saving" />
              </span>
            )}
            {fieldSaveStatus === 'saved' && (
              <span
                role="status"
                title="Saved"
                aria-label="Saved"
                data-field-save-status="saved"
                className={`grid h-ctl-sm w-ctl-sm shrink-0 place-items-center rounded-ctl transition-opacity duration-500 ${
                  savedFading ? 'opacity-0' : 'opacity-100'
                }`}
                style={{ color: 'var(--ok)' }}
              >
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
            )}
            {fieldSaveStatus === 'error' && (
              <span
                role="status"
                title="Could not save. Your answers are kept in this browser and sent again every 10 seconds."
                aria-label="Could not save. Your answers are kept in this browser and sent again every 10 seconds."
                data-field-save-status="error"
                className="grid h-ctl-sm w-ctl-sm shrink-0 place-items-center rounded-ctl"
                style={{ color: 'var(--danger)' }}
              >
                <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
            )}

            {canFetchRevisions && (
              <button
                type="button"
                onClick={() => {
                  if (viewingRevision !== null) {
                    setViewingRevision(null);
                    setShowChangesBar(true);
                    return;
                  }
                  const nextOpen = !showChangesBar;
                  setShowChangesBar(nextOpen);
                  if (!nextOpen) {
                    pendingJumpRef.current = null;
                    setHighlightsEnabled(false);
                  }
                }}
                aria-pressed={showChangesBar || viewingRevision !== null}
                data-version-history-btn=""
                title={
                  isUnseenUpdate
                    ? `Updated to v${currentRevision} since your last read — show what changed`
                    : `Version v${currentRevision} — compare revisions and view history`
                }
                className="ph-icon-btn inline-flex items-center gap-1 whitespace-nowrap border-[var(--line)] px-1.5 text-small font-semibold hover:border-[var(--line-strong)] sm:px-2"
                style={
                  showChangesBar || viewingRevision !== null || isUnseenUpdate
                    ? { color: 'var(--accent)', borderColor: 'var(--accent)' }
                    : undefined
                }
              >
                <History className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="tabular">v{currentRevision}</span>
              </button>
            )}

            {hasToc && currentSection && (
              <div ref={tocMenuRef} className="relative xl:hidden">
                <button
                  type="button"
                  onClick={() => setShowTocMenu((v) => !v)}
                  title="Jump to section"
                  aria-label={`Jump to section, currently ${safeActiveIndex + 1}. ${currentSection.title}`}
                  aria-expanded={showTocMenu}
                  aria-haspopup="menu"
                  data-toc-trigger=""
                  // A hairline at rest, so it reads as a button and not as more of the path
                  className="ph-icon-btn inline-flex items-center gap-1 whitespace-nowrap border-[var(--line)] px-1.5 text-body font-normal hover:border-[var(--line-strong)] sm:gap-1.5 sm:px-2"
                  style={
                    showTocMenu ? { color: 'var(--accent)', borderColor: 'var(--accent)' } : undefined
                  }
                >
                  <List className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="tabular text-small" style={{ color: 'var(--faint)' }}>
                    {safeActiveIndex + 1}
                  </span>
                  {/* The section's name from 768 px; on a phone the number says where you are */}
                  <span
                    data-toc-trigger-title=""
                    className="hidden max-w-36 truncate md:inline"
                    style={{ color: 'var(--ink)' }}
                  >
                    {currentSection.title}
                  </span>
                  <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
                </button>

                {showTocMenu && (
                  <div
                    role="menu"
                    aria-label="Jump to section"
                    className="ph-panel ph-scroll absolute top-full right-0 z-30 mt-1.5 max-h-[60vh] w-[280px] overflow-y-auto p-1.5 ph-pop"
                  >
                    {fieldTotals && (
                      <div className="px-2.5 pt-1 pb-2">
                        <FillOverall totals={fieldTotals} />
                      </div>
                    )}
                    <ol className="m-0 list-none space-y-0.5 p-0">
                      {sections.map((section, idx) => {
                        const isActive = idx === safeActiveIndex;
                        const secDiff = sectionDiffByIndex.get(idx);
                        return (
                          <li key={`${idx}-${section.title}`}>
                            <button
                              type="button"
                              role="menuitem"
                              aria-current={isActive ? 'location' : undefined}
                              onClick={() => jumpToSection(idx, true)}
                              title={section.title}
                              className="flex h-ctl-sm w-full cursor-pointer items-center gap-2 rounded-ctl px-2.5 text-left text-body transition"
                              style={{
                                background: isActive ? 'var(--surface-2)' : 'transparent',
                                color: isActive ? 'var(--ink)' : 'var(--mute)',
                                fontWeight: isActive ? 600 : 400,
                              }}
                            >
                              <span
                                className="tabular w-4 shrink-0 text-right text-small"
                                style={{ color: isActive ? 'var(--accent)' : 'var(--faint)' }}
                              >
                                {idx + 1}
                              </span>
                              <span className="min-w-0 flex-1 truncate">{section.title}</span>
                              {secDiff && <SectionChangeMark diff={secDiff} />}
                              {fieldTotals && <SectionFillSlot section={section} />}
                            </button>
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                )}
              </div>
            )}

            {openLinked > 0 && (
              <a
                href="#report-decision"
                title={`${openLinked} ${openLinked === 1 ? 'decision' : 'decisions'} to answer, below the report`}
                aria-label={`${openLinked} ${openLinked === 1 ? 'decision' : 'decisions'} to answer, below the report`}
                className="ph-icon-btn px-1"
              >
                <WaitingCount
                  count={openLinked}
                  title={`${openLinked} ${openLinked === 1 ? 'decision' : 'decisions'} waiting on you`}
                />
              </a>
            )}
            <CopyReferenceButton
              kind="report"
              id={doc.id}
              className="ph-icon-btn hidden w-ctl-sm px-0 sm:inline-grid"
            />
            <button
              type="button"
              data-mark-unread={doc.id}
              onClick={() => {
                keptUnreadDocRef.current = doc.id;
                markDocumentUnread(doc.id);
                // Leave for the project's Library, where the row shows the blue mark again. A fixed
                // place, not history back: drawers opened in the reader add their own entries.
                navigate(`/projects/${project.id}/docs`);
              }}
              title="Mark unread"
              aria-label="Mark unread"
              className="ph-icon-btn w-ctl-sm px-0"
            >
              <Mail className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => togglePinDocument(doc.id)}
              disabled={pinBusy}
              title={doc.pinned ? 'Unpin report' : 'Pin report'}
              aria-label={doc.pinned ? 'Unpin report' : 'Pin report'}
              aria-pressed={doc.pinned}
              className="ph-icon-btn w-ctl-sm px-0"
              style={doc.pinned ? { color: 'var(--ink)' } : undefined}
            >
              {pinBusy ? (
                <Spinner label="Saving" />
              ) : (
                <Pin className="h-3.5 w-3.5" fill={doc.pinned ? 'currentColor' : 'none'} />
              )}
            </button>

            <OwnerMenu
              kind="report"
              id={doc.id}
              title={doc.title}
              archived={Boolean(doc.archivedAt)}
              buttonClassName="ph-icon-btn w-ctl-sm px-0"
              onDeleted={() => navigate(`/projects/${project.id}/docs`)}
            />
          </>
        }
      />

      {/* The report first, in the page's own look; its decision after it */}
      <div className={`${PAGE_COLUMN} py-6`}>
        <div className={hasToc ? 'flex items-start gap-8' : undefined}>
          <div className={hasToc ? 'min-w-0 flex-1 space-y-6' : 'space-y-6'}>
            {/* What this report connects to, visible at once above the report */}
            <ConnectedStrip
              connections={connections}
              layout="strip"
              surface="report"
              hrefForDecision={decisionHrefFor}
              onOpenFile={openFile}
              onOpenTask={openTaskPanel}
              resetKey={doc.id}
            />
            {(() => {
              if (viewingRevision === null) return <BoardOnReport doc={doc} />;
              const histRev = revisions.find((r) => r.revisionNumber === viewingRevision);
              if (!histRev?.boardJson) return null;
              return (
                <BoardOnReport
                  doc={{
                    ...doc,
                    html: '',
                    hasBoard: true,
                    boardJson: histRev.boardJson,
                  }}
                />
              );
            })()}
            {canFetchRevisions && (showChangesBar || viewingRevision !== null) && (
              <ReportChangesBar
                currentRevision={currentRevision}
                initialLastViewedRevision={initialLastViewedRevision}
                selectedCompareFrom={selectedCompareFrom}
                revisions={revisions}
                diff={activeDiff}
                diffError={diffError}
                loadingDiff={loadingDiff}
                isUnseenUpdate={isUnseenUpdate && compareFromRevision === null}
                highlightsEnabled={highlightsEnabled}
                viewingRevision={viewingRevision}
                jumpCount={effectiveJumpTargets.length}
                activeJumpIndex={activeJumpIndex}
                activeJumpLabel={activeJumpTarget?.label}
                jumpAnnouncement={jumpAnnouncement}
                onToggleHighlights={() =>
                  setHighlightsEnabled((v) => {
                    if (v) pendingJumpRef.current = null;
                    return !v;
                  })
                }
                onJumpToNextChange={jumpToNextChange}
                onSelectCompareFrom={(revNum) => {
                  pendingJumpRef.current = null;
                  setViewingRevision(null);
                  setCompareFromRevision(revNum);
                  setShowChangesBar(true);
                  setHighlightsEnabled(true);
                }}
                onRetryDiff={() => setDiffRetryNonce((n) => n + 1)}
                onSelectViewRevision={handleSelectViewRevision}
                onDismiss={() => {
                  pendingJumpRef.current = null;
                  setShowChangesBar(false);
                  setHighlightsEnabled(false);
                  setViewingRevision(null);
                  setJumpAnnouncement('');
                }}
              />
            )}
            <section aria-label={doc.title}>
              <HtmlReportFrame
                html={doc.html}
                htmlHash={doc.htmlHash}
                title={doc.title}
                projectId={project.id}
                documentId={doc.id}
                liveRevisionNumber={doc.revisionNumber}
                revisionNumber={viewingRevision ?? undefined}
                readOnly={viewingRevision !== null}
                version={doc.updatedAt}
                changeHighlights={changeHighlights}
                onSectionsChange={handleSectionsChange}
                onFieldTotalsChange={handleFieldTotalsChange}
                onChangeTargetsChange={handleChangeTargetsChange}
                onLiveLoaded={handleLiveLoaded}
                onFrameElement={handleFrameElement}
                onFieldSaveStatusChange={handleFieldSaveStatusChange}
                onOpenTask={openTaskPanel}
              />
            </section>

            {linkedDecisions.length > 0 && (
              <section
                id="report-decision"
                aria-label="Decision on this report"
                className="scroll-mt-20 space-y-2 border-t pt-6"
                style={{ borderColor: 'var(--line)' }}
              >
                <div className="divide-y divide-[var(--line)]">
                  {linkedDecisions.map((decision) => (
                    <DecisionRow
                      key={decision.id}
                      decision={decision}
                      href={decisionHrefFor(decision)}
                    />
                  ))}
                </div>
              </section>
            )}

            {/* The same thread shows in an open linked decision's panel; once is enough */}
            {panelDecision?.documentId !== doc.id && (
              <div
                id="comments"
                className="scroll-mt-20 border-t pt-6"
                style={{ borderColor: 'var(--line)' }}
              >
                <div className="max-w-[760px]">
                  <CommentThread
                    target={{ kind: 'document', id: doc.id }}
                    comments={reportComments}
                  />
                </div>
              </div>
            )}
          </div>

          {hasToc && (
            <aside
              className="sticky top-[76px] hidden w-[220px] shrink-0 self-start xl:block"
              aria-label="Table of contents"
            >
              <nav
                aria-label="Sections"
                className="ph-scroll max-h-[calc(100vh-110px)] overflow-y-auto"
              >
                <div
                  className="mb-2 pl-3 text-small font-semibold"
                  style={{ color: 'var(--faint)' }}
                >
                  Sections
                </div>
                {fieldTotals && (
                  <div className="mb-2.5 pr-2 pl-3">
                    <FillOverall totals={fieldTotals} />
                  </div>
                )}
                <ol
                  className="m-0 list-none space-y-0.5 border-l p-0"
                  style={{ borderColor: 'var(--line)' }}
                >
                  {sections.map((section, idx) => {
                    const isActive = idx === safeActiveIndex;
                    const secDiff = sectionDiffByIndex.get(idx);
                    return (
                      <li key={`${idx}-${section.title}`}>
                        <button
                          type="button"
                          aria-current={isActive ? 'location' : undefined}
                          onClick={() => jumpToSection(idx, true)}
                          title={section.title}
                          className="-ml-px flex h-ctl-sm w-full cursor-pointer items-center gap-2 border-l-2 pr-2 pl-3 text-left text-body transition hover:text-[var(--ink)]"
                          style={{
                            borderLeftColor: isActive ? 'var(--accent)' : 'transparent',
                            color: isActive ? 'var(--ink)' : 'var(--mute)',
                            fontWeight: isActive ? 600 : 400,
                          }}
                        >
                          <span
                            className="tabular w-4 shrink-0 text-right text-small"
                            style={{ color: isActive ? 'var(--accent)' : 'var(--faint)' }}
                          >
                            {idx + 1}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{section.title}</span>
                          {secDiff && <SectionChangeMark diff={secDiff} />}
                          {fieldTotals && <SectionFillSlot section={section} />}
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </nav>
            </aside>
          )}
        </div>
      </div>
      {panelDecision && (
        <DecisionDetailsDrawer
          key={panelDecision.id}
          decision={panelDecision}
          onClose={closeDecisionPanel}
          onOpenTask={openTaskPanel}
        />
      )}
      {!panelDecision && panelTask && (
        <TaskDetailsDrawer
          key={panelTask.id}
          item={panelTask}
          onClose={closeTaskPanel}
          onSelectItem={openTaskPanel}
          hrefForDecision={decisionHrefFor}
        />
      )}
    </div>
  );
}
