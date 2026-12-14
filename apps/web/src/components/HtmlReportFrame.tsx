import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  normalizeVisualReportHtml,
  withPharosFrameStyle,
  type DocumentFieldValuesInput,
  type ReportRevisionDiff,
} from '@pharos/schema';
import {
  clearPendingFields,
  hashHtml,
  loadPendingFields,
  parseReportFieldsPayload,
  saveCountedFields,
  savePendingFields,
  toPlainFieldValues,
  type FieldSaveStatus,
} from '../lib/reportFields';
import {
  parseReportFieldTotals,
  parseReportSections,
  type ReportFieldTotals,
  type ReportSection,
} from '../lib/reportToc';
import { useWorkspace } from '../state/workspace';
import { taskHref } from './ConnectedStrip';
import { ImageViewer, isViewerSrc, type ViewerImage } from './ImageViewer';
import { ThinBar } from './WorkingSign';

/** The page scrolls, never the report: the frame grows to the report's full height (one scroll bar). */
export const MAX_FRAME_HEIGHT = 200_000;

const FRAME_FOCUS_WINDOW_MS = 1500;
/** Pixels per line and the largest step for a wheel the report hands to the page. */
const WHEEL_LINE_PX = 16;
const WHEEL_MAX_STEP_PX = 4000;

