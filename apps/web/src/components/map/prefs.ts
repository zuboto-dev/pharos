import { useCallback, useEffect, useState } from 'react';

/**
 * The view chosen on a project's map and the views hidden there, kept in this browser per
 * project: `pharos-v2-map-views:<projectId>` → `{ "view": "list", "hidden": ["timeline"] }`.
 */
export const MAP_VIEWS_KEY = 'pharos-v2-map-views';

export interface ViewPrefs {
  view?: string;
  hidden: string[];
}

const keyFor = (projectId: string) => `${MAP_VIEWS_KEY}:${projectId}`;

export function readViewPrefs(projectId: string): ViewPrefs {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(keyFor(projectId)) : null;
    if (!raw) return { hidden: [] };
    const parsed = JSON.parse(raw) as { view?: unknown; hidden?: unknown };
    return {
      view: typeof parsed.view === 'string' ? parsed.view : undefined,
      hidden: Array.isArray(parsed.hidden) ? parsed.hidden.filter((v): v is string => typeof v === 'string') : [],
    };
  } catch {
    return { hidden: [] };
  }
}

export function writeViewPrefs(projectId: string, prefs: ViewPrefs): void {
  try {
    if (!prefs.view && prefs.hidden.length === 0) window.localStorage.removeItem(keyFor(projectId));
    else window.localStorage.setItem(keyFor(projectId), JSON.stringify(prefs));
  } catch {
    // Kept for this visit only
  }
}

/** The project's prefs, read again when the project changes; `update` saves at once. */
export function useViewPrefs(projectId: string): [ViewPrefs, (patch: Partial<ViewPrefs>) => void] {
  const [state, setState] = useState(() => ({ projectId, prefs: readViewPrefs(projectId) }));
  const prefs = state.projectId === projectId ? state.prefs : readViewPrefs(projectId);
  useEffect(() => {
    if (state.projectId !== projectId) setState({ projectId, prefs: readViewPrefs(projectId) });
  }, [projectId, state.projectId]);
  const update = useCallback(
    (patch: Partial<ViewPrefs>) => {
      setState((prev) => {
        const base = prev.projectId === projectId ? prev.prefs : readViewPrefs(projectId);
        const next = { ...base, ...patch };
        writeViewPrefs(projectId, next);
        return { projectId, prefs: next };
      });
    },
    [projectId],
  );
  return [prefs, update];
}
