import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Minus, Plus, Scan } from 'lucide-react';
import {
  formatZoomPercent,
  MAP_PAN_STEP,
  MAP_PAN_STEP_LARGE,
  MAX_MAP_ZOOM,
  MIN_MAP_ZOOM,
  stepZoom,
  zoomAroundPoint,
  zoomDeltaFromWheel,
} from '../../lib/mapZoom';
import { LAYER_MOVE_MS, easeOut, tweenView, type Rect, type View } from '../../lib/mapDepth';
import { ICON_BTN } from './ui';

/**
 * The map's camera, shared by every drawn view: where the plane sits (pan) and its size (zoom).
 * Zoom only scales; it never changes what the view shows. Ctrl/Cmd + wheel and pinch zoom about
 * the pointer, a drag moves the plane, +/-/0/F and the arrows work while the box has focus, and a
 * move between two views is eased out in about a third of a second (at once with reduced motion).
 * Any wheel, press or key stops a move where it is.
 */
export interface MapCamera {
  pan: { x: number; y: number };
  /** The zoom shown: the person's own, else the view's fit. */
  scale: number;
  /** Null while the view's fit decides the zoom. */
  zoom: number | null;
  /** True until the person moves or zooms: the view places itself. */
  autoCenter: boolean;
  setPan: React.Dispatch<React.SetStateAction<{ x: number; y: number }>>;
  setZoom: React.Dispatch<React.SetStateAction<number | null>>;
  setAutoCenter: React.Dispatch<React.SetStateAction<boolean>>;
  /** What the person sees right now, also between drawings. */
  viewRef: React.MutableRefObject<View>;
  /** Stops a moving view at once, where it is. */
  stopMove: () => void;
  /** Shows a view at once (the person's own from then on). */
  jumpTo: (v: View) => void;
  /** Eases from `from` to `to`; the anchor card grows or shrinks from its own spot. */
  moveView: (from: View, to: View, anchor: Rect | undefined) => void;
  zoomAround: (scale: number, anchor: { x: number; y: number }) => void;
  zoomStep: (direction: 1 | -1, anchor?: { x: number; y: number }) => void;
  /** Back to the view's own placement and fit. */
  reset: () => void;
  /** Whether a press has turned into a drag (a click after a drag does nothing). */
  dragged: () => boolean;
  pointer: {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
    onPointerUp: () => void;
    onPointerCancel: () => void;
  };
  /** Zoom and pan keys; true when the key was used. */
  onKey: (e: React.KeyboardEvent<HTMLDivElement>, actions: { reset: () => void; fit: () => void }) => boolean;
  /** A click on the empty box: false right after a drag (that click is used up). */
  takeClick: () => boolean;
}

/** Elements a press on the box leaves alone (a drag never starts on them). */
const NO_DRAG = 'button, a, input, textarea, select, [data-map-list]';

