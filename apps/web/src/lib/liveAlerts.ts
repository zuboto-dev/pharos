import { useSyncExternalStore } from 'react';
import {
  DEFAULT_UI_PREFERENCES,
  isRecipientForOwner,
  type Decision,
  type Item,
  type PharosDocument,
  type Project,
  type WorkspaceData,
} from '@pharos/schema';
import { decisionHref, reportHref, taskHref } from '../components/ConnectedStrip';

export type LiveAlertKind = 'decision' | 'comment' | 'report' | 'milestone' | 'summary';

export interface LiveAlert {
  id: string;
  dedupeKey: string;
  /** Additional dedupe keys absorbed into a burst summary card so they never re-fire later. */
  absorbedDedupeKeys?: readonly string[];
  kind: LiveAlertKind;
  eyebrow: string;
  title: string;
  detail?: string;
  projectName?: string;
  href: string;
  createdAt: number;
  durationMs: number;
}

export const ALERT_POSITIONS = [
  'bottom-left',
  'bottom-right',
  'top-left',
  'top-right',
] as const;
export type AlertPosition = (typeof ALERT_POSITIONS)[number];

export const ALERT_POSITION_LABELS: Record<AlertPosition, string> = {
  'bottom-left': 'Bottom-left',
  'bottom-right': 'Bottom-right',
  'top-left': 'Top-left',
  'top-right': 'Top-right',
};

export function isAlertPosition(value: unknown): value is AlertPosition {
  return typeof value === 'string' && (ALERT_POSITIONS as readonly string[]).includes(value);
}

export function alertStackPositionClasses(position: AlertPosition, sidebarPinned: boolean): string {
  const leftEdge = sidebarPinned ? 'left-65' : 'left-17';
  switch (position) {
    case 'bottom-right':
      return 'bottom-16 right-5 items-end';
    case 'top-left':
      return `top-16 ${leftEdge} items-start`;
    case 'top-right':
      return 'top-16 right-5 items-end';
    case 'bottom-left':
    default:
      return `bottom-16 ${leftEdge} items-start`;
  }
}

export function toastStackPositionClasses(position: AlertPosition, sidebarPinned: boolean): string {
  const leftEdge = sidebarPinned ? 'left-65' : 'left-17';
  if (position === 'bottom-right' || position === 'top-right') {
    return 'bottom-5 right-5 items-end';
  }
  return `bottom-5 ${leftEdge} items-start`;
}

export interface AlertPrefs {
  screenEnabled: boolean;
  browserEnabled: boolean;
  position: AlertPosition;
}

export const ALERT_PREFS_KEY = 'pharos-v2-alert-prefs';
export const OWNER_REOPENED_DECISIONS_KEY = 'pharos-v2-reopened-decisions';
export const MAX_VISIBLE_LIVE_ALERTS = 3;

const DEFAULT_ALERT_PREFS: AlertPrefs = {
  screenEnabled: DEFAULT_UI_PREFERENCES.screenAlertsEnabled,
  browserEnabled: false,
  position: DEFAULT_UI_PREFERENCES.alertPosition,
};

const DECISION_DURATION_MS = 12_000;
const STANDARD_DURATION_MS = 8_500;
const OWNER_REOPEN_TTL_MS = 60_000;

const KIND_PRIORITY: Record<LiveAlertKind, number> = {
  decision: 0,
  comment: 1,
  report: 2,
  milestone: 3,
  summary: 4,
};

const RAW_PHAROS_ID_RE = /\b(?:prj|stg|itm|doc|file|dec|cmt|req)_[A-Za-z0-9_-]+\b/g;
const TYPED_PHAROS_REF_RE =
  /\b(?:project|stage|task|item|report|document|file|decision|comment|request):((?:prj|stg|itm|doc|file|dec|cmt|req)_[A-Za-z0-9_-]+)\b/gi;
const INTERNAL_PHAROS_URL_RE =
  /(?:https?:\/\/[^\s)]+)?\/(?:projects|inbox|reports|api\/files)(?:\/[^\s)]*|\?[^\s)]*)/gi;

function buildTitleLookup(ws: WorkspaceData): Map<string, string> {
  const map = new Map<string, string>();
  for (const p of ws.projects) map.set(p.id, p.name);
  for (const s of ws.stages) map.set(s.id, s.title);
  for (const i of ws.items) map.set(i.id, i.title);
  for (const d of ws.documents) map.set(d.id, d.title);
  for (const f of ws.files) map.set(f.id, f.name);
  for (const dec of ws.decisions) map.set(dec.id, dec.title);
  return map;
}

/**
 * Removes raw internal Pharos IDs, typed ID references, and internal URLs from alert prose
 * (resolving known workspace IDs to human-readable titles so raw IDs never surface on screen
 * or in native notifications).
 */
export function sanitizeAlertText(
  raw: string,
  titleById: ReadonlyMap<string, string>,
  maxChars = 110,
): string {
  const resolveId = (id: string): string => {
    const found = titleById.get(id);
    return found ? found.replace(RAW_PHAROS_ID_RE, '').trim() : '';
  };

  let text = raw
    // 1. Markdown links: keep readable label unless label itself is an ID
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label: string, target: string) => {
      const trimmedLabel = label.trim();
      const targetIdMatch = target.match(RAW_PHAROS_ID_RE);
      if (RAW_PHAROS_ID_RE.test(trimmedLabel)) {
        RAW_PHAROS_ID_RE.lastIndex = 0;
        const resolved = trimmedLabel.replace(RAW_PHAROS_ID_RE, (id) => resolveId(id)).trim();
        if (resolved) return resolved;
        if (targetIdMatch?.[0]) return resolveId(targetIdMatch[0]);
        return '';
      }
      RAW_PHAROS_ID_RE.lastIndex = 0;
      return trimmedLabel;
    })
    // 2. Typed references like `task:itm_123` or `report:doc_123`
    .replace(TYPED_PHAROS_REF_RE, (_m, id: string) => resolveId(id))
    // 3. Internal Pharos URLs carrying raw IDs in path or query params
    .replace(INTERNAL_PHAROS_URL_RE, (url) => {
      if (!RAW_PHAROS_ID_RE.test(url)) {
        RAW_PHAROS_ID_RE.lastIndex = 0;
        return url;
      }
      RAW_PHAROS_ID_RE.lastIndex = 0;
      const matches = url.match(RAW_PHAROS_ID_RE) ?? [];
      const mostSpecific = matches[matches.length - 1];
      return mostSpecific ? resolveId(mostSpecific) : '';
    })
    // 4. Bare backticked or parenthesized or plain raw IDs
    .replace(/`((?:prj|stg|itm|doc|file|dec|cmt|req)_[A-Za-z0-9_-]+)`/g, (_m, id: string) =>
      resolveId(id),
    )
    .replace(/\(\s*(?:(?:prj|stg|itm|doc|file|dec|cmt|req)_[A-Za-z0-9_-]+)\s*\)/g, '')
    .replace(RAW_PHAROS_ID_RE, (id) => resolveId(id))
    .replace(/\(\s*\)/g, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  if (text.length <= maxChars) return text;
  text = `${text.slice(0, maxChars - 1).trimEnd()}…`;
  return text;
}

