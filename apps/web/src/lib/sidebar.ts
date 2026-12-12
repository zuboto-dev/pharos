import { useCallback, useEffect, useState } from 'react';

/** Whether the full sidebar is pinned open ('1') or folded to the slim icon rail ('0'). */
export const SIDEBAR_PINNED_KEY = 'pharos-v2-sidebar-pinned';

/** Below this width the sidebar is always the slim rail; its button opens the sidebar on top. */
export const NARROW_QUERY = '(max-width: 959px)';

function readPinned(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_PINNED_KEY) !== '0';
  } catch {
    return true;
  }
}

/** Pinned by default; the choice is kept in this browser across reloads. */
export function useSidebarPinned(): [boolean, (pinned: boolean) => void] {
  const [pinned, setPinnedState] = useState(readPinned);
  const setPinned = useCallback((next: boolean) => {
    setPinnedState(next);
    try {
      window.localStorage.setItem(SIDEBAR_PINNED_KEY, next ? '1' : '0');
    } catch {
      // A browser that keeps nothing still folds and unfolds for this visit
    }
  }, []);
  return [pinned, setPinned];
}

function matchesNarrow(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia(NARROW_QUERY).matches;
  } catch {
    return false;
  }
}

/** True on a narrow window (a small laptop split, a tablet); follows resizing. */
export function useNarrowScreen(): boolean {
  const [narrow, setNarrow] = useState(matchesNarrow);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    let mq: MediaQueryList;
    try {
      mq = window.matchMedia(NARROW_QUERY);
    } catch {
      return;
    }
    const onChange = () => setNarrow(mq.matches);
    onChange();
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);
  return narrow;
}
