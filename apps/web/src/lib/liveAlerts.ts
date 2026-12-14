import { useSyncExternalStore } from 'react';
import type {
  Decision,
  Item,
  PharosDocument,
  Project,
  WorkspaceData,
} from '@pharos/schema';
import { decisionHref, reportHref, taskHref } from '../components/ConnectedStrip';

export type LiveAlertKind = 'decision' | 'comment' | 'report' | 'milestone' | 'summary';

export interface LiveAlert {
  id: string;
  dedupeKey: string;
  kind: LiveAlertKind;
  eyebrow: string;
  title: string;
  detail?: string;
  projectName?: string;
  href: string;
  createdAt: number;
  durationMs: number;
}

export interface AlertPrefs {
  screenEnabled: boolean;
  browserEnabled: boolean;
}

export const ALERT_PREFS_KEY = 'pharos-v2-alert-prefs';
export const MAX_VISIBLE_LIVE_ALERTS = 3;

const DEFAULT_ALERT_PREFS: AlertPrefs = {
  screenEnabled: true,
  browserEnabled: false,
};

const DECISION_DURATION_MS = 12_000;
const STANDARD_DURATION_MS = 8_500;

const KIND_PRIORITY: Record<LiveAlertKind, number> = {
  decision: 0,
  comment: 1,
  report: 2,
  milestone: 3,
  summary: 4,
};