function isAddressedToOwner(comment: {
  author: string;
  to?: string;
  resolvedAt?: string;
}): boolean {
  if (comment.resolvedAt) return false;
  if (comment.author.trim().toLowerCase() === 'owner') return false;
  return isRecipientForOwner(comment.to, comment.author);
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
    /** Decision IDs recently reopened by the owner (suppresses only the reopen transition, never replies). */
    ignoreReopenDecisionIds?: ReadonlySet<string>;
    seenDedupeKeys?: ReadonlySet<string>;
    now?: number;
  },
): LiveAlert[] {
  const samplesHidden = Boolean(opts?.samplesHidden);
  const ignoredReopens = opts?.ignoreReopenDecisionIds;
  const seenKeys = opts?.seenDedupeKeys;
  const now = opts?.now ?? Date.now();

  const titleById = buildTitleLookup(next);
  const nextProjects = new Map(next.projects.map((p) => [p.id, p]));
  const prevItems = new Map<string, Item>(prev.items.map((i) => [i.id, i]));
  const prevDocs = new Map<string, PharosDocument>(prev.documents.map((d) => [d.id, d]));
  const prevDecisions = new Map<string, Decision>(prev.decisions.map((d) => [d.id, d]));

  const cleanTitle = (raw: string, fallback: string) =>
    sanitizeAlertText(raw, titleById, 120) || fallback;
  const cleanProject = (project: Project | undefined) =>
    project ? sanitizeAlertText(project.name, titleById, 80) || undefined : undefined;

  const raw: Array<LiveAlert & { projectId: string }> = [];
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}:${now}:${++seq}`;

  // 1. New or reopened decisions waiting on the owner + owner-addressed decision comments
  for (const dec of next.decisions) {
    const project = nextProjects.get(dec.projectId);
    if (shouldSkipProject(project, samplesHidden)) continue;
    const prevDec = prevDecisions.get(dec.id);
    const isReopenTransition = Boolean(prevDec && prevDec.status !== 'open' && dec.status === 'open');
    const isNewOpen = !prevDec && dec.status === 'open';
    const suppressReopen = isReopenTransition && Boolean(ignoredReopens?.has(dec.id));

    if ((isNewOpen || isReopenTransition) && !suppressReopen) {
      raw.push({
        id: nextId('dec'),
        dedupeKey: `decision:${dec.id}:${dec.updatedAt}`,
        kind: 'decision',
        eyebrow: 'Decision waiting',
        title: cleanTitle(dec.title, 'Decision waiting for your input'),
        projectName: cleanProject(project),
        projectId: dec.projectId,
        href: decisionHref(dec),
        createdAt: now,
        durationMs: DECISION_DURATION_MS,
      });
    }

    const prevCommentIds = new Set((prevDec?.comments ?? []).map((c) => c.id));
    for (const cmt of dec.comments ?? []) {
      if (prevCommentIds.has(cmt.id) || !isAddressedToOwner(cmt)) continue;
      raw.push({
        id: nextId('cmt'),
        dedupeKey: `comment:${cmt.id}`,
        kind: 'comment',
        eyebrow: `Note from ${sanitizeAlertText(cmt.author, titleById, 40) || 'Agent'}`,
        title: cleanTitle(dec.title, 'Decision note'),
        detail: sanitizeAlertText(cmt.body, titleById, 110) || undefined,
        projectName: cleanProject(project),
        projectId: dec.projectId,
        href: decisionHref(dec),
        createdAt: now,
        durationMs: STANDARD_DURATION_MS,
      });
    }
  }

  // 2. New or content-updated reports + report comments addressed to the owner
  for (const doc of next.documents) {
    if (doc.archivedAt) continue;
    const project = nextProjects.get(doc.projectId);
    if (shouldSkipProject(project, samplesHidden)) continue;
    const prevDoc = prevDocs.get(doc.id);

    if (!prevDoc) {
      raw.push({
        id: nextId('doc'),
        dedupeKey: `report:${doc.id}:rev:${doc.revisionNumber ?? 1}`,
        kind: 'report',
        eyebrow: 'New report',
        title: cleanTitle(doc.title, 'New report'),
        projectName: cleanProject(project),
        projectId: doc.projectId,
        href: reportHref(doc),
        createdAt: now,
        durationMs: STANDARD_DURATION_MS,
      });
    } else if (!prevDoc.archivedAt && docContentUpdated(prevDoc, doc)) {
      const versionToken =
        doc.revisionNumber ?? doc.htmlHash ?? doc.lastContentUpdatedAt ?? doc.updatedAt;
      raw.push({
        id: nextId('doc'),
        dedupeKey: `report:${doc.id}:upd:${versionToken}`,
        kind: 'report',
        eyebrow: 'Report updated',
        title: cleanTitle(doc.title, 'Report updated'),
        projectName: cleanProject(project),
        projectId: doc.projectId,
        href: reportHref(doc),
        createdAt: now,
        durationMs: STANDARD_DURATION_MS,
      });
    }

    const prevCommentIds = new Set((prevDoc?.comments ?? []).map((c) => c.id));
    for (const cmt of doc.comments ?? []) {
      if (prevCommentIds.has(cmt.id) || !isAddressedToOwner(cmt)) continue;
      raw.push({
        id: nextId('cmt'),
        dedupeKey: `comment:${cmt.id}`,
        kind: 'comment',
        eyebrow: `Note from ${sanitizeAlertText(cmt.author, titleById, 40) || 'Agent'}`,
        title: cleanTitle(doc.title, 'Report note'),
        detail: sanitizeAlertText(cmt.body, titleById, 110) || undefined,
        projectName: cleanProject(project),
        projectId: doc.projectId,
        href: `${reportHref(doc)}#comments`,
        createdAt: now,
        durationMs: STANDARD_DURATION_MS,
      });
    }
  }

  // 3. Completed milestones + task comments addressed to the owner
  for (const item of next.items) {
    if (item.archivedAt) continue;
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
        title: cleanTitle(item.title, 'Milestone completed'),
        projectName: cleanProject(project),
        projectId: item.projectId,
        href: taskHref(item),
        createdAt: now,
        durationMs: STANDARD_DURATION_MS,
      });
    }

    const prevCommentIds = new Set((prevItem?.comments ?? []).map((c) => c.id));
    for (const cmt of item.comments ?? []) {
      if (prevCommentIds.has(cmt.id) || !isAddressedToOwner(cmt)) continue;
      raw.push({
        id: nextId('cmt'),
        dedupeKey: `comment:${cmt.id}`,
        kind: 'comment',
        eyebrow: `Note from ${sanitizeAlertText(cmt.author, titleById, 40) || 'Agent'}`,
        title: cleanTitle(item.title, 'Task note'),
        detail: sanitizeAlertText(cmt.body, titleById, 110) || undefined,
        projectName: cleanProject(project),
        projectId: item.projectId,
        href: taskHref(item),
        createdAt: now,
        durationMs: STANDARD_DURATION_MS,
      });
    }
  }

  const fresh = seenKeys ? raw.filter((a) => !seenKeys.has(a.dedupeKey)) : raw;
  if (fresh.length === 0) return [];

  fresh.sort((a, b) => KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind]);

  const stripInternal = ({ projectId: _pid, ...rest }: LiveAlert & { projectId: string }): LiveAlert =>
    rest;

  // Burst coalescing: cap a single refresh burst to MAX_VISIBLE_LIVE_ALERTS cards while
  // preserving absorbed dedupe keys and routing accurately (never promising Inbox for milestones).
  if (fresh.length > MAX_VISIBLE_LIVE_ALERTS) {
    const keep = fresh.slice(0, MAX_VISIBLE_LIVE_ALERTS - 1).map(stripInternal);
    const absorbed = fresh.slice(MAX_VISIBLE_LIVE_ALERTS - 1);
    const absorbedDedupeKeys = absorbed.map((a) => a.dedupeKey);
    const allInboxEligible = absorbed.every((a) => a.kind === 'decision' || a.kind === 'comment');
    const uniqueProjects = new Set(absorbed.map((a) => a.projectId));
    const singleProjectId = uniqueProjects.size === 1 ? [...uniqueProjects][0] : undefined;
    const singleProject = singleProjectId ? nextProjects.get(singleProjectId) : undefined;

    let href = '/';
    let title = `+${absorbed.length} more updates across your workspace`;
    if (allInboxEligible) {
      href = '/inbox';
      title = `+${absorbed.length} more updates in your Inbox`;
    } else if (singleProjectId) {
      href = `/projects/${encodeURIComponent(singleProjectId)}`;
      const projLabel = cleanProject(singleProject);
      title = projLabel
        ? `+${absorbed.length} more updates in ${projLabel}`
        : `+${absorbed.length} more project updates`;
    }

    keep.push({
      id: nextId('sum'),
      dedupeKey: `summary:${absorbedDedupeKeys.join('|')}`,
      absorbedDedupeKeys,
      kind: 'summary',
      eyebrow: 'Workspace updates',
      title,
      href,
      createdAt: now,
      durationMs: STANDARD_DURATION_MS,
    });
    return keep;
  }

  return fresh.map(stripInternal);
}

