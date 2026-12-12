import { useCallback, useSyncExternalStore } from 'react';
import type { Project } from '@pharos/schema';

/** One top-level project and its sub-projects (one level only). */
export interface ProjectEntry {
  project: Project;
  children: Project[];
}

/** Projects that share a category, shown under one header. */
export interface ProjectGroup {
  name: string;
  entries: ProjectEntry[];
  /** Every project in the group, sub-projects included. */
  count: number;
}

/**
 * Groups projects by their category, in the order each category first appears, and puts each
 * sub-project under its parent (one level). A sub-project sits in its parent's group even when its
 * own category differs. A sub-project whose parent is not in the list (for example a hidden
 * example project) stands on its own in its own category, so it never disappears.
 */
export function groupProjects(projects: readonly Project[]): ProjectGroup[] {
  const byId = new Map(projects.map((p) => [p.id, p]));
  const isNested = (p: Project) =>
    Boolean(p.parentProjectId && p.parentProjectId !== p.id && byId.has(p.parentProjectId));
  const childrenOf = new Map<string, Project[]>();
  for (const p of projects) {
    if (!isNested(p)) continue;
    const list = childrenOf.get(p.parentProjectId!);
    if (list) list.push(p);
    else childrenOf.set(p.parentProjectId!, [p]);
  }

  const groups = new Map<string, ProjectGroup>();
  for (const p of projects) {
    if (isNested(p)) continue;
    const name = p.category.trim() || 'Other';
    let group = groups.get(name);
    if (!group) {
      group = { name, entries: [], count: 0 };
      groups.set(name, group);
    }
    const children = childrenOf.get(p.id) ?? [];
    group.entries.push({ project: p, children });
    group.count += 1 + children.length;
  }
  return [...groups.values()];
}

/**
 * A group gets a header only when it holds two or more projects; a project alone in its
 * category is shown without one, in the group order.
 */
export function showsGroupHeader(group: ProjectGroup): boolean {
  return group.count >= 2;
}

/** The parent of a project, when it is a sub-project whose parent is in the list. */
export function parentOf(projects: readonly Project[], project: Project): Project | undefined {
  if (!project.parentProjectId || project.parentProjectId === project.id) return undefined;
  return projects.find((p) => p.id === project.parentProjectId);
}

// Which groups are folded is remembered on this computer and shared by the sidebar and Portfolio.
export const COLLAPSED_GROUPS_KEY = 'pharos-v2-collapsed-groups';

const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedList: readonly string[] = [];

function readCollapsed(): readonly string[] {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(COLLAPSED_GROUPS_KEY);
  } catch {
    raw = null;
  }
  if (raw === cachedRaw) return cachedList;
  cachedRaw = raw;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    cachedList = Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string')
      : [];
  } catch {
    cachedList = [];
  }
  return cachedList;
}

function writeCollapsed(next: readonly string[]) {
  try {
    if (next.length === 0) window.localStorage.removeItem(COLLAPSED_GROUPS_KEY);
    else window.localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors; the fold still works until the page reloads
    cachedRaw = undefined;
    cachedList = next;
  }
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => {
    if (e.key === COLLAPSED_GROUPS_KEY) fn();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
}

/** The folded groups and a toggle; every user of the hook sees the same state. */
export function useCollapsedGroups(): {
  collapsed: ReadonlySet<string>;
  toggle: (group: string) => void;
} {
  const list = useSyncExternalStore(subscribe, readCollapsed, readCollapsed);
  const toggle = useCallback((group: string) => {
    const current = readCollapsed();
    writeCollapsed(
      current.includes(group) ? current.filter((g) => g !== group) : [...current, group],
    );
  }, []);
  return { collapsed: new Set(list), toggle };
}
