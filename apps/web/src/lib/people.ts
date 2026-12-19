import { useSyncExternalStore } from 'react';
import {
  isRecognizedAgentName,
  normalizeAgentMentionHandle,
  parseAgentIdentity,
  type ItemStatus,
  type WorkspaceData,
} from '@pharos/schema';

/**
 * Who a name is, for the person marks: the owner ("You"), one of the three agents, another agent,
 * or another person. Names are matched without regard to case ("claude" and "Claude").
 */
export type PersonKind = 'owner' | 'claude' | 'gemini' | 'codex' | 'agent' | 'person';

export function personKind(name: string, hint?: 'agent'): PersonKind {
  const n = name.trim().toLowerCase();
  if (n === 'owner' || n === 'you') return 'owner';
  const parsed = parseAgentIdentity(name);
  if (parsed.orchestrator) return 'agent';
  if (parsed.canonicalVendor) return parsed.canonicalVendor;
  if (hint === 'agent' || n === 'all' || isRecognizedAgentName(name)) return 'agent';
  return 'person';
}

export interface AgentSeen {
  /** Normalized lowercase mention/grouping handle (e.g. "otopus", "codex", "build-bot"). */
  handle: string;
  /** Canonical lowercased recipient target stored in `to` (e.g. "otopus", "codex", "build bot"). */
  target: string;
  /** Human-readable grouped display name (e.g. "Otopus", "Codex", "Build Bot"). */
  name: string;
  /** Tasks this agent has claimed that are in progress. */
  working: number;
  /** Open or blocked tasks assigned to it. */
  waiting: number;
  /** The latest time it did something recorded in the workspace. */
  lastSeen: string | null;
}

const workspaceAgentsCache = new WeakMap<
  Pick<WorkspaceData, 'items' | 'documents' | 'decisions'>,
  AgentSeen[]
>();

/**
 * The agents named in the workspace (claiming, assigned, reviewing, creating, or commenting on
 * tasks, reports, and decisions), grouped by normalized base handle so orchestrator runs
 * (e.g. `otopus:wo_1`, `otopus:claude#7`) roll up under one row. Cached per workspace snapshot
 * reference so comment lists stay O(1). The owner and people are left out.
 */
export function agentsInWorkspace(
  data: Pick<WorkspaceData, 'items' | 'documents' | 'decisions'>,
): AgentSeen[] {
  const cached = workspaceAgentsCache.get(data);
  if (cached) return cached;

  const claimantHandles = new Set<string>();
  for (const item of data.items) {
    if (!item.claimedBy) continue;
    const h = normalizeAgentMentionHandle(item.claimedBy);
    if (h) claimantHandles.add(h);
  }

  const byKey = new Map<string, AgentSeen>();
  const touch = (
    name: string | undefined,
    at: string | undefined,
    add?: 'working' | 'waiting',
    forceAgent = false,
  ) => {
    const clean = name?.trim();
    if (!clean) return;
    const parsed = parseAgentIdentity(clean);
    const key = parsed.baseHandle;
    if (!key || key === 'owner' || key === 'you' || key === 'all' || key === 'everyone' || key === 'pharos') {
      return;
    }
    const kind = personKind(clean, forceAgent || claimantHandles.has(key) ? 'agent' : undefined);
    if (kind === 'owner' || kind === 'person') return;
    const displayName = parsed.groupDisplayName || clean;
    const target = parsed.canonicalTarget || key;
    let seen = byKey.get(key);
    if (!seen) {
      seen = { handle: key, target, name: displayName, working: 0, waiting: 0, lastSeen: null };
      byKey.set(key, seen);
    } else if (seen.name === seen.name.toLowerCase() && displayName !== displayName.toLowerCase()) {
      seen.name = displayName;
    }
    if (add) seen[add] += 1;
    if (at && (!seen.lastSeen || at > seen.lastSeen)) seen.lastSeen = at;
  };

  const isOpen = (s: ItemStatus) => s === 'open' || s === 'blocked';
  for (const item of data.items) {
    touch(item.claimedBy, item.claimedAt, item.status === 'in_progress' ? 'working' : undefined, true);
    touch(item.assignee, undefined, isOpen(item.status) ? 'waiting' : undefined);
    touch(item.createdBy, item.createdAt);
    for (const rev of item.reviewers ?? []) touch(rev, undefined);
    for (const c of item.comments ?? []) touch(c.author, c.createdAt);
  }
  for (const doc of data.documents ?? []) {
    for (const c of doc.comments ?? []) touch(c.author, c.createdAt);
  }
  for (const dec of data.decisions ?? []) {
    for (const c of dec.comments ?? []) touch(c.author, c.createdAt);
  }
  const result = [...byKey.values()].sort(
    (a, b) => (b.lastSeen ?? '').localeCompare(a.lastSeen ?? '') || a.name.localeCompare(b.name),
  );
  workspaceAgentsCache.set(data, result);
  return result;
}

