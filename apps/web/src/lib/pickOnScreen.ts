import { sectionKey } from './finder';

/**
 * Pick mode (the sidebar's Copy reference): which finder entry a click on the page means. Cards,
 * rows and panels carry their id in a data attribute; a report's contents list names its sections.
 * Clicks inside the report itself (a closed frame) are read by the report's own bridge
 * ('pharos:pick-*' messages, see ClipboardPicker).
 */
const ATTRS: ReadonlyArray<[attr: string, kind: 'task' | 'decision' | 'report' | 'file']> = [
  ['data-map-task', 'task'],
  ['data-map-list-task', 'task'],
  ['data-task-row', 'task'],
  ['data-task-details', 'task'],
  ['data-map-decision', 'decision'],
  ['data-decision-row', 'decision'],
  ['data-decision-details', 'decision'],
  ['data-map-report', 'report'],
  ['data-library-item', 'report'],
  ['data-report-summary', 'report'],
  ['data-map-file', 'file'],
  ['data-source-row', 'file'],
  ['data-source-chip', 'file'],
  ['data-file-preview', 'file'],
];

const SECTION_BUTTONS =
  'aside[aria-label="Table of contents"] button[title], [role="menu"][aria-label="Jump to section"] [role="menuitem"][title]';

export const PICKABLE = [...ATTRS.map(([a]) => `[${a}]`), '[data-plan-pick]', SECTION_BUTTONS].join(', ');

/** The report open on the page, from its address. */
export function reportIdFromPath(pathname: string): string | undefined {
  const m = /^\/projects\/[^/]+\/docs\/([^/?#]+)/.exec(pathname);
  return m ? decodeURIComponent(m[1]!) : undefined;
}

/** The element a pick would take, and the finder key it stands for. */
export function pickAt(
  target: Element | null,
  pathname: string,
): { element: Element; key: string } | null {
  const el = target?.closest(PICKABLE);
  if (!el) return null;
  if (el.matches(SECTION_BUTTONS)) {
    const docId = reportIdFromPath(pathname);
    const title = el.getAttribute('title')?.trim();
    return docId && title ? { element: el, key: sectionKey(docId, title) } : null;
  }
  for (const [attr, kind] of ATTRS) {
    const id = el.getAttribute(attr);
    if (id) return { element: el, key: `${kind}:${id}` };
  }
  // A row on the plan names its kind with its id ('task:…', 'decision:…', 'report:…')
  const planned = el.getAttribute('data-plan-pick');
  if (planned) return { element: el, key: planned };
  return null;
}

/**
 * Groups a pick can widen to with ↑ (Alt + wheel up): the pile a list row sits in, the list of a
 * phase, a stacked pile or a phase on the map, and any named group or region of a screen.
 */
const GROUPS =
  '[data-map-list-pile], [data-map-list], [data-map-pile], [data-map-phase], main section[aria-label], main [role="group"][aria-label], main [role="region"][aria-label]';

export interface ScreenGroupHit {
  element: Element;
  name: string;
  keys: string[];
  projectId?: string;
}

/** The project open on the page, from its address. */
export function projectIdFromPath(pathname: string): string | undefined {
  const m = /^\/projects\/([^/?#]+)/.exec(pathname);
  return m ? decodeURIComponent(m[1]!) : undefined;
}

/** The finder keys of the cards and rows inside an element, in screen order. */
function keysIn(el: Element, pathname: string): string[] {
  const keys: string[] = [];
  for (const inner of el.querySelectorAll(PICKABLE)) {
    const hit = pickAt(inner, pathname);
    if (hit && hit.element === inner && !keys.includes(hit.key)) keys.push(hit.key);
  }
  return keys;
}

/** The next named group around an element that holds more than it does; null at the top. */
export function widerAt(el: Element, pathname: string): ScreenGroupHit | null {
  const own = Math.max(1, keysIn(el, pathname).length);
  for (let up = el.parentElement?.closest(GROUPS); up; up = up.parentElement?.closest(GROUPS)) {
    const keys = keysIn(up, pathname);
    const name =
      up.getAttribute('aria-label')?.trim() || (up.hasAttribute('data-map-list') ? 'Tasks in this phase' : '');
    if (!name || keys.length <= own) continue;
    return { element: up, name, keys, projectId: projectIdFromPath(pathname) };
  }
  return null;
}

/** The section the reader page marks as the one being read, if any. */
export function currentSectionTitle(): string | undefined {
  const el = document.querySelector(
    'aside[aria-label="Table of contents"] button[aria-current="location"][title]',
  );
  return el?.getAttribute('title')?.trim() || undefined;
}