export function useMapCamera(opts: {
  viewportRef: RefObject<HTMLDivElement | null>;
  /** The zoom the view fits at, used until the person zooms. */
  fitScale: number;
  initialPan: { x: number; y: number };
  reducedMotion: boolean;
  /** The middle of what the person sees (for the zoom buttons and keys). */
  visibleCenter: () => { x: number; y: number };
}): MapCamera {
  const { viewportRef, fitScale, reducedMotion } = opts;
  const [zoom, setZoom] = useState<number | null>(null);
  const [autoCenter, setAutoCenter] = useState(true);
  const [pan, setPan] = useState(opts.initialPan);
  const scale = zoom ?? fitScale;
  const viewRef = useRef<View>({ scale, pan });
  viewRef.current = { scale, pan };
  const centerRef = useRef(opts.visibleCenter);
  centerRef.current = opts.visibleCenter;
  const reducedRef = useRef(reducedMotion);
  reducedRef.current = reducedMotion;

  const animRef = useRef<number | null>(null);
  const stopMove = useCallback(() => {
    if (animRef.current === null) return;
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(animRef.current);
    animRef.current = null;
  }, []);
  useEffect(() => stopMove, [stopMove]);

  const applyView = (v: View) => {
    viewRef.current = v;
    setZoom(v.scale);
    setPan(v.pan);
  };
  const jumpTo = useCallback(
    (v: View) => {
      stopMove();
      viewRef.current = v;
      setAutoCenter(false);
      setZoom(v.scale);
      setPan(v.pan);
    },
    [stopMove],
  );
  const moveView = (from: View, to: View, anchor: Rect | undefined) => {
    stopMove();
    setAutoCenter(false);
    if (reducedRef.current || typeof requestAnimationFrame !== 'function') {
      applyView(to);
      return;
    }
    applyView(from);
    let t0: number | null = null;
    const frame = (now: number) => {
      if (t0 === null) t0 = now;
      const t = Math.min(1, (now - t0) / LAYER_MOVE_MS);
      applyView(t >= 1 ? to : tweenView(from, to, anchor, easeOut(t)));
      animRef.current = t >= 1 ? null : requestAnimationFrame(frame);
    };
    animRef.current = requestAnimationFrame(frame);
  };

  const zoomAround = useCallback(
    (targetScale: number, anchor: { x: number; y: number }) => {
      stopMove();
      const current = viewRef.current;
      const next = zoomAroundPoint({ scale: current.scale, x: current.pan.x, y: current.pan.y }, targetScale, anchor);
      viewRef.current = { scale: next.scale, pan: { x: next.x, y: next.y } };
      setAutoCenter(false);
      setZoom(next.scale);
      setPan({ x: next.x, y: next.y });
    },
    [stopMove],
  );
  const zoomStep = useCallback(
    (direction: 1 | -1, anchor?: { x: number; y: number }) => {
      zoomAround(stepZoom(viewRef.current.scale, direction), anchor ?? centerRef.current());
    },
    [zoomAround],
  );
  const reset = useCallback(() => {
    stopMove();
    setZoom(null);
    setAutoCenter(true);
  }, [stopMove]);

  // Ctrl/Cmd + wheel and trackpad pinch zoom around the pointer; a plain wheel scrolls the page.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      // Any wheel over the map stops a moving view where it is
      stopMove();
      if (!e.ctrlKey && !e.metaKey) return;
      const delta = zoomDeltaFromWheel(e.deltaY, e.deltaMode);
      if (delta === 0) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const anchor = {
        x: (Number.isFinite(e.clientX) ? e.clientX : rect.left + rect.width / 2) - rect.left,
        y: (Number.isFinite(e.clientY) ? e.clientY : rect.top + rect.height / 2) - rect.top,
      };
      zoomAround(viewRef.current.scale + delta, anchor);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAround, stopMove, viewportRef]);

  const dragRef = useRef({ active: false, moved: false, startX: 0, startY: 0, origX: 0, origY: 0 });
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // A press anywhere on the map (a card too) stops a moving view where it is
    stopMove();
    if ((e.target as HTMLElement).closest(NO_DRAG)) return;
    e.currentTarget.focus({ preventScroll: true });
    dragRef.current = { active: true, moved: false, startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
    // The pointer is captured only once a drag starts (see onPointerMove): capturing on press
    // would send the click and double-click to the map instead of the card under the pointer.
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    if (!dragRef.current.moved && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) {
      dragRef.current.moved = true;
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore synthetic pointer events without an active pointer
      }
    }
    const nextPan = { x: dragRef.current.origX + dx, y: dragRef.current.origY + dy };
    viewRef.current = { ...viewRef.current, pan: nextPan };
    setAutoCenter(false);
    setPan(nextPan);
  };
  const onPointerUp = () => {
    dragRef.current.active = false;
  };
  const onPointerCancel = () => {
    dragRef.current.active = false;
    dragRef.current.moved = false;
  };
  const takeClick = () => {
    if (dragRef.current.moved) {
      dragRef.current.moved = false;
      return false;
    }
    return true;
  };

  const onKey = (e: React.KeyboardEvent<HTMLDivElement>, actions: { reset: () => void; fit: () => void }) => {
    if (e.key === '+' || e.key === '=') zoomStep(1);
    else if (e.key === '-' || e.key === '_') zoomStep(-1);
    else if (e.key === '0') actions.reset();
    else if (e.key === 'f' || e.key === 'F') actions.fit();
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const step = e.shiftKey ? MAP_PAN_STEP_LARGE : MAP_PAN_STEP;
      const dx = e.key === 'ArrowLeft' ? step : e.key === 'ArrowRight' ? -step : 0;
      const dy = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0;
      const nextPan = { x: viewRef.current.pan.x + dx, y: viewRef.current.pan.y + dy };
      viewRef.current = { ...viewRef.current, pan: nextPan };
      setAutoCenter(false);
      setPan(nextPan);
    } else return false;
    e.preventDefault();
    return true;
  };

  return {
    pan,
    scale,
    zoom,
    autoCenter,
    setPan,
    setZoom,
    setAutoCenter,
    viewRef,
    stopMove,
    jumpTo,
    moveView,
    zoomAround,
    zoomStep,
    reset,
    dragged: () => dragRef.current.moved,
    pointer: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel },
    onKey,
    takeClick,
  };
}

/** True when a key press belongs to a field, not to the map. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return Boolean(
    el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable),
  );
}

/** The zoom controls of a drawn view, for the right side of the map bar. */
export function ZoomControls({
  camera,
  onReset,
  onFit,
}: {
  camera: Pick<MapCamera, 'scale' | 'zoomStep'>;
  onReset: () => void;
  onFit: () => void;
}) {
  const { scale } = camera;
  return (
    <div className="inline-flex items-center gap-0.5" aria-label="Map zoom controls">
      <button
        type="button"
        onClick={() => camera.zoomStep(-1)}
        disabled={scale <= MIN_MAP_ZOOM}
        aria-label="Zoom out"
        title="Zoom out (-)"
        className={ICON_BTN}
        style={{ color: 'var(--mute)' }}
      >
        <Minus className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={onReset}
        aria-label={`Zoom ${formatZoomPercent(scale)}, reset to 100%`}
        title="Normal size (0)"
        data-zoom-percent
        className="tabular h-ctl-sm min-w-11 cursor-pointer rounded-ctl px-1.5 text-small font-semibold transition hover:bg-[var(--surface-2)] hover:text-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-40"
        style={{ color: 'var(--mute)' }}
      >
        {formatZoomPercent(scale)}
      </button>
      <button
        type="button"
        onClick={() => camera.zoomStep(1)}
        disabled={scale >= MAX_MAP_ZOOM}
        aria-label="Zoom in"
        title="Zoom in (+)"
        className={ICON_BTN}
        style={{ color: 'var(--mute)' }}
      >
        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={onFit}
        aria-label="Fit map to box"
        title="Fit map to box (F)"
        className={ICON_BTN}
        style={{ color: 'var(--mute)' }}
      >
        <Scan className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