/**
 * Pictures kept in this browser only: the owner's own picture (set from the task panel), and any
 * picture saved for an agent or person under its name. Never sent to the server.
 */
export const PICTURES_KEY = 'pharos-v2-people-pictures';
/** A stored picture is a small data URL, never more than this. */
export const PICTURE_MAX_BYTES = 64 * 1024;
const CHANGE_EVENT = 'pharos-people-pictures';

type Pictures = Record<string, string>;

function read(): Pictures {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(PICTURES_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Pictures) : {};
  } catch {
    return {};
  }
}

let cacheRaw: string | null | undefined;
let cache: Pictures = {};
function snapshot(): Pictures {
  const raw = typeof window === 'undefined' ? null : window.localStorage.getItem(PICTURES_KEY);
  if (raw !== cacheRaw) {
    cacheRaw = raw;
    cache = read();
  }
  return cache;
}

function subscribe(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

/** The key a picture is kept under: the kind for the owner and the three agents, else the normalized handle. */
export function pictureKey(name: string, hint?: 'agent'): string {
  const kind = personKind(name, hint);
  if (kind !== 'agent' && kind !== 'person') return kind;
  const parsed = parseAgentIdentity(name);
  return parsed.orchestrator ? parsed.baseHandle : name.trim().toLowerCase();
}

export function usePicture(name: string, hint?: 'agent'): string | undefined {
  const all = useSyncExternalStore(subscribe, snapshot, () => ({}) as Pictures);
  const value = all[pictureKey(name, hint)];
  return typeof value === 'string' && value.startsWith('data:image/') ? value : undefined;
}

/** Saves (or with null removes) a picture; false when it is too large to keep. */
export function savePicture(name: string, dataUrl: string | null): boolean {
  if (dataUrl && (!dataUrl.startsWith('data:image/') || dataUrl.length > PICTURE_MAX_BYTES)) return false;
  const all = { ...read() };
  const key = pictureKey(name);
  if (dataUrl) all[key] = dataUrl;
  else delete all[key];
  try {
    if (Object.keys(all).length === 0) window.localStorage.removeItem(PICTURES_KEY);
    else window.localStorage.setItem(PICTURES_KEY, JSON.stringify(all));
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
  return true;
}

/**
 * A picked image file made small: cropped square and drawn at 96 px (then 64 px) as JPEG, so a
 * phone photo fits under the 64 KB limit. Null when it still does not fit or cannot be read.
 */
export async function shrinkPicture(file: File): Promise<string | null> {
  if (!file.type.startsWith('image/')) return null;
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('unreadable'));
      el.src = url;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    if (!side) return null;
    for (const [size, quality] of [
      [96, 0.85],
      [96, 0.7],
      [64, 0.7],
    ] as const) {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(
        img,
        (img.naturalWidth - side) / 2,
        (img.naturalHeight - side) / 2,
        side,
        side,
        0,
        0,
        size,
        size,
      );
      const data = canvas.toDataURL('image/jpeg', quality);
      if (data.startsWith('data:image/') && data.length <= PICTURE_MAX_BYTES) return data;
    }
    return null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