/** Strips markdown link targets holding internal Pharos IDs so alert previews show only readable titles. */
function cleanAlertSnippet(raw: string, maxChars = 110): string {
  const cleaned = raw
    .replace(/\[([^\]]+)\]\((?:prj|stg|itm|doc|file|dec|cmt)_[^)]+\)/gi, '$1')
    .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars - 1).trimEnd()}…`;
}

function isAddressedToOwner(comment: {
  author: string;
  to?: string;
  resolvedAt?: string;
}): boolean {
  if (comment.resolvedAt) return false;
  if (comment.author.trim().toLowerCase() === 'owner') return false;
  const recipient = comment.to?.trim().toLowerCase();
  return recipient === 'owner' || recipient === 'all';
}

function shouldSkipProject(project: Project | undefined, samplesHidden: boolean): boolean {
  if (!project) return false;
  if (project.archivedAt) return true;
  if (samplesHidden && project.isSample) return true;
  return false;
}

function docContentUpdated(prev: PharosDocument, next: PharosDocument): boolean {
  if ((next.revisionNumber ?? 1) > (prev.revisionNumber ?? 1)) return true;
  if (
    next.lastContentUpdatedAt &&
    prev.lastContentUpdatedAt &&
    next.lastContentUpdatedAt > prev.lastContentUpdatedAt
  ) {
    return true;
  }
  if (next.htmlHash && prev.htmlHash && next.htmlHash !== prev.htmlHash) return true;
  return false;
}

/**
 * Pure diff between two live server workspace snapshots that surfaces only high-signal,
 * owner-relevant updates (decisions waiting on owner, notes addressed to owner, new/updated
 * reports, and completed milestones). Never fires on owner read-state updates, pins, renames,
 * unarchives, or hidden sample projects.
 */
export function detectWorkspaceAlerts(
  prev: WorkspaceData,
  next: WorkspaceData,
  opts?: {
    samplesHidden?: boolean;
    ignoreEntityIds?: ReadonlySet<string>;
    seenDedupeKeys?: ReadonlySet<string>;
    now?: number;
  },
): LiveAlert[] {
  const samplesHidden = Boolean(opts?.samplesHidden);
  const ignored = opts?.ignoreEntityIds;
  const seenKeys = opts?.seenDedupeKeys;
  const now = opts?.now ?? Date.now();

  const nextProjects = new Map(next.projects.map((p) => [p.id, p]));
  const prevItems = new Map<string, Item>(prev.items.map((i) => [i.id, i]));
  const prevDocs = new Map<string, PharosDocument>(prev.documents.map((d) => [d.id, d]));
  const prevDecisions = new Map<string, Decision>(prev.decisions.map((d) => [d.id, d]));

  const raw: LiveAlert[] = [];
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}:${now}:${++seq}`;

  // 1. New or reopened decisions waiting on the owner
  for (const dec of next.decisions) {
    if (ignored?.has(dec.id)) continue;
    const project = nextProjects.get(dec.projectId);
    if (shouldSkipProject(project, samplesHidden)) continue;
    const prevDec = prevDecisions.get(dec.id);
    if (dec.status === 'open' && (!prevDec || prevDec.status !== 'open')) {
      raw.push({
        id: nextId('dec'),
        dedupeKey: `decision:${dec.id}:${dec.updatedAt}`,
        kind: 'decision',
        eyebrow: 'Decision waiting',
        title: dec.title,
        projectName: project?.name,
        href: decisionHref(dec),
        createdAt: now,
        durationMs: DECISION_DURATION_MS,
      });
    }

    // Decision comments addressed to the owner
    const prevCommentIds = new Set((prevDec?.comments ?? []).map((c) => c.id));
    for (const cmt of dec.comments ?? []) {
      if (prevCommentIds.has(cmt.id) || ignored?.has(cmt.id)) continue;
      if (!isAddressedToOwner(cmt)) continue;
      raw.push({
        id: nextId('cmt'),
        dedupeKey: `comment:${cmt.id}`,
        kind: 'comment',
        eyebrow: `Note from ${cmt.author}`,
        title: dec.title,
        detail: cleanAlertSnippet(cmt.body),
        projectName: project?.name,
        href: decisionHref(dec),
        createdAt: now,
        durationMs: STANDARD_DURATION_MS,
      });
    }
  }

  // 2. New or content-updated reports + report comments addressed to the owner
  for (const doc of next.documents) {
    if (doc.archivedAt || ignored?.has(doc.id)) continue;
    const project = nextProjects.get(doc.projectId);
    if (shouldSkipProject(project, samplesHidden)) continue;
    const prevDoc = prevDocs.get(doc.id);

    if (!prevDoc) {
      raw.push({
        id: nextId('doc'),
        dedupeKey: `report:${doc.id}:rev:${doc.revisionNumber ?? 1}`,
        kind: 'report',
        eyebrow: 'New report',
        title: doc.title,
        projectName: project?.name,
        href: reportHref(doc),
        createdAt: now,
        durationMs: STANDARD_DURATION_MS,
      });
    } else if (!prevDoc.archivedAt && docContentUpdated(prevDoc, doc)) {
      const versionToken = doc.revisionNumber ?? doc.htmlHash ?? doc.lastContentUpdatedAt ?? doc.updatedAt;
      raw.push({
        id: nextId('doc'),
        dedupeKey: `report:${doc.id}:upd:${versionToken}`,
        kind: 'report',
        eyebrow: 'Report updated',
        title: doc.title,
        projectName: project?.name,
        href: reportHref(doc),
        createdAt: now,
        durationMs: STANDARD_DURATION_MS,
      });
    }

    const prevCommentIds = new Set((prevDoc?.comments ?? []).map((c) => c.id));
    for (const cmt of doc.comments ?? []) {
      if (prevCommentIds.has(cmt.id) || ignored?.has(cmt.id)) continue;
      if (!isAddressedToOwner(cmt)) continue;
      raw.push({
        id: nextId('cmt'),
        dedupeKey: `comment:${cmt.id}`,
        kind: 'comment',
        eyebrow: `Note from ${cmt.author}`,
        title: doc.title,
        detail: cleanAlertSnippet(cmt.body),
        projectName: project?.name,
        href: `${reportHref(doc)}#comments`,
        createdAt: now,
        durationMs: STANDARD_DURATION_MS,
      });
    }
  }

  // 3. Completed milestones + task comments addressed to the owner
  for (const item of next.items) {
    if (item.archivedAt || ignored?.has(item.id)) continue;
    const project = nextProjects.get(item.projectId);
    if (shouldSkipProject(project, samplesHidden)) continue;
    const prevItem = prevItems.get(item.id);

    if (
      item.kind === 'milestone' &&
      item.status === 'done' &&
      (!prevItem || prevItem.status !== 'done')
    ) {
      raw.push({
        id: nextId('ms'),
        dedupeKey: `milestone:${item.id}:${item.doneAt ?? 'done'}`,
        kind: 'milestone',
        eyebrow: 'Milestone completed',
        title: item.title,
        projectName: project?.name,
        href: taskHref(item),
        createdAt: now,
        durationMs: STANDARD_DURATION_MS,
      });
    }

    const prevCommentIds = new Set((prevItem?.comments ?? []).map((c) => c.id));
    for (const cmt of item.comments ?? []) {
      if (prevCommentIds.has(cmt.id) || ignored?.has(cmt.id)) continue;
      if (!isAddressedToOwner(cmt)) continue;
      raw.push({
        id: nextId('cmt'),
        dedupeKey: `comment:${cmt.id}`,
        kind: 'comment',
        eyebrow: `Note from ${cmt.author}`,
        title: item.title,
        detail: cleanAlertSnippet(cmt.body),
        projectName: project?.name,
        href: taskHref(item),
        createdAt: now,
        durationMs: STANDARD_DURATION_MS,
      });
    }
  }

  const fresh = seenKeys ? raw.filter((a) => !seenKeys.has(a.dedupeKey)) : raw;
  if (fresh.length === 0) return [];

  fresh.sort((a, b) => KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind]);

  // Burst coalescing: cap a single refresh burst to MAX_VISIBLE_LIVE_ALERTS cards
  if (fresh.length > MAX_VISIBLE_LIVE_ALERTS) {
    const keep = fresh.slice(0, MAX_VISIBLE_LIVE_ALERTS - 1);
    const extraCount = fresh.length - keep.length;
    keep.push({
      id: nextId('sum'),
      dedupeKey: `summary:${now}:${extraCount}`,
      kind: 'summary',
      eyebrow: 'Workspace updates',
      title: `+${extraCount} more updates in your Inbox`,
      href: '/inbox',
      createdAt: now,
      durationMs: STANDARD_DURATION_MS,
    });
    return keep;
  }

  return fresh;
}

