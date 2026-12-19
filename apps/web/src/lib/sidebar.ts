import { useEffect, useState, useSyncExternalStore } from 'react';

/** Whether the full sidebar is pinned open ('1') or folded to the slim icon rail ('0'). */
export const SIDEBAR_PINNED_KEY = 'pharos-v2-sidebar-pinned';

/** Below this width the sidebar is always the slim rail; its button opens the sidebar on top. */
export const NARROW_QUERY = '(max-width: 959px)';

const SIDEBAR_PINNED_REV_KEY = 'pharos-v2-sidebar-pinned-rev';
const STORAGE_UNREADABLE = Symbol('sidebar-storage-unreadable');
let localSidebarRevCounter = 0;

function nextSidebarRevToken(): string {
  localSidebarRevCounter += 1;
  return `${Date.now().toString(36)}-${localSidebarRevCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

const listeners = new Set<() => void>();
let memoryPinned: boolean | null = null;
/** Storage value & write revision observed when `memoryPinned` fell back to memory, for ABA-safe cross-tab reconciliation. */
let memoryPinnedBase: boolean | undefined | typeof STORAGE_UNREADABLE = undefined;
let memoryPinnedBaseRev: string | undefined | typeof STORAGE_UNREADABLE = undefined;
let overridePinned: boolean | null = null;

function readStoredSidebarPinned(): boolean | undefined | typeof STORAGE_UNREADABLE {
  if (typeof window === 'undefined') return undefined;
  try {
    const val = window.localStorage.getItem(SIDEBAR_PINNED_KEY);
    if (val === '1') return true;
    if (val === '0') return false;
  } catch {
    return STORAGE_UNREADABLE;
  }
  return undefined;
}

function readStoredSidebarRev(): string | undefined | typeof STORAGE_UNREADABLE {
  if (typeof window === 'undefined') return undefined;
  try {
    return window.localStorage.getItem(SIDEBAR_PINNED_REV_KEY) ?? undefined;
  } catch {
    return STORAGE_UNREADABLE;
  }
}

function bumpStoredSidebarRev(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SIDEBAR_PINNED_REV_KEY, nextSidebarRevToken());
  } catch {
    // Best-effort ABA revision marker
  }
}

function reconcileSidebarFallbackCore(): boolean {
  if (memoryPinned === null) return false;
  const curStored = readStoredSidebarPinned();
  if (curStored === STORAGE_UNREADABLE) return false;
  const curRev = readStoredSidebarRev();
  if (curStored === memoryPinned) {
    memoryPinned = null;
    memoryPinnedBase = undefined;
    memoryPinnedBaseRev = undefined;
    return true;
  }
  if (memoryPinnedBase === STORAGE_UNREADABLE) {
    memoryPinnedBase = curStored;
    memoryPinnedBaseRev = curRev;
    return false;
  }
  let revChanged = false;
  if (memoryPinnedBaseRev === STORAGE_UNREADABLE) {
    if (curRev !== STORAGE_UNREADABLE) memoryPinnedBaseRev = curRev;
  } else if (curRev !== STORAGE_UNREADABLE && curRev !== memoryPinnedBaseRev) {
    revChanged = true;
  }
  if (curStored !== memoryPinnedBase || revChanged) {
    memoryPinned = null;
    memoryPinnedBase = undefined;
    memoryPinnedBaseRev = undefined;
    return true;
  }
  return false;
}

/** Reconciles blocked sidebar memory fallback against live `localStorage` (value + rev) and notifies listeners if changed. */
export function reconcileSidebarMemoryWithLiveStorage(): boolean {
  const changed = reconcileSidebarFallbackCore();
  if (changed) emitPinnedChange();
  return changed;
}

/** Returns true while a blocked session-only fallback is active for sidebar pin state. */
export function hasSidebarMemoryFallback(): boolean {
  return memoryPinned !== null;
}

/** Clears the blocked session-only sidebar fallback without touching overridePinned. */
export function clearSidebarMemoryFallback(): void {
  const prev = readPinned();
  memoryPinned = null;
  memoryPinnedBase = undefined;
  memoryPinnedBaseRev = undefined;
  if (prev !== readPinned()) {
    emitPinnedChange();
  }
}

/** Reads live sidebar storage value and write revision (for migration reconciliation). */
export function readSidebarStorageSnapshot(): {
  value: boolean | undefined;
  rev: string | undefined;
  unreadable: boolean;
  revUnreadable: boolean;
} {
  const val = readStoredSidebarPinned();
  const rev = readStoredSidebarRev();
  return {
    value: val === STORAGE_UNREADABLE ? undefined : val,
    rev: rev === STORAGE_UNREADABLE ? undefined : rev,
    unreadable: val === STORAGE_UNREADABLE,
    revUnreadable: rev === STORAGE_UNREADABLE,
  };
}

function readPinned(): boolean {
  if (overridePinned !== null) return overridePinned;
  if (memoryPinned !== null) return memoryPinned;
  if (typeof window === 'undefined') return true;
  try {
    return window.localStorage.getItem(SIDEBAR_PINNED_KEY) !== '0';
  } catch {
    return true;
  }
}

function emitPinnedChange(): void {
  for (const fn of listeners) fn();
}

function subscribePinned(cb: () => void): () => void {
  listeners.add(cb);
  const onStorage = (ev: StorageEvent) => {
    if (ev.key === null || ev.key === SIDEBAR_PINNED_KEY || ev.key === SIDEBAR_PINNED_REV_KEY) {
      reconcileSidebarFallbackCore();
      cb();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
  }
  return () => {
    listeners.delete(cb);
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
    }
  };
}

/** Returns the current sidebar pin state (defaults to true). */
export function getSidebarPinned(): boolean {
  return readPinned();
}

/** Reads sidebar pin state only if explicitly saved in browser storage (for one-time server migration). */
export function readExplicitLocalSidebarPinned(): boolean | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const val = window.localStorage.getItem(SIDEBAR_PINNED_KEY);
    if (val === '1') return true;
    if (val === '0') return false;
  } catch {
    // ignore storage errors
  }
  return undefined;
}

/**
 * Applies sidebar pin preference locally and notifies open views.
 * Pass `{ memoryOnly: true }` during demo mode or pending optimistic overlays to avoid mutating shared storage.
 * Returns `false` only when writing to `localStorage` threw in persistent mode.
 */
export function applyServerSidebarPinned(
  pinned: boolean,
  opts?: { memoryOnly?: boolean },
): boolean {
  const prev = readPinned();
  let persisted = true;
  if (!opts?.memoryOnly && typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SIDEBAR_PINNED_KEY, pinned ? '1' : '0');
      memoryPinned = null;
      memoryPinnedBase = undefined;
      memoryPinnedBaseRev = undefined;
      bumpStoredSidebarRev();
    } catch {
      persisted = false;
      memoryPinnedBase = readStoredSidebarPinned();
      memoryPinnedBaseRev = readStoredSidebarRev();
      memoryPinned = pinned;
    }
  } else {
    memoryPinnedBase = readStoredSidebarPinned();
    memoryPinnedBaseRev = readStoredSidebarRev();
    memoryPinned = pinned;
  }
  if (prev !== readPinned()) {
    emitPinnedChange();
  }
  return persisted;
}

/**
 * Sets an in-memory override (for active demo sessions or pending optimistic PUTs)
 * that sits above `localStorage` and `memoryPinned` and is never cleared by cross-tab `storage` events.
 */
export function setSidebarPinnedOverride(pinned: boolean | null): void {
  const prev = readPinned();
  overridePinned = pinned;
  if (prev !== readPinned()) {
    emitPinnedChange();
  }
}

/** Clears in-memory sidebar pin fallback (used in tests after clearing localStorage). */
export function resetSidebarPinnedCache(): void {
  const prev = readPinned();
  memoryPinned = null;
  memoryPinnedBase = undefined;
  memoryPinnedBaseRev = undefined;
  overridePinned = null;
  if (prev !== readPinned()) {
    emitPinnedChange();
  }
}

/** Pinned by default; synced across tabs and server preferences when connected. */
export function useSidebarPinned(): boolean {
  return useSyncExternalStore(subscribePinned, readPinned, () => true);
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
