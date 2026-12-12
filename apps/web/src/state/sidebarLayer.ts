import { useSyncExternalStore } from 'react';
import type { UndoStep } from './sidebarActions';

/**
 * What the sidebar tree shows above the page: the Undo sign and the Move and Delete dialogs. The
 * tree itself can be in the pinned sidebar or in the one that slides out from the rail, which
 * closes when the pointer or the focus leaves it; this state lives outside it so a dialog or the
 * Undo sign stays when the sliding sidebar closes.
 */
export interface SidebarLayerState {
  undo: (UndoStep & { n: number }) | null;
  moving: string | null;
  deleting: string | null;
}

const EMPTY: SidebarLayerState = { undo: null, moving: null, deleting: null };
let state: SidebarLayerState = EMPTY;
let count = 0;
const listeners = new Set<() => void>();

function set(patch: Partial<SidebarLayerState>) {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
}

export const sidebarLayer = {
  get: () => state,
  showUndo: (step: UndoStep) => {
    count += 1;
    set({ undo: { ...step, n: count } });
  },
  clearUndo: (n?: number) => {
    if (n === undefined || state.undo?.n === n) set({ undo: null });
  },
  move: (projectId: string | null) => set({ moving: projectId }),
  askDelete: (projectId: string | null) => set({ deleting: projectId }),
  reset: () => {
    state = EMPTY;
    for (const fn of listeners) fn();
  },
};

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function useSidebarLayer(): SidebarLayerState {
  return useSyncExternalStore(subscribe, sidebarLayer.get, sidebarLayer.get);
}
