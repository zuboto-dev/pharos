/** Shared looks and sizes of the map frame and its views. */

/** A 28 px icon button in the map bar and the panel header. */
export const ICON_BTN =
  'grid h-ctl-sm w-ctl-sm cursor-pointer place-items-center rounded-ctl transition hover:bg-[var(--surface-2)] hover:text-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-40';

/** A pressed toggle in the bar: ink on paper, reversed. */
export const PRESSED = { background: 'var(--ink)', color: 'var(--bg)' } as const;

/** The panel beside the map for a task, file or phase (a report opens its page instead). */
export const PANEL_W = 360;
/** The decision panel needs room for its picture and options. */
export const DECISION_PANEL_W = 460;
/** Space kept around a drawn view inside the box. */
export const MAP_PAD_X = 20;
export const MAP_PAD_Y = 16;
/** Full screen lets cards grow to this size; the normal box stops at 100%. */
export const EXPANDED_FIT_MAX = 1.3;
/** How long "show me where" outlines a card. */
export const LOCATE_MS = 2000;
/** The list beside the map, and a view switch, fade in this fast (none with reduced motion). */
export const LAYER_FADE_MS = 120;
/** Ease-out as a CSS curve, the same as the view's move (cubic, no overshoot). */
export const EASE_OUT_CSS = 'cubic-bezier(0.33, 1, 0.68, 1)';

/**
 * The map box keeps one height at every level; larger maps are reached by zoom and drag. It
 * reaches down to the bottom of the window, less the page's own bottom padding, so the page
 * itself does not scroll; never shorter than this on a short window.
 */
export const BOX_MIN_H = 440;
/** The page's bottom padding under the map box (py-6) plus the box's own border. */
const PAGE_BOTTOM_GAP = 24 + 1;

export function windowHeight(): number {
  return typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 900;
}

/** The box height for a window this tall, with the map starting this far down the page. */
export function normalBoxHeight(winH: number, top: number): number {
  return Math.max(BOX_MIN_H, Math.round(winH - top - PAGE_BOTTOM_GAP));
}

/** How far down the page (not the screen) an element starts: its scrolling parents' scroll added. */
export function pageTop(el: HTMLElement): number {
  let top = el.getBoundingClientRect().top;
  // Up to the page itself, whose scroll is the window's
  for (let p = el.parentElement; p; p = p.parentElement) top += p.scrollTop;
  return top;
}

/** A report's page in the Library: Portfolio › project › Library › report. */
export function reportPath(projectId: string, docId: string): string {
  return `/projects/${projectId}/docs/${encodeURIComponent(docId)}`;
}
