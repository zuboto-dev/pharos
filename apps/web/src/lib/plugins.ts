import { useSyncExternalStore } from 'react';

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
    defaultEnabled: true,
  },
  {
    id: 'calendar',
    name: 'Calendar',
    description: 'Cross-project agenda, month view, and .ics export for due dates and stage targets',
    route: '/calendar',
    defaultEnabled: false,
  },
] as const;

const DEFAULT_PLUGIN_PREFS: PluginPrefs = Object.fromEntries(
  PHAROS_PLUGINS.map((p) => [p.id, p.defaultEnabled]),
) as PluginPrefs;

const listeners = new Set<() => void>();
const memoryFallback: Partial<PluginPrefs> = {};
let cachedSignature: string | undefined;
let cachedSnapshot: PluginPrefs = DEFAULT_PLUGIN_PREFS;

function pluginKey(id: PharosPluginId): string {
  return `${PLUGIN_KEY_PREFIX}${id}`;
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
  let persisted = true;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(pluginKey(id), enabled ? '1' : '0');
      delete memoryFallback[id];
    } catch {
      persisted = false;
      memoryFallback[id] = enabled;
    }
  } else {
    persisted = false;
    memoryFallback[id] = enabled;
  }

  cachedSignature = undefined;
  const next = getPluginPrefs();
  if (prev[id] !== next[id] || !persisted) {
    for (const fn of listeners) fn();
  }
  return { prefs: next, persisted };
}

/** Clears session-only fallback overrides (used in tests when resetting storage). */
export function resetPluginMemoryFallback(): void {
  for (const plugin of PHAROS_PLUGINS) delete memoryFallback[plugin.id];
  cachedSignature = undefined;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  const onStorage = (ev: StorageEvent) => {
    if (
      ev.key === null ||
      ev.key === PLUGIN_PREFS_KEY ||
      ev.key.startsWith(PLUGIN_KEY_PREFIX)
    ) {
      if (ev.key === null) {
        for (const plugin of PHAROS_PLUGINS) delete memoryFallback[plugin.id];
      } else if (ev.key.startsWith(PLUGIN_KEY_PREFIX)) {
        const id = ev.key.slice(PLUGIN_KEY_PREFIX.length) as PharosPluginId;
        delete memoryFallback[id];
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
