import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { buildFinderIndex, parseReportPick, referenceText, reportPickText, screenGroupText } from '../lib/finder';
import { pickAt, reportIdFromPath, widerAt, type ScreenGroupHit } from '../lib/pickOnScreen';
import { useWorkspace } from '../state/workspace';
import { copyToClipboard } from './CopyReferenceButton';

/** Marks the sidebar button: a click on it while picking stops picking instead of picking it. */
export const PICK_TOGGLE_ATTR = 'data-pick-toggle';

/** Pointer events that never reach the page while picking. */
const BLOCKED = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu'];

/** The report frames on the page: they get 'pharos:pick-start' / 'pharos:pick-end'. */
function reportFrames(): HTMLIFrameElement[] {
  return [...document.querySelectorAll<HTMLIFrameElement>('main iframe[sandbox]')];
}

function postToFrames(type: 'pharos:pick-start' | 'pharos:pick-end' | 'pharos:pick-wider' | 'pharos:pick-narrower') {
  for (const frame of reportFrames()) frame.contentWindow?.postMessage({ type }, '*');
}

interface Hover {
  rect: DOMRect;
  label: string;
}

/** One step of the hovered pick: the card or row itself, then the groups around it that ↑ widened to. */
type Step =
  | { element: Element; key: string; group?: undefined }
  | { element: Element; key?: undefined; group: ScreenGroupHit & { phase?: boolean } };

/** The keys that widen and narrow the pick, shown as the label's tooltip. */
export const PICK_WIDER_HINT = '↑ wider · ↓ narrower';

/**
 * Pick mode: the pointer is a crosshair, the card, row, panel or report block under it gets an
 * outline and a small label with its path, and one click puts its reference on the clipboard.
 * One pick, then it ends; Escape cancels. Inside a report (a closed frame that page clicks do not
 * reach) the frame's own bridge does the same and sends back what was clicked.
 */