/* ------------------------------------------------------------------------------------------------
 * Cross-tab owner reopen suppression store (prevents sibling tabs from alerting on owner reopens)
 * ---------------------------------------------------------------------------------------------- */

function readReopenMap(): Record<string, number> {
  try {
    if (typeof window === 'undefined') return {};
    const raw = window.localStorage.getItem(OWNER_REOPENED_DECISIONS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const now = Date.now();
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > now) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function recordOwnerReopenedDecision(decisionId: string): void {
  try {
    if (typeof window === 'undefined') return;
    const next = readReopenMap();
    next[decisionId] = Date.now() + OWNER_REOPEN_TTL_MS;
    window.localStorage.setItem(OWNER_REOPENED_DECISIONS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / private-mode errors
  }
}

export function clearOwnerReopenedDecision(decisionId: string): void {
  try {
    if (typeof window === 'undefined') return;
    const next = readReopenMap();
    if (!(decisionId in next)) return;
    delete next[decisionId];
    window.localStorage.setItem(OWNER_REOPENED_DECISIONS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
}

export function readOwnerReopenedDecisionIds(): Set<string> {
  return new Set(Object.keys(readReopenMap()));
}

/* ------------------------------------------------------------------------------------------------
 * Notification preferences store (localStorage-backed, cross-tab synced)
 * ---------------------------------------------------------------------------------------------- */

const listeners = new Set<() => void>();
let cachedPrefs: AlertPrefs | null = null;
let overridePrefs: { screenEnabled?: boolean; position?: AlertPosition } | null = null;
let cachedEffective: AlertPrefs | null = null;
const ALERT_PREFS_REV_KEY = 'pharos-v2-alert-prefs-rev';
const STORAGE_UNREADABLE = Symbol('alert-storage-unreadable');
let localAlertRevCounter = 0;

function nextAlertRevToken(): string {
  localAlertRevCounter += 1;
  return `${Date.now().toString(36)}-${localAlertRevCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Fields whose latest in-memory update could not be persisted because `localStorage.setItem`
 * threw. Preserved across reads and rollbacks; server-owned fields (`screenEnabled`, `position`)
 * flush when storage recovers, while blocked `browserEnabled` remains strictly session-local
 * unless explicitly retried via `setBrowserNotificationsEnabled`.
 */
let dirtyMemoryFields: Partial<AlertPrefs> = {};
/**
 * Snapshot of what `localStorage` held (value + per-field write revision) when each field write
 * failed, so cross-tab reconciliation detects both direct changes and A→B→A round-trips while
 * preserving blocked local edits against older queued `storage` events and temporary read errors.
 */
let dirtyBaseFields: Partial<Record<keyof AlertPrefs, unknown | typeof STORAGE_UNREADABLE>> = {};
let dirtyBaseRevs: Partial<
  Record<keyof AlertPrefs, string | undefined | typeof STORAGE_UNREADABLE>
> = {};
let storageBound = false;

function readStoredAlertRevs():
  | Partial<Record<keyof AlertPrefs, string>>
  | typeof STORAGE_UNREADABLE {
  if (typeof window === 'undefined') return {};
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(ALERT_PREFS_REV_KEY);
  } catch {
    return STORAGE_UNREADABLE;
  }
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const obj = parsed as Record<string, unknown>;
    return {
      ...(typeof obj.screenEnabled === 'string' ? { screenEnabled: obj.screenEnabled } : {}),
      ...(typeof obj.browserEnabled === 'string' ? { browserEnabled: obj.browserEnabled } : {}),
      ...(typeof obj.position === 'string' ? { position: obj.position } : {}),
    };
  } catch {
    return {};
  }
}

function bumpStoredAlertRevs(fields: readonly (keyof AlertPrefs)[]): void {
  if (typeof window === 'undefined' || fields.length === 0) return;
  try {
    const existing = readStoredAlertRevs();
    const revs: Partial<Record<keyof AlertPrefs, string>> =
      existing === STORAGE_UNREADABLE ? {} : { ...existing };
    for (const k of fields) {
      revs[k] = nextAlertRevToken();
    }
    window.localStorage.setItem(ALERT_PREFS_REV_KEY, JSON.stringify(revs));
  } catch {
    // Best-effort ABA revision marker; never fail or roll back primary preference write.
  }
}

function readRawStoredAlertFields():
  | Partial<Record<keyof AlertPrefs, unknown>>
  | typeof STORAGE_UNREADABLE {
  if (typeof window === 'undefined') return {};
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(ALERT_PREFS_KEY);
  } catch {
    return STORAGE_UNREADABLE;
  }
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const obj = parsed as Record<string, unknown>;
    return {
      ...(typeof obj.screenEnabled === 'boolean' ? { screenEnabled: obj.screenEnabled } : {}),
      ...(typeof obj.browserEnabled === 'boolean' ? { browserEnabled: obj.browserEnabled } : {}),
      ...(isAlertPosition(obj.position) ? { position: obj.position } : {}),
    };
  } catch {
    return {};
  }
}

let deferredDropFields: Partial<Record<'screenEnabled' | 'position', true>> = {};

function recordDirtyMemoryFields(nextDirty: Partial<AlertPrefs>): void {
  const rawStored = readRawStoredAlertFields();
  const rawRevs = readStoredAlertRevs();
  if (nextDirty.screenEnabled !== undefined) {
    if (deferredDropFields.screenEnabled) {
      const nextDeferred = { ...deferredDropFields };
      delete nextDeferred.screenEnabled;
      deferredDropFields = nextDeferred;
    }
    dirtyBaseFields.screenEnabled =
      rawStored === STORAGE_UNREADABLE ? STORAGE_UNREADABLE : rawStored.screenEnabled;
    dirtyBaseRevs.screenEnabled =
      rawRevs === STORAGE_UNREADABLE ? STORAGE_UNREADABLE : rawRevs.screenEnabled;
    dirtyMemoryFields = { ...dirtyMemoryFields, screenEnabled: nextDirty.screenEnabled };
  }
  if (nextDirty.browserEnabled !== undefined) {
    dirtyBaseFields.browserEnabled =
      rawStored === STORAGE_UNREADABLE ? STORAGE_UNREADABLE : rawStored.browserEnabled;
    dirtyBaseRevs.browserEnabled =
      rawRevs === STORAGE_UNREADABLE ? STORAGE_UNREADABLE : rawRevs.browserEnabled;
    dirtyMemoryFields = { ...dirtyMemoryFields, browserEnabled: nextDirty.browserEnabled };
  }
  if (nextDirty.position !== undefined) {
    if (deferredDropFields.position) {
      const nextDeferred = { ...deferredDropFields };
      delete nextDeferred.position;
      deferredDropFields = nextDeferred;
    }
    dirtyBaseFields.position =
      rawStored === STORAGE_UNREADABLE ? STORAGE_UNREADABLE : rawStored.position;
    dirtyBaseRevs.position =
      rawRevs === STORAGE_UNREADABLE ? STORAGE_UNREADABLE : rawRevs.position;
    dirtyMemoryFields = { ...dirtyMemoryFields, position: nextDirty.position };
  }
}

function clearAllDirtyMemoryFields(): void {
  dirtyMemoryFields = {};
  dirtyBaseFields = {};
  dirtyBaseRevs = {};
  deferredDropFields = {};
}

function clearServerDirtyMemoryFields(): void {
  const nextDirty: Partial<AlertPrefs> = {};
  const nextBase: Partial<Record<keyof AlertPrefs, unknown | typeof STORAGE_UNREADABLE>> = {};
  const nextRevs: Partial<
    Record<keyof AlertPrefs, string | undefined | typeof STORAGE_UNREADABLE>
  > = {};
  if (typeof dirtyMemoryFields.browserEnabled === 'boolean') {
    nextDirty.browserEnabled = dirtyMemoryFields.browserEnabled;
    if ('browserEnabled' in dirtyBaseFields) {
      nextBase.browserEnabled = dirtyBaseFields.browserEnabled;
    }
    if ('browserEnabled' in dirtyBaseRevs) {
      nextRevs.browserEnabled = dirtyBaseRevs.browserEnabled;
    }
  }
  dirtyMemoryFields = nextDirty;
  dirtyBaseFields = nextBase;
  dirtyBaseRevs = nextRevs;
  deferredDropFields = {};
}

/**
 * Reconciles pending dirty memory fields against live `localStorage` (value + per-field write
 * revision), dropping any field that another tab has genuinely updated — including A→B→A
 * round-trips — while preserving blocked in-memory edits across older queued `storage` events
 * and temporary storage read failures.
 */
function reconcileDirtyFieldsWithLiveStorage(): void {
  if (
    dirtyMemoryFields.screenEnabled === undefined &&
    dirtyMemoryFields.browserEnabled === undefined &&
    dirtyMemoryFields.position === undefined
  ) {
    return;
  }
  const newFields = readRawStoredAlertFields();
  if (newFields === STORAGE_UNREADABLE) {
    return;
  }
  const newRevs = readStoredAlertRevs();
  const nextDirty: Partial<AlertPrefs> = { ...dirtyMemoryFields };
  const nextBase: Partial<Record<keyof AlertPrefs, unknown | typeof STORAGE_UNREADABLE>> = {
    ...dirtyBaseFields,
  };
  const nextRevs: Partial<
    Record<keyof AlertPrefs, string | undefined | typeof STORAGE_UNREADABLE>
  > = { ...dirtyBaseRevs };
  const nextDeferred: Partial<Record<'screenEnabled' | 'position', true>> = {
    ...deferredDropFields,
  };
  for (const k of ['screenEnabled', 'browserEnabled', 'position'] as const) {
    if (nextDirty[k] === undefined) continue;
    if (k !== 'browserEnabled' && nextDeferred[k]) {
      delete nextDeferred[k];
      delete nextDirty[k];
      delete nextBase[k];
      delete nextRevs[k];
      continue;
    }
    const prevVal = nextBase[k];
    const nextVal = newFields[k];
    const prevRev = nextRevs[k];
    const nextRev = newRevs === STORAGE_UNREADABLE ? STORAGE_UNREADABLE : newRevs[k];
    if (nextVal === nextDirty[k]) {
      delete nextDirty[k];
      delete nextBase[k];
      delete nextRevs[k];
      continue;
    }
    if (prevVal === STORAGE_UNREADABLE) {
      // Storage was unreadable when the write failed; now that reads recovered, adopt the live
      // storage state as our baseline without discarding the user's blocked in-memory edit.
      nextBase[k] = nextVal;
      nextRevs[k] = nextRev;
      continue;
    }
    let revChanged = false;
    if (prevRev === STORAGE_UNREADABLE) {
      if (nextRev !== STORAGE_UNREADABLE) nextRevs[k] = nextRev;
    } else if (nextRev !== STORAGE_UNREADABLE && nextRev !== prevRev) {
      revChanged = true;
    }
    if (nextVal !== prevVal || revChanged) {
      delete nextDirty[k];
      delete nextBase[k];
      delete nextRevs[k];
    }
  }
  dirtyMemoryFields = nextDirty;
  dirtyBaseFields = nextBase;
  dirtyBaseRevs = nextRevs;
  deferredDropFields = nextDeferred;
}

/** Reconciles dirty alert memory fields against live `localStorage` and refreshes cached prefs if changed. */
export function reconcileAlertPrefsWithLiveStorage(): void {
  const prevDirty = dirtyMemoryFields;
  reconcileDirtyFieldsWithLiveStorage();
  if (
    prevDirty.screenEnabled !== dirtyMemoryFields.screenEnabled ||
    prevDirty.browserEnabled !== dirtyMemoryFields.browserEnabled ||
    prevDirty.position !== dirtyMemoryFields.position
  ) {
    cachedPrefs = readPrefsFromStorage();
    cachedEffective = null;
    emitPrefsChange();
  }
}

/** Returns true while a blocked session-only dirty value is active for a server-synced alert field. */
export function hasDirtyAlertMemoryField(field: 'screenEnabled' | 'position'): boolean {
  return dirtyMemoryFields[field] !== undefined;
}

/** Marks a server-synced dirty field to drop as soon as storage reads recover (keeping memory intact while unreadable). */
export function deferClearDirtyAlertMemoryField(field: 'screenEnabled' | 'position'): void {
  if (dirtyMemoryFields[field] !== undefined) {
    deferredDropFields = { ...deferredDropFields, [field]: true };
  }
}

/** Clears a single server-synced dirty memory field without affecting sibling fields or browserEnabled. */
export function clearDirtyAlertMemoryField(field: 'screenEnabled' | 'position'): void {
  if (deferredDropFields[field]) {
    const nextDeferred = { ...deferredDropFields };
    delete nextDeferred[field];
    deferredDropFields = nextDeferred;
  }
  if (dirtyMemoryFields[field] === undefined) return;
  const nextDirty: Partial<AlertPrefs> = { ...dirtyMemoryFields };
  const nextBase: Partial<Record<keyof AlertPrefs, unknown | typeof STORAGE_UNREADABLE>> = {
    ...dirtyBaseFields,
  };
  const nextRevs: Partial<
    Record<keyof AlertPrefs, string | undefined | typeof STORAGE_UNREADABLE>
  > = { ...dirtyBaseRevs };
  delete nextDirty[field];
  delete nextBase[field];
  delete nextRevs[field];
  dirtyMemoryFields = nextDirty;
  dirtyBaseFields = nextBase;
  dirtyBaseRevs = nextRevs;
  cachedPrefs = readPrefsFromStorage();
  cachedEffective = null;
  emitPrefsChange();
}

/** Reads live alert storage values and per-field write revisions (for migration reconciliation). */
export function readAlertStorageSnapshot(): {
  screenEnabled: boolean | undefined;
  position: AlertPosition | undefined;
  screenEnabledRev: string | undefined;
  positionRev: string | undefined;
  unreadable: boolean;
  revUnreadable: boolean;
} {
  const fields = readRawStoredAlertFields();
  const revs = readStoredAlertRevs();
  if (fields === STORAGE_UNREADABLE) {
    return {
      screenEnabled: undefined,
      position: undefined,
      screenEnabledRev: undefined,
      positionRev: undefined,
      unreadable: true,
      revUnreadable: revs === STORAGE_UNREADABLE,
    };
  }
  return {
    screenEnabled: typeof fields.screenEnabled === 'boolean' ? fields.screenEnabled : undefined,
    position: isAlertPosition(fields.position) ? fields.position : undefined,
    screenEnabledRev: revs === STORAGE_UNREADABLE ? undefined : revs.screenEnabled,
    positionRev: revs === STORAGE_UNREADABLE ? undefined : revs.position,
    unreadable: false,
    revUnreadable: revs === STORAGE_UNREADABLE,
  };
}

function overlayDirtyMemoryFields(base: AlertPrefs): AlertPrefs {
  if (
    dirtyMemoryFields.screenEnabled === undefined &&
    dirtyMemoryFields.browserEnabled === undefined &&
    dirtyMemoryFields.position === undefined
  ) {
    return base;
  }
  return {
    screenEnabled:
      typeof dirtyMemoryFields.screenEnabled === 'boolean'
        ? dirtyMemoryFields.screenEnabled
        : base.screenEnabled,
    browserEnabled:
      typeof dirtyMemoryFields.browserEnabled === 'boolean'
        ? dirtyMemoryFields.browserEnabled
        : base.browserEnabled,
    position: dirtyMemoryFields.position ?? base.position,
  };
}

function readPrefsFromStorage(): AlertPrefs {
  try {
    if (typeof window === 'undefined') return overlayDirtyMemoryFields(DEFAULT_ALERT_PREFS);
    const raw = window.localStorage.getItem(ALERT_PREFS_KEY);
    if (!raw) return overlayDirtyMemoryFields(DEFAULT_ALERT_PREFS);
    const parsed = JSON.parse(raw) as Partial<AlertPrefs> | null;
    if (!parsed || typeof parsed !== 'object') return overlayDirtyMemoryFields(DEFAULT_ALERT_PREFS);
    return overlayDirtyMemoryFields({
      screenEnabled:
        typeof parsed.screenEnabled === 'boolean'
          ? parsed.screenEnabled
          : DEFAULT_ALERT_PREFS.screenEnabled,
      browserEnabled:
        typeof parsed.browserEnabled === 'boolean'
          ? parsed.browserEnabled
          : DEFAULT_ALERT_PREFS.browserEnabled,
      position: isAlertPosition(parsed.position)
        ? parsed.position
        : DEFAULT_ALERT_PREFS.position,
    });
  } catch {
    return overlayDirtyMemoryFields(DEFAULT_ALERT_PREFS);
  }
}

function getPrefsSnapshot(): AlertPrefs {
  if (!cachedPrefs) cachedPrefs = readPrefsFromStorage();
  if (!overridePrefs) {
    cachedEffective = null;
    return cachedPrefs;
  }
  const screenEnabled =
    typeof overridePrefs.screenEnabled === 'boolean'
      ? overridePrefs.screenEnabled
      : cachedPrefs.screenEnabled;
  const position =
    overridePrefs.position && isAlertPosition(overridePrefs.position)
      ? overridePrefs.position
      : cachedPrefs.position;
  if (
    cachedEffective &&
    cachedEffective.screenEnabled === screenEnabled &&
    cachedEffective.browserEnabled === cachedPrefs.browserEnabled &&
    cachedEffective.position === position
  ) {
    return cachedEffective;
  }
  cachedEffective = {
    screenEnabled,
    browserEnabled: cachedPrefs.browserEnabled,
    position,
  };
  return cachedEffective;
}

function emitPrefsChange() {
  for (const fn of listeners) fn();
}

function ensureStorageListener() {
  if (storageBound || typeof window === 'undefined') return;
  storageBound = true;
  window.addEventListener('storage', (e) => {
    if (e.key === ALERT_PREFS_KEY || e.key === ALERT_PREFS_REV_KEY || e.key === null) {
      reconcileDirtyFieldsWithLiveStorage();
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

function writePrefs(next: AlertPrefs, changedField: 'screenEnabled' | 'position'): void {
  cachedPrefs = next;
  cachedEffective = null;
  try {
    const existingRaw = window.localStorage.getItem(ALERT_PREFS_KEY);
    let storedBrowserEnabled: boolean | undefined;
    if (existingRaw) {
      try {
        const parsed = JSON.parse(existingRaw) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const obj = parsed as Record<string, unknown>;
          if (typeof obj.browserEnabled === 'boolean') storedBrowserEnabled = obj.browserEnabled;
        }
      } catch {
        // Ignore damaged JSON so setItem below repairs storage cleanly
      }
    }
    const toStore: Record<string, unknown> = {
      screenEnabled: next.screenEnabled,
      position: next.position,
    };
    if (storedBrowserEnabled !== undefined) {
      toStore.browserEnabled = storedBrowserEnabled;
    } else if (typeof dirtyMemoryFields.browserEnabled !== 'boolean') {
      toStore.browserEnabled = next.browserEnabled;
    }
    const bumped: (keyof AlertPrefs)[] = [changedField];
    if (changedField !== 'screenEnabled' && dirtyMemoryFields.screenEnabled !== undefined) {
      bumped.push('screenEnabled');
    }
    if (changedField !== 'position' && dirtyMemoryFields.position !== undefined) {
      bumped.push('position');
    }
    window.localStorage.setItem(ALERT_PREFS_KEY, JSON.stringify(toStore));
    clearServerDirtyMemoryFields();
    bumpStoredAlertRevs(bumped);
  } catch {
    // Storage writes are blocked; retain updated field in memory until storage recovers.
    recordDirtyMemoryFields(
      changedField === 'screenEnabled'
        ? { screenEnabled: next.screenEnabled }
        : { position: next.position },
    );
  }
  emitPrefsChange();
}

function readFreshPrefs(): AlertPrefs {
  try {
    if (typeof window !== 'undefined') {
      // Confirm storage is readable; when the key is absent (e.g., cleared by another tab),
      // return defaults + active dirty overlay rather than stale cachedPrefs.
      window.localStorage.getItem(ALERT_PREFS_KEY);
      return readPrefsFromStorage();
    }
  } catch {
    // Fall back to base in-memory cache ONLY when reading storage throws
  }
  if (!cachedPrefs) cachedPrefs = readPrefsFromStorage();
  return overlayDirtyMemoryFields(cachedPrefs);
}

export function setScreenAlertsEnabled(screenEnabled: boolean): void {
  reconcileDirtyFieldsWithLiveStorage();
  if (overridePrefs && 'screenEnabled' in overridePrefs) {
    overridePrefs = { ...overridePrefs, screenEnabled };
    cachedEffective = null;
  }
  const cur = readFreshPrefs();
  const storageUnreadable = readRawStoredAlertFields() === STORAGE_UNREADABLE;
  if (
    !storageUnreadable &&
    cur.screenEnabled === screenEnabled &&
    cachedPrefs?.screenEnabled === screenEnabled &&
    cachedPrefs?.browserEnabled === cur.browserEnabled &&
    cachedPrefs?.position === cur.position &&
    dirtyMemoryFields.screenEnabled === undefined
  ) {
    emitPrefsChange();
    return;
  }
  if (
    !storageUnreadable &&
    cur.screenEnabled === screenEnabled &&
    dirtyMemoryFields.screenEnabled === undefined
  ) {
    cachedPrefs = cur;
    cachedEffective = null;
    emitPrefsChange();
    return;
  }
  writePrefs({ ...cur, screenEnabled }, 'screenEnabled');
}

export function setBrowserNotificationsEnabled(browserEnabled: boolean): void {
  reconcileDirtyFieldsWithLiveStorage();
  const cur = readFreshPrefs();
  const storageUnreadable = readRawStoredAlertFields() === STORAGE_UNREADABLE;
  const hasDirtyFields =
    dirtyMemoryFields.screenEnabled !== undefined ||
    dirtyMemoryFields.browserEnabled !== undefined ||
    dirtyMemoryFields.position !== undefined;
  if (
    !storageUnreadable &&
    cur.browserEnabled === browserEnabled &&
    cachedPrefs?.browserEnabled === browserEnabled &&
    cachedPrefs?.screenEnabled === cur.screenEnabled &&
    cachedPrefs?.position === cur.position &&
    !hasDirtyFields
  ) {
    return;
  }
  cachedPrefs = { ...cur, browserEnabled };
  cachedEffective = null;
  try {
    // Preserve only already-explicitly-stored screenEnabled/position keys plus any still-valid
    // dirty fields from earlier failed writes so enabling OS browser notifications never
    // materializes unchosen defaults AND recovered writes never resurrect stale stored values.
    const existingRaw = window.localStorage.getItem(ALERT_PREFS_KEY);
    const stored: Record<string, unknown> = {};
    if (existingRaw) {
      try {
        const parsed = JSON.parse(existingRaw) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const obj = parsed as Record<string, unknown>;
          if (typeof obj.screenEnabled === 'boolean') stored.screenEnabled = obj.screenEnabled;
          if (isAlertPosition(obj.position)) stored.position = obj.position;
        }
      } catch {
        // Ignore damaged JSON so setItem below repairs storage cleanly
      }
    }
    const bumped: (keyof AlertPrefs)[] = ['browserEnabled'];
    if (typeof dirtyMemoryFields.screenEnabled === 'boolean') {
      stored.screenEnabled = dirtyMemoryFields.screenEnabled;
      bumped.push('screenEnabled');
    }
    if (dirtyMemoryFields.position) {
      stored.position = dirtyMemoryFields.position;
      bumped.push('position');
    }
    stored.browserEnabled = browserEnabled;
    window.localStorage.setItem(ALERT_PREFS_KEY, JSON.stringify(stored));
    clearAllDirtyMemoryFields();
    bumpStoredAlertRevs(bumped);
  } catch {
    // Storage writes are blocked; retain live choice in memory across future reads/rollbacks.
    recordDirtyMemoryFields({ browserEnabled });
  }
  emitPrefsChange();
}

export function setAlertPosition(position: AlertPosition): void {
  reconcileDirtyFieldsWithLiveStorage();
  if (overridePrefs && 'position' in overridePrefs) {
    overridePrefs = { ...overridePrefs, position };
    cachedEffective = null;
  }
  const cur = readFreshPrefs();
  const storageUnreadable = readRawStoredAlertFields() === STORAGE_UNREADABLE;
  if (
    !storageUnreadable &&
    cur.position === position &&
    cachedPrefs?.position === position &&
    cachedPrefs?.browserEnabled === cur.browserEnabled &&
    cachedPrefs?.screenEnabled === cur.screenEnabled &&
    dirtyMemoryFields.position === undefined
  ) {
    emitPrefsChange();
    return;
  }
  if (
    !storageUnreadable &&
    cur.position === position &&
    dirtyMemoryFields.position === undefined
  ) {
    cachedPrefs = cur;
    cachedEffective = null;
    emitPrefsChange();
    return;
  }
  writePrefs({ ...cur, position }, 'position');
}

/** Reads notification preferences only if explicitly saved in browser storage (for one-time server migration). */
export function readExplicitLocalAlertPrefs(): {
  screenEnabled?: boolean;
  position?: AlertPosition;
} {
  try {
    if (typeof window === 'undefined') return {};
    const raw = window.localStorage.getItem(ALERT_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<AlertPrefs> | null;
    if (!parsed || typeof parsed !== 'object') return {};
    return {
      ...(typeof parsed.screenEnabled === 'boolean'
        ? { screenEnabled: parsed.screenEnabled }
        : {}),
      ...(isAlertPosition(parsed.position) ? { position: parsed.position } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * Applies notification preferences locally while keeping browser-permission flags local.
 * Writes ONLY fields present in `patch` merged with already-stored keys so changing one field
 * never materializes an unchosen sibling setting into `localStorage`.
 * Pass `{ memoryOnly: true }` during demo mode or pending optimistic overlays to avoid mutating shared storage.
 * Returns `false` only when writing to `localStorage` threw in persistent mode.
 */
export function applyServerAlertPrefs(
  patch: {
    screenEnabled?: boolean;
    position?: AlertPosition;
  },
  opts?: { memoryOnly?: boolean },
): boolean {
  if (!opts?.memoryOnly) {
    reconcileDirtyFieldsWithLiveStorage();
  }
  const cur = opts?.memoryOnly ? getPrefsSnapshot() : readFreshPrefs();
  const next: AlertPrefs = {
    screenEnabled:
      typeof patch.screenEnabled === 'boolean' ? patch.screenEnabled : cur.screenEnabled,
    browserEnabled: cur.browserEnabled,
    position: patch.position && isAlertPosition(patch.position) ? patch.position : cur.position,
  };
  const hasDirtyServerFields =
    dirtyMemoryFields.screenEnabled !== undefined || dirtyMemoryFields.position !== undefined;
  const storageUnreadable =
    !opts?.memoryOnly && readRawStoredAlertFields() === STORAGE_UNREADABLE;
  if (
    !storageUnreadable &&
    cur.screenEnabled === next.screenEnabled &&
    cur.position === next.position &&
    cachedPrefs?.screenEnabled === next.screenEnabled &&
    cachedPrefs?.position === next.position &&
    cachedPrefs?.browserEnabled === next.browserEnabled &&
    (opts?.memoryOnly || !hasDirtyServerFields)
  ) {
    return true;
  }
  if (opts?.memoryOnly) {
    cachedPrefs = next;
    cachedEffective = null;
    emitPrefsChange();
    return true;
  }
  cachedPrefs = next;
  cachedEffective = null;
  let persisted = true;
  const hasServerWrite =
    typeof patch.screenEnabled === 'boolean' ||
    Boolean(patch.position && isAlertPosition(patch.position)) ||
    hasDirtyServerFields;
  if (hasServerWrite) {
    try {
      const existingRaw = window.localStorage.getItem(ALERT_PREFS_KEY);
      const stored: Record<string, unknown> = {};
      if (existingRaw) {
        try {
          const parsed = JSON.parse(existingRaw) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const obj = parsed as Record<string, unknown>;
            if (typeof obj.screenEnabled === 'boolean') stored.screenEnabled = obj.screenEnabled;
            if (typeof obj.browserEnabled === 'boolean') stored.browserEnabled = obj.browserEnabled;
            if (isAlertPosition(obj.position)) stored.position = obj.position;
          }
        } catch {
          // Ignore damaged JSON so setItem below repairs storage cleanly
        }
      }
      const bumped: (keyof AlertPrefs)[] = [];
      if (typeof dirtyMemoryFields.screenEnabled === 'boolean') {
        stored.screenEnabled = dirtyMemoryFields.screenEnabled;
        bumped.push('screenEnabled');
      }
      if (dirtyMemoryFields.position) {
        stored.position = dirtyMemoryFields.position;
        bumped.push('position');
      }
      if (typeof patch.screenEnabled === 'boolean') {
        stored.screenEnabled = patch.screenEnabled;
        if (!bumped.includes('screenEnabled')) bumped.push('screenEnabled');
      }
      if (patch.position && isAlertPosition(patch.position)) {
        stored.position = patch.position;
        if (!bumped.includes('position')) bumped.push('position');
      }
      if (Object.keys(stored).length > 0) {
        // Never write a blocked session-only `dirtyMemoryFields.browserEnabled` back to shared
        // storage during a server alert sync so another tab's opt-out is never overwritten.
        window.localStorage.setItem(ALERT_PREFS_KEY, JSON.stringify(stored));
        clearServerDirtyMemoryFields();
        bumpStoredAlertRevs(bumped);
      }
    } catch {
      persisted = false;
      // Storage writes are blocked; retain server-applied fields in memory until storage recovers.
      recordDirtyMemoryFields({
        ...(typeof patch.screenEnabled === 'boolean' ? { screenEnabled: patch.screenEnabled } : {}),
        ...(patch.position && isAlertPosition(patch.position) ? { position: patch.position } : {}),
      });
    }
  }
  emitPrefsChange();
  return persisted;
}

/**
 * Sets an in-memory override layer (for active demo sessions or pending optimistic PUTs)
 * that sits above `localStorage` and is never written into shared storage or cleared by `storage` events.
 */
export function setAlertPrefsOverride(
  override: { screenEnabled?: boolean; position?: AlertPosition } | null,
): void {
  const prev = getPrefsSnapshot();
  overridePrefs =
    override && (override.screenEnabled !== undefined || override.position !== undefined)
      ? { ...override }
      : null;
  cachedEffective = null;
  const next = getPrefsSnapshot();
  if (prev.screenEnabled !== next.screenEnabled || prev.position !== next.position) {
    emitPrefsChange();
  }
}

/**
 * Reloads `screenEnabled` and `position` from storage while preserving live in-memory
 * `browserEnabled` (used when rolling back failed alert saves under blocked storage).
 */
export function reloadAlertPrefsPreservingBrowserEnabled(): void {
  clearServerDirtyMemoryFields();
  cachedPrefs = readPrefsFromStorage();
  cachedEffective = null;
  emitPrefsChange();
}

export function resetAlertPrefsCache(): void {
  cachedPrefs = null;
  overridePrefs = null;
  cachedEffective = null;
  clearAllDirtyMemoryFields();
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
