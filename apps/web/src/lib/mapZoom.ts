export const MIN_MAP_ZOOM = 0.4;
export const MAX_MAP_ZOOM = 2.0;
export const MAP_ZOOM_STEP = 0.1;
export const MAP_PAN_STEP = 40;
export const MAP_PAN_STEP_LARGE = 120;

export interface Point {
  x: number;
  y: number;
}

export interface MapViewport {
  scale: number;
  x: number;
  y: number;
}

/** Clamps a zoom factor to the supported 40%–200% range. */
export function clampZoom(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  const clamped = Math.min(MAX_MAP_ZOOM, Math.max(MIN_MAP_ZOOM, scale));
  return Math.round(clamped * 1000) / 1000;
}

/** Steps zoom in (+1) or out (-1) by 10%, clamped to 40%–200%. */
export function stepZoom(scale: number, direction: 1 | -1): number {
  const next = Math.round((scale + direction * MAP_ZOOM_STEP) * 100) / 100;
  return clampZoom(next);
}

/**
 * Translates a wheel event's deltaY into a zoom delta.
 * Mouse wheel notches move in 10% steps; fine trackpad pinch events scale smoothly.
 */
export function zoomDeltaFromWheel(deltaY: number, deltaMode = 0): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 0;
  const dir = deltaY < 0 ? 1 : -1;
  if (deltaMode !== 0 || Math.abs(deltaY) >= 24) {
    return dir * MAP_ZOOM_STEP;
  }
  const mag = Math.min(MAP_ZOOM_STEP, Math.max(0.01, Math.abs(deltaY) * 0.005));
  return (dir * Math.round(mag * 100)) / 100;
}

/**
 * Computes the new pan and clamped scale so that the map coordinate under `anchor`
 * (in viewport coordinates) stays pinned to `anchor` after zooming.
 */
export function zoomAroundPoint(
  viewport: MapViewport,
  targetScale: number,
  anchor: Point,
): MapViewport {
  const nextScale = clampZoom(targetScale);
  if (nextScale === viewport.scale || viewport.scale <= 0) {
    return { scale: nextScale, x: viewport.x, y: viewport.y };
  }
  const ratio = nextScale / viewport.scale;
  return {
    scale: nextScale,
    x: anchor.x - (anchor.x - viewport.x) * ratio,
    y: anchor.y - (anchor.y - viewport.y) * ratio,
  };
}

/** Computes a centered transform that fits the map content inside the viewport box. */
export function computeFitViewport(params: {
  contentWidth: number;
  contentHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  padX?: number;
  padY?: number;
  maxScale?: number;
  fallbackScale?: number;
}): MapViewport {
  const {
    contentWidth,
    contentHeight,
    viewportWidth,
    viewportHeight,
    padX = 20,
    padY = 16,
    maxScale = MAX_MAP_ZOOM,
    fallbackScale = 1,
  } = params;

  if (viewportWidth <= 0 || viewportHeight <= 0 || contentWidth <= 0 || contentHeight <= 0) {
    return { scale: clampZoom(fallbackScale), x: padX, y: padY };
  }

  const availW = Math.max(1, viewportWidth - padX * 2);
  const availH = Math.max(1, viewportHeight - padY * 2);
  const rawFit = Math.min(availW / contentWidth, availH / contentHeight, maxScale);
  const scale = clampZoom(Math.round(rawFit * 100) / 100);
  const x = Math.round((viewportWidth - contentWidth * scale) / 2);
  const y = Math.round((viewportHeight - contentHeight * scale) / 2);
  return { scale, x, y };
}

/** Formats a zoom scale factor as a whole-number percentage (e.g. 1 -> "100%"). */
export function formatZoomPercent(scale: number): string {
  return `${Math.round(clampZoom(scale) * 100)}%`;
}