export function usePickMode({ onCopied }: { onCopied: () => void }): {
  picking: boolean;
  start: () => void;
  stop: () => void;
  toggle: () => void;
  layer: ReactNode;
} {
  const { data, pushToast } = useWorkspace();
  const { pathname } = useLocation();
  const [picking, setPicking] = useState(false);
  const [hover, setHover] = useState<Hover | null>(null);

  const index = useMemo(() => buildFinderIndex(data), [data]);
  const latest = useRef({ data, index, pathname, onCopied, pushToast });
  latest.current = { data, index, pathname, onCopied, pushToast };

  const start = useCallback(() => setPicking(true), []);
  const stop = useCallback(() => {
    setPicking(false);
    setHover(null);
  }, []);
  const toggle = useCallback(() => setPicking((on) => !on), []);

  const copy = useCallback(
    async (text: string) => {
      if (!text) return;
      // A click inside a report frame leaves the focus there; the page copies only when focused
      const toggleEl = document.querySelector<HTMLElement>(`[${PICK_TOGGLE_ATTR}]`);
      if (document.activeElement instanceof HTMLIFrameElement) toggleEl?.focus();
      if (await copyToClipboard(text)) {
        latest.current.onCopied();
        latest.current.pushToast('Reference copied', 'ok');
      }
    },
    [],
  );

  useEffect(() => {
    if (!picking) return;
    // The hovered pick and the groups ↑ widened it to; `at` is the step shown
    let steps: Step[] = [];
    let at = 0;
    const show = () => {
      const step = steps[at];
      if (!step) {
        setHover(null);
        return;
      }
      const entry = step.key ? latest.current.index.byKey.get(step.key) : undefined;
      const label = step.group
        ? [...(entry?.path ?? []), step.group.name].join(' › ')
        : entry
          ? [...entry.path, entry.title].join(' › ')
          : '';
      setHover({ rect: step.element.getBoundingClientRect(), label });
    };
    const textOf = (step: Step): string => {
      const { data: d, index: idx, pathname: path } = latest.current;
      if (step.group) return screenGroupText(d, idx, step.group, window.location.origin, path);
      const entry = idx.byKey.get(step.key);
      if (!entry) return '';
      const asReport = entry.kind === 'section' ? { ...entry, kind: 'report' as const } : entry;
      return referenceText(d, asReport, window.location.origin, entry.section);
    };
    const onBlocked = (e: Event) => {
      const target = e.target as Element | null;
      if (target?.closest?.(`[${PICK_TOGGLE_ATTR}]`)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type !== 'click') return;
      // A click on the label, or inside the widened group, picks what is outlined
      const step = steps[at];
      const onLabel = !!target?.closest?.('[data-pick-label]');
      const kept = step && (onLabel || (at > 0 && step.element.contains(target)));
      const hit = kept ? null : pickAt(target, latest.current.pathname);
      const text = kept ? textOf(step) : hit ? textOf({ element: hit.element, key: hit.key }) : '';
      if (!text) return;
      stop();
      void copy(text);
    };
    const onMove = (e: PointerEvent | MouseEvent) => {
      const target = e.target as Element | null;
      if (target?.closest?.('[data-pick-label]')) return;
      // Over a report: the report's own outline takes over
      if (target instanceof HTMLIFrameElement) {
        steps = [];
        at = 0;
        setHover(null);
        return;
      }
      if (at > 0 && steps[at]?.element.contains(target)) return;
      const hit = pickAt(target, latest.current.pathname);
      const entry = hit ? latest.current.index.byKey.get(hit.key) : undefined;
      steps = hit && entry ? [{ element: hit.element, key: hit.key }] : [];
      at = 0;
      show();
    };
    // A map card is drawn on its own, not inside its phase: the phase comes from the task's data
    const phaseOf = (key: string | undefined): Step | null => {
      if (!key?.startsWith('task:')) return null;
      const d = latest.current.data;
      const item = d.items.find((i) => i.id === key.slice(5));
      const stage = item?.stageId ? d.stages.find((s) => s.id === item.stageId) : undefined;
      if (!stage) return null;
      const phases = d.stages.filter((s) => s.projectId === stage.projectId).sort((a, b) => a.order - b.order);
      const element =
        document.querySelector(`[data-map-phase="${stage.id.replace(/["\\]/g, '')}"]`) ??
        steps[0]?.element.closest('[data-map-layer]')?.parentElement;
      if (!element) return null;
      const keys = d.items.filter((i) => i.stageId === stage.id).map((i) => `task:${i.id}`);
      return {
        element,
        group: { element, name: `Phase ${phases.indexOf(stage) + 1}: ${stage.title}`, keys, projectId: stage.projectId, phase: true },
      };
    };
    const wider = () => {
      const step = steps[at];
      if (!step) return;
      if (!steps[at + 1]) {
        // The smaller of the two comes first: the box around it on screen, or the task's phase; the phase is the top
        const group = step.group?.phase ? null : widerAt(step.element, latest.current.pathname);
        const phase = step.group?.phase ? null : phaseOf(steps[0]?.key);
        const next =
          phase &&
          (!group ||
            phase.group!.keys.length < group.keys.length ||
            (phase.group!.keys.length === group.keys.length && group.element.matches('[data-map-list]')))
            ? phase
            : group
              ? { element: group.element, group }
              : null;
        if (!next) return;
        steps.push(next);
      }
      at += 1;
      show();
    };
    const narrower = () => {
      if (at <= 0) return;
      at -= 1;
      show();
    };
    let lastWheel = -1000;
    const onWheel = (e: WheelEvent) => {
      if (!e.altKey || !e.deltaY || !steps.length) return;
      e.preventDefault();
      const now = Date.now();
      if (now - lastWheel < 150) return;
      lastWheel = now;
      if (e.deltaY < 0) wider();
      else narrower();
    };
    const onKey = (e: KeyboardEvent) => {
      // Arrow keys belong to pick mode only while it is on; the report under the pointer hears them too
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopImmediatePropagation();
        // The page's own pick when the pointer is on the page; else the report under it
        if (!steps.length) postToFrames(e.key === 'ArrowUp' ? 'pharos:pick-wider' : 'pharos:pick-narrower');
        else if (e.key === 'ArrowUp') wider();
        else narrower();
        return;
      }
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      stop();
    };
    const onMessage = (e: MessageEvent) => {
      // Only from a report frame on this page, the same check as the frame's other messages
      const frame = reportFrames().find((f) => f.contentWindow && e.source === f.contentWindow);
      if (!frame) return;
      const msg = e.data as { type?: unknown } | null;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'pharos:pick-cancel') {
        stop();
        return;
      }
      if (msg.type !== 'pharos:picked') return;
      const pick = parseReportPick(msg);
      const docId = reportIdFromPath(latest.current.pathname);
      if (!pick || !docId) return;
      stop();
      void copy(reportPickText(latest.current.data, docId, pick, window.location.origin));
    };
    for (const t of BLOCKED) window.addEventListener(t, onBlocked, true);
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('wheel', onWheel, { capture: true, passive: false });
    window.addEventListener('message', onMessage);
    document.documentElement.setAttribute('data-picking', '');
    postToFrames('pharos:pick-start');
    return () => {
      for (const t of BLOCKED) window.removeEventListener(t, onBlocked, true);
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('wheel', onWheel, { capture: true });
      window.removeEventListener('message', onMessage);
      document.documentElement.removeAttribute('data-picking');
      postToFrames('pharos:pick-end');
    };
  }, [picking, stop, copy]);

  const layer = picking ? (
    <>
      <style>{'html[data-picking],html[data-picking] *{cursor:crosshair!important}'}</style>
      {hover && (
        <>
        <div
          data-pick-outline=""
          aria-hidden="true"
          className="pointer-events-none fixed z-[70] rounded-ctl border-2"
          style={{
            top: hover.rect.top - 3,
            left: hover.rect.left - 3,
            width: hover.rect.width + 6,
            height: hover.rect.height + 6,
            borderColor: 'var(--accent)',
          }}
        />
        <div
          data-pick-label=""
          aria-hidden="true"
          title={PICK_WIDER_HINT}
          className="fixed z-[70] max-w-130 truncate rounded-ctl px-2 py-0.5 text-small font-semibold"
          style={{
            top: hover.rect.top - 26 < 4 ? hover.rect.bottom + 6 : hover.rect.top - 26,
            left: Math.max(4, hover.rect.left - 3),
            background: 'var(--accent)',
            color: 'var(--bg)',
          }}
        >
          {hover.label}
        </div>
        </>
      )}
    </>
  ) : null;

  return { picking, start, stop, toggle, layer };
}
