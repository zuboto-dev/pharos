import type { PharosDocument } from '@pharos/schema';
import { isReportUnread } from './changes';

export type LibrarySort = 'default' | 'newest' | 'oldest' | 'title' | 'unread';

export const DEFAULT_PINNED_VISIBLE = 6;
export const DEFAULT_REPORTS_VISIBLE = 24;
export const DEFAULT_SOURCES_VISIBLE = 25;
export const DEFAULT_TOPICS_VISIBLE = 12;
export const DEFAULT_INBOX_VISIBLE = 25;
export const DEFAULT_ANSWERED_VISIBLE = 10;
export const DEFAULT_PHASE_TASKS_VISIBLE = 25;

const PINNED_ORDER_PREFIX = 'pharos-v2-pinned-order:';
const PINNED_COLLAPSED_PREFIX = 'pharos-v2-pinned-collapsed:';

export function readPinnedOrder(projectId: string): string[] {
  try {
    const raw = window.localStorage.getItem(`${PINNED_ORDER_PREFIX}${projectId}`);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function writePinnedOrder(projectId: string, ids: readonly string[]): void {
  try {
    if (ids.length === 0) window.localStorage.removeItem(`${PINNED_ORDER_PREFIX}${projectId}`);
    else window.localStorage.setItem(`${PINNED_ORDER_PREFIX}${projectId}`, JSON.stringify([...ids]));
  } catch {
    // Keep for current session only
  }
}

export function readPinnedCollapsed(projectId: string): boolean {
  try {
    return window.localStorage.getItem(`${PINNED_COLLAPSED_PREFIX}${projectId}`) === '1';
  } catch {
    return false;
  }
}

export function writePinnedCollapsed(projectId: string, collapsed: boolean): void {
  try {
    if (collapsed) window.localStorage.setItem(`${PINNED_COLLAPSED_PREFIX}${projectId}`, '1');
    else window.localStorage.removeItem(`${PINNED_COLLAPSED_PREFIX}${projectId}`);
  } catch {
    // Keep for current session only
  }
}

/**
 * Orders pinned documents by the owner's saved per-project pin order.
 * When `savedOrder` is empty, preserves the exact input order.
 */
export function orderPinnedDocs(
  docs: readonly PharosDocument[],
  savedOrder: readonly string[],
): PharosDocument[] {
  if (savedOrder.length === 0 || docs.length <= 1) return [...docs];
  const rank = new Map<string, number>();
  savedOrder.forEach((id, idx) => {
    if (!rank.has(id)) rank.set(id, idx);
  });
  return [...docs].sort((a, b) => {
    const ra = rank.get(a.id);
    const rb = rank.get(b.id);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return 0;
  });
}

/** Moves `docId` up (`delta = -1`) or down (`delta = 1`) within the current pinned ID list. */
export function movePinnedId(
  currentIds: readonly string[],
  docId: string,
  delta: -1 | 1,
): string[] {
  const idx = currentIds.indexOf(docId);
  if (idx === -1) return [...currentIds];
  const nextIdx = idx + delta;
  if (nextIdx < 0 || nextIdx >= currentIds.length) return [...currentIds];
  const copy = [...currentIds];
  const [moved] = copy.splice(idx, 1);
  copy.splice(nextIdx, 0, moved!);
  return copy;
}

/** Sorts Library reports; `'default'` preserves exact input order. */
export function sortLibraryDocs(
  docs: readonly PharosDocument[],
  sort: LibrarySort,
): PharosDocument[] {
  if (sort === 'default' || docs.length <= 1) return [...docs];
  const copy = [...docs];
  if (sort === 'newest') {
    return copy.sort((a, b) =>
      a.updatedAt !== b.updatedAt ? (a.updatedAt < b.updatedAt ? 1 : -1) : a.id.localeCompare(b.id),
    );
  }
  if (sort === 'oldest') {
    return copy.sort((a, b) =>
      a.updatedAt !== b.updatedAt ? (a.updatedAt < b.updatedAt ? -1 : 1) : a.id.localeCompare(b.id),
    );
  }
  if (sort === 'title') {
    return copy.sort((a, b) =>
      a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id),
    );
  }
  // 'unread': unread reports first, then newest
  return copy.sort((a, b) => {
    const ua = isReportUnread(a) ? 0 : 1;
    const ub = isReportUnread(b) ? 0 : 1;
    if (ua !== ub) return ua - ub;
    return a.updatedAt !== b.updatedAt
      ? a.updatedAt < b.updatedAt
        ? 1
        : -1
      : a.id.localeCompare(b.id);
  });
}