/* ------------------------------------------------------------------------------------------------
 * Notification preferences store (localStorage-backed, cross-tab synced)
 * ---------------------------------------------------------------------------------------------- */

const listeners = new Set<() => void>();
let cachedPrefs: AlertPrefs | null = null;
let storageBound = false;

function readPrefsFromStorage(): AlertPrefs {
  try {
    if (typeof window === 'undefined') return DEFAULT_ALERT_PREFS;
    const raw = window.localStorage.getItem(ALERT_PREFS_KEY);
    if (!raw) return DEFAULT_ALERT_PREFS;
    const parsed = JSON.parse(raw) as Partial<AlertPrefs> | null;
    if (!parsed || typeof parsed !== 'object') return DEFAULT_ALERT_PREFS;
    return {
      screenEnabled:
        typeof parsed.screenEnabled === 'boolean'
          ? parsed.screenEnabled
          : DEFAULT_ALERT_PREFS.screenEnabled,
      browserEnabled:
        typeof parsed.browserEnabled === 'boolean'
          ? parsed.browserEnabled
          : DEFAULT_ALERT_PREFS.browserEnabled,
    };
  } catch {
    return DEFAULT_ALERT_PREFS;
  }
}

function getPrefsSnapshot(): AlertPrefs {
  if (!cachedPrefs) cachedPrefs = readPrefsFromStorage();
  return cachedPrefs;
}

function emitPrefsChange() {
  for (const fn of listeners) fn();
}

function ensureStorageListener() {
  if (storageBound || typeof window === 'undefined') return;
  storageBound = true;
  window.addEventListener('storage', (e) => {
    if (e.key === ALERT_PREFS_KEY || e.key === null) {
      cachedPrefs = readPrefsFromStorage();
      emitPrefsChange();
    }
  });
}

function subscribeAlertPrefs(listener: () => void): () => void {
  ensureStorageListener();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getAlertPrefs(): AlertPrefs {
  return getPrefsSnapshot();
}

export function useAlertPrefs(): AlertPrefs {
  return useSyncExternalStore(subscribeAlertPrefs, getPrefsSnapshot, () => DEFAULT_ALERT_PREFS);
}

function writePrefs(next: AlertPrefs): void {
  cachedPrefs = next;
  try {
    window.localStorage.setItem(ALERT_PREFS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / private-mode errors
  }
  emitPrefsChange();
}

export function setScreenAlertsEnabled(screenEnabled: boolean): void {
  const cur = getPrefsSnapshot();
  if (cur.screenEnabled === screenEnabled) return;
  writePrefs({ ...cur, screenEnabled });
}

export function setBrowserNotificationsEnabled(browserEnabled: boolean): void {
  const cur = getPrefsSnapshot();
  if (cur.browserEnabled === browserEnabled) return;
  writePrefs({ ...cur, browserEnabled });
}

export function resetAlertPrefsCache(): void {
  cachedPrefs = null;
  emitPrefsChange();
}

export function browserNotificationSupport(): 'unsupported' | NotificationPermission {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function requestBrowserNotificationPermission(): Promise<
  'unsupported' | NotificationPermission
> {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

/**
 * Fires a native browser notification only when the user explicitly opted in, permission is granted,
 * and this Pharos tab is currently hidden in the background.
 */
export function showBrowserNotification(
  alert: LiveAlert,
  onNavigate: (href: string) => void,
): void {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') return;
  const prefs = getPrefsSnapshot();
  if (!prefs.browserEnabled || Notification.permission !== 'granted') return;
  if (typeof document !== 'undefined' && document.visibilityState === 'visible') return;
  try {
    const heading = alert.projectName ? `${alert.eyebrow} · ${alert.projectName}` : alert.eyebrow;
    const body = alert.detail ? `${alert.title} — ${alert.detail}` : alert.title;
    const notice = new Notification(heading, {
      body,
      tag: alert.dedupeKey,
    });
    notice.onclick = () => {
      try {
        window.focus();
      } catch {
        // Ignore focus restriction
      }
      onNavigate(alert.href);
      notice.close();
    };
  } catch {
    // Ignore environments that disallow constructing Notification directly
  }
}
