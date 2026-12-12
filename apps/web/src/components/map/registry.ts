import type { MapData, MapViewDef } from './types';
import { listBoards } from './views/board/board';
import { boardViewDef } from './views/board/def';

/**
 * Every map view, found by itself: each folder `views/<id>/` has an `index.ts` whose default
 * export is the view's `MapViewDef`. A new view is a new folder; nothing else is edited.
 */
const found = import.meta.glob<{ default: MapViewDef }>('./views/*/index.ts', { eager: true });

export const MAP_VIEWS: readonly MapViewDef[] = Object.values(found)
  .map((m) => m.default)
  .filter((v): v is MapViewDef => Boolean(v && v.id))
  .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

/** The view a project opens on when nothing else is chosen. */
export const DEFAULT_VIEW = 'plan';

/** Old address values that still work: `?view=map` was the map before the dropdown. */
const ALIASES: Record<string, string> = { map: 'plan' };

export function viewById(id: string | undefined, views: readonly MapViewDef[] = MAP_VIEWS): MapViewDef | undefined {
  if (!id) return undefined;
  const real = ALIASES[id] ?? id;
  return views.find((v) => v.id === real);
}

/** The views this project has data for, in dropdown order (hidden ones included). */
export function availableViews(data: MapData, views: readonly MapViewDef[] = MAP_VIEWS): MapViewDef[] {
  return views.filter((v) => {
    try {
      return v.isAvailable(data);
    } catch {
      return false;
    }
  });
}

/**
 * Which view is on: the address first, then the choice kept for the project, then Plan. A choice
 * that is hidden or has no data here falls back to the first view shown.
 */
export function resolveView(
  shown: readonly MapViewDef[],
  fromAddress: string | undefined,
  stored: string | undefined,
): MapViewDef | undefined {
  for (const id of [fromAddress, stored, DEFAULT_VIEW]) {
    const v = viewById(id, shown);
    if (v) return v;
  }
  return shown[0];
}

/** The views shown in the dropdown: available, not hidden; never none while one is available. */
export function shownViews(available: readonly MapViewDef[], hidden: readonly string[]): MapViewDef[] {
  const shown = available.filter((v) => !hidden.includes(v.id));
  return shown.length > 0 ? shown : available.slice(0, 1);
}

/** A board an agent made for this project, listed under "Boards made by agents". */
export interface MapBoard {
  id: string;
  title: string;
  /** Who made it (the report's author), shown muted on the right. */
  by?: string;
}

/**
 * Boards made by agents for this project: reports of kind "board", or any report carrying a
 * `pharos-board` data block (see `views/board/board.ts`), newest first.
 */
export function boardsFor(data: MapData): MapBoard[] {
  return listBoards(data).map(({ id, title, by }) => ({ id, title, ...(by ? { by } : {}) }));
}

/** The views that draw each board (`board:<id>`), for `resolveView` next to the shown views. */
export function boardViews(boards: readonly MapBoard[]): MapViewDef[] {
  return boards.map(boardViewDef);
}