/** The box that scrolls the page around the report: its nearest scrollable ancestor. */
export function findPageScroller(from: Element | null): HTMLElement {
  for (let el = from?.parentElement ?? null; el; el = el.parentElement) {
    const style = window.getComputedStyle(el);
    if (/(auto|scroll|overlay)/.test(style.overflowY) && el.scrollHeight > el.clientHeight) {
      return el;
    }
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

/**
 * Scrolls the page by a wheel the report could not use (`pharos:wheel`), at once, up or down only.
 * A sideways part is ignored: sideways swipes stay with the browser (back and forward).
 * Line and page steps (deltaMode 1 and 2) become pixels.
 */
export function scrollPageByWheel(
  frame: HTMLIFrameElement,
  msg: { deltaY?: unknown; deltaMode?: unknown },
): void {
  const dy = typeof msg.deltaY === 'number' && Number.isFinite(msg.deltaY) ? msg.deltaY : 0;
  if (dy === 0) return;
  const scroller = findPageScroller(frame);
  const mode = msg.deltaMode === 1 || msg.deltaMode === 2 ? msg.deltaMode : 0;
  const unitY = mode === 1 ? WHEEL_LINE_PX : mode === 2 ? scroller.clientHeight || window.innerHeight : 1;
  const top = Math.max(-WHEEL_MAX_STEP_PX, Math.min(WHEEL_MAX_STEP_PX, dy * unitY));
  if (typeof scroller.scrollBy === 'function') {
    scroller.scrollBy({ top, behavior: 'instant' });
  } else {
    scroller.scrollTop += top;
  }
}
/** How often answers that could not be saved are sent again. */
export const FIELD_RETRY_MS = 10_000;

export interface ReportChangeTarget {
  key: string;
  label: string;
  kind: 'added' | 'modified';
  sectionIndex: number;
  top: number;
}

export interface ReportChangeHighlightsConfig {
  enabled: boolean;
  diff: ReportRevisionDiff | null;
}

function parseChangeTargets(raw: unknown): ReportChangeTarget[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ReportChangeTarget[] = [];
  for (const item of raw.slice(0, 60)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.key !== 'string' ||
      typeof rec.label !== 'string' ||
      (rec.kind !== 'added' && rec.kind !== 'modified') ||
      typeof rec.sectionIndex !== 'number' ||
      typeof rec.top !== 'number' ||
      !Number.isFinite(rec.top)
    ) {
      continue;
    }
    out.push({
      key: rec.key,
      label: rec.label,
      kind: rec.kind,
      sectionIndex: rec.sectionIndex,
      top: rec.top,
    });
  }
  return out;
}

interface HtmlReportFrameProps {
  html: string;
  /** Optional server-computed HTML content key (used when slim workspace omitted `html`). */
  htmlHash?: string;
  title: string;
  projectId?: string;
  documentId?: string;
  /** Optional exact live revision number so `/reports/:docId?rev=<n>` is version-bound to the workspace diff. */
  liveRevisionNumber?: number;
  /** When set, loads the sandboxed historical snapshot at `/reports/:docId/revisions/:revisionNumber` in read-only mode. */
  revisionNumber?: number;
  /** Disables interactive form field loading/saving inside the frame (automatically enabled when `revisionNumber` is set). */
  readOnly?: boolean;
  version?: string;
  /** Optional structural diff highlights synced into the report iframe via `pharos:highlight-changes`. */
  changeHighlights?: ReportChangeHighlightsConfig | null;
  onSectionsChange?: (sections: ReportSection[]) => void;
  /** Answered and total fill-in fields across the report; `null` when it has none. */
  onFieldTotalsChange?: (totals: ReportFieldTotals | null) => void;
  onChangeTargetsChange?: (targets: ReportChangeTarget[]) => void;
  /** Called once the live (non-historical) iframe finishes loading, with the displayed revision number. */
  onLiveLoaded?: (revisionNumber: number) => void;
  onFrameElement?: (el: HTMLIFrameElement | null) => void;
  onFieldSaveStatusChange?: (status: FieldSaveStatus) => void;
  /** Opens a task the report points at on this page; without it the task opens on its map. */
  onOpenTask?: (taskId: string) => void;
}

/**
 * Renders a self-contained interactive HTML/SVG report inside a sandboxed iframe.
 * - Uses the strict CSP `/reports/:docId` route when connected to the local M2 server,
 *   and falls back to `srcDoc` in static offline mode.
 * - `sandbox="allow-scripts"` keeps the report isolated from parent DOM/storage/cookies.
 * - Resizes smoothly to the report's natural height so there are never double scrollbars.
 * - Syncs light/dark theme live and handles `pharos:open-file`, `pharos:open-item` (a `[data-item-id]`
 *   click: opens that task in its project's map, only for a task in this workspace),
 *   `pharos:sections` (with fill-in counts), `pharos:fields-request`, `pharos:fields`, `pharos:wheel`
 *   messages (`pharos:explain-term` is ignored).
 */
export function HtmlReportFrame({
  html,
  htmlHash,
  title,
  projectId,
  documentId,
  liveRevisionNumber,
  revisionNumber,
  readOnly,
  changeHighlights,
  onSectionsChange,
  onFieldTotalsChange,
  onChangeTargetsChange,
  onLiveLoaded,
  onFrameElement,
  onFieldSaveStatusChange,
  onOpenTask,
}: HtmlReportFrameProps) {
  const desiredReadOnly = Boolean(readOnly || revisionNumber !== undefined);
  const {
    data,
    theme,
    openFilePreview,
    getDocument,
    saveDocumentFields,
    connectionMode,
    demoSandbox,
  } = useWorkspace();
  const navigate = useNavigate();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  // The tasks a report may open; a ref, so task updates do not re-bind the message listener
  const itemsRef = useRef(data.items);
  itemsRef.current = data.items;
  const lastFrameFocusAtRef = useRef(-Infinity);
  const lastFrameLeftAtRef = useRef(0);
  const onSectionsChangeRef = useRef(onSectionsChange);
  onSectionsChangeRef.current = onSectionsChange;
  const onFieldTotalsChangeRef = useRef(onFieldTotalsChange);
  onFieldTotalsChangeRef.current = onFieldTotalsChange;
  const onChangeTargetsChangeRef = useRef(onChangeTargetsChange);
  onChangeTargetsChangeRef.current = onChangeTargetsChange;
  const onLiveLoadedRef = useRef(onLiveLoaded);
  onLiveLoadedRef.current = onLiveLoaded;
  const onFieldSaveStatusChangeRef = useRef(onFieldSaveStatusChange);
  onFieldSaveStatusChangeRef.current = onFieldSaveStatusChange;
  const onOpenTaskRef = useRef(onOpenTask);
  onOpenTaskRef.current = onOpenTask;
  const unsavedFieldsRef = useRef<DocumentFieldValuesInput>({});
  const saveSeqRef = useRef(0);
  const bridgeDirtyRef = useRef(false);
  const loadedFrameRef = useRef<{ frame: HTMLIFrameElement; ackKey: string } | null>(null);
  const bridgeReadyFrameRef = useRef<{ frame: HTMLIFrameElement; ackKey: string } | null>(null);
  const liveAckSrcRef = useRef<string | null>(null);
  const flushRequestedAtRef = useRef(-Infinity);
  const flushWaitersRef = useRef<Map<number, () => void>>(new Map());
  const flushSeqRef = useRef(0);

  const [height, setHeight] = useState(560);
  // Growth guard: a report whose content is sized to the frame (e.g. 100vh) would grow forever.
  // Growth is accepted until it repeats more than 15 times within 2 seconds; then the frame stops growing.
  const heightRef = useRef(560);
  const growthTimesRef = useRef<number[]>([]);
  const userUnfreezeTimesRef = useRef<number[]>([]);
  const frozenRef = useRef(false);
  const [viewer, setViewer] = useState<{ images: ViewerImage[]; index: number } | null>(null);
  const [loaded, setLoaded] = useState(false);

  const setFrameRef = useCallback(
    (el: HTMLIFrameElement | null) => {
      iframeRef.current = el;
      onFrameElement?.(el);
    },
    [onFrameElement],
  );

  // Key the server route by revision + HTML content hash so every versioned live load
  // is strictly bound to its revision (even rev=1) while field saves never reload the frame.
  const htmlKey = useMemo(() => htmlHash || hashHtml(html), [htmlHash, html]);
  const useServerRoute = connectionMode === 'server' && !demoSandbox && Boolean(documentId);
  // Offline (no server) the report is shown from memory: it gets the same bridge the server adds,
  // so it still reports its height and follows light and dark mode.
  const desiredSrcDocHtml = useMemo(
    () => (useServerRoute ? '' : withPharosFrameStyle(normalizeVisualReportHtml(html, title))),
    [html, title, useServerRoute],
  );
  const desiredServerSrc = useServerRoute
    ? revisionNumber !== undefined
      ? `/reports/${encodeURIComponent(documentId!)}/revisions/${revisionNumber}`
      : liveRevisionNumber !== undefined
        ? `/reports/${encodeURIComponent(documentId!)}?rev=${liveRevisionNumber}&h=${encodeURIComponent(htmlKey)}`
        : `/reports/${encodeURIComponent(documentId!)}?h=${encodeURIComponent(htmlKey)}`
    : undefined;
  const desiredMountKey =
    desiredServerSrc ??
    `srcdoc:${documentId ?? ''}:${liveRevisionNumber ?? 1}:${htmlKey}`;

  // Keep the outgoing editable live iframe mounted briefly while draining debounced `pharos:fields`
  // edits before swapping `key`/`src`/`srcDoc` on ANY replacement (live updates, history view, or doc change).
  type FrameTarget = {
    src: string | undefined;
    srcDocHtml: string;
    mountKey: string;
    documentId: string | undefined;
    readOnly: boolean;
    liveRevisionNumber: number | undefined;
    htmlKey: string;
  };
  const desiredTarget: FrameTarget = {
    src: desiredServerSrc,
    srcDocHtml: desiredSrcDocHtml,
    mountKey: desiredMountKey,
    documentId,
    readOnly: desiredReadOnly,
    liveRevisionNumber,
    htmlKey,
  };
  const [activeTarget, setActiveTarget] = useState<FrameTarget>(desiredTarget);
  const activeTargetRef = useRef<FrameTarget>(activeTarget);
  activeTargetRef.current = activeTarget;
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;

  const isReadOnly = activeTarget.readOnly;
  const activeDocumentId = activeTarget.documentId;
  const reportSrc = activeTarget.src;
  const srcDocHtml = activeTarget.srcDocHtml;
  const activeHtmlKey = activeTarget.htmlKey;
  const iframeMountKey = activeTarget.mountKey;
  const activeAckKey = `${iframeMountKey}|${activeTarget.liveRevisionNumber ?? 1}`;
  const activeAckKeyRef = useRef(activeAckKey);
  activeAckKeyRef.current = activeAckKey;

  const maybeAckLiveDisplayed = useCallback(() => {
    const target = activeTargetRef.current;
    const frame = iframeRef.current;
    const ackKey = activeAckKeyRef.current;
    if (target.readOnly || !frame) return;
    if (
      loadedFrameRef.current?.frame !== frame ||
      loadedFrameRef.current?.ackKey !== ackKey ||
      bridgeReadyFrameRef.current?.frame !== frame ||
      bridgeReadyFrameRef.current?.ackKey !== ackKey
    ) {
      return;
    }
    if (liveAckSrcRef.current === ackKey) return;
    liveAckSrcRef.current = ackKey;
    onLiveLoadedRef.current?.(target.liveRevisionNumber ?? 1);
  }, []);

  useEffect(() => {
    const cur = activeTargetRef.current;
    const mountChanged = cur.mountKey !== desiredMountKey || cur.srcDocHtml !== desiredSrcDocHtml;
    const metaChanged =
      cur.src !== desiredServerSrc ||
      cur.documentId !== documentId ||
      cur.readOnly !== desiredReadOnly ||
      cur.liveRevisionNumber !== liveRevisionNumber ||
      cur.htmlKey !== htmlKey;
    if (!mountChanged && !metaChanged) return;

    const nextTarget: FrameTarget = {
      src: desiredServerSrc,
      srcDocHtml: desiredSrcDocHtml,
      mountKey: desiredMountKey,
      documentId,
      readOnly: desiredReadOnly,
      liveRevisionNumber,
      htmlKey,
    };

    const win = iframeRef.current?.contentWindow;
    const currentFrameLoaded = Boolean(
      iframeRef.current && loadedFrameRef.current?.frame === iframeRef.current,
    );
    const mustFlushOutgoing = Boolean(
      mountChanged && !cur.readOnly && currentFrameLoaded && win && bridgeDirtyRef.current,
    );
    if (!mustFlushOutgoing) {
      setActiveTarget(nextTarget);
      return;
    }

    let cancelled = false;
    const seq = ++flushSeqRef.current;
    flushRequestedAtRef.current = Date.now();
    const finish = () => {
      flushWaitersRef.current.delete(seq);
      bridgeDirtyRef.current = false;
      if (!cancelled) setActiveTarget(nextTarget);
    };
    // Generous safety cap so delayed bridge flushes never drop pending edits; normal iframes ack in <5 ms
    const timer = window.setTimeout(finish, 3000);
    flushWaitersRef.current.set(seq, () => {
      window.clearTimeout(timer);
      finish();
    });
    try {
      win!.postMessage({ type: 'pharos:flush-fields', seq }, '*');
    } catch {
      window.clearTimeout(timer);
      finish();
    }

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      flushWaitersRef.current.delete(seq);
    };
  }, [desiredMountKey, desiredReadOnly, desiredServerSrc, desiredSrcDocHtml, documentId, htmlKey, liveRevisionNumber]);

  // A different report starts at the base height before its frame is drawn. Set later, the frame
  // would shrink with its transition while the new report measures itself, and keep that height.
  const frameKey = `${reportSrc ?? ''}|${activeHtmlKey}`;
  const [heightKey, setHeightKey] = useState(frameKey);
  if (heightKey !== frameKey) {
    setHeightKey(frameKey);
    setHeight(560);
  }

  const postTheme = () => {
    iframeRef.current?.contentWindow?.postMessage({ type: 'pharos:theme', theme }, '*');
  };

  const postChangeHighlights = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    const diff = changeHighlights?.diff ?? null;
    const revisionMatches =
      activeTarget.liveRevisionNumber === undefined ||
      !diff ||
      diff.toRevision === activeTarget.liveRevisionNumber;
    const enabled = Boolean(changeHighlights?.enabled && diff && !isReadOnly && revisionMatches);
    if (!enabled || !diff) {
      win.postMessage({ type: 'pharos:highlight-changes', enabled: false }, '*');
      return;
    }
    win.postMessage(
      {
        type: 'pharos:highlight-changes',
        enabled: true,
        introChanged: diff.introChanged,
        introChangedBlockFingerprints: diff.introChangedBlockFingerprints,
        introChangedFigureIndices: diff.introChangedFigureIndices,
        introChangedSvgIndices: diff.introChangedSvgIndices,
        sections: diff.sections.map((s) => ({
          sectionIndex: s.sectionIndex,
          ...(s.titleKey ? { titleKey: s.titleKey } : {}),
          title: s.title,
          kind: s.kind,
          changedBlockFingerprints: s.changedBlockFingerprints,
          changedFigureIndices: s.changedFigureIndices,
          changedSvgIndices: s.changedSvgIndices,
        })),
      },
      '*',
    );
  }, [activeTarget.liveRevisionNumber, changeHighlights, isReadOnly]);

  const postSavedFields = useCallback(() => {
    if (isReadOnly || !activeDocumentId || !iframeRef.current?.contentWindow) return;
    const doc = getDocument(activeDocumentId);
    const values: DocumentFieldValuesInput = {
      ...toPlainFieldValues(doc?.fieldValues),
      ...unsavedFieldsRef.current,
    };
    iframeRef.current.contentWindow.postMessage({ type: 'pharos:fields-values', values }, '*');
  }, [activeDocumentId, getDocument, isReadOnly]);

  const docIdRef = useRef(activeDocumentId);
  docIdRef.current = activeDocumentId;

  // Answers not saved yet are kept in this browser per report until the server has them
  const keepPending = useCallback(
    (docId: string) => {
      if (demoSandbox) return;
      const pending = unsavedFieldsRef.current;
      if (Object.keys(pending).length > 0) savePendingFields(docId, pending);
      else clearPendingFields(docId);
    },
    [demoSandbox],
  );

  // Send every unsaved answer; on success drop the keys whose value did not change meanwhile
  const sendPending = useCallback(
    (docId: string, showSaving: boolean) => {
      const sentSnapshot: DocumentFieldValuesInput = { ...unsavedFieldsRef.current };
      if (Object.keys(sentSnapshot).length === 0) return;
      keepPending(docId);
      const seq = ++saveSeqRef.current;
      if (showSaving) onFieldSaveStatusChangeRef.current?.('saving');
      void saveDocumentFields(docId, sentSnapshot).then((ok) => {
        if (docIdRef.current !== docId) return;
        if (ok) {
          const remaining: DocumentFieldValuesInput = {};
          for (const [key, val] of Object.entries(unsavedFieldsRef.current)) {
            if (sentSnapshot[key] !== val) {
              remaining[key] = val;
            }
          }
          unsavedFieldsRef.current = remaining;
          keepPending(docId);
          if (seq === saveSeqRef.current) {
            onFieldSaveStatusChangeRef.current?.('saved');
          }
        } else if (seq === saveSeqRef.current) {
          onFieldSaveStatusChangeRef.current?.('error');
        }
      });
    },
    [keepPending, saveDocumentFields],
  );

  // Switching reports: start from the answers this browser still holds for the new one
  useEffect(() => {
    unsavedFieldsRef.current =
      activeDocumentId && !demoSandbox ? loadPendingFields(activeDocumentId) : {};
    saveSeqRef.current += 1;
  }, [activeDocumentId, demoSandbox]);

  // Retry unsaved answers every 10 s and when the connection comes back
  useEffect(() => {
    if (isReadOnly || !activeDocumentId || connectionMode !== 'server' || demoSandbox) return;
    const retry = () => {
      if (Object.keys(unsavedFieldsRef.current).length > 0) sendPending(activeDocumentId, false);
    };
    retry();
    const timer = window.setInterval(retry, FIELD_RETRY_MS);
    window.addEventListener('online', retry);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', retry);
    };
  }, [activeDocumentId, connectionMode, demoSandbox, isReadOnly, sendPending]);

  // Show the working sign again and clear stale sections whenever the actual iframe target changes.
  // Depend on `srcDocHtml` (empty when using `/reports/:docId`) rather than raw `html` so on-demand
  // hydration of `doc.html` never resets `loaded` while the server iframe URL stays unchanged.
  useEffect(() => {
    const frame = iframeRef.current;
    const ackKey = activeAckKeyRef.current;
    const currentAlreadyLoaded = Boolean(
      frame && loadedFrameRef.current?.frame === frame && loadedFrameRef.current?.ackKey === ackKey,
    );
    setLoaded(currentAlreadyLoaded);
    loadedRef.current = currentAlreadyLoaded;
    if (!currentAlreadyLoaded) {
      loadedFrameRef.current = null;
    }
    if (
      !frame ||
      bridgeReadyFrameRef.current?.frame !== frame ||
      bridgeReadyFrameRef.current?.ackKey !== ackKey
    ) {
      bridgeReadyFrameRef.current = null;
    }
    bridgeDirtyRef.current = false;
    if (liveAckSrcRef.current !== ackKey) {
      liveAckSrcRef.current = null;
    }
    lastFrameFocusAtRef.current = -Infinity;
    // Each report measures itself from the start: a growth stop left by the previous report
    // would keep a long report shorter than its content (then it scrolls inside the frame).
    heightRef.current = 560;
    growthTimesRef.current = [];
    userUnfreezeTimesRef.current = [];
    frozenRef.current = false;
    onSectionsChangeRef.current?.([]);
    onFieldTotalsChangeRef.current?.(null);
    onChangeTargetsChangeRef.current?.([]);
  }, [iframeMountKey, reportSrc, srcDocHtml]);

  useEffect(() => {
    postTheme();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme, reportSrc, srcDocHtml]);

  useEffect(() => {
    if (!loaded) return;
    postChangeHighlights();
  }, [loaded, postChangeHighlights]);

  // Parent-side check: record when focus moves into this iframe (owner clicked inside the frame).
  useEffect(() => {
    const onWindowBlur = () => {
      if (iframeRef.current && document.activeElement === iframeRef.current) {
        lastFrameFocusAtRef.current = Date.now();
      }
    };
    // Focus coming back to the page from this frame: remember when, so a debounced save sent just after still counts.
    const onWindowFocus = () => {
      if (lastFrameFocusAtRef.current > lastFrameLeftAtRef.current) {
        lastFrameLeftAtRef.current = Date.now();
      }
    };
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', onWindowFocus);
    return () => {
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!iframeRef.current?.contentWindow || event.source !== iframeRef.current.contentWindow) {
        return;
      }
      const msg = event.data as {
        type?: string;
        height?: number;
        userAction?: boolean;
        deltaX?: unknown;
        deltaY?: unknown;
        deltaMode?: unknown;
        fileId?: string;
        itemId?: unknown;
        term?: string;
        sections?: unknown;
        sectionKeys?: unknown;
        fields?: unknown;
        targets?: unknown;
        values?: unknown;
        dirty?: unknown;
        seq?: unknown;
        src?: unknown;
        alt?: unknown;
        index?: unknown;
        images?: unknown;
      } | null;
      if (!msg || typeof msg !== 'object') return;
      // Acknowledge a live revision ONLY once BOTH the iframe load completed (visible) AND
      // the report's own Pharos bridge has signaled readiness (HTTP 404/500 pages never run the bridge).
      if (
        !activeTargetRef.current.readOnly &&
        iframeRef.current &&
        (msg.type === 'pharos:height' ||
          msg.type === 'pharos:sections' ||
          msg.type === 'pharos:fields-request')
      ) {
        bridgeReadyFrameRef.current = {
          frame: iframeRef.current,
          ackKey: activeAckKeyRef.current,
        };
        maybeAckLiveDisplayed();
      }
      if (msg.type === 'pharos:wheel') {
        // The report could not scroll this wheel itself: the page scrolls instead
        scrollPageByWheel(iframeRef.current, msg);
      } else if (msg.type === 'pharos:height' && typeof msg.height === 'number' && msg.height > 100) {
        const next = Math.min(Math.max(Math.ceil(msg.height), 260), MAX_FRAME_HEIGHT);
        if (next > heightRef.current) {
          const now = Date.now();
          const ownerFocused =
            document.activeElement === iframeRef.current ||
            now - lastFrameFocusAtRef.current <= FRAME_FOCUS_WINDOW_MS ||
            (lastFrameLeftAtRef.current > 0 && now - lastFrameLeftAtRef.current <= FRAME_FOCUS_WINDOW_MS);
          if (msg.userAction === true && ownerFocused) {
            // Deliberate user toggle inside a focused iframe can unfreeze a prior load-time freeze,
            // bounded to at most 3 unfreezes per 2 seconds so an inline script can never loop endlessly.
            const recentUnfreezes = userUnfreezeTimesRef.current.filter((at) => now - at < 2000);
            if (recentUnfreezes.length < 3) {
              recentUnfreezes.push(now);
              userUnfreezeTimesRef.current = recentUnfreezes;
              frozenRef.current = false;
              growthTimesRef.current = [];
            } else {
              frozenRef.current = true;
              return;
            }
          } else {
            if (frozenRef.current) return;
            const recent = growthTimesRef.current.filter((at) => now - at < 2000);
            recent.push(now);
            growthTimesRef.current = recent;
            if (recent.length > 15) {
              frozenRef.current = true;
              return;
            }
          }
        }
        heightRef.current = next;
        setHeight(next);
      } else if (msg.type === 'pharos:sections') {
        const parsed = parseReportSections(msg.sections, msg.sectionKeys);
        if (parsed) {
          onSectionsChangeRef.current?.(parsed);
          const totals = isReadOnly ? null : parseReportFieldTotals(msg.fields);
          onFieldTotalsChangeRef.current?.(totals);
          if (!isReadOnly && activeDocumentId && !demoSandbox) {
            saveCountedFields(activeDocumentId, activeHtmlKey, totals?.keys ?? []);
          }
        }
      } else if (msg.type === 'pharos:change-targets') {
        const targets = parseChangeTargets(msg.targets);
        if (targets) onChangeTargetsChangeRef.current?.(targets);
      } else if (msg.type === 'pharos:fields-request') {
        if (!isReadOnly) postSavedFields();
      } else if (msg.type === 'pharos:fields-dirty') {
        if (!isReadOnly && msg.dirty === true) {
          bridgeDirtyRef.current = true;
        }
      } else if (msg.type === 'pharos:fields-flushed') {
        bridgeDirtyRef.current = false;
        if (typeof msg.seq === 'number') {
          flushWaitersRef.current.get(msg.seq)?.();
        }
      } else if (msg.type === 'pharos:fields') {
        if (isReadOnly || !activeDocumentId) return;
        bridgeDirtyRef.current = false;
        // Answers count as the owner's while the owner is in the frame (or left it under 2 s ago),
        // or during an explicit parent-requested flush before swapping the live iframe.
        const now = Date.now();
        const ownerInFrame =
          document.activeElement === iframeRef.current ||
          (lastFrameLeftAtRef.current > 0 && now - lastFrameLeftAtRef.current < 2000) ||
          flushWaitersRef.current.size > 0 ||
          now - flushRequestedAtRef.current < 500;
        if (!ownerInFrame) return;
        const parsed = parseReportFieldsPayload(msg.values);
        if (!parsed) return;
        unsavedFieldsRef.current = { ...unsavedFieldsRef.current, ...parsed };
        sendPending(activeDocumentId, true);
      } else if (msg.type === 'pharos:open-image') {
        // Only right after the owner clicked in this frame (the same check as explain-term),
        // or while the owner is still in the frame, and only pictures carried in the report.
        const now = Date.now();
        const recentFocus = now - lastFrameFocusAtRef.current <= FRAME_FOCUS_WINDOW_MS;
        const inFrame = document.activeElement === iframeRef.current;
        if (!recentFocus && !inFrame) return;
        if (!isViewerSrc(msg.src)) return;
        const alt = typeof msg.alt === 'string' ? msg.alt.slice(0, 200) : '';
        const listed: ViewerImage[] = Array.isArray(msg.images)
          ? (msg.images as unknown[])
              .slice(0, 60)
              .filter((it): it is { src: string; alt?: unknown } =>
                Boolean(it && typeof it === 'object' && isViewerSrc((it as { src?: unknown }).src)),
              )
              .map((it) => ({ src: it.src, alt: typeof it.alt === 'string' ? it.alt.slice(0, 200) : '' }))
          : [];
        let index = listed.findIndex((it) => it.src === msg.src);
        const images = index >= 0 ? listed : [{ src: msg.src, alt }];
        if (index < 0) index = 0;
        setViewer({ images, index });
      } else if (msg.type === 'pharos:open-file' && typeof msg.fileId === 'string') {
        openFilePreview(msg.fileId);
      } else if (msg.type === 'pharos:open-item' && typeof msg.itemId === 'string') {
        // Only a task this workspace holds; an unknown id from a report is ignored
        const item = itemsRef.current.find((i) => i.id === msg.itemId);
        if (!item) return;
        if (onOpenTaskRef.current) onOpenTaskRef.current(item.id);
        else navigate(taskHref(item));
      }
      // `pharos:explain-term` (a click on an underlined term) is ignored: Pharos does not ask
      // agents for reports. The term's hover explanation lives inside the report itself.
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [
    activeDocumentId,
    activeHtmlKey,
    demoSandbox,
    getDocument,
    isReadOnly,
    maybeAckLiveDisplayed,
    navigate,
    openFilePreview,
    postSavedFields,
    projectId,
    sendPending,
  ]);

  return (
    <div className="relative" aria-busy={!loaded}>
      <ThinBar label="Loading report" active={!loaded} />
      <iframe
        key={iframeMountKey}
        ref={setFrameRef}
        title={title}
        src={reportSrc}
        srcDoc={reportSrc ? undefined : srcDocHtml}
        sandbox="allow-scripts"
        onLoad={(e) => {
          const el = e.currentTarget;
          if (el !== iframeRef.current) return;
          setLoaded(true);
          loadedRef.current = true;
          loadedFrameRef.current = { frame: el, ackKey: activeAckKey };
          postTheme();
          postChangeHighlights();
          maybeAckLiveDisplayed();
        }}
        style={{ height: `${height}px`, opacity: loaded ? 1 : 0 }}
        className="block w-full border-0 bg-transparent transition-[height,opacity] duration-150"
      />
      {viewer && (
        <ImageViewer
          images={viewer.images}
          startIndex={viewer.index}
          onClose={() => {
            setViewer(null);
            // Hand focus back to the page so the next click in the report counts as a new one
            lastFrameFocusAtRef.current = -Infinity;
          }}
        />
      )}
    </div>
  );
}
