import { useSyncExternalStore } from 'react';
import { DEFAULT_UI_PREFERENCES } from '@pharos/schema';

export type PharosPluginId = 'bookmarks' | 'calendar';

export interface PharosPluginDefinition {
  id: PharosPluginId;
  name: string;
  description: string;
  route: string;
  defaultEnabled: boolean;
}

export type PluginPrefs = Record<PharosPluginId, boolean>;

export const PLUGIN_PREFS_KEY = 'pharos-v2-plugins';
export const PLUGIN_KEY_PREFIX = 'pharos-v2-plugin:';
const PLUGIN_REV_KEY_PREFIX = 'pharos-v2-plugin-rev:';
const STORAGE_UNREADABLE = Symbol('plugin-storage-unreadable');
let localPluginRevCounter = 0;

function nextPluginRevToken(): string {
  localPluginRevCounter += 1;
  return `${Date.now().toString(36)}-${localPluginRevCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Built-in optional Pharos plugins. Plugins compose over existing Pharos data and REST
 * endpoints without adding MCP tools (preserving the 7-tool MCP cap) or extra DB tables.
 */
export const PHAROS_PLUGINS: readonly PharosPluginDefinition[] = [
  {
    id: 'bookmarks',
    name: 'Bookmarks',
    description: 'Save, edit, filter, and organize web and cloud links across projects',
    route: '/bookmarks',
    defaultEnabled: DEFAULT_UI_PREFERENCES.plugins.bookmarks,
  },
  {
    id: 'calendar',
    name: 'Calendar',
    description: 'Cross-project agenda, month view, and .ics export for due dates and stage targets',
    route: '/calendar',
    defaultEnabled: DEFAULT_UI_PREFERENCES.plugins.calendar,
  },
] as const;

const DEFAULT_PLUGIN_PREFS: PluginPrefs = Object.fromEntries(
  PHAROS_PLUGINS.map((p) => [p.id, p.defaultEnabled]),
) as PluginPrefs;

const listeners = new Set<() => void>();
const memoryFallback: Partial<PluginPrefs> = {};
/** Stored value & write revision observed when each plugin fell back to memory, for ABA-safe cross-tab reconciliation. */
const memoryFallbackBase: Partial<
  Record<PharosPluginId, boolean | undefined | typeof STORAGE_UNREADABLE>
> = {};
const memoryFallbackBaseRev: Partial<
  Record<PharosPluginId, string | undefined | typeof STORAGE_UNREADABLE>
> = {};
let overridePrefs: Partial<PluginPrefs> | null = null;
let cachedSignature: string | undefined;
let cachedSnapshot: PluginPrefs = DEFAULT_PLUGIN_PREFS;

function pluginKey(id: PharosPluginId): string {
  return `${PLUGIN_KEY_PREFIX}${id}`;
}

function pluginRevKey(id: PharosPluginId): string {
  return `${PLUGIN_REV_KEY_PREFIX}${id}`;
}

function readStoredPluginRev(id: PharosPluginId): string | undefined | typeof STORAGE_UNREADABLE {
  if (typeof window === 'undefined') return undefined;
  try {
    return window.localStorage.getItem(pluginRevKey(id)) ?? undefined;
  } catch {
    return STORAGE_UNREADABLE;
  }
}

function bumpStoredPluginRev(id: PharosPluginId): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(pluginRevKey(id), nextPluginRevToken());
  } catch {
    // Best-effort ABA revision marker
  }
}

function readStoredPluginValue(id: PharosPluginId): boolean | undefined | typeof STORAGE_UNREADABLE {
  if (typeof window === 'undefined') return undefined;
  let val: string | null;
  try {
    val = window.localStorage.getItem(pluginKey(id));
  } catch {
    return STORAGE_UNREADABLE;
  }
  if (val === '1') return true;
  if (val === '0') return false;
  let legacyRaw: string | null;
  try {
    legacyRaw = window.localStorage.getItem(PLUGIN_PREFS_KEY);
  } catch {
    return STORAGE_UNREADABLE;
  }
  if (!legacyRaw) return undefined;
  try {
    const parsed = JSON.parse(legacyRaw) as Partial<Record<PharosPluginId, unknown>>;
    if (!parsed || typeof parsed !== 'object') return undefined;
    return typeof parsed[id] === 'boolean' ? (parsed[id] as boolean) : undefined;
  } catch {
    return undefined;
  }
}

function reconcileSinglePluginFallback(id: PharosPluginId): boolean {
  if (typeof memoryFallback[id] !== 'boolean') return false;
  const curStored = readStoredPluginValue(id);
  if (curStored === STORAGE_UNREADABLE) return false;
  const curRev = readStoredPluginRev(id);
  if (curStored === memoryFallback[id]) {
    delete memoryFallback[id];
    delete memoryFallbackBase[id];
    delete memoryFallbackBaseRev[id];
    return true;
  }
  if (memoryFallbackBase[id] === STORAGE_UNREADABLE) {
    memoryFallbackBase[id] = curStored;
    memoryFallbackBaseRev[id] = curRev;
    return false;
  }
  let revChanged = false;
  if (memoryFallbackBaseRev[id] === STORAGE_UNREADABLE) {
    if (curRev !== STORAGE_UNREADABLE) memoryFallbackBaseRev[id] = curRev;
  } else if (curRev !== STORAGE_UNREADABLE && curRev !== memoryFallbackBaseRev[id]) {
    revChanged = true;
  }
  if (curStored !== memoryFallbackBase[id] || revChanged) {
    delete memoryFallback[id];
    delete memoryFallbackBase[id];
    delete memoryFallbackBaseRev[id];
    return true;
  }
  return false;
}

/** Reconciles blocked plugin memory fallbacks against live `localStorage` (value + rev). */
export function reconcilePluginMemoryWithLiveStorage(targetId?: PharosPluginId): boolean {
  let changed = false;
  if (targetId) {
    changed = reconcileSinglePluginFallback(targetId);
  } else {
    for (const plugin of PHAROS_PLUGINS) {
      if (reconcileSinglePluginFallback(plugin.id)) changed = true;
    }
  }
  if (changed) {
    cachedSignature = undefined;
    for (const fn of listeners) fn();
  }
  return changed;
}

/** Returns true while a blocked session-only fallback is active for `id`. */
export function hasPluginMemoryFallback(id: PharosPluginId): boolean {
  return typeof memoryFallback[id] === 'boolean';
}

/** Reads live plugin storage value and write revision (for migration reconciliation). */
export function readPluginStorageSnapshot(id: PharosPluginId): {
  value: boolean | undefined;
  rev: string | undefined;
  unreadable: boolean;
  revUnreadable: boolean;
} {
  const val = readStoredPluginValue(id);
  const rev = readStoredPluginRev(id);
  return {
    value: val === STORAGE_UNREADABLE ? undefined : val,
    rev: rev === STORAGE_UNREADABLE ? undefined : rev,
    unreadable: val === STORAGE_UNREADABLE,
    revUnreadable: rev === STORAGE_UNREADABLE,
  };
}

function readLegacyPrefs(): Partial<PluginPrefs> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(PLUGIN_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<Record<PharosPluginId, unknown>>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Partial<PluginPrefs> = {};
    for (const plugin of PHAROS_PLUGINS) {
      if (typeof parsed[plugin.id] === 'boolean') {
        out[plugin.id] = parsed[plugin.id] as boolean;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function readSinglePlugin(id: PharosPluginId, legacy: Partial<PluginPrefs>): boolean {
  if (overridePrefs && typeof overridePrefs[id] === 'boolean') {
    return overridePrefs[id]!;
  }
  if (id in memoryFallback && typeof memoryFallback[id] === 'boolean') {
    return memoryFallback[id]!;
  }
  if (typeof window !== 'undefined') {
    try {
      const val = window.localStorage.getItem(pluginKey(id));
      if (val === '1') return true;
      if (val === '0') return false;
    } catch {
      // fall through to legacy / default
    }
  }
  if (typeof legacy[id] === 'boolean') return legacy[id]!;
  return DEFAULT_PLUGIN_PREFS[id];
}

export function getPluginPrefs(): PluginPrefs {
  if (typeof window === 'undefined') return DEFAULT_PLUGIN_PREFS;
  const legacy = readLegacyPrefs();
  const next: PluginPrefs = {
    bookmarks: readSinglePlugin('bookmarks', legacy),
    calendar: readSinglePlugin('calendar', legacy),
  };
  const sig = `${next.bookmarks ? '1' : '0'}:${next.calendar ? '1' : '0'}`;
  if (sig !== cachedSignature) {
    cachedSignature = sig;
    cachedSnapshot = next;
  }
  return cachedSnapshot;
}

export function isPluginEnabled(id: PharosPluginId): boolean {
  return getPluginPrefs()[id];
}

export interface SetPluginResult {
  prefs: PluginPrefs;
  persisted: boolean;
}

/**
 * Toggles an individual plugin using its own storage key (avoiding cross-tab
 * read-modify-write races). Falls back to session memory if storage throws.
 */
export function setPluginEnabled(id: PharosPluginId, enabled: boolean): SetPluginResult {
  const prev = getPluginPrefs();
  if (overridePrefs && id in overridePrefs) {
    overridePrefs = { ...overridePrefs, [id]: enabled };
  }
  let persisted = true;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(pluginKey(id), enabled ? '1' : '0');
      delete memoryFallback[id];
      delete memoryFallbackBase[id];
      delete memoryFallbackBaseRev[id];
      bumpStoredPluginRev(id);
    } catch {
      persisted = false;
      memoryFallbackBase[id] = readStoredPluginValue(id);
      memoryFallbackBaseRev[id] = readStoredPluginRev(id);
      memoryFallback[id] = enabled;
    }
  } else {
    persisted = false;
    memoryFallbackBase[id] = undefined;
    memoryFallbackBaseRev[id] = undefined;
    memoryFallback[id] = enabled;
  }

  cachedSignature = undefined;
  const next = getPluginPrefs();
  if (prev[id] !== next[id] || !persisted) {
    for (const fn of listeners) fn();
  }
  return { prefs: next, persisted };
}

/**
 * Sets an in-memory override layer (for active demo sessions or pending optimistic PUTs)
 * that sits above `localStorage` and `memoryFallback` and is never cleared by cross-tab `storage` events.
 */
export function setPluginPrefsOverride(override: Partial<PluginPrefs> | null): void {
  const prev = getPluginPrefs();
  overridePrefs = override && Object.keys(override).length > 0 ? { ...override } : null;
  cachedSignature = undefined;
  const next = getPluginPrefs();
  if (prev.bookmarks !== next.bookmarks || prev.calendar !== next.calendar) {
    for (const fn of listeners) fn();
  }
}

/** Clears session-only fallback overrides for specific plugins (or all when omitted) without touching overridePrefs. */
export function clearPluginMemoryFallback(ids?: readonly PharosPluginId[]): void {
  const prev = getPluginPrefs();
  const targets = ids ?? PHAROS_PLUGINS.map((p) => p.id);
  for (const id of targets) {
    delete memoryFallback[id];
    delete memoryFallbackBase[id];
    delete memoryFallbackBaseRev[id];
  }
  cachedSignature = undefined;
  const next = getPluginPrefs();
  if (prev.bookmarks !== next.bookmarks || prev.calendar !== next.calendar) {
    for (const fn of listeners) fn();
  }
}

/** Clears all session-only fallback and override layers (used in tests when resetting storage). */
export function resetPluginMemoryFallback(): void {
  const prev = getPluginPrefs();
  for (const plugin of PHAROS_PLUGINS) {
    delete memoryFallback[plugin.id];
    delete memoryFallbackBase[plugin.id];
    delete memoryFallbackBaseRev[plugin.id];
  }
  overridePrefs = null;
  cachedSignature = undefined;
  const next = getPluginPrefs();
  if (prev.bookmarks !== next.bookmarks || prev.calendar !== next.calendar) {
    for (const fn of listeners) fn();
  }
}

/** Reads only plugin toggles explicitly saved in browser storage (for safe one-time server migration). */
export function readExplicitLocalPluginPrefs(): Partial<PluginPrefs> {
  if (typeof window === 'undefined') return {};
  const legacy = readLegacyPrefs();
  const out: Partial<PluginPrefs> = {};
  for (const plugin of PHAROS_PLUGINS) {
    let explicit: boolean | undefined;
    try {
      const val = window.localStorage.getItem(pluginKey(plugin.id));
      if (val === '1') explicit = true;
      else if (val === '0') explicit = false;
    } catch {
      // ignore storage errors
    }
    if (explicit !== undefined) out[plugin.id] = explicit;
    else if (typeof legacy[plugin.id] === 'boolean') out[plugin.id] = legacy[plugin.id];
  }
  return out;
}

/**
 * Applies full or partial plugin preferences locally and notifies open views.
 * Only keys present in `next` are written to `localStorage` so toggling one plugin never materializes
 * an unrelated untouched plugin key.
 * Pass `{ memoryOnly: true }` during demo mode or pending optimistic overlays to avoid mutating shared storage.
 * Returns `false` only when writing to `localStorage` threw in persistent mode.
 */
export function applyServerPluginPrefs(
  next: Partial<PluginPrefs>,
  opts?: { memoryOnly?: boolean },
): boolean {
  const prev = getPluginPrefs();
  let persisted = true;
  if (!opts?.memoryOnly && typeof window !== 'undefined') {
    for (const plugin of PHAROS_PLUGINS) {
      if (typeof next[plugin.id] !== 'boolean') continue;
      const enabled = next[plugin.id]!;
      try {
        window.localStorage.setItem(pluginKey(plugin.id), enabled ? '1' : '0');
        delete memoryFallback[plugin.id];
        delete memoryFallbackBase[plugin.id];
        delete memoryFallbackBaseRev[plugin.id];
        bumpStoredPluginRev(plugin.id);
      } catch {
        persisted = false;
        memoryFallbackBase[plugin.id] = readStoredPluginValue(plugin.id);
        memoryFallbackBaseRev[plugin.id] = readStoredPluginRev(plugin.id);
        memoryFallback[plugin.id] = enabled;
      }
    }
  } else {
    for (const plugin of PHAROS_PLUGINS) {
      if (typeof next[plugin.id] !== 'boolean') continue;
      memoryFallbackBase[plugin.id] = readStoredPluginValue(plugin.id);
      memoryFallbackBaseRev[plugin.id] = readStoredPluginRev(plugin.id);
      memoryFallback[plugin.id] = next[plugin.id]!;
    }
  }
  cachedSignature = undefined;
  const applied = getPluginPrefs();
  if (prev.bookmarks !== applied.bookmarks || prev.calendar !== applied.calendar || !persisted) {
    for (const fn of listeners) fn();
  }
  return persisted;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  const onStorage = (ev: StorageEvent) => {
    if (
      ev.key === null ||
      ev.key === PLUGIN_PREFS_KEY ||
      ev.key.startsWith(PLUGIN_KEY_PREFIX) ||
      ev.key.startsWith(PLUGIN_REV_KEY_PREFIX)
    ) {
      if (ev.key === null || ev.key === PLUGIN_PREFS_KEY) {
        for (const plugin of PHAROS_PLUGINS) reconcileSinglePluginFallback(plugin.id);
      } else if (ev.key.startsWith(PLUGIN_KEY_PREFIX)) {
        const id = ev.key.slice(PLUGIN_KEY_PREFIX.length) as PharosPluginId;
        reconcileSinglePluginFallback(id);
      } else if (ev.key.startsWith(PLUGIN_REV_KEY_PREFIX)) {
        const id = ev.key.slice(PLUGIN_REV_KEY_PREFIX.length) as PharosPluginId;
        reconcileSinglePluginFallback(id);
      }
      cachedSignature = undefined;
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

/** Reactive hook returning enabled/disabled state for all optional Pharos plugins. */
export function usePluginPrefs(): PluginPrefs {
  return useSyncExternalStore(subscribe, getPluginPrefs, () => DEFAULT_PLUGIN_PREFS);
}
