import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  AccentColor,
  AttachedFile,
  Decision,
  DocumentFieldValuesInput,
  DocumentFieldValuesMap,
  Item,
  ItemComment,
  MentionGroup,
  PharosDocument,
  Project,
  ReviewItemInput,
  UiPreferences,
  UpdateUiPreferencesInput,
  WorkspaceData,
} from '@pharos/schema';
import {
  DocumentSchema,
  UiPreferencesSchema,
  UpdateMentionGroupsInputSchema,
  UpdateUiPreferencesInputSchema,
  WorkspaceDataSchema,
  evaluateItemReviewGate,
  mergeUiPreferencePatches,
  mergeUiPreferences,
  resolveMentions,
} from '@pharos/schema';
import { INITIAL_WORKSPACE, REFERENCE_TODAY } from '../data/fixtures';
import {
  ALERT_PREFS_KEY,
  MAX_VISIBLE_LIVE_ALERTS,
  applyServerAlertPrefs,
  clearDirtyAlertMemoryField,
  clearOwnerReopenedDecision,
  deferClearDirtyAlertMemoryField,
  detectWorkspaceAlerts,
  getAlertPrefs,
  hasDirtyAlertMemoryField,
  readAlertStorageSnapshot,
  readExplicitLocalAlertPrefs,
  readOwnerReopenedDecisionIds,
  reconcileAlertPrefsWithLiveStorage,
  recordOwnerReopenedDecision,
  setAlertPrefsOverride,
  type AlertPosition,
  type LiveAlert,
} from '../lib/liveAlerts';
import {
  PLUGIN_KEY_PREFIX,
  PLUGIN_PREFS_KEY,
  applyServerPluginPrefs,
  clearPluginMemoryFallback,
  getPluginPrefs,
  hasPluginMemoryFallback,
  readExplicitLocalPluginPrefs,
  readPluginStorageSnapshot,
  reconcilePluginMemoryWithLiveStorage,
  setPluginPrefsOverride,
  type PluginPrefs,
} from '../lib/plugins';
import {
  SIDEBAR_PINNED_KEY,
  applyServerSidebarPinned,
  clearSidebarMemoryFallback,
  getSidebarPinned,
  hasSidebarMemoryFallback,
  readExplicitLocalSidebarPinned,
  readSidebarStorageSnapshot,
  reconcileSidebarMemoryWithLiveStorage,
  setSidebarPinnedOverride,
} from '../lib/sidebar';
import { isSigningOut, redirectIfLoginRequired } from '../lib/serverInfo';
import { syncReviewModeIfShown } from '../lib/reviewMode';

export type ThemeMode = 'light' | 'dark';
export type ConnectionMode = 'server' | 'offline';

/** How long to wait before opening the live-update stream again after the browser gave up on it. */
export const STREAM_RETRY_MS = 3000;

/**
 * Opens the live-update stream and keeps it open. The browser retries a dropped stream by
 * itself, but gives up for good when a retry gets an error page (a proxy answering 502 while
 * the server restarts); then this opens a new stream after STREAM_RETRY_MS. Returns a stop.
 */
export interface LiveStreamUpdateDetail {
  reason?: string;
  projectId?: string;
  entityId?: string;
  syncPreferences?: boolean;
}

export function openLiveStream(handlers: {
  onConnected: () => void;
  onUpdate: (detail?: LiveStreamUpdateDetail) => void;
  onDrop: () => void;
  url?: string;
  retryMs?: number;
}): () => void {
  const { url = '/api/events', retryMs = STREAM_RETRY_MS } = handlers;
  let es: EventSource | null = null;
  let retry: number | undefined;
  let stopped = false;
  const open = () => {
    if (stopped) return;
    const stream = new EventSource(url);
    es = stream;
    stream.addEventListener('connected', handlers.onConnected);
    stream.addEventListener('workspace_updated', (ev) => {
      let detail: LiveStreamUpdateDetail | undefined;
      const raw = (ev as MessageEvent | undefined)?.data;
      if (typeof raw === 'string' && raw.trim()) {
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          if (parsed && typeof parsed === 'object') {
            detail = {
              ...(typeof parsed.reason === 'string' ? { reason: parsed.reason } : {}),
              ...(typeof parsed.projectId === 'string' ? { projectId: parsed.projectId } : {}),
              ...(typeof parsed.entityId === 'string' ? { entityId: parsed.entityId } : {}),
              ...(parsed.syncPreferences === true ? { syncPreferences: true } : {}),
            };
          }
        } catch {
          // Ignore malformed/empty event data and fall back to full refresh
        }
      }
      handlers.onUpdate(detail);
    });
    stream.onerror = () => {
      if (stopped || es !== stream) return;
      handlers.onDrop();
      if (stream.readyState === EventSource.CLOSED) {
        stream.close();
        window.clearTimeout(retry);
        retry = window.setTimeout(open, retryMs);
      }
    };
  };
  open();
  return () => {
    stopped = true;
    window.clearTimeout(retry);
    es?.close();
  };
}
/** One comment in a report's or decision's thread, as the panel shows it. */
export interface ThreadComment {
  id: string;
  author: string;
  to?: string;
  body: string;
  resolvedAt?: string;
  resolvedBy?: string;
  createdAt: string;
}


interface ToastMessage {
  id: number;
  text: string;
  tone: 'ok' | 'info';
}

export interface LocalAgentSetupInfo {
  available: boolean;
  detected: string[];
  configured: string[];
}

const EMPTY_LOCAL_AGENTS: LocalAgentSetupInfo = {
  available: false,
  detected: [],
  configured: [],
};

function parseLocalAgentSetupInfo(raw: unknown): LocalAgentSetupInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as { available?: unknown; detected?: unknown; configured?: unknown };
  if (typeof obj.available !== 'boolean') return null;
  const toList = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  return {
    available: obj.available,
    detected: toList(obj.detected),
    configured: toList(obj.configured),
  };
}

interface WorkspaceContextValue {
  /** The workspace as shown: without the sample projects when the owner hid them. */
  data: WorkspaceData;
  /** Sample projects in the workspace, shown or hidden. */
  sampleProjectCount: number;
  samplesHidden: boolean;
  setSamplesHidden: (hidden: boolean) => void;
  /** Projects that are the person's own (not samples). Zero means the first screen shows. */
  ownProjectCount: number;
  /** The first sample project, for the "Look at an example" link. */
  exampleProjectId: string | null;
  /** When an agent last connected over MCP, as the server recorded it; null when never. */
  agentConnectedAt: string | null;
  /** The name the connected agent gave, when it gave one. */
  agentClient: string | null;
  /** Local loopback agent auto-detection and configuration state (never active on remote hosts). */
  localAgents: LocalAgentSetupInfo;
  /** Refreshes local loopback agent detection on demand (called by onboarding & Settings). */
  refreshLocalAgents: () => void;
  /** Wires detected local agent clients in 1 click (loopback-only on real server; simulated in demo sandbox). */
  connectLocalAgents: (agents?: string[]) => Promise<boolean>;
  today: string;
  theme: ThemeMode;
  setTheme: (next: ThemeMode) => void;
  connectionMode: ConnectionMode;
  hydrating: boolean;
  sseConnected: boolean;
  revision: number;
  toggleTheme: () => void;
  resetDemo: () => void;

  // Lookups
  getProject: (id: string) => Project | undefined;
  getFile: (id: string) => AttachedFile | undefined;
  getDocument: (id: string) => PharosDocument | undefined;
  /** Hydrates full report HTML on demand when `/api/workspace` omitted it (slim mode). */
  loadDocumentHtml: (docId: string) => Promise<string | null>;

  // Interactive mutations (persisted to local SQLite when connected; localStorage fallback offline)
  togglePinDocument: (docId: string) => void;
  unpinDocuments: (docIds: readonly string[]) => Promise<void>;
  answerDecision: (decisionId: string, optionId: string, note?: string) => void;
  deferDecision: (decisionId: string, note?: string) => void;
  declineDecision: (decisionId: string, note?: string) => void;
  reopenDecision: (decisionId: string) => void;
  markProjectViewed: (projectId: string) => void;
  markDocumentViewed: (docId: string, revisionNumber?: number) => void;
  /** Owner "Mark unread": the report shows as never opened again, here and on the server. */
  markDocumentUnread: (docId: string) => void;
  /** Subscribe to live remote unread notifications for one report (fires synchronously on SSE). */
  subscribeDocumentUnread: (docId: string, listener: () => void) => () => void;
  saveDocumentFields: (docId: string, values: DocumentFieldValuesInput) => Promise<boolean>;
  updateProjectAppearance: (
    projectId: string,
    patch: { icon?: string | null; accent?: AccentColor },
  ) => void;
  /** `to` marks who the comment is for ('owner', 'all' for any agent, or an agent's name). */
  addItemComment: (itemId: string, body: string, to?: string) => Promise<ItemComment | null>;
  /** A comment on a report or a decision, saved in that report's or decision's thread. */
  addThreadComment: (
    target: { kind: 'document' | 'decision'; id: string },
    body: string,
    to?: string,
  ) => Promise<ThreadComment | null>;
  /** Marks a comment (on a task, report or decision) resolved, so it leaves the Inbox. */
  resolveComment: (commentId: string) => void;
  /** Edits an owner-authored comment (body and optional recipient; null clears recipient) across tasks, reports, or decisions. */
  updateComment: (commentId: string, body: string, to?: string | null) => Promise<boolean>;
  /** Confirms/revokes the owner's review or switches reviewPolicy ("any" | "all") on a task. */
  reviewItem: (itemId: string, input: ReviewItemInput) => Promise<boolean>;
  /** Custom user-defined `@group` mention targets configured in Settings. */
  mentionGroups: MentionGroup[];
  /** True once authoritative mention groups have loaded (from server when connected, or immediately offline). */
  mentionGroupsLoaded: boolean;
  /** Saves custom `@group` mention targets (persisted server-side or in localStorage offline). */
  saveMentionGroups: (groups: MentionGroup[]) => Promise<boolean>;
  /** Persists a partial patch of workspace UI preferences to SQLite when connected (with SSE sync). */
  updateUiPreferences: (
    patch: UpdateUiPreferencesInput,
    opts?: { onLocalApplied?: (localPersisted: boolean) => void },
  ) => Promise<boolean>;

  // Global drawers & modals
  previewFileId: string | null;
  openFilePreview: (fileId: string) => void;
  closeFilePreview: () => void;

  // Working signs: keys of server writes still on their way (e.g. 'decision:<id>')
  pending: ReadonlySet<string>;
  isPending: (key: string) => boolean;

  // Sidebar project tree: change the workspace as shown at once, then read the server's copy again
  editWorkspace: (fn: (data: WorkspaceData) => WorkspaceData) => void;
  refreshWorkspace: () => Promise<boolean>;

  // Isolated onboarding review sandbox (never writes to SQLite or localStorage)
  demoSandbox: boolean;
  setDemoSandbox: (active: boolean) => void;
  setSimulatedAgentConnection: (at: string | null, client: string | null) => void;
  setSimulatedLocalAgents: (info: LocalAgentSetupInfo) => void;

  // Toasts & live agent notification alerts
  toasts: ToastMessage[];
  pushToast: (text: string, tone?: 'ok' | 'info') => void;
  liveAlerts: readonly LiveAlert[];
  previewAlert: LiveAlert | null;
  dismissLiveAlert: (id: string) => void;
  dismissPreviewAlert: () => void;
  clearLiveAlerts: () => void;
  previewLiveAlert: (positionLabel: string) => void;
}

const LEGACY_STORAGE_KEYS = ['pharos-v2-m1-workspace-v1'];
const STORAGE_KEY = 'pharos-v2-m1-workspace-v2';
const THEME_KEY = 'pharos-v2-m1-theme';
const THEME_REV_KEY = 'pharos-v2-m1-theme-rev';
const HIDE_SAMPLES_KEY = 'pharos-v2-hide-samples';
const HIDE_SAMPLES_REV_KEY = 'pharos-v2-hide-samples-rev';
/** Marks that HIDE_SAMPLES_KEY='1' was set automatically on a blank workspace (never migrated as an explicit user choice). */
const HIDE_SAMPLES_AUTO_KEY = 'pharos-v2-hide-samples-auto';
/** Session-scoped marker remembering that the current server epoch returned 501/404 on preference writes. */
const PREFS_READONLY_EPOCH_KEY = 'pharos-v2-prefs-readonly-epoch';
/** Shared monotonic watermark of the highest confirmed server preferences epoch/revision persisted to localStorage. */
const SHARED_PREFS_SERVER_REV_KEY = 'pharos-v2-prefs-server-rev';

interface SharedServerPrefsWatermark {
  epoch: string;
  rev: number;
  seq: number;
}

function readSharedServerPrefsWatermarkStatus(): {
  watermark: SharedServerPrefsWatermark | null;
  unreadable: boolean;
} {
  if (typeof window === 'undefined') return { watermark: null, unreadable: false };
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(SHARED_PREFS_SERVER_REV_KEY);
  } catch {
    return { watermark: null, unreadable: true };
  }
  if (!raw) return { watermark: null, unreadable: false };
  try {
    const parsed = JSON.parse(raw) as { epoch?: unknown; rev?: unknown; seq?: unknown } | null;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.epoch === 'string' &&
      parsed.epoch.length > 0 &&
      typeof parsed.rev === 'number' &&
      Number.isFinite(parsed.rev)
    ) {
      const seq = typeof parsed.seq === 'number' && Number.isFinite(parsed.seq) ? parsed.seq : 0;
      return { watermark: { epoch: parsed.epoch, rev: parsed.rev, seq }, unreadable: false };
    }
  } catch {
    // Ignore parse errors
  }
  return { watermark: null, unreadable: false };
}

function readSharedServerPrefsWatermark(): SharedServerPrefsWatermark | null {
  return readSharedServerPrefsWatermarkStatus().watermark;
}

/**
 * Returns true if another tab has already persisted a newer confirmed server snapshot into
 * `localStorage` — either a higher revision on the same epoch OR a switch to a newer epoch while
 * this request was in flight (or while this tab was still bound to an older epoch).
 */
function isResponseSupersededBySharedWatermark(params: {
  reqWatermark: SharedServerPrefsWatermark | null;
  reqEpoch: string | null;
  adoptedWatermarkSeq: number;
  confirmedWatermarkEpoch: string | null;
  supersededEpochs: ReadonlySet<string>;
  respEpoch: string | null;
  respRev: number;
}): { superseded: boolean; liveKey: string; confirmedLiveSeq?: number } {
  const live = readSharedServerPrefsWatermark();
  if (!live || !params.respEpoch) return { superseded: false, liveKey: '' };
  const liveKey = `${live.epoch}:${live.rev}:${live.seq}`;
  if (live.epoch === params.respEpoch) {
    return { superseded: live.rev > params.respRev, liveKey };
  }
  // If this tab already knows `live.epoch` was superseded by a newer epoch, it can never win.
  if (params.supersededEpochs.has(live.epoch)) {
    return { superseded: false, liveKey, confirmedLiveSeq: live.seq };
  }
  // If this request BOTH started and completed under the exact same `live` watermark (meaning no
  // other tab moved the watermark during this request) and the live server returned `respEpoch`
  // (which is not an already-confirmed older epoch), then the server is genuinely on `respEpoch`.
  const stableWatermarkDuringReq =
    params.reqWatermark !== null &&
    params.reqWatermark.epoch === live.epoch &&
    params.reqWatermark.seq === live.seq;
  if (
    stableWatermarkDuringReq &&
    params.respEpoch !== live.epoch &&
    (params.respEpoch !== params.reqEpoch || params.respEpoch !== params.confirmedWatermarkEpoch)
  ) {
    return { superseded: false, liveKey, confirmedLiveSeq: live.seq };
  }
  const epochMovedDuringRequest = live.epoch !== params.reqWatermark?.epoch;
  const epochSupersededSinceAdoption =
    params.reqEpoch !== null &&
    params.respEpoch === params.reqEpoch &&
    live.seq > params.adoptedWatermarkSeq;
  return {
    superseded: epochMovedDuringRequest || epochSupersededSinceAdoption,
    liveKey,
  };
}

/**
 * Returns true if another tab has already confirmed a newer writable epoch — or a strictly newer
 * writable revision on the same epoch — in shared storage while a read-only (`writable: false`,
 * `404`, or `501`) response was in flight (or since this tab adopted its current epoch), preventing
 * a delayed obsolete response from locking the tab into read-only mode.
 */
function isReadonlyResponseSupersededBySharedEpoch(params: {
  reqWatermark: SharedServerPrefsWatermark | null;
  reqEpoch: string | null;
  currentEpoch: string | null;
  adoptedWatermarkSeq: number;
  currentServerRev: number;
  supersededEpochs: ReadonlySet<string>;
  respEpoch: string | null;
  respRev?: number;
}): { superseded: boolean; movedDuringReq: boolean; liveKey: string } {
  const live = readSharedServerPrefsWatermark();
  if (!live) return { superseded: false, movedDuringReq: false, liveKey: '' };
  const liveKey = `${live.epoch}:${live.rev}:${live.seq}`;
  if (params.respEpoch) {
    if (live.epoch === params.respEpoch) {
      return {
        superseded: typeof params.respRev === 'number' && live.rev > params.respRev,
        movedDuringReq: false,
        liveKey,
      };
    }
    if (params.supersededEpochs.has(live.epoch)) {
      return { superseded: false, movedDuringReq: false, liveKey };
    }
    const movedDuringReq = live.epoch !== params.reqWatermark?.epoch;
    const supersededSinceAdoption =
      params.reqEpoch !== null &&
      params.respEpoch === params.reqEpoch &&
      live.seq > params.adoptedWatermarkSeq;
    return {
      superseded: movedDuringReq || supersededSinceAdoption,
      movedDuringReq,
      liveKey,
    };
  }
  if (params.supersededEpochs.has(live.epoch)) {
    return { superseded: false, movedDuringReq: false, liveKey };
  }
  const movedDuringReq =
    live.epoch !== params.reqWatermark?.epoch ||
    live.seq > (params.reqWatermark?.seq ?? 0) ||
    live.rev > (params.reqWatermark?.rev ?? -1);
  const effectiveEpoch = params.currentEpoch ?? params.reqEpoch;
  const supersededSinceAdoption =
    effectiveEpoch === null
      ? live.seq > params.adoptedWatermarkSeq
      : (live.epoch !== effectiveEpoch && live.seq > params.adoptedWatermarkSeq) ||
        (live.epoch === effectiveEpoch && live.rev > params.currentServerRev);
  return {
    superseded: movedDuringReq || supersededSinceAdoption,
    movedDuringReq,
    liveKey,
  };
}

function recordSharedServerPrefsWatermark(epoch: string | null, rev: number): number | null {
  if (typeof window === 'undefined' || !epoch || !Number.isFinite(rev) || rev < 0) return null;
  try {
    const live = readSharedServerPrefsWatermark();
    if (live && live.epoch === epoch && live.rev >= rev) return live.seq;
    const nextSeq = live ? (live.epoch === epoch ? live.seq : live.seq + 1) : 1;
    window.localStorage.setItem(
      SHARED_PREFS_SERVER_REV_KEY,
      JSON.stringify({ epoch, rev, seq: nextSeq }),
    );
    return nextSeq;
  } catch {
    // Best-effort cross-tab watermark
    return null;
  }
}

let localWorkspaceRevCounter = 0;
function nextWorkspaceRevToken(): string {
  localWorkspaceRevCounter += 1;
  return `${Date.now().toString(36)}-${localWorkspaceRevCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function bumpWorkspaceRevKey(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, nextWorkspaceRevToken());
  } catch {
    // Best-effort ABA revision marker
  }
}

type MigrationFieldKey =
  | 'theme'
  | 'hideSamples'
  | 'screenAlertsEnabled'
  | 'alertPosition'
  | 'sidebarPinned'
  | 'plugin:bookmarks'
  | 'plugin:calendar';

type PrefsCacheTarget = MigrationFieldKey | 'watermark';

function hasCacheFieldChangedSinceFailure(
  field: MigrationFieldKey,
  baseline: MigrationFieldBaseline | undefined,
): boolean {
  if (!baseline) return false;
  if (baseline.wasStoreBlocked && !isMigrationFieldStillStoreBlocked(field)) return true;
  if (baseline.unreadable) return false;
  const live = readMigrationFieldStorageSnapshot(field);
  if (live.unreadable) return false;
  if (live.value !== baseline.value) return true;
  if (!baseline.revUnreadable && !live.revUnreadable && live.rev !== baseline.rev) return true;
  return false;
}

function didAlertEventValuesChangeField(
  ev: StorageEvent,
  alertKey: 'screenEnabled' | 'position',
): boolean {
  if (
    (ev.key !== ALERT_PREFS_KEY && ev.key !== 'pharos-v2-alert-prefs-rev') ||
    (ev.oldValue === null && ev.newValue === null)
  ) {
    return false;
  }
  const parseObj = (raw: string | null): Record<string, unknown> | null => {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  };
  const oldObj = parseObj(ev.oldValue) ?? {};
  const newObj = parseObj(ev.newValue) ?? {};
  return oldObj[alertKey] !== newObj[alertKey];
}

interface DeferredCrossTabDrop {
  hasValue: boolean;
  value?: unknown;
}

function parseDeferredCrossTabValue(
  ev: StorageEvent,
  field: MigrationFieldKey,
): DeferredCrossTabDrop {
  if (field === 'theme' && ev.key === THEME_KEY) {
    if (ev.newValue === 'light' || ev.newValue === 'dark') {
      return { hasValue: true, value: ev.newValue };
    }
    return { hasValue: false };
  }
  if (field === 'hideSamples' && ev.key === HIDE_SAMPLES_KEY) {
    if (ev.newValue === '1' || ev.newValue === '0') {
      return { hasValue: true, value: ev.newValue === '1' };
    }
    return { hasValue: false };
  }
  if (field === 'sidebarPinned' && ev.key === SIDEBAR_PINNED_KEY) {
    if (ev.newValue === '1' || ev.newValue === '0') {
      return { hasValue: true, value: ev.newValue === '1' };
    }
    return { hasValue: false };
  }
  if (field === 'plugin:bookmarks' || field === 'plugin:calendar') {
    const id = field === 'plugin:bookmarks' ? 'bookmarks' : 'calendar';
    if (ev.key === `${PLUGIN_KEY_PREFIX}${id}`) {
      if (ev.newValue === '1' || ev.newValue === '0') {
        return { hasValue: true, value: ev.newValue === '1' };
      }
      return { hasValue: false };
    }
    if (ev.key === PLUGIN_PREFS_KEY && ev.newValue) {
      try {
        const parsed = JSON.parse(ev.newValue) as Record<string, unknown> | null;
        if (parsed && typeof parsed === 'object' && typeof parsed[id] === 'boolean') {
          return { hasValue: true, value: parsed[id] };
        }
      } catch {
        // ignore parse errors
      }
    }
    return { hasValue: false };
  }
  if ((field === 'screenAlertsEnabled' || field === 'alertPosition') && ev.key === ALERT_PREFS_KEY) {
    if (ev.newValue) {
      try {
        const parsed = JSON.parse(ev.newValue) as Record<string, unknown> | null;
        if (parsed && typeof parsed === 'object') {
          if (field === 'screenAlertsEnabled' && typeof parsed.screenEnabled === 'boolean') {
            return { hasValue: true, value: parsed.screenEnabled };
          }
          if (
            field === 'alertPosition' &&
            (parsed.position === 'top-right' ||
              parsed.position === 'top-left' ||
              parsed.position === 'bottom-right' ||
              parsed.position === 'bottom-left')
          ) {
            return { hasValue: true, value: parsed.position };
          }
        }
      } catch {
        // ignore parse errors
      }
    }
    return { hasValue: false };
  }
  return { hasValue: false };
}

function didAlertStorageEventTouchField(
  ev: StorageEvent,
  alertKey: 'screenEnabled' | 'position',
  live: MigrationFieldBaseline,
): boolean {
  if (live.unreadable) return false;
  if (
    (ev.key === ALERT_PREFS_KEY || ev.key === 'pharos-v2-alert-prefs-rev') &&
    (ev.oldValue !== null || ev.newValue !== null)
  ) {
    return didAlertEventValuesChangeField(ev, alertKey);
  }
  if (live.rev !== undefined) return true;
  let hasAnyRev = false;
  try {
    hasAnyRev = window.localStorage.getItem('pharos-v2-alert-prefs-rev') !== null;
  } catch {
    return false;
  }
  return !hasAnyRev && live.value !== undefined;
}

interface MigrationFieldBaseline {
  value: unknown;
  rev: string | undefined;
  unreadable: boolean;
  revUnreadable: boolean;
  /** True when the pending value was retained in a store's blocked memory fallback. */
  wasStoreBlocked?: boolean;
}

type MigrationBaselines = Partial<Record<MigrationFieldKey, MigrationFieldBaseline>>;

function isMigrationFieldStillStoreBlocked(field: MigrationFieldKey): boolean {
  if (field === 'plugin:bookmarks') return hasPluginMemoryFallback('bookmarks');
  if (field === 'plugin:calendar') return hasPluginMemoryFallback('calendar');
  if (field === 'sidebarPinned') return hasSidebarMemoryFallback();
  if (field === 'screenAlertsEnabled') return hasDirtyAlertMemoryField('screenEnabled');
  if (field === 'alertPosition') return hasDirtyAlertMemoryField('position');
  return false;
}

function captureMigrationFieldBaseline(field: MigrationFieldKey): MigrationFieldBaseline {
  const snap = readMigrationFieldStorageSnapshot(field);
  return isMigrationFieldStillStoreBlocked(field) ? { ...snap, wasStoreBlocked: true } : snap;
}

function readMigrationFieldStorageSnapshot(field: MigrationFieldKey): MigrationFieldBaseline {
  if (typeof window === 'undefined') {
    return { value: undefined, rev: undefined, unreadable: false, revUnreadable: false };
  }
  if (field === 'theme') {
    let val: ThemeMode | undefined;
    let unreadable = false;
    try {
      const saved = window.localStorage.getItem(THEME_KEY);
      if (saved === 'light' || saved === 'dark') val = saved;
    } catch {
      unreadable = true;
    }
    let rev: string | undefined;
    let revUnreadable = false;
    try {
      rev = window.localStorage.getItem(THEME_REV_KEY) ?? undefined;
    } catch {
      revUnreadable = true;
    }
    return { value: val, rev, unreadable, revUnreadable };
  }
  if (field === 'hideSamples') {
    let val: boolean | undefined;
    let unreadable = false;
    try {
      const saved = window.localStorage.getItem(HIDE_SAMPLES_KEY);
      const isAuto = window.localStorage.getItem(HIDE_SAMPLES_AUTO_KEY) === '1';
      if ((saved === '1' && !isAuto) || saved === '0') val = saved === '1';
    } catch {
      unreadable = true;
    }
    let rev: string | undefined;
    let revUnreadable = false;
    try {
      rev = window.localStorage.getItem(HIDE_SAMPLES_REV_KEY) ?? undefined;
    } catch {
      revUnreadable = true;
    }
    return { value: val, rev, unreadable, revUnreadable };
  }
  if (field === 'screenAlertsEnabled' || field === 'alertPosition') {
    const snap = readAlertStorageSnapshot();
    return field === 'screenAlertsEnabled'
      ? {
          value: snap.screenEnabled,
          rev: snap.screenEnabledRev,
          unreadable: snap.unreadable,
          revUnreadable: snap.revUnreadable,
        }
      : {
          value: snap.position,
          rev: snap.positionRev,
          unreadable: snap.unreadable,
          revUnreadable: snap.revUnreadable,
        };
  }
  if (field === 'sidebarPinned') {
    return readSidebarStorageSnapshot();
  }
  return readPluginStorageSnapshot(field === 'plugin:bookmarks' ? 'bookmarks' : 'calendar');
}

function captureMigrationBaselinesForPatch(patch: UpdateUiPreferencesInput): MigrationBaselines {
  const out: MigrationBaselines = {};
  if (patch.theme !== undefined) out.theme = captureMigrationFieldBaseline('theme');
  if (patch.hideSamples !== undefined) {
    out.hideSamples = captureMigrationFieldBaseline('hideSamples');
  }
  if (patch.screenAlertsEnabled !== undefined) {
    out.screenAlertsEnabled = captureMigrationFieldBaseline('screenAlertsEnabled');
  }
  if (patch.alertPosition !== undefined) {
    out.alertPosition = captureMigrationFieldBaseline('alertPosition');
  }
  if (patch.sidebarPinned !== undefined) {
    out.sidebarPinned = captureMigrationFieldBaseline('sidebarPinned');
  }
  if (patch.plugins?.bookmarks !== undefined) {
    out['plugin:bookmarks'] = captureMigrationFieldBaseline('plugin:bookmarks');
  }
  if (patch.plugins?.calendar !== undefined) {
    out['plugin:calendar'] = captureMigrationFieldBaseline('plugin:calendar');
  }
  return out;
}

function captureAllMigrationBaselines(): MigrationBaselines {
  return {
    theme: captureMigrationFieldBaseline('theme'),
    hideSamples: captureMigrationFieldBaseline('hideSamples'),
    screenAlertsEnabled: captureMigrationFieldBaseline('screenAlertsEnabled'),
    alertPosition: captureMigrationFieldBaseline('alertPosition'),
    sidebarPinned: captureMigrationFieldBaseline('sidebarPinned'),
    'plugin:bookmarks': captureMigrationFieldBaseline('plugin:bookmarks'),
    'plugin:calendar': captureMigrationFieldBaseline('plugin:calendar'),
  };
}

function reconcileMigrationPayloadWithStorage(
  payload: UpdateUiPreferencesInput,
  baselines: MigrationBaselines,
  deferredCrossTabDrops?: ReadonlyMap<MigrationFieldKey, DeferredCrossTabDrop>,
): { next: UpdateUiPreferencesInput; nextBaselines: MigrationBaselines; changed: boolean } {
  const next: UpdateUiPreferencesInput = {};
  const nextBaselines: MigrationBaselines = { ...baselines };
  let changed = false;

  const resolveField = <T,>(
    key: MigrationFieldKey,
    hasCurrent: boolean,
    currentVal: T | undefined,
    isValidLive: (v: unknown) => v is T,
  ): { present: boolean; value?: T } => {
    const live = readMigrationFieldStorageSnapshot(key);
    if (live.unreadable) {
      const deferred = deferredCrossTabDrops?.get(key);
      if (deferred) {
        if (deferred.hasValue && isValidLive(deferred.value)) {
          if (!hasCurrent || deferred.value !== currentVal) changed = true;
          return { present: true, value: deferred.value };
        }
        if (hasCurrent) changed = true;
        return { present: false };
      }
      return hasCurrent ? { present: true, value: currentVal } : { present: false };
    }
    const base = nextBaselines[key];
    if (hasCurrent) {
      // If this field's pending value originated from a blocked store fallback that the store has
      // already dropped (e.g., superseded by another tab after storage reads recovered), defer to
      // live storage instead of resurrecting the superseded blocked value.
      if (base?.wasStoreBlocked && !isMigrationFieldStillStoreBlocked(key)) {
        nextBaselines[key] = live;
        if (isValidLive(live.value)) {
          if (live.value !== currentVal) changed = true;
          return { present: true, value: live.value };
        }
        changed = true;
        return { present: false };
      }
      if (!base) {
        nextBaselines[key] = live;
        return { present: true, value: currentVal };
      }
      if (base.unreadable) {
        nextBaselines[key] = base.wasStoreBlocked ? { ...live, wasStoreBlocked: true } : live;
        return { present: true, value: currentVal };
      }
      let revChanged = false;
      if (base.revUnreadable) {
        if (!live.revUnreadable) {
          nextBaselines[key] = { ...base, rev: live.rev, revUnreadable: false };
        }
      } else if (!live.revUnreadable && live.rev !== base.rev) {
        revChanged = true;
      }
      const valChanged = live.value !== base.value;
      if (valChanged || revChanged) {
        nextBaselines[key] = live;
        if (isValidLive(live.value)) {
          if (live.value !== currentVal) changed = true;
          return { present: true, value: live.value };
        }
        changed = true;
        return { present: false };
      }
      return { present: true, value: currentVal };
    }
    // Field absent from this tab's payload: if another tab newly added it to localStorage, pull
    // it into the migration payload so recovery migration never overwrites it with a default.
    if (!base) {
      nextBaselines[key] = live;
      return { present: false };
    }
    if (base.unreadable) {
      nextBaselines[key] = live;
      if (isValidLive(live.value)) {
        changed = true;
        return { present: true, value: live.value };
      }
      return { present: false };
    }
    let revChanged = false;
    if (base.revUnreadable) {
      if (!live.revUnreadable) {
        nextBaselines[key] = { ...base, rev: live.rev, revUnreadable: false };
      }
    } else if (!live.revUnreadable && live.rev !== base.rev) {
      revChanged = true;
    }
    const valChanged = live.value !== base.value;
    if (valChanged || revChanged) {
      nextBaselines[key] = live;
      if (isValidLive(live.value)) {
        changed = true;
        return { present: true, value: live.value };
      }
    }
    return { present: false };
  };

  {
    const r = resolveField(
      'theme',
      payload.theme !== undefined,
      payload.theme,
      (v): v is ThemeMode => v === 'light' || v === 'dark',
    );
    if (r.present && r.value !== undefined) next.theme = r.value;
  }
  {
    const r = resolveField(
      'hideSamples',
      payload.hideSamples !== undefined,
      payload.hideSamples,
      (v): v is boolean | null => typeof v === 'boolean',
    );
    if (r.present && r.value !== undefined) next.hideSamples = r.value;
  }
  {
    const r = resolveField(
      'screenAlertsEnabled',
      payload.screenAlertsEnabled !== undefined,
      payload.screenAlertsEnabled,
      (v): v is boolean => typeof v === 'boolean',
    );
    if (r.present && r.value !== undefined) next.screenAlertsEnabled = r.value;
  }
  {
    const r = resolveField(
      'alertPosition',
      payload.alertPosition !== undefined,
      payload.alertPosition,
      (v): v is AlertPosition =>
        v === 'bottom-left' || v === 'bottom-right' || v === 'top-left' || v === 'top-right',
    );
    if (r.present && r.value !== undefined) next.alertPosition = r.value;
  }
  {
    const r = resolveField(
      'sidebarPinned',
      payload.sidebarPinned !== undefined,
      payload.sidebarPinned,
      (v): v is boolean => typeof v === 'boolean',
    );
    if (r.present && r.value !== undefined) next.sidebarPinned = r.value;
  }
  {
    const nextPlugins: NonNullable<UpdateUiPreferencesInput['plugins']> = {};
    const rb = resolveField(
      'plugin:bookmarks',
      payload.plugins?.bookmarks !== undefined,
      payload.plugins?.bookmarks,
      (v): v is boolean => typeof v === 'boolean',
    );
    if (rb.present && rb.value !== undefined) nextPlugins.bookmarks = rb.value;
    const rc = resolveField(
      'plugin:calendar',
      payload.plugins?.calendar !== undefined,
      payload.plugins?.calendar,
      (v): v is boolean => typeof v === 'boolean',
    );
    if (rc.present && rc.value !== undefined) nextPlugins.calendar = rc.value;
    if (Object.keys(nextPlugins).length > 0) next.plugins = nextPlugins;
  }

  return { next, nextBaselines, changed };
}

function readReadonlyPrefsEpoch(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(PREFS_READONLY_EPOCH_KEY);
  } catch {
    return null;
  }
}

function writeReadonlyPrefsEpoch(epoch: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (epoch) window.sessionStorage.setItem(PREFS_READONLY_EPOCH_KEY, epoch);
    else window.sessionStorage.removeItem(PREFS_READONLY_EPOCH_KEY);
  } catch {
    // Ignore storage errors
  }
}

/** '1' hidden, '0' shown, null when the person has not chosen (hidden until they have a project). */
function loadSamplesChoice(): '1' | '0' | null {
  try {
    const v = window.localStorage.getItem(HIDE_SAMPLES_KEY);
    return v === '1' || v === '0' ? v : null;
  } catch {
    return null;
  }
}

/** Drops the sample projects and everything that belongs to them. */
export function withoutSamples(data: WorkspaceData): WorkspaceData {
  const sampleIds = new Set(data.projects.filter((p) => p.isSample).map((p) => p.id));
  if (sampleIds.size === 0) return data;
  const keep = <T extends { projectId: string }>(rows: T[]) =>
    rows.filter((r) => !sampleIds.has(r.projectId));
  return {
    projects: data.projects.filter((p) => !sampleIds.has(p.id)),
    stages: keep(data.stages),
    items: keep(data.items),
    documents: keep(data.documents),
    requests: keep(data.requests),
    decisions: keep(data.decisions),
    files: keep(data.files),
    ...(data.tidySuggestions ? { tidySuggestions: keep(data.tidySuggestions) } : {}),
  };
}

function loadInitialData(): WorkspaceData {
  try {
    for (const oldKey of LEGACY_STORAGE_KEYS) {
      window.localStorage.removeItem(oldKey);
    }
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return INITIAL_WORKSPACE;
    const parsed: unknown = JSON.parse(raw);
    const validated = WorkspaceDataSchema.safeParse(parsed);
    if (validated.success && validated.data.projects.length > 0) {
      return validated.data;
    }
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Fall back to clean fixtures
  }
  return INITIAL_WORKSPACE;
}

function loadInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage errors
  }
  return 'light';
}

function captureExplicitLegacyLocalPrefs(): UpdateUiPreferencesInput {
  const migration: UpdateUiPreferencesInput = {};
  if (typeof window !== 'undefined') {
    try {
      const savedTheme = window.localStorage.getItem(THEME_KEY);
      if (savedTheme === 'light' || savedTheme === 'dark') migration.theme = savedTheme;
      const savedSamples = window.localStorage.getItem(HIDE_SAMPLES_KEY);
      const samplesWasAuto = window.localStorage.getItem(HIDE_SAMPLES_AUTO_KEY) === '1';
      if ((savedSamples === '1' && !samplesWasAuto) || savedSamples === '0') {
        migration.hideSamples = savedSamples === '1';
      }
    } catch {
      // Ignore storage errors
    }
  }
  const localPlugins = readExplicitLocalPluginPrefs();
  if (Object.keys(localPlugins).length > 0) migration.plugins = localPlugins;
  const localAlerts = readExplicitLocalAlertPrefs();
  if (localAlerts.screenEnabled !== undefined) {
    migration.screenAlertsEnabled = localAlerts.screenEnabled;
  }
  if (localAlerts.position !== undefined) {
    migration.alertPosition = localAlerts.position;
  }
  const localPinned = readExplicitLocalSidebarPinned();
  if (localPinned !== undefined) migration.sidebarPinned = localPinned;
  return migration;
}

/**
 * Returns the subset of fields in `failed` that are NOT overwritten by `queued`,
 * or `null` when every failed field has already been superseded by a newer queued write.
 */
function subtractSupersededFields(
  failed: UpdateUiPreferencesInput,
  queued: UpdateUiPreferencesInput | null,
): UpdateUiPreferencesInput | null {
  if (!queued) return failed;
  const out: UpdateUiPreferencesInput = {};
  if (failed.theme !== undefined && queued.theme === undefined) out.theme = failed.theme;
  if (failed.hideSamples !== undefined && queued.hideSamples === undefined) {
    out.hideSamples = failed.hideSamples;
  }
  if (failed.screenAlertsEnabled !== undefined && queued.screenAlertsEnabled === undefined) {
    out.screenAlertsEnabled = failed.screenAlertsEnabled;
  }
  if (failed.alertPosition !== undefined && queued.alertPosition === undefined) {
    out.alertPosition = failed.alertPosition;
  }
  if (failed.sidebarPinned !== undefined && queued.sidebarPinned === undefined) {
    out.sidebarPinned = failed.sidebarPinned;
  }
  if (failed.plugins) {
    const plugins: NonNullable<UpdateUiPreferencesInput['plugins']> = {};
    if (failed.plugins.bookmarks !== undefined && queued.plugins?.bookmarks === undefined) {
      plugins.bookmarks = failed.plugins.bookmarks;
    }
    if (failed.plugins.calendar !== undefined && queued.plugins?.calendar === undefined) {
      plugins.calendar = failed.plugins.calendar;
    }
    if (Object.keys(plugins).length > 0) out.plugins = plugins;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Monotonic provider instance tracker so an unmounted provider's late responses never mutate
 * session markers owned by a replacement provider.
 */
let nextWorkspaceProviderInstanceId = 0;
let activeWorkspaceProviderInstanceId = 0;

/**
 * Per-field pre-mutation React UI snapshot (ONLY `theme` and `hideSamples`, since `plugins`,
 * `alerts`, and `sidebarPinned` use pure in-memory store overrides while PUTs are in flight and
 * never write to `localStorage` until confirmed by the server or accepted in read-only mode).
 */
interface PreMutationUiSnapshot {
  theme?: ThemeMode;
  hideSamples?: {
    samplesChoice: '1' | '0' | null;
    samplesAutoHidden: boolean;
  };
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export interface WorkspaceProviderProps {
  children: ReactNode;
  initialData?: WorkspaceData;
  initialConnectionMode?: ConnectionMode;
  /** Overrides mentionGroupsLoaded in tests to verify hydration guards. */
  initialMentionGroupsLoaded?: boolean;
  /** Enables live server hydration & SSE inside Vitest integration tests. */
  enableLiveSync?: boolean;
  /** How often to ask the server whether an agent connected while none has (tests shorten it). */
  agentPollMs?: number;
}

export function WorkspaceProvider({
  children,
  initialData,
  initialConnectionMode,
  initialMentionGroupsLoaded,
  enableLiveSync = false,
  agentPollMs = 4000,
}: WorkspaceProviderProps) {
  const isTest = import.meta.env.MODE === 'test' && !enableLiveSync;
  // Captured in useLayoutEffect strictly BEFORE any mount effect runs.
  const legacyPrefsRef = useRef<UpdateUiPreferencesInput | null>(null);
  const legacyFieldBaselinesRef = useRef<MigrationBaselines>({});
  const lastAcceptedBaselinesRef = useRef<MigrationBaselines>({});
  const serverPrefsDirtyDuringDemoRef = useRef(false);
  const demoEntryWatermarkRef = useRef<SharedServerPrefsWatermark | null>(null);
  const staleCatchupRef = useRef<{ key: string; count: number; inFlight: number }>({
    key: '',
    count: 0,
    inFlight: 0,
  });
  const catchupAbortControllersRef = useRef<Set<AbortController>>(new Set());
  const catchupTimersRef = useRef<Set<number>>(new Set());
  const [data, setData] = useState<WorkspaceData>(() => initialData ?? loadInitialData());
  const [theme, setThemeState] = useState<ThemeMode>(loadInitialTheme);
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const serverPrefsRef = useRef<UiPreferences | null>(null);
  /** Retains the newest confirmed server preferences even across epoch switches or blocked-storage cache misses. */
  const lastAcceptedServerPrefsRef = useRef<UiPreferences | null>(null);
  const preMutationUiRef = useRef<PreMutationUiSnapshot | null>(null);
  const serverPersistedRef = useRef<boolean | null>(null);
  const serverEpochRef = useRef<string | null>(null);
  const supersededEpochsRef = useRef<Set<string>>(new Set());
  const prefsReqSeqRef = useRef(0);
  const epochAdoptedAtReqSeqRef = useRef(0);
  const epochAdoptedAtWatermarkSeqRef = useRef(0);
  const confirmedWatermarkEpochRef = useRef<string | null>(null);
  /** Tracks the exact `epoch:rev:json` snapshot last persisted to localStorage & base stores by this tab. */
  const lastPersistedServerKeyRef = useRef('');
  const failedCacheWritesRef = useRef<{
    key: string;
    targets: Set<PrefsCacheTarget>;
    baselines: MigrationBaselines;
  } | null>(null);
  /** Server-cache fields currently holding blocked fallback values (survives read-only transitions until cleared or overwritten). */
  const blockedServerCacheFieldsRef = useRef<Set<MigrationFieldKey>>(new Set());
  /** Fields whose genuine cross-tab StorageEvent arrived while this tab's storage was unreadable; flushed once reads recover. */
  const deferredCrossTabDropRef = useRef<Map<MigrationFieldKey, DeferredCrossTabDrop>>(new Map());
  /** Fields intentionally omitted from an in-flight/just-migrated rev-1 `ifAbsent=1` migration because their unreadable cross-tab event carried no value; prevents server defaults from overwriting Tab B even if storage recovers mid-PUT or SSE GET beats the PUT response. */
  const omittedMigrationFieldsRef = useRef<{
    epoch: string | null;
    fields: Set<MigrationFieldKey>;
  } | null>(null);
  const lastSuccessPrefsGetReqSeqRef = useRef(0);
  const lastSuccessPrefsPutReqSeqRef = useRef(0);
  const lastWritableObservedReqSeqRef = useRef(0);
  const readonlyDetectedAtReqSeqRef = useRef(0);
  const readonlyGenRef = useRef(0);
  const serverWritableRef = useRef<boolean | null>(null);
  const preBatchSamplesAutoRef = useRef<boolean | null>(null);
  const providerInstanceIdRef = useRef(0);
  const mountedRef = useRef(true);
  const serverRevRef = useRef(-1);
  const inFlightPatchRef = useRef<UpdateUiPreferencesInput | null>(null);
  const inFlightEpochRef = useRef<string | null>(null);
  const inFlightReadonlyGenRef = useRef(-1);
  const queuedPatchRef = useRef<UpdateUiPreferencesInput | null>(null);
  const flushingPrefsRef = useRef(false);
  const activeFlushTokenRef = useRef(0);
  const flushAbortControllerRef = useRef<AbortController | null>(null);
  const migrationInFlightRef = useRef<{
    epoch: string | null;
    readonlyGen: number;
    promise: Promise<
      'migrated' | 'exists' | 'unsupported' | 'unauthorized' | 'stale_unauthorized' | 'failed'
    >;
  } | null>(null);
  const prefsWaitersRef = useRef<Array<(ok: boolean) => void>>([]);
  const prefsPersistenceUnsupportedRef = useRef(false);
  const migratedPrefsRef = useRef(isTest);
  const [prefsHydratedOk, setPrefsHydratedOk] = useState(isTest);
  const [samplesChoice, setSamplesChoice] = useState<'1' | '0' | null>(loadSamplesChoice);
  const samplesAutoHiddenRef = useRef<boolean>(
    (() => {
      try {
        return window.localStorage.getItem(HIDE_SAMPLES_AUTO_KEY) === '1';
      } catch {
        return false;
      }
    })(),
  );
  const demoOverridesRef = useRef<{
    plugins: PluginPrefs;
    alerts: { screenEnabled: boolean; position: AlertPosition };
    sidebarPinned: boolean;
  } | null>(null);
  const [agentConnectedAt, setAgentConnectedAt] = useState<string | null>(null);
  const [agentClient, setAgentClient] = useState<string | null>(null);
  const [localAgents, setLocalAgents] = useState<LocalAgentSetupInfo>(EMPTY_LOCAL_AGENTS);
  const [demoSandbox, setDemoSandboxState] = useState(false);
  const demoSandboxRef = useRef(demoSandbox);
  demoSandboxRef.current = demoSandbox;

  const dataRef = useRef(data);
  dataRef.current = data;
  const samplesChoiceRef = useRef(samplesChoice);
  samplesChoiceRef.current = samplesChoice;
  const agentConnectedAtRef = useRef(agentConnectedAt);
  agentConnectedAtRef.current = agentConnectedAt;
  const agentClientRef = useRef(agentClient);
  agentClientRef.current = agentClient;
  const localAgentsRef = useRef(localAgents);
  localAgentsRef.current = localAgents;

  const preDemoSnapshotRef = useRef<{
    data: WorkspaceData;
    samplesChoice: '1' | '0' | null;
    samplesAutoHidden: boolean;
    theme: ThemeMode;
    agentConnectedAt: string | null;
    agentClient: string | null;
    localAgents: LocalAgentSetupInfo;
  } | null>(null);

  const pushToastRef = useRef<(text: string, tone?: 'ok' | 'info') => void>(() => undefined);
  const refreshUiPreferencesRef = useRef<
    (signal?: AbortSignal, allowMigrate?: boolean, catchupKey?: string) => Promise<void>
  >(async () => undefined);
  const flushPendingPreferencesRef = useRef<() => Promise<void>>(async () => undefined);

  /**
   * Lazily snapshots pre-mutation React UI state (`theme` and `hideSamples`) ONLY for fields
   * touched by `patch` while `serverPrefsRef` is null. Because writable-server optimistic edits
   * never write to `localStorage` until the server confirms `200` (or `501`), raw storage needs
   * zero snapshotting or rollback.
   */
  const capturePreMutationUiForPatch = useCallback((patch: UpdateUiPreferencesInput) => {
    const snap: PreMutationUiSnapshot = preMutationUiRef.current
      ? { ...preMutationUiRef.current }
      : {};
    if (patch.theme !== undefined && snap.theme === undefined) {
      snap.theme = themeRef.current;
    }
    if (patch.hideSamples !== undefined && snap.hideSamples === undefined) {
      snap.hideSamples = {
        samplesChoice: samplesChoiceRef.current,
        samplesAutoHidden: samplesAutoHiddenRef.current,
      };
    }
    if (snap.theme !== undefined || snap.hideSamples !== undefined) {
      preMutationUiRef.current = snap;
    }
  }, []);

  const clearPreMutationUiFields = useCallback((cleared: UpdateUiPreferencesInput) => {
    const snap = preMutationUiRef.current;
    if (!snap) return;
    if (cleared.theme !== undefined) delete snap.theme;
    if (cleared.hideSamples !== undefined) delete snap.hideSamples;
    if (snap.theme === undefined && snap.hideSamples === undefined) {
      preMutationUiRef.current = null;
    }
  }, []);

  /** Returns `inFlightPatchRef.current` only while writable, same readonly generation, and same epoch. */
  const activeInFlightPatch = useCallback((): UpdateUiPreferencesInput | null => {
    if (!inFlightPatchRef.current || prefsPersistenceUnsupportedRef.current) return null;
    if (inFlightReadonlyGenRef.current !== readonlyGenRef.current) return null;
    if (
      inFlightEpochRef.current !== null &&
      serverEpochRef.current !== null &&
      inFlightEpochRef.current !== serverEpochRef.current
    ) {
      return null;
    }
    return inFlightPatchRef.current;
  }, []);

  /**
   * Synchronizes the store override layers (`plugins`, `liveAlerts`, `sidebar`) so that:
   * - During demo mode, demo overrides win above `localStorage` and ignore cross-tab `storage` events.
   * - Outside demo mode, pending in-flight/queued patches win synchronously above `localStorage`
   *   and cross-tab `storage` events without ever mutating `localStorage` before server confirmation.
   */
  const syncStoreOverrides = useCallback(() => {
    if (!mountedRef.current) return;
    if (demoSandboxRef.current && demoOverridesRef.current) {
      setPluginPrefsOverride(demoOverridesRef.current.plugins);
      setAlertPrefsOverride(demoOverridesRef.current.alerts);
      setSidebarPinnedOverride(demoOverridesRef.current.sidebarPinned);
      return;
    }
    let pending: UpdateUiPreferencesInput | null = activeInFlightPatch();
    if (queuedPatchRef.current) {
      pending = pending
        ? mergeUiPreferencePatches(pending, queuedPatchRef.current)
        : queuedPatchRef.current;
    }
    if (!pending) {
      setPluginPrefsOverride(null);
      setAlertPrefsOverride(null);
      setSidebarPinnedOverride(null);
      return;
    }
    setPluginPrefsOverride(pending.plugins ?? null);
    setAlertPrefsOverride(
      pending.screenAlertsEnabled !== undefined || pending.alertPosition !== undefined
        ? {
            ...(pending.screenAlertsEnabled !== undefined
              ? { screenEnabled: pending.screenAlertsEnabled }
              : {}),
            ...(pending.alertPosition !== undefined ? { position: pending.alertPosition } : {}),
          }
        : null,
    );
    setSidebarPinnedOverride(pending.sidebarPinned !== undefined ? pending.sidebarPinned : null);
  }, [activeInFlightPatch]);

  /**
   * Mutates the session-scoped read-only epoch marker ONLY when this provider is still mounted
   * and owns the active instance slot, preventing late responses from unmounted providers from
   * corrupting a replacement provider's marker.
   */
  const writeOwnedReadonlyPrefsEpoch = useCallback((epoch: string | null) => {
    if (
      !mountedRef.current ||
      providerInstanceIdRef.current !== activeWorkspaceProviderInstanceId
    ) {
      return;
    }
    writeReadonlyPrefsEpoch(epoch);
  }, []);

  /**
   * Validates and adopts a server instance/DB epoch. Rejects stale delayed responses from
   * superseded epochs or requests started before a newer epoch was already adopted.
   * When switching from one epoch to a newer epoch, preserves rollback UI values for any active
   * in-flight/queued patch before clearing the previous epoch's preference snapshot.
   */
  const acceptServerEpoch = useCallback(
    (epoch: unknown, reqSeq: number, reqWatermarkSeq = 0): boolean => {
      if (typeof epoch !== 'string' || epoch.length === 0) {
        return serverEpochRef.current === null || reqSeq >= epochAdoptedAtReqSeqRef.current;
      }
      if (epoch === serverEpochRef.current) return true;
      if (supersededEpochsRef.current.has(epoch)) return false;
      if (serverEpochRef.current !== null && reqSeq < epochAdoptedAtReqSeqRef.current) {
        return false;
      }
      if (serverEpochRef.current !== null) {
        supersededEpochsRef.current.add(serverEpochRef.current);
        // If a pending write started while the previous epoch's `serverPrefsRef` was set (so no
        // preMutationUiRef was captured yet), seed rollback UI values from the outgoing server row
        // before clearing it so a failure against an empty newer epoch still restores UI cleanly.
        const outgoing = serverPrefsRef.current;
        const pending =
          inFlightPatchRef.current && queuedPatchRef.current
            ? mergeUiPreferencePatches(inFlightPatchRef.current, queuedPatchRef.current)
            : (inFlightPatchRef.current ?? queuedPatchRef.current);
        if (outgoing && pending) {
          const snap: PreMutationUiSnapshot = preMutationUiRef.current
            ? { ...preMutationUiRef.current }
            : {};
          if (pending.theme !== undefined && snap.theme === undefined) {
            snap.theme = outgoing.theme;
          }
          if (pending.hideSamples !== undefined && snap.hideSamples === undefined) {
            const wasAuto = outgoing.hideSamples === null && preBatchSamplesAutoRef.current === true;
            snap.hideSamples = {
              samplesChoice:
                outgoing.hideSamples === null ? (wasAuto ? '1' : null) : outgoing.hideSamples ? '1' : '0',
              samplesAutoHidden: wasAuto,
            };
          }
          if (snap.theme !== undefined || snap.hideSamples !== undefined) {
            preMutationUiRef.current = snap;
          }
        }
        serverPrefsRef.current = null;
        serverPersistedRef.current = null;
        lastWritableObservedReqSeqRef.current = 0;
      }
      serverEpochRef.current = epoch;
      epochAdoptedAtReqSeqRef.current = reqSeq;
      const liveAtAdopt = readSharedServerPrefsWatermark();
      const supersededLiveSeq =
        liveAtAdopt && supersededEpochsRef.current.has(liveAtAdopt.epoch) ? liveAtAdopt.seq : 0;
      epochAdoptedAtWatermarkSeqRef.current = Math.max(reqWatermarkSeq, supersededLiveSeq);
      serverRevRef.current = -1;
      return true;
    },
    [],
  );

  /**
   * Validates whether a 404/501 PUT response still owns the active server epoch and is not older
   * than a newer explicit writable observation before marking preference persistence read-only.
   */
  const canMarkReadonlyOnPut = useCallback((reqSeq: number, reqEpoch: string | null): boolean => {
    if (reqSeq < lastSuccessPrefsPutReqSeqRef.current) return false;
    if (reqSeq < lastWritableObservedReqSeqRef.current) return false;
    if (reqEpoch !== null && serverEpochRef.current !== null && reqEpoch !== serverEpochRef.current) {
      return false;
    }
    if (reqSeq < epochAdoptedAtReqSeqRef.current) {
      if (
        reqEpoch !== null ||
        supersededEpochsRef.current.size > 0 ||
        serverWritableRef.current === true
      ) {
        return false;
      }
    }
    return true;
  }, []);

  const flushDeferredCrossTabDrops = useCallback(() => {
    if (deferredCrossTabDropRef.current.size === 0) return;
    for (const field of [...deferredCrossTabDropRef.current.keys()]) {
      const live = readMigrationFieldStorageSnapshot(field);
      if (live.unreadable) continue;
      deferredCrossTabDropRef.current.delete(field);
      const wasBlockedServer = blockedServerCacheFieldsRef.current.delete(field);
      if (wasBlockedServer) {
        if (field === 'plugin:bookmarks') {
          clearPluginMemoryFallback(['bookmarks']);
        } else if (field === 'plugin:calendar') {
          clearPluginMemoryFallback(['calendar']);
        } else if (field === 'sidebarPinned') {
          clearSidebarMemoryFallback();
        } else if (field === 'screenAlertsEnabled') {
          clearDirtyAlertMemoryField('screenEnabled');
        } else if (field === 'alertPosition') {
          clearDirtyAlertMemoryField('position');
        }
      }
      if (lastAcceptedBaselinesRef.current[field]?.unreadable) {
        lastAcceptedBaselinesRef.current = {
          ...lastAcceptedBaselinesRef.current,
          [field]: {
            ...lastAcceptedBaselinesRef.current[field]!,
            wasStoreBlocked: true,
          },
        };
      }
      if (
        wasBlockedServer &&
        legacyPrefsRef.current !== null &&
        legacyFieldBaselinesRef.current[field]
      ) {
        legacyFieldBaselinesRef.current = {
          ...legacyFieldBaselinesRef.current,
          [field]: {
            ...legacyFieldBaselinesRef.current[field]!,
            wasStoreBlocked: true,
          },
        };
      }
    }
  }, []);

  /**
   * Persists confirmed server preferences (`base`) into `localStorage` and base preference stores,
   * while displaying `base` overlaid with any active in-flight/queued patches in React state and
   * in-memory store overrides. Unconfirmed edits NEVER touch `localStorage`.
   */
  const applyEffectivePreferences = useCallback(
    (
      base: UiPreferences,
      opts?: {
        uiOnly?: boolean;
        serverEpoch?: string | null;
        serverRev?: number;
        watermarkWasReadable?: boolean;
        preserveDeferredDrops?: boolean;
      },
    ) => {
      if (!mountedRef.current) return;
      if (demoSandboxRef.current) {
        if (!opts?.uiOnly) {
          serverPrefsDirtyDuringDemoRef.current = true;
          if (
            opts?.serverEpoch === serverEpochRef.current &&
            (opts.watermarkWasReadable || !readSharedServerPrefsWatermarkStatus().unreadable)
          ) {
            confirmedWatermarkEpochRef.current = opts.serverEpoch;
          }
        }
        return;
      }
      flushDeferredCrossTabDrops();
      if (!opts?.uiOnly) {
        serverPrefsDirtyDuringDemoRef.current = false;
        const effectiveEpoch = opts?.serverEpoch ?? serverEpochRef.current ?? '';
        const effectiveRev = opts?.serverRev ?? serverRevRef.current;
        if (effectiveRev > 1) {
          omittedMigrationFieldsRef.current = null;
        }
        const activeOmittedMig =
          omittedMigrationFieldsRef.current &&
          effectiveRev === 1 &&
          (omittedMigrationFieldsRef.current.epoch === null ||
            omittedMigrationFieldsRef.current.epoch === effectiveEpoch)
            ? omittedMigrationFieldsRef.current.fields
            : null;
        const snapshotKey = `${effectiveEpoch}:${effectiveRev}:${JSON.stringify(base)}`;
        const retryState =
          lastPersistedServerKeyRef.current === snapshotKey &&
          failedCacheWritesRef.current?.key === snapshotKey
            ? failedCacheWritesRef.current
            : null;
        const isPartialRetry = retryState !== null;
        const nextFailed = new Set<PrefsCacheTarget>();
        const nextFailedBaselines: MigrationBaselines = {};
        const succeededFields = new Set<MigrationFieldKey>();
        const shouldAttemptField = (field: MigrationFieldKey): boolean => {
          if (activeOmittedMig?.has(field)) {
            return false;
          }
          if (opts?.preserveDeferredDrops) {
            const deferred = deferredCrossTabDropRef.current.get(field);
            if (deferred && !deferred.hasValue) return false;
          }
          if (!isPartialRetry) return true;
          if (!retryState.targets.has(field)) return false;
          if (hasCacheFieldChangedSinceFailure(field, retryState.baselines[field])) {
            if (field === 'plugin:bookmarks' || field === 'plugin:calendar') {
              reconcilePluginMemoryWithLiveStorage();
            } else if (field === 'screenAlertsEnabled' || field === 'alertPosition') {
              reconcileAlertPrefsWithLiveStorage();
            } else if (field === 'sidebarPinned') {
              reconcileSidebarMemoryWithLiveStorage();
            }
            return false;
          }
          return true;
        };
        const recordFieldFailure = (field: MigrationFieldKey) => {
          nextFailed.add(field);
          blockedServerCacheFieldsRef.current.add(field);
          deferredCrossTabDropRef.current.delete(field);
          const prevBaseline = isPartialRetry ? retryState.baselines[field] : undefined;
          nextFailedBaselines[field] =
            prevBaseline && !prevBaseline.unreadable
              ? prevBaseline
              : captureMigrationFieldBaseline(field);
        };

        // 1. Write ONLY confirmed server state `base` to offline localStorage cache & base stores
        // (or on identical snapshot retry, attempt ONLY previously failed targets untouched by other tabs).
        if (shouldAttemptField('theme')) {
          try {
            window.localStorage.setItem(THEME_KEY, base.theme);
            bumpWorkspaceRevKey(THEME_REV_KEY);
            succeededFields.add('theme');
          } catch {
            recordFieldFailure('theme');
          }
        }
        if (shouldAttemptField('hideSamples')) {
          if (base.hideSamples === null) {
            let hideSamplesReadFailed = false;
            const liveAutoHidden = (() => {
              try {
                return (
                  window.localStorage.getItem(HIDE_SAMPLES_KEY) === '1' &&
                  window.localStorage.getItem(HIDE_SAMPLES_AUTO_KEY) === '1'
                );
              } catch {
                hideSamplesReadFailed = true;
                return false;
              }
            })();
            if (hideSamplesReadFailed) {
              recordFieldFailure('hideSamples');
            } else if (liveAutoHidden) {
              samplesAutoHiddenRef.current = true;
              succeededFields.add('hideSamples');
            } else if (!samplesAutoHiddenRef.current && preBatchSamplesAutoRef.current !== true) {
              try {
                window.localStorage.removeItem(HIDE_SAMPLES_KEY);
                window.localStorage.removeItem(HIDE_SAMPLES_AUTO_KEY);
                bumpWorkspaceRevKey(HIDE_SAMPLES_REV_KEY);
                succeededFields.add('hideSamples');
              } catch {
                recordFieldFailure('hideSamples');
              }
            } else {
              succeededFields.add('hideSamples');
            }
          } else {
            try {
              window.localStorage.setItem(HIDE_SAMPLES_KEY, base.hideSamples ? '1' : '0');
              window.localStorage.removeItem(HIDE_SAMPLES_AUTO_KEY);
              bumpWorkspaceRevKey(HIDE_SAMPLES_REV_KEY);
              succeededFields.add('hideSamples');
            } catch {
              recordFieldFailure('hideSamples');
            }
          }
        }
        if (shouldAttemptField('plugin:bookmarks')) {
          if (!applyServerPluginPrefs({ bookmarks: base.plugins.bookmarks })) {
            recordFieldFailure('plugin:bookmarks');
          } else {
            succeededFields.add('plugin:bookmarks');
          }
        }
        if (shouldAttemptField('plugin:calendar')) {
          if (!applyServerPluginPrefs({ calendar: base.plugins.calendar })) {
            recordFieldFailure('plugin:calendar');
          } else {
            succeededFields.add('plugin:calendar');
          }
        }
        const attemptScreenAlerts = shouldAttemptField('screenAlertsEnabled');
        const attemptAlertPos = shouldAttemptField('alertPosition');
        if (attemptScreenAlerts || attemptAlertPos) {
          if (
            !applyServerAlertPrefs({
              ...(attemptScreenAlerts ? { screenEnabled: base.screenAlertsEnabled } : {}),
              ...(attemptAlertPos ? { position: base.alertPosition } : {}),
            })
          ) {
            if (attemptScreenAlerts) recordFieldFailure('screenAlertsEnabled');
            if (attemptAlertPos) recordFieldFailure('alertPosition');
          } else {
            if (attemptScreenAlerts) succeededFields.add('screenAlertsEnabled');
            if (attemptAlertPos) succeededFields.add('alertPosition');
          }
        }
        if (shouldAttemptField('sidebarPinned')) {
          if (!applyServerSidebarPinned(base.sidebarPinned)) {
            recordFieldFailure('sidebarPinned');
          } else {
            succeededFields.add('sidebarPinned');
          }
        }
        if (
          opts?.serverEpoch &&
          typeof opts?.serverRev === 'number' &&
          (!isPartialRetry || retryState.targets.has('watermark'))
        ) {
          const { watermark: liveWm, unreadable: wmUnreadable } =
            readSharedServerPrefsWatermarkStatus();
          const canWriteWm =
            !isPartialRetry ||
            !liveWm ||
            supersededEpochsRef.current.has(liveWm.epoch) ||
            (liveWm.epoch === opts.serverEpoch
              ? liveWm.rev < opts.serverRev
              : liveWm.seq <= epochAdoptedAtWatermarkSeqRef.current);
          if (canWriteWm) {
            const recordedSeq = recordSharedServerPrefsWatermark(opts.serverEpoch, opts.serverRev);
            if (recordedSeq === null) {
              nextFailed.add('watermark');
              if (
                opts.serverEpoch === serverEpochRef.current &&
                (!wmUnreadable || opts.watermarkWasReadable)
              ) {
                confirmedWatermarkEpochRef.current = opts.serverEpoch;
              }
            } else if (opts.serverEpoch === serverEpochRef.current) {
              confirmedWatermarkEpochRef.current = opts.serverEpoch;
              epochAdoptedAtWatermarkSeqRef.current = Math.max(
                epochAdoptedAtWatermarkSeqRef.current,
                recordedSeq,
              );
            }
          } else if (
            liveWm &&
            liveWm.epoch === opts.serverEpoch &&
            liveWm.rev >= opts.serverRev &&
            opts.serverEpoch === serverEpochRef.current
          ) {
            confirmedWatermarkEpochRef.current = opts.serverEpoch;
            epochAdoptedAtWatermarkSeqRef.current = Math.max(
              epochAdoptedAtWatermarkSeqRef.current,
              liveWm.seq,
            );
          }
        }
        for (const field of succeededFields) {
          blockedServerCacheFieldsRef.current.delete(field);
          deferredCrossTabDropRef.current.delete(field);
        }
        lastPersistedServerKeyRef.current = snapshotKey;
        failedCacheWritesRef.current =
          nextFailed.size > 0
            ? { key: snapshotKey, targets: nextFailed, baselines: nextFailedBaselines }
            : null;
        if (!isPartialRetry) {
          lastAcceptedBaselinesRef.current = captureAllMigrationBaselines();
        } else if (succeededFields.size > 0) {
          const nextAccepted: MigrationBaselines = { ...lastAcceptedBaselinesRef.current };
          for (const field of succeededFields) {
            nextAccepted[field] = captureMigrationFieldBaseline(field);
          }
          lastAcceptedBaselinesRef.current = nextAccepted;
        }
      }

      // 2. Compute live UI overlay (confirmed base + active same-epoch inFlight + queued).
      let effective = base;
      const activeInFlight = activeInFlightPatch();
      if (activeInFlight) {
        effective = mergeUiPreferences(effective, activeInFlight);
      }
      if (queuedPatchRef.current) {
        effective = mergeUiPreferences(effective, queuedPatchRef.current);
      }
      setThemeState(effective.theme);
      if (effective.hideSamples === null) {
        if (!samplesAutoHiddenRef.current) {
          setSamplesChoice(null);
        }
      } else {
        samplesAutoHiddenRef.current = false;
        setSamplesChoice(effective.hideSamples ? '1' : '0');
      }
      syncStoreOverrides();
    },
    [activeInFlightPatch, flushDeferredCrossTabDrops, syncStoreOverrides],
  );

  /**
   * Persists a preference patch into browser `localStorage` and base stores. Used ONLY in offline
   * mode or when server persistence is confirmed read-only (`501`/`404`/`writable:false`), never
   * for unconfirmed optimistic writes on a writable server.
   */
  const persistPatchLocally = useCallback(
    (patch: UpdateUiPreferencesInput, opts?: { skipReactState?: boolean }): boolean => {
      const clearServerCacheTracking = (field: MigrationFieldKey) => {
        blockedServerCacheFieldsRef.current.delete(field);
        deferredCrossTabDropRef.current.delete(field);
        if (lastAcceptedBaselinesRef.current[field]) {
          const nextAccepted = { ...lastAcceptedBaselinesRef.current };
          delete nextAccepted[field];
          lastAcceptedBaselinesRef.current = nextAccepted;
        }
      };
      let localPersisted = true;
      if (patch.theme !== undefined) {
        clearServerCacheTracking('theme');
        if (!opts?.skipReactState) setThemeState(patch.theme);
        if (demoSandboxRef.current && preDemoSnapshotRef.current) {
          preDemoSnapshotRef.current.theme = patch.theme;
        }
        try {
          window.localStorage.setItem(THEME_KEY, patch.theme);
          bumpWorkspaceRevKey(THEME_REV_KEY);
        } catch {
          localPersisted = false;
        }
      }
      if (patch.hideSamples !== undefined) {
        clearServerCacheTracking('hideSamples');
        const nextChoice = patch.hideSamples === null ? null : patch.hideSamples ? '1' : '0';
        if (!opts?.skipReactState) {
          samplesAutoHiddenRef.current = false;
          setSamplesChoice(nextChoice);
        }
        if (demoSandboxRef.current && preDemoSnapshotRef.current) {
          preDemoSnapshotRef.current.samplesChoice = nextChoice;
          preDemoSnapshotRef.current.samplesAutoHidden = false;
        }
        try {
          if (nextChoice === null) {
            window.localStorage.removeItem(HIDE_SAMPLES_KEY);
            window.localStorage.removeItem(HIDE_SAMPLES_AUTO_KEY);
          } else {
            window.localStorage.setItem(HIDE_SAMPLES_KEY, nextChoice);
            window.localStorage.removeItem(HIDE_SAMPLES_AUTO_KEY);
          }
          bumpWorkspaceRevKey(HIDE_SAMPLES_REV_KEY);
        } catch {
          localPersisted = false;
        }
      }
      if (patch.plugins) {
        if (patch.plugins.bookmarks !== undefined) {
          clearServerCacheTracking('plugin:bookmarks');
        }
        if (patch.plugins.calendar !== undefined) {
          clearServerCacheTracking('plugin:calendar');
        }
        const ok = applyServerPluginPrefs(patch.plugins);
        if (!ok) localPersisted = false;
      }
      if (patch.screenAlertsEnabled !== undefined || patch.alertPosition !== undefined) {
        if (patch.screenAlertsEnabled !== undefined) {
          clearServerCacheTracking('screenAlertsEnabled');
        }
        if (patch.alertPosition !== undefined) {
          clearServerCacheTracking('alertPosition');
        }
        const ok = applyServerAlertPrefs({
          ...(patch.screenAlertsEnabled !== undefined
            ? { screenEnabled: patch.screenAlertsEnabled }
            : {}),
          ...(patch.alertPosition !== undefined ? { position: patch.alertPosition } : {}),
        });
        if (!ok) localPersisted = false;
      }
      if (patch.sidebarPinned !== undefined) {
        clearServerCacheTracking('sidebarPinned');
        const ok = applyServerSidebarPinned(patch.sidebarPinned);
        if (!ok) localPersisted = false;
      }
      return localPersisted;
    },
    [],
  );

  const scheduleBoundedStaleCatchup = useCallback((liveKey: string): boolean => {
    if (!liveKey || !mountedRef.current) return false;
    if (staleCatchupRef.current.key !== liveKey) {
      staleCatchupRef.current = { key: liveKey, count: 0, inFlight: 0 };
    }
    if (staleCatchupRef.current.count >= 2) {
      return staleCatchupRef.current.inFlight > 0;
    }
    staleCatchupRef.current.count += 1;
    staleCatchupRef.current.inFlight += 1;
    const controller = new AbortController();
    catchupAbortControllersRef.current.add(controller);
    let timer: number | null = null;
    if (typeof window !== 'undefined') {
      const t = window.setTimeout(() => {
        catchupTimersRef.current.delete(t);
        controller.abort();
      }, 15_000);
      timer = t;
      catchupTimersRef.current.add(t);
    }
    void refreshUiPreferencesRef.current(controller.signal, false, liveKey).finally(() => {
      catchupAbortControllersRef.current.delete(controller);
      if (timer !== null && typeof window !== 'undefined') {
        window.clearTimeout(timer);
        catchupTimersRef.current.delete(timer);
      }
    });
    return true;
  }, []);

  /**
   * Checks whether shared `localStorage` already reflects a newer confirmed server revision or
   * epoch than this tab currently holds, triggering a bounded catch-up refresh when needed.
   */
  const catchUpIfSharedWatermarkAhead = useCallback(() => {
    if (connectionModeRef.current !== 'server') return;
    const live = readSharedServerPrefsWatermark();
    if (!live || !mountedRef.current) return;
    if (supersededEpochsRef.current.has(live.epoch)) return;
    const liveKey = `${live.epoch}:${live.rev}:${live.seq}`;
    const curEpoch = serverEpochRef.current;
    if (curEpoch === null) {
      // Unbound tab (e.g., initial 404/501 read-only or pre-hydration): another tab confirming a
      // live writable epoch in shared storage warrants a bounded catch-up refresh.
      scheduleBoundedStaleCatchup(liveKey);
      return;
    }
    if (live.epoch === curEpoch) {
      if (live.rev > serverRevRef.current) {
        scheduleBoundedStaleCatchup(liveKey);
      }
      return;
    }
    if (live.seq > epochAdoptedAtWatermarkSeqRef.current) {
      scheduleBoundedStaleCatchup(liveKey);
    }
  }, [scheduleBoundedStaleCatchup]);

  /**
   * Reconciles pending migration fields (and blocked base store fallbacks) against live storage
   * values and write revisions so another tab's newer direct or ABA update is never resurrected
   * over during recovery migration to an empty writable server.
   */
  const reconcileLegacyPrefsWithLiveStorage = useCallback(() => {
    flushDeferredCrossTabDrops();
    reconcilePluginMemoryWithLiveStorage();
    reconcileSidebarMemoryWithLiveStorage();
    reconcileAlertPrefsWithLiveStorage();
    if (legacyPrefsRef.current === null) {
      if (prefsPersistenceUnsupportedRef.current || serverPersistedRef.current !== true) {
        if (lastAcceptedServerPrefsRef.current !== null) {
          const accepted = lastAcceptedServerPrefsRef.current;
          const seeded: UpdateUiPreferencesInput = {
            theme: accepted.theme,
            ...(accepted.hideSamples !== null ? { hideSamples: accepted.hideSamples } : {}),
            screenAlertsEnabled: accepted.screenAlertsEnabled,
            alertPosition: accepted.alertPosition,
            sidebarPinned: accepted.sidebarPinned,
            plugins: { ...accepted.plugins },
          };
          const valueOnlyDeferred = new Map<MigrationFieldKey, DeferredCrossTabDrop>();
          for (const [k, v] of deferredCrossTabDropRef.current.entries()) {
            if (v.hasValue) valueOnlyDeferred.set(k, v);
          }
          const reconciled = reconcileMigrationPayloadWithStorage(
            seeded,
            lastAcceptedBaselinesRef.current,
            valueOnlyDeferred.size > 0 ? valueOnlyDeferred : undefined,
          );
          if (reconciled.changed) {
            legacyPrefsRef.current = reconciled.next;
            legacyFieldBaselinesRef.current = reconciled.nextBaselines;
            migratedPrefsRef.current = false;
          }
        } else if (prefsPersistenceUnsupportedRef.current) {
          const explicit = captureExplicitLegacyLocalPrefs();
          if (Object.keys(explicit).length > 0) {
            legacyPrefsRef.current = explicit;
            legacyFieldBaselinesRef.current = captureAllMigrationBaselines();
            migratedPrefsRef.current = false;
          }
        }
      }
      return;
    }
    const { next, nextBaselines, changed } = reconcileMigrationPayloadWithStorage(
      legacyPrefsRef.current,
      legacyFieldBaselinesRef.current,
      deferredCrossTabDropRef.current,
    );
    legacyPrefsRef.current = next;
    legacyFieldBaselinesRef.current = nextBaselines;
    if (
      changed &&
      (prefsPersistenceUnsupportedRef.current || serverPersistedRef.current !== true) &&
      Object.keys(next).length > 0
    ) {
      migratedPrefsRef.current = false;
    }
  }, [flushDeferredCrossTabDrops]);

  /**
   * Keeps the pending migration payload synchronized with accepted read-only local edits without
   * ever resurrecting stale mount-time preferences or superseded cross-tab edits.
   */
  const recordReadonlyLocalEdit = useCallback(
    (patch: UpdateUiPreferencesInput) => {
      let base: UpdateUiPreferencesInput;
      if (legacyPrefsRef.current !== null) {
        reconcileLegacyPrefsWithLiveStorage();
        base = legacyPrefsRef.current ?? {};
      } else if (lastAcceptedServerPrefsRef.current !== null) {
        const accepted = lastAcceptedServerPrefsRef.current;
        const seeded: UpdateUiPreferencesInput = {
          theme: accepted.theme,
          ...(accepted.hideSamples !== null ? { hideSamples: accepted.hideSamples } : {}),
          screenAlertsEnabled: accepted.screenAlertsEnabled,
          alertPosition: accepted.alertPosition,
          sidebarPinned: accepted.sidebarPinned,
          plugins: { ...accepted.plugins },
        };
        const reconciled = reconcileMigrationPayloadWithStorage(
          seeded,
          lastAcceptedBaselinesRef.current,
          deferredCrossTabDropRef.current,
        );
        base = reconciled.next ?? {};
        legacyFieldBaselinesRef.current = reconciled.nextBaselines;
      } else {
        base = captureExplicitLegacyLocalPrefs();
        legacyFieldBaselinesRef.current = captureAllMigrationBaselines();
      }
      legacyPrefsRef.current = mergeUiPreferencePatches(base, patch);
      legacyFieldBaselinesRef.current = {
        ...legacyFieldBaselinesRef.current,
        ...captureMigrationBaselinesForPatch(patch),
      };
      migratedPrefsRef.current = false;
    },
    [reconcileLegacyPrefsWithLiveStorage],
  );

  /**
   * Releases the current preference flush loop and aborts any hanging fetch so subsequent saves
   * after a read-only transition or epoch switch never block behind an obsolete request.
   */
  const releaseActiveFlushLoop = useCallback(() => {
    activeFlushTokenRef.current += 1;
    flushingPrefsRef.current = false;
    const ctrl = flushAbortControllerRef.current;
    flushAbortControllerRef.current = null;
    ctrl?.abort();
  }, []);

  /**
   * Checks whether a 401 response still belongs to the active epoch/session before triggering a
   * login redirect, preventing delayed 401s from a superseded epoch from redirecting a recovered session.
   */
  const shouldRedirectOn401 = useCallback((reqSeq: number, reqEpoch: string | null): boolean => {
    if (!mountedRef.current) return false;
    if (reqEpoch !== null && serverEpochRef.current !== null && reqEpoch !== serverEpochRef.current) {
      return false;
    }
    if (
      reqSeq <
      Math.max(
        epochAdoptedAtReqSeqRef.current,
        lastSuccessPrefsGetReqSeqRef.current,
        lastSuccessPrefsPutReqSeqRef.current,
      )
    ) {
      return false;
    }
    return true;
  }, []);

  /**
   * Transitions to browser-local read-only mode atomically: immediately persists & drains any
   * currently pending in-flight/queued patches in chronological order BEFORE any subsequent direct
   * read-only edits can occur, and releases any hanging flush loop so future recovery saves never stall.
   */
  const enterReadonlyMode = useCallback(
    (inFlightToPersist?: UpdateUiPreferencesInput | null) => {
      const wasUnsupported = prefsPersistenceUnsupportedRef.current;
      const inFlightMatchesGen =
        inFlightPatchRef.current !== null &&
        inFlightReadonlyGenRef.current === readonlyGenRef.current;
      prefsPersistenceUnsupportedRef.current = true;
      readonlyGenRef.current += 1;
      lastPersistedServerKeyRef.current = '';
      failedCacheWritesRef.current = null;
      omittedMigrationFieldsRef.current = null;
      serverWritableRef.current = false;
      preMutationUiRef.current = null;
      preBatchSamplesAutoRef.current = null;
      // Clear absorbed in-flight overlay and release any hanging flush loop immediately so a
      // same-epoch read-only -> writable round-trip (or a second read-only transition) can never
      // resurrect, re-absorb, or block behind the obsolete batch.
      inFlightPatchRef.current = null;
      inFlightEpochRef.current = null;
      inFlightReadonlyGenRef.current = -1;
      releaseActiveFlushLoop();

      const queued = queuedPatchRef.current;
      const queuedWaiters = prefsWaitersRef.current;
      queuedPatchRef.current = null;
      prefsWaitersRef.current = [];

      let pending: UpdateUiPreferencesInput | null = null;
      if (!wasUnsupported && inFlightToPersist && inFlightMatchesGen) {
        pending = inFlightToPersist;
      }
      if (queued) {
        pending = pending ? mergeUiPreferencePatches(pending, queued) : queued;
      }
      if (pending) {
        persistPatchLocally(pending, { skipReactState: demoSandboxRef.current });
        // Pending in-flight/queued patches are ALWAYS real pre-demo edits (demo mode never enqueues),
        // so always record them for writable recovery migration even if demo mode opened mid-flight.
        recordReadonlyLocalEdit(pending);
      }
      syncStoreOverrides();
      for (const resolve of queuedWaiters) resolve(true);
    },
    [persistPatchLocally, recordReadonlyLocalEdit, releaseActiveFlushLoop, syncStoreOverrides],
  );

  const hasPendingLegacyMigration = useCallback((): boolean => {
    if (serverPersistedRef.current === true || prefsPersistenceUnsupportedRef.current) {
      return false;
    }
    reconcileLegacyPrefsWithLiveStorage();
    return (
      !migratedPrefsRef.current &&
      legacyPrefsRef.current !== null &&
      Object.keys(legacyPrefsRef.current).length > 0
    );
  }, [reconcileLegacyPrefsWithLiveStorage]);

  const runMigrationIfNeeded = useCallback(
    async (
      signal?: AbortSignal,
    ): Promise<
      'migrated' | 'exists' | 'unsupported' | 'unauthorized' | 'stale_unauthorized' | 'failed'
    > => {
      if (!hasPendingLegacyMigration()) {
        return serverPersistedRef.current === true ? 'exists' : 'migrated';
      }
      const curEpoch = serverEpochRef.current;
      const curReadonlyGen = readonlyGenRef.current;
      if (
        migrationInFlightRef.current &&
        migrationInFlightRef.current.epoch === curEpoch &&
        migrationInFlightRef.current.readonlyGen === curReadonlyGen
      ) {
        return migrationInFlightRef.current.promise;
      }
      const migration = legacyPrefsRef.current!;
      const omittedForMig = new Set<MigrationFieldKey>();
      for (const [field, entry] of deferredCrossTabDropRef.current.entries()) {
        if (!entry.hasValue) omittedForMig.add(field);
      }
      omittedMigrationFieldsRef.current =
        omittedForMig.size > 0 ? { epoch: curEpoch, fields: omittedForMig } : null;
      const reqSeq = ++prefsReqSeqRef.current;
      const reqEpoch = curEpoch;
      const { watermark: reqWatermark, unreadable: reqWatermarkUnreadable } =
        readSharedServerPrefsWatermarkStatus();
      let task!: Promise<
        'migrated' | 'exists' | 'unsupported' | 'unauthorized' | 'stale_unauthorized' | 'failed'
      >;
      task = (async (): Promise<
        'migrated' | 'exists' | 'unsupported' | 'unauthorized' | 'stale_unauthorized' | 'failed'
      > => {
        try {
          const migRes = await fetch('/api/settings/preferences?ifAbsent=1', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'X-Pharos-UI': '1' },
            body: JSON.stringify(migration),
            signal,
          });
          if (migRes.status === 401) {
            if (shouldRedirectOn401(reqSeq, reqEpoch)) {
              await redirectIfLoginRequired(migRes, () => shouldRedirectOn401(reqSeq, reqEpoch));
              return shouldRedirectOn401(reqSeq, reqEpoch) ? 'unauthorized' : 'stale_unauthorized';
            }
            return 'stale_unauthorized';
          }
          if (!mountedRef.current) return 'failed';
          if (migRes.status === 501 || migRes.status === 404) {
            const migRoCheck = isReadonlyResponseSupersededBySharedEpoch({
              reqWatermark,
              reqEpoch,
              currentEpoch: serverEpochRef.current,
              adoptedWatermarkSeq: epochAdoptedAtWatermarkSeqRef.current,
              currentServerRev: serverRevRef.current,
              supersededEpochs: supersededEpochsRef.current,
              respEpoch: null,
            });
            if (
              migRoCheck.movedDuringReq ||
              (migRoCheck.superseded && scheduleBoundedStaleCatchup(migRoCheck.liveKey))
            ) {
              if (migRoCheck.movedDuringReq) {
                scheduleBoundedStaleCatchup(migRoCheck.liveKey);
              }
              return 'failed';
            }
            if (canMarkReadonlyOnPut(reqSeq, reqEpoch)) {
              readonlyDetectedAtReqSeqRef.current = Math.max(
                readonlyDetectedAtReqSeqRef.current,
                reqSeq,
              );
              writeOwnedReadonlyPrefsEpoch(reqEpoch ?? serverEpochRef.current ?? '__default__');
              enterReadonlyMode(inFlightPatchRef.current);
              return 'unsupported';
            }
            return 'failed';
          }
          if (!migRes.ok) {
            return 'failed';
          }
          const migJson = (await migRes.json()) as {
            preferences?: unknown;
            revision?: unknown;
            epoch?: unknown;
            changed?: unknown;
          };
          // Never allow a delayed migration response to override read-only mode or clear its marker.
          if (
            !mountedRef.current ||
            prefsPersistenceUnsupportedRef.current ||
            curReadonlyGen !== readonlyGenRef.current
          ) {
            return 'exists';
          }
          const migParsed = UiPreferencesSchema.safeParse(migJson?.preferences);
          if (!migParsed.success) return 'failed';
          if (!acceptServerEpoch(migJson?.epoch, reqSeq, reqWatermark?.seq ?? 0)) {
            catchUpIfSharedWatermarkAhead();
            return 'exists';
          }
          lastSuccessPrefsPutReqSeqRef.current = Math.max(
            lastSuccessPrefsPutReqSeqRef.current,
            reqSeq,
          );
          lastWritableObservedReqSeqRef.current = Math.max(
            lastWritableObservedReqSeqRef.current,
            reqSeq,
          );
          serverWritableRef.current = true;
          writeOwnedReadonlyPrefsEpoch(null);
          const migRev =
            typeof migJson?.revision === 'number' && Number.isFinite(migJson.revision)
              ? migJson.revision
              : serverRevRef.current + 1;
          const migWatermarkCheck = isResponseSupersededBySharedWatermark({
            reqWatermark,
            reqEpoch,
            adoptedWatermarkSeq: epochAdoptedAtWatermarkSeqRef.current,
            confirmedWatermarkEpoch: confirmedWatermarkEpochRef.current,
            supersededEpochs: supersededEpochsRef.current,
            respEpoch: serverEpochRef.current,
            respRev: Math.max(migRev, serverRevRef.current),
          });
          if (migWatermarkCheck.confirmedLiveSeq !== undefined) {
            epochAdoptedAtWatermarkSeqRef.current = Math.max(
              epochAdoptedAtWatermarkSeqRef.current,
              migWatermarkCheck.confirmedLiveSeq,
            );
          }
          const migSnapshotKey = `${serverEpochRef.current ?? ''}:${migRev}:${JSON.stringify(migParsed.data)}`;
          const isRedundantMigSnapshot =
            lastPersistedServerKeyRef.current === migSnapshotKey &&
            !(
              failedCacheWritesRef.current?.key === migSnapshotKey &&
              failedCacheWritesRef.current.targets.size > 0
            );
          serverPersistedRef.current = true;
          migratedPrefsRef.current = true;
          legacyPrefsRef.current = null;
          legacyFieldBaselinesRef.current = {};
          if (migJson?.changed === false) {
            omittedMigrationFieldsRef.current = null;
          } else if (omittedMigrationFieldsRef.current && serverEpochRef.current) {
            omittedMigrationFieldsRef.current = {
              epoch: serverEpochRef.current,
              fields: omittedMigrationFieldsRef.current.fields,
            };
          }
          if (migRev >= serverRevRef.current) {
            serverRevRef.current = migRev;
            serverPrefsRef.current = migParsed.data;
            lastAcceptedServerPrefsRef.current = migParsed.data;
            preMutationUiRef.current = null;
            applyEffectivePreferences(migParsed.data, {
              uiOnly: isRedundantMigSnapshot || migWatermarkCheck.superseded,
              serverEpoch: serverEpochRef.current,
              serverRev: migRev,
              watermarkWasReadable: !reqWatermarkUnreadable,
              preserveDeferredDrops: migJson?.changed !== false,
            });
          }
          if (migWatermarkCheck.superseded) {
            scheduleBoundedStaleCatchup(migWatermarkCheck.liveKey);
          } else if (migRev >= serverRevRef.current) {
            staleCatchupRef.current = { key: '', count: 0, inFlight: 0 };
          }
          return migJson?.changed === false ? 'exists' : 'migrated';
        } catch {
          return 'failed';
        } finally {
          if (migrationInFlightRef.current?.promise === task) {
            migrationInFlightRef.current = null;
          }
        }
      })();
      migrationInFlightRef.current = { epoch: curEpoch, readonlyGen: curReadonlyGen, promise: task };
      return task;
    },
    [
      acceptServerEpoch,
      applyEffectivePreferences,
      canMarkReadonlyOnPut,
      catchUpIfSharedWatermarkAhead,
      enterReadonlyMode,
      hasPendingLegacyMigration,
      scheduleBoundedStaleCatchup,
      shouldRedirectOn401,
      writeOwnedReadonlyPrefsEpoch,
    ],
  );

  const flushPendingPreferences = useCallback(async () => {
    if (flushingPrefsRef.current) return;
    const myFlushToken = ++activeFlushTokenRef.current;
    flushingPrefsRef.current = true;
    try {
      while (queuedPatchRef.current !== null && activeFlushTokenRef.current === myFlushToken) {
        const batch = queuedPatchRef.current;
        queuedPatchRef.current = null;
        const batchWaiters = prefsWaitersRef.current;
        prefsWaitersRef.current = [];

        // Check true connectionModeRef (not demoSandbox) so a real change queued immediately before
        // entering demo mode still finishes saving to SQLite instead of being silently dropped.
        if (connectionModeRef.current !== 'server' || prefsPersistenceUnsupportedRef.current) {
          syncStoreOverrides();
          for (const resolve of batchWaiters) resolve(true);
          continue;
        }

        const batchStartEpoch = serverEpochRef.current;
        const batchReadonlyGen = readonlyGenRef.current;
        inFlightPatchRef.current = batch;
        inFlightEpochRef.current = batchStartEpoch;
        inFlightReadonlyGenRef.current = batchReadonlyGen;
        syncStoreOverrides();
        let ok = false;
        let unsupported = false;
        let authRedirected = false;
        let authWasCurrent = false;
        let acceptedByCurrentEpoch = false;
        let putUpdatedServerState = false;
        let putSupersededCatchupKey = '';
        let putWatermarkWasReadable = false;
        const controller = new AbortController();
        flushAbortControllerRef.current = controller;
        try {
          if (hasPendingLegacyMigration()) {
            let migStatus = await runMigrationIfNeeded(controller.signal);
            let migRetries = 0;
            while (migStatus === 'stale_unauthorized' && migRetries < 2) {
              // Joined an older migration (or a newer authenticated 200 GET superseded it);
              // re-evaluate migration eligibility so the unsent user batch is never discarded by a stale 401.
              if (
                mountedRef.current &&
                activeFlushTokenRef.current === myFlushToken &&
                hasPendingLegacyMigration()
              ) {
                migRetries += 1;
                migStatus = await runMigrationIfNeeded(controller.signal);
              } else {
                migStatus = 'exists';
                break;
              }
            }
            if (migStatus === 'stale_unauthorized' && !hasPendingLegacyMigration()) {
              migStatus = 'exists';
            }
            if (migStatus === 'unauthorized') {
              authRedirected = true;
              authWasCurrent = true;
              ok = false;
            } else if (migStatus === 'stale_unauthorized') {
              authRedirected = true;
              authWasCurrent = false;
              ok = false;
            } else if (migStatus === 'unsupported') {
              unsupported = true;
              ok = true;
            } else if (migStatus === 'failed') {
              ok = false;
            }
          }

          // If read-only mode activated while awaiting migration (even if we later recovered to
          // writable!), `enterReadonlyMode` already persisted this batch locally — never dispatch
          // it as an obsolete PUT over newer post-read-only edits.
          if (batchReadonlyGen !== readonlyGenRef.current) {
            unsupported = true;
            ok = true;
          }

          const epochChangedBeforePut =
            batchStartEpoch !== null &&
            serverEpochRef.current !== null &&
            batchStartEpoch !== serverEpochRef.current;

          if (
            mountedRef.current &&
            activeFlushTokenRef.current === myFlushToken &&
            !prefsPersistenceUnsupportedRef.current &&
            !unsupported &&
            !authRedirected &&
            !epochChangedBeforePut &&
            (!hasPendingLegacyMigration() || ok)
          ) {
            const reqSeq = ++prefsReqSeqRef.current;
            const reqEpoch = serverEpochRef.current;
            const { watermark: reqWatermark, unreadable: reqWatermarkUnreadable } =
              readSharedServerPrefsWatermarkStatus();
            putWatermarkWasReadable = !reqWatermarkUnreadable;
            inFlightEpochRef.current = reqEpoch;
            const res = await fetch('/api/settings/preferences', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json', 'X-Pharos-UI': '1' },
              body: JSON.stringify(batch),
              signal: controller.signal,
            });
            if (res.status === 401) {
              authRedirected = true;
              if (shouldRedirectOn401(reqSeq, reqEpoch)) {
                await redirectIfLoginRequired(res, () => shouldRedirectOn401(reqSeq, reqEpoch));
              }
              // Re-check freshness AFTER awaiting the 401 body so a newer 200 GET arriving during
              // response parsing neither redirects nor rejects newer queued edits.
              authWasCurrent = shouldRedirectOn401(reqSeq, reqEpoch);
            } else if (res.status === 501 || res.status === 404) {
              const putRoCheck = isReadonlyResponseSupersededBySharedEpoch({
                reqWatermark,
                reqEpoch,
                currentEpoch: serverEpochRef.current,
                adoptedWatermarkSeq: epochAdoptedAtWatermarkSeqRef.current,
                currentServerRev: serverRevRef.current,
                supersededEpochs: supersededEpochsRef.current,
                respEpoch: null,
              });
              const canStillCatchUpPutRo =
                putRoCheck.superseded &&
                (staleCatchupRef.current.key !== putRoCheck.liveKey ||
                  staleCatchupRef.current.count < 2 ||
                  staleCatchupRef.current.inFlight > 0);
              if (putRoCheck.movedDuringReq || canStillCatchUpPutRo) {
                putSupersededCatchupKey = putRoCheck.liveKey;
              } else if (
                mountedRef.current &&
                !prefsPersistenceUnsupportedRef.current &&
                batchReadonlyGen === readonlyGenRef.current &&
                canMarkReadonlyOnPut(reqSeq, reqEpoch)
              ) {
                readonlyDetectedAtReqSeqRef.current = Math.max(
                  readonlyDetectedAtReqSeqRef.current,
                  reqSeq,
                );
                writeOwnedReadonlyPrefsEpoch(reqEpoch ?? serverEpochRef.current ?? '__default__');
                enterReadonlyMode(batch);
                unsupported = true;
                ok = true;
              }
            } else if (res.ok) {
              const json = (await res.json()) as {
                preferences?: unknown;
                revision?: unknown;
                epoch?: unknown;
              };
              const parsed = UiPreferencesSchema.safeParse(json?.preferences);
              if (parsed.success) {
                if (
                  mountedRef.current &&
                  !prefsPersistenceUnsupportedRef.current &&
                  batchReadonlyGen === readonlyGenRef.current
                ) {
                  if (!acceptServerEpoch(json?.epoch, reqSeq, reqWatermark?.seq ?? 0)) {
                    catchUpIfSharedWatermarkAhead();
                  } else {
                    acceptedByCurrentEpoch = true;
                    lastSuccessPrefsPutReqSeqRef.current = Math.max(
                      lastSuccessPrefsPutReqSeqRef.current,
                      reqSeq,
                    );
                    lastWritableObservedReqSeqRef.current = Math.max(
                      lastWritableObservedReqSeqRef.current,
                      reqSeq,
                    );
                    serverWritableRef.current = true;
                    writeOwnedReadonlyPrefsEpoch(null);
                    const rev =
                      typeof json?.revision === 'number' && Number.isFinite(json.revision)
                        ? json.revision
                        : serverRevRef.current + 1;
                    const putWatermarkCheck = isResponseSupersededBySharedWatermark({
                      reqWatermark,
                      reqEpoch,
                      adoptedWatermarkSeq: epochAdoptedAtWatermarkSeqRef.current,
                      confirmedWatermarkEpoch: confirmedWatermarkEpochRef.current,
                      supersededEpochs: supersededEpochsRef.current,
                      respEpoch: serverEpochRef.current,
                      respRev: Math.max(rev, serverRevRef.current),
                    });
                    if (putWatermarkCheck.confirmedLiveSeq !== undefined) {
                      epochAdoptedAtWatermarkSeqRef.current = Math.max(
                        epochAdoptedAtWatermarkSeqRef.current,
                        putWatermarkCheck.confirmedLiveSeq,
                      );
                    }
                    const putSnapshotKey = `${serverEpochRef.current ?? ''}:${rev}:${JSON.stringify(parsed.data)}`;
                    const isRedundantPutSnapshot =
                      lastPersistedServerKeyRef.current === putSnapshotKey &&
                      !(
                        failedCacheWritesRef.current?.key === putSnapshotKey &&
                        failedCacheWritesRef.current.targets.size > 0
                      );
                    serverPersistedRef.current = true;
                    migratedPrefsRef.current = true;
                    legacyPrefsRef.current = null;
                    legacyFieldBaselinesRef.current = {};
                    if (putWatermarkCheck.superseded) {
                      putSupersededCatchupKey = putWatermarkCheck.liveKey;
                    }
                    if (rev >= serverRevRef.current) {
                      if (!putWatermarkCheck.superseded && !isRedundantPutSnapshot) {
                        putUpdatedServerState = true;
                        staleCatchupRef.current = { key: '', count: 0, inFlight: 0 };
                      }
                      serverRevRef.current = rev;
                      serverPrefsRef.current = parsed.data;
                      lastAcceptedServerPrefsRef.current = parsed.data;
                      preMutationUiRef.current = null;
                      const nextQueued = queuedPatchRef.current as UpdateUiPreferencesInput | null;
                      if (nextQueued?.hideSamples === undefined) {
                        preBatchSamplesAutoRef.current = null;
                      }
                    }
                  }
                }
                ok = true;
              }
            }
          }
        } catch {
          ok = false;
        } finally {
          if (flushAbortControllerRef.current === controller) {
            flushAbortControllerRef.current = null;
          }
          if (inFlightPatchRef.current === batch) {
            inFlightPatchRef.current = null;
            inFlightEpochRef.current = null;
            inFlightReadonlyGenRef.current = -1;
          }
          syncStoreOverrides();
        }

        if (!mountedRef.current) {
          // Optimistic writable-server edits never mutated localStorage, so unmount needs zero storage rollback.
          if (activeFlushTokenRef.current === myFlushToken) {
            const remaining = prefsWaitersRef.current;
            queuedPatchRef.current = null;
            prefsWaitersRef.current = [];
            for (const resolve of remaining) resolve(unsupported ? true : false);
          }
          for (const resolve of batchWaiters) resolve(ok);
          break;
        }

        const restoreUiStateForFailedFields = (target: UpdateUiPreferencesInput) => {
          const liveAutoHidden = (() => {
            if (typeof window === 'undefined') return false;
            try {
              return (
                window.localStorage.getItem(HIDE_SAMPLES_KEY) === '1' &&
                window.localStorage.getItem(HIDE_SAMPLES_AUTO_KEY) === '1'
              );
            } catch {
              return false;
            }
          })();
          // Optimistic writable-server edits never touch shared localStorage, so rollback MUST
          // restore only the affected UI fields (honoring any newer queued edit) without rewriting
          // unrelated cross-tab preferences in shared storage.
          if (serverPrefsRef.current) {
            const activeNewer = activeInFlightPatch();
            const pendingOverlay =
              activeNewer && queuedPatchRef.current
                ? mergeUiPreferencePatches(activeNewer, queuedPatchRef.current)
                : (activeNewer ?? queuedPatchRef.current);
            if (target.theme !== undefined) {
              const nextTheme = pendingOverlay?.theme ?? serverPrefsRef.current.theme;
              if (demoSandboxRef.current && preDemoSnapshotRef.current) {
                preDemoSnapshotRef.current.theme = nextTheme;
              } else {
                setThemeState(nextTheme);
              }
            }
            if (target.hideSamples !== undefined) {
              const nextHide =
                pendingOverlay?.hideSamples !== undefined
                  ? pendingOverlay.hideSamples
                  : serverPrefsRef.current.hideSamples;
              if (nextHide !== null) {
                if (demoSandboxRef.current && preDemoSnapshotRef.current) {
                  preDemoSnapshotRef.current.samplesChoice = nextHide ? '1' : '0';
                  preDemoSnapshotRef.current.samplesAutoHidden = false;
                } else {
                  samplesAutoHiddenRef.current = false;
                  setSamplesChoice(nextHide ? '1' : '0');
                }
              } else if (preBatchSamplesAutoRef.current === true || liveAutoHidden) {
                if (demoSandboxRef.current && preDemoSnapshotRef.current) {
                  preDemoSnapshotRef.current.samplesChoice = '1';
                  preDemoSnapshotRef.current.samplesAutoHidden = true;
                } else {
                  samplesAutoHiddenRef.current = true;
                  setSamplesChoice('1');
                }
              } else {
                if (demoSandboxRef.current && preDemoSnapshotRef.current) {
                  preDemoSnapshotRef.current.samplesChoice = null;
                  preDemoSnapshotRef.current.samplesAutoHidden = false;
                } else {
                  samplesAutoHiddenRef.current = false;
                  setSamplesChoice(null);
                }
              }
            }
            syncStoreOverrides();
          } else if (preMutationUiRef.current) {
            const snap = preMutationUiRef.current;
            const restoredSamplesChoice =
              snap.hideSamples?.samplesChoice === null && liveAutoHidden
                ? '1'
                : snap.hideSamples?.samplesChoice;
            const restoredSamplesAuto =
              snap.hideSamples?.samplesChoice === null && liveAutoHidden
                ? true
                : snap.hideSamples?.samplesAutoHidden;
            if (demoSandboxRef.current && preDemoSnapshotRef.current) {
              if (target.theme !== undefined && snap.theme !== undefined) {
                preDemoSnapshotRef.current.theme = snap.theme;
              }
              if (
                target.hideSamples !== undefined &&
                snap.hideSamples !== undefined &&
                restoredSamplesChoice !== undefined &&
                restoredSamplesAuto !== undefined
              ) {
                preDemoSnapshotRef.current.samplesChoice = restoredSamplesChoice;
                preDemoSnapshotRef.current.samplesAutoHidden = restoredSamplesAuto;
              }
              syncStoreOverrides();
            } else {
              if (target.theme !== undefined && snap.theme !== undefined) {
                setThemeState(snap.theme);
              }
              if (
                target.hideSamples !== undefined &&
                snap.hideSamples !== undefined &&
                restoredSamplesChoice !== undefined &&
                restoredSamplesAuto !== undefined
              ) {
                samplesAutoHiddenRef.current = restoredSamplesAuto;
                setSamplesChoice(restoredSamplesChoice);
              }
              syncStoreOverrides();
            }
            clearPreMutationUiFields(target);
          } else {
            syncStoreOverrides();
          }
        };

        // If a newer flush generation superseded this loop (via read-only transition or epoch switch),
        // never touch the newer loop's queue/waiters or wipe newer rollback snapshots.
        if (activeFlushTokenRef.current !== myFlushToken) {
          const absorbedByReadonly = batchReadonlyGen !== readonlyGenRef.current;
          if (
            !absorbedByReadonly &&
            !prefsPersistenceUnsupportedRef.current &&
            !acceptedByCurrentEpoch
          ) {
            const activeNewer = activeInFlightPatch();
            const newerPending =
              activeNewer && queuedPatchRef.current
                ? mergeUiPreferencePatches(activeNewer, queuedPatchRef.current)
                : (activeNewer ?? queuedPatchRef.current);
            const staleFields = subtractSupersededFields(batch, newerPending);
            if (staleFields) {
              restoreUiStateForFailedFields(staleFields);
              if (staleFields.hideSamples !== undefined) {
                preBatchSamplesAutoRef.current = null;
              }
            }
          }
          for (const resolve of batchWaiters) resolve(ok);
          break;
        }

        if (ok) {
          if (
            !unsupported &&
            !prefsPersistenceUnsupportedRef.current &&
            batchReadonlyGen === readonlyGenRef.current
          ) {
            if (acceptedByCurrentEpoch && serverPrefsRef.current) {
              applyEffectivePreferences(serverPrefsRef.current, {
                uiOnly: !putUpdatedServerState,
                serverEpoch: serverEpochRef.current,
                serverRev: serverRevRef.current,
                watermarkWasReadable: putWatermarkWasReadable,
              });
              if (putSupersededCatchupKey) {
                scheduleBoundedStaleCatchup(putSupersededCatchupKey);
              }
            } else if (!acceptedByCurrentEpoch) {
              // Stale 200 PUT from superseded epoch A -> restore only non-superseded UI fields
              // without rewriting shared localStorage with an older server snapshot.
              const staleFields = subtractSupersededFields(batch, queuedPatchRef.current);
              if (staleFields) {
                restoreUiStateForFailedFields(staleFields);
                if (staleFields.hideSamples !== undefined) {
                  preBatchSamplesAutoRef.current = null;
                }
              }
            }
          }
          for (const resolve of batchWaiters) resolve(true);
          continue;
        }

        for (const resolve of batchWaiters) resolve(false);
        // If read-only mode activated while this PUT was in flight, never roll back accepted edits
        // and never clear rollback snapshots that may belong to a newer post-recovery edit.
        if (prefsPersistenceUnsupportedRef.current || batchReadonlyGen !== readonlyGenRef.current) {
          continue;
        }
        if (putSupersededCatchupKey) {
          scheduleBoundedStaleCatchup(putSupersededCatchupKey);
        }

        if (authRedirected) {
          const epochMovedOn =
            batchStartEpoch !== null &&
            serverEpochRef.current !== null &&
            batchStartEpoch !== serverEpochRef.current;
          if (!authWasCurrent || epochMovedOn) {
            // Delayed 401 (from a superseded epoch or before a newer 200 GET/PUT on the same
            // epoch): restore ONLY non-superseded UI fields from this obsolete batch and keep
            // flushing any newer queued writes.
            const staleFields = subtractSupersededFields(batch, queuedPatchRef.current);
            if (staleFields) {
              restoreUiStateForFailedFields(staleFields);
              if (staleFields.hideSamples !== undefined) {
                preBatchSamplesAutoRef.current = null;
              }
            }
            continue;
          }
          const remainingPatch = queuedPatchRef.current as UpdateUiPreferencesInput | null;
          const remaining = prefsWaitersRef.current;
          prefsWaitersRef.current = [];
          queuedPatchRef.current = null;
          const rejected = remainingPatch ? mergeUiPreferencePatches(batch, remainingPatch) : batch;
          restoreUiStateForFailedFields(rejected);
          preMutationUiRef.current = null;
          preBatchSamplesAutoRef.current = null;
          syncStoreOverrides();
          for (const resolve of remaining) resolve(false);
          break;
        }

        // Surface failure & roll back ONLY non-superseded failed fields so queued changes keep
        // both their optimistic UI overlays and their own pre-mutation UI snapshots intact.
        const failedFields = subtractSupersededFields(batch, queuedPatchRef.current);
        if (failedFields) {
          pushToastRef.current('Could not save setting — restored workspace state', 'info');
          restoreUiStateForFailedFields(failedFields);
          if (failedFields.hideSamples !== undefined) {
            preBatchSamplesAutoRef.current = null;
          }
          if (!queuedPatchRef.current) {
            preMutationUiRef.current = null;
            preBatchSamplesAutoRef.current = null;
          }
          void refreshUiPreferencesRef.current(undefined, true);
        }
      }
    } finally {
      if (activeFlushTokenRef.current === myFlushToken) {
        flushingPrefsRef.current = false;
      }
      syncStoreOverrides();
    }
  }, [
    acceptServerEpoch,
    activeInFlightPatch,
    applyEffectivePreferences,
    canMarkReadonlyOnPut,
    catchUpIfSharedWatermarkAhead,
    clearPreMutationUiFields,
    enterReadonlyMode,
    hasPendingLegacyMigration,
    runMigrationIfNeeded,
    scheduleBoundedStaleCatchup,
    shouldRedirectOn401,
    syncStoreOverrides,
    writeOwnedReadonlyPrefsEpoch,
  ]);
  flushPendingPreferencesRef.current = flushPendingPreferences;

  const updateUiPreferences = useCallback(
    (
      patch: UpdateUiPreferencesInput,
      opts?: { onLocalApplied?: (localPersisted: boolean) => void },
    ): Promise<boolean> => {
      if (!mountedRef.current) return Promise.resolve(false);
      const checked = UpdateUiPreferencesInputSchema.safeParse(patch);
      if (!checked.success) return Promise.resolve(false);

      // 1. Demo sandbox: pure in-memory demo overrides, never touches localStorage or server.
      if (demoSandboxRef.current) {
        if (checked.data.theme !== undefined) setThemeState(checked.data.theme);
        if (checked.data.hideSamples !== undefined) {
          samplesAutoHiddenRef.current = false;
          setSamplesChoice(
            checked.data.hideSamples === null ? null : checked.data.hideSamples ? '1' : '0',
          );
        }
        const curDemo = demoOverridesRef.current ?? {
          plugins: getPluginPrefs(),
          alerts: (() => {
            const a = getAlertPrefs();
            return { screenEnabled: a.screenEnabled, position: a.position };
          })(),
          sidebarPinned: getSidebarPinned(),
        };
        if (checked.data.plugins) {
          curDemo.plugins = {
            bookmarks: checked.data.plugins.bookmarks ?? curDemo.plugins.bookmarks,
            calendar: checked.data.plugins.calendar ?? curDemo.plugins.calendar,
          };
        }
        if (
          checked.data.screenAlertsEnabled !== undefined ||
          checked.data.alertPosition !== undefined
        ) {
          curDemo.alerts = {
            screenEnabled: checked.data.screenAlertsEnabled ?? curDemo.alerts.screenEnabled,
            position: checked.data.alertPosition ?? curDemo.alerts.position,
          };
        }
        if (checked.data.sidebarPinned !== undefined) {
          curDemo.sidebarPinned = checked.data.sidebarPinned;
        }
        demoOverridesRef.current = curDemo;
        syncStoreOverrides();
        opts?.onLocalApplied?.(true);
        return Promise.resolve(true);
      }

      // 2. Offline or confirmed read-only mode: persist directly to browser storage & base stores.
      if (modeRef.current !== 'server' || prefsPersistenceUnsupportedRef.current) {
        const localPersisted = persistPatchLocally(checked.data);
        opts?.onLocalApplied?.(localPersisted);
        if (modeRef.current === 'server' && prefsPersistenceUnsupportedRef.current) {
          recordReadonlyLocalEdit(checked.data);
          preMutationUiRef.current = null;
          preBatchSamplesAutoRef.current = null;
        }
        return Promise.resolve(true);
      }

      // 3. Writable server mode: update ONLY React state + in-memory store overrides optimistically;
      //    never write unconfirmed edits into localStorage until the server confirms 200 (or 501).
      if (checked.data.hideSamples !== undefined && preBatchSamplesAutoRef.current === null) {
        preBatchSamplesAutoRef.current = samplesAutoHiddenRef.current;
      }
      if (serverPrefsRef.current === null) {
        capturePreMutationUiForPatch(checked.data);
      }
      if (checked.data.theme !== undefined) setThemeState(checked.data.theme);
      if (checked.data.hideSamples !== undefined) {
        samplesAutoHiddenRef.current = false;
        setSamplesChoice(
          checked.data.hideSamples === null ? null : checked.data.hideSamples ? '1' : '0',
        );
      }
      queuedPatchRef.current = queuedPatchRef.current
        ? mergeUiPreferencePatches(queuedPatchRef.current, checked.data)
        : checked.data;
      syncStoreOverrides();
      opts?.onLocalApplied?.(true);
      return new Promise<boolean>((resolve) => {
        prefsWaitersRef.current.push(resolve);
        void flushPendingPreferences();
      });
    },
    [
      capturePreMutationUiForPatch,
      flushPendingPreferences,
      persistPatchLocally,
      recordReadonlyLocalEdit,
      syncStoreOverrides,
    ],
  );

  const setSamplesHidden = useCallback(
    (hidden: boolean) => {
      void updateUiPreferences({ hideSamples: hidden });
    },
    [updateUiPreferences],
  );
  const ownProjectCount = useMemo(
    () => data.projects.filter((p) => !p.isSample).length,
    [data.projects],
  );
  // With no project of their own, samples stay out of the way unless asked for.
  const samplesHidden = samplesChoice === '1' || (samplesChoice === null && ownProjectCount === 0);
  const samplesHiddenRef = useRef(samplesHidden);
  samplesHiddenRef.current = samplesHidden;

  const [liveAlerts, setLiveAlerts] = useState<LiveAlert[]>([]);
  const [previewAlert, setPreviewAlert] = useState<LiveAlert | null>(null);
  const prevLiveDataRef = useRef<WorkspaceData | null>(null);
  const seenAlertKeysRef = useRef<Set<string>>(new Set());
  const pendingReopenDecisionIdsRef = useRef<Set<string>>(new Set());
  const toastTimersRef = useRef<Set<number>>(new Set());

  const markLocalReopenDecision = useCallback((decisionId: string) => {
    pendingReopenDecisionIdsRef.current.add(decisionId);
    recordOwnerReopenedDecision(decisionId);
  }, []);

  const clearLocalReopenDecision = useCallback((decisionId: string) => {
    pendingReopenDecisionIdsRef.current.delete(decisionId);
    clearOwnerReopenedDecision(decisionId);
  }, []);

  const dismissLiveAlert = useCallback((id: string) => {
    setLiveAlerts((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const dismissPreviewAlert = useCallback(() => {
    setPreviewAlert(null);
  }, []);

  const clearLiveAlerts = useCallback(() => {
    setLiveAlerts([]);
    setPreviewAlert(null);
  }, []);

  const previewSeqRef = useRef(0);
  const previewLiveAlert = useCallback((positionLabel: string) => {
    if (!getAlertPrefs().screenEnabled) return;
    previewSeqRef.current += 1;
    const id = `preview-${Date.now()}-${previewSeqRef.current}`;
    // Kept separate from real liveAlerts so previewing a corner never evicts real alerts,
    // and dismiss-only (empty href) so clicking never redirects back to Settings.
    setPreviewAlert({
      id,
      dedupeKey: id,
      kind: 'report',
      eyebrow: 'Preview',
      title: 'Notifications will appear here',
      detail: positionLabel,
      href: '',
      createdAt: Date.now(),
      durationMs: 4_000,
    });
  }, []);

  useLayoutEffect(() => {
    // Runs strictly AFTER any replaced provider's layout cleanup and strictly BEFORE any mount effect.
    providerInstanceIdRef.current = ++nextWorkspaceProviderInstanceId;
    activeWorkspaceProviderInstanceId = providerInstanceIdRef.current;
    mountedRef.current = true;
    if (legacyPrefsRef.current === null) {
      legacyPrefsRef.current = captureExplicitLegacyLocalPrefs();
      legacyFieldBaselinesRef.current = captureAllMigrationBaselines();
    }
    const onPrefStorage = (ev: StorageEvent) => {
      if (ev.key === SHARED_PREFS_SERVER_REV_KEY) {
        if (!demoSandboxRef.current) catchUpIfSharedWatermarkAhead();
        return;
      }
      if (
        ev.key === null ||
        ev.key === THEME_KEY ||
        ev.key === THEME_REV_KEY ||
        ev.key === HIDE_SAMPLES_KEY ||
        ev.key === HIDE_SAMPLES_REV_KEY ||
        ev.key === HIDE_SAMPLES_AUTO_KEY ||
        ev.key === ALERT_PREFS_KEY ||
        ev.key === 'pharos-v2-alert-prefs-rev' ||
        ev.key === SIDEBAR_PINNED_KEY ||
        ev.key === 'pharos-v2-sidebar-pinned-rev' ||
        ev.key === PLUGIN_PREFS_KEY ||
        ev.key.startsWith(PLUGIN_KEY_PREFIX) ||
        ev.key.startsWith('pharos-v2-plugin-rev:')
      ) {
        const keysToCheck: MigrationFieldKey[] = [];
        if (ev.key === null) {
          keysToCheck.push(
            'theme',
            'hideSamples',
            'screenAlertsEnabled',
            'alertPosition',
            'sidebarPinned',
            'plugin:bookmarks',
            'plugin:calendar',
          );
        } else if (ev.key === THEME_KEY || ev.key === THEME_REV_KEY) {
          keysToCheck.push('theme');
        } else if (
          ev.key === HIDE_SAMPLES_KEY ||
          ev.key === HIDE_SAMPLES_REV_KEY ||
          ev.key === HIDE_SAMPLES_AUTO_KEY
        ) {
          keysToCheck.push('hideSamples');
        } else if (ev.key === SIDEBAR_PINNED_KEY || ev.key === 'pharos-v2-sidebar-pinned-rev') {
          keysToCheck.push('sidebarPinned');
        } else if (ev.key === PLUGIN_PREFS_KEY) {
          keysToCheck.push('plugin:bookmarks', 'plugin:calendar');
        } else if (
          ev.key === `${PLUGIN_KEY_PREFIX}bookmarks` ||
          ev.key === 'pharos-v2-plugin-rev:bookmarks'
        ) {
          keysToCheck.push('plugin:bookmarks');
        } else if (
          ev.key === `${PLUGIN_KEY_PREFIX}calendar` ||
          ev.key === 'pharos-v2-plugin-rev:calendar'
        ) {
          keysToCheck.push('plugin:calendar');
        } else if (ev.key === ALERT_PREFS_KEY || ev.key === 'pharos-v2-alert-prefs-rev') {
          keysToCheck.push('screenAlertsEnabled', 'alertPosition');
        }
        const pendingFailed = failedCacheWritesRef.current;
        for (const field of keysToCheck) {
          const isFailedTarget = Boolean(pendingFailed?.targets.has(field));
          const isBlockedServerField = blockedServerCacheFieldsRef.current.has(field);
          const hasUnreadableAccepted = Boolean(lastAcceptedBaselinesRef.current[field]?.unreadable);
          if (!isFailedTarget && !isBlockedServerField && !hasUnreadableAccepted) continue;
          const base = isFailedTarget
            ? pendingFailed!.baselines[field]
            : lastAcceptedBaselinesRef.current[field];
          const live = readMigrationFieldStorageSnapshot(field);
          const isAlertField = field === 'screenAlertsEnabled' || field === 'alertPosition';
          if (live.unreadable) {
            // While storage is still unreadable, never clear the in-memory fallback (so UI keeps
            // showing its current value). If the StorageEvent carries concrete value evidence of a
            // cross-tab edit, drop it from retry targets now and defer clearing until reads recover.
            const hasConcreteEdit =
              ev.key !== null &&
              (ev.oldValue !== null || ev.newValue !== null) &&
              (!isAlertField ||
                didAlertEventValuesChangeField(
                  ev,
                  field === 'screenAlertsEnabled' ? 'screenEnabled' : 'position',
                ));
            if (hasConcreteEdit) {
              if (isFailedTarget) {
                pendingFailed!.targets.delete(field);
                delete pendingFailed!.baselines[field];
              }
              const parsedDeferred = parseDeferredCrossTabValue(ev, field);
              const existingDeferred = deferredCrossTabDropRef.current.get(field);
              const isRevOnlyKey =
                ev.key === THEME_REV_KEY ||
                ev.key === HIDE_SAMPLES_REV_KEY ||
                ev.key === 'pharos-v2-sidebar-pinned-rev' ||
                ev.key === 'pharos-v2-alert-prefs-rev' ||
                Boolean(ev.key && ev.key.startsWith('pharos-v2-plugin-rev:'));
              const isAutoKeyRemoval = ev.key === HIDE_SAMPLES_AUTO_KEY && ev.newValue !== '1';
              if (
                parsedDeferred.hasValue ||
                !existingDeferred?.hasValue ||
                (!isRevOnlyKey && !isAutoKeyRemoval)
              ) {
                deferredCrossTabDropRef.current.set(field, parsedDeferred);
              }
              if (field === 'screenAlertsEnabled') {
                deferClearDirtyAlertMemoryField('screenEnabled');
              } else if (field === 'alertPosition') {
                deferClearDirtyAlertMemoryField('position');
              }
            }
            continue;
          }
          let dropField = isFailedTarget ? hasCacheFieldChangedSinceFailure(field, base) : false;
          if (!dropField && (!base || base.unreadable)) {
            if (isAlertField && ev.key !== null) {
              const alertKey = field === 'screenAlertsEnabled' ? 'screenEnabled' : 'position';
              dropField =
                didAlertStorageEventTouchField(ev, alertKey, live) ||
                Boolean(base?.wasStoreBlocked && !isMigrationFieldStillStoreBlocked(field));
            } else {
              dropField = true;
            }
          }
          if (dropField) {
            deferredCrossTabDropRef.current.delete(field);
            if (isFailedTarget) {
              pendingFailed!.targets.delete(field);
              delete pendingFailed!.baselines[field];
            }
            if (isFailedTarget || isBlockedServerField) {
              blockedServerCacheFieldsRef.current.delete(field);
              if (field === 'plugin:bookmarks') {
                clearPluginMemoryFallback(['bookmarks']);
              } else if (field === 'plugin:calendar') {
                clearPluginMemoryFallback(['calendar']);
              } else if (field === 'sidebarPinned') {
                clearSidebarMemoryFallback();
              } else if (field === 'screenAlertsEnabled') {
                clearDirtyAlertMemoryField('screenEnabled');
              } else if (field === 'alertPosition') {
                clearDirtyAlertMemoryField('position');
              }
            }
            if (hasUnreadableAccepted) {
              lastAcceptedBaselinesRef.current = {
                ...lastAcceptedBaselinesRef.current,
                [field]: {
                  ...lastAcceptedBaselinesRef.current[field]!,
                  wasStoreBlocked: true,
                },
              };
            }
            if (
              (isFailedTarget || isBlockedServerField) &&
              legacyPrefsRef.current !== null &&
              legacyFieldBaselinesRef.current[field]
            ) {
              legacyFieldBaselinesRef.current = {
                ...legacyFieldBaselinesRef.current,
                [field]: {
                  ...legacyFieldBaselinesRef.current[field]!,
                  wasStoreBlocked: true,
                },
              };
            }
          }
        }
        if (pendingFailed && pendingFailed.targets.size === 0) {
          failedCacheWritesRef.current = null;
        }
        reconcileLegacyPrefsWithLiveStorage();
        if (
          !demoSandboxRef.current &&
          (ev.key === null ||
            ev.key === HIDE_SAMPLES_KEY ||
            ev.key === HIDE_SAMPLES_REV_KEY ||
            ev.key === HIDE_SAMPLES_AUTO_KEY) &&
          activeInFlightPatch()?.hideSamples === undefined &&
          queuedPatchRef.current?.hideSamples === undefined
        ) {
          try {
            const raw = window.localStorage.getItem(HIDE_SAMPLES_KEY);
            const isAuto = window.localStorage.getItem(HIDE_SAMPLES_AUTO_KEY) === '1';
            const liveHideSamples: boolean | null =
              raw === '1' && !isAuto ? true : raw === '0' ? false : null;
            const blockedPendingHide =
              blockedServerCacheFieldsRef.current.has('hideSamples') ||
              (legacyPrefsRef.current !== null &&
                legacyPrefsRef.current.hideSamples !== undefined &&
                legacyPrefsRef.current.hideSamples !== liveHideSamples);
            if (!blockedPendingHide) {
              if (raw === '1' && isAuto) {
                samplesAutoHiddenRef.current = true;
                setSamplesChoice('1');
              } else if (raw === '1' || raw === '0') {
                samplesAutoHiddenRef.current = false;
                setSamplesChoice(raw);
              } else if (raw === null) {
                samplesAutoHiddenRef.current = false;
                setSamplesChoice(null);
              }
            }
          } catch {
            // Ignore storage errors
          }
        }
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', onPrefStorage);
    }
    const timers = toastTimersRef.current;
    const catchupTimers = catchupTimersRef.current;
    const catchupControllers = catchupAbortControllersRef.current;
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('storage', onPrefStorage);
      }
      mountedRef.current = false;
      demoOverridesRef.current = null;
      for (const timer of timers) {
        if (typeof window !== 'undefined') window.clearTimeout(timer);
      }
      timers.clear();
      for (const timer of catchupTimers) {
        if (typeof window !== 'undefined') window.clearTimeout(timer);
      }
      catchupTimers.clear();
      for (const ctrl of catchupControllers) ctrl.abort();
      catchupControllers.clear();
      // Always release module-level store overrides on provider unmount.
      // Because optimistic writable-server edits never mutate localStorage before confirmation,
      // unmount cleanup needs zero storage writes and can never clobber cross-tab or replacement state.
      releaseActiveFlushLoop();
      setPluginPrefsOverride(null);
      setAlertPrefsOverride(null);
      setSidebarPinnedOverride(null);
      const queuedWaiters = prefsWaitersRef.current;
      queuedPatchRef.current = null;
      prefsWaitersRef.current = [];
      const queuedResult = prefsPersistenceUnsupportedRef.current;
      for (const resolve of queuedWaiters) resolve(queuedResult);
    };
  }, [activeInFlightPatch, catchUpIfSharedWatermarkAhead, reconcileLegacyPrefsWithLiveStorage]);

  const setDemoSandbox = useCallback(
    (active: boolean) => {
      if (active) {
        if (!demoSandboxRef.current) {
          const curAlerts = getAlertPrefs();
          preDemoSnapshotRef.current = {
            data: dataRef.current,
            samplesChoice: samplesChoiceRef.current,
            samplesAutoHidden: samplesAutoHiddenRef.current,
            theme: themeRef.current,
            agentConnectedAt: agentConnectedAtRef.current,
            agentClient: agentClientRef.current,
            localAgents: localAgentsRef.current,
          };
          // Seed an isolated override layer for demo mode so live-tab storage events never bleed in
          // and demo edits never touch localStorage or pre-demo session memory fallbacks.
          demoOverridesRef.current = {
            plugins: getPluginPrefs(),
            alerts: { screenEnabled: curAlerts.screenEnabled, position: curAlerts.position },
            sidebarPinned: getSidebarPinned(),
          };
          serverPrefsDirtyDuringDemoRef.current = false;
          demoEntryWatermarkRef.current = readSharedServerPrefsWatermark();
        }
        demoSandboxRef.current = true;
        modeRef.current = 'offline';
        syncStoreOverrides();
        setDemoSandboxState(true);
        setLiveAlerts([]);
        return;
      }
      const snap = preDemoSnapshotRef.current;
      preDemoSnapshotRef.current = null;
      if (snap) {
        setData(snap.data);
        samplesAutoHiddenRef.current = snap.samplesAutoHidden;
        setSamplesChoice(snap.samplesChoice);
        setThemeState(snap.theme);
        setAgentConnectedAt(snap.agentConnectedAt);
        setAgentClient(snap.agentClient);
        setLocalAgents(snap.localAgents);
      }
      // Drop ONLY the demo override layer (preserving untouched localStorage AND pre-demo session memory).
      demoOverridesRef.current = null;
      demoSandboxRef.current = false;
      modeRef.current = connectionModeRef.current;
      syncStoreOverrides();
      setDemoSandboxState(false);
      setLiveAlerts([]);
      if (connectionModeRef.current === 'server') {
        if (!prefsPersistenceUnsupportedRef.current) {
          if (serverPrefsRef.current) {
            const demoWatermarkCheck = isResponseSupersededBySharedWatermark({
              reqWatermark: demoEntryWatermarkRef.current,
              reqEpoch: serverEpochRef.current,
              adoptedWatermarkSeq: epochAdoptedAtWatermarkSeqRef.current,
              confirmedWatermarkEpoch: confirmedWatermarkEpochRef.current,
              supersededEpochs: supersededEpochsRef.current,
              respEpoch: serverEpochRef.current,
              respRev: serverRevRef.current,
            });
            if (demoWatermarkCheck.confirmedLiveSeq !== undefined) {
              epochAdoptedAtWatermarkSeqRef.current = Math.max(
                epochAdoptedAtWatermarkSeqRef.current,
                demoWatermarkCheck.confirmedLiveSeq,
              );
            }
            applyEffectivePreferences(serverPrefsRef.current, {
              uiOnly: !serverPrefsDirtyDuringDemoRef.current || demoWatermarkCheck.superseded,
              serverEpoch: serverEpochRef.current,
              serverRev: serverRevRef.current,
            });
          }
          setPrefsHydratedOk(false);
          void refreshUiPreferencesRef.current(undefined, true);
        } else {
          catchUpIfSharedWatermarkAhead();
        }
      }
    },
    [applyEffectivePreferences, catchUpIfSharedWatermarkAhead, syncStoreOverrides],
  );
  const setSimulatedAgentConnection = useCallback((at: string | null, client: string | null) => {
    setAgentConnectedAt(at);
    setAgentClient(client);
  }, []);
  const setSimulatedLocalAgents = useCallback((info: LocalAgentSetupInfo) => {
    setLocalAgents(info);
  }, []);
  const [connectionMode, setConnectionMode] = useState<ConnectionMode>(
    initialConnectionMode ?? 'offline',
  );
  const [hydrating, setHydrating] = useState(!isTest);
  const [sseConnected, setSseConnected] = useState(false);
  const [revision, setRevision] = useState(0);
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [mentionGroups, setMentionGroups] = useState<MentionGroup[]>(() => {
    try {
      const raw = window.localStorage.getItem('pharos-v2-mention-groups');
      if (!raw) return [];
      const parsed = UpdateMentionGroupsInputSchema.safeParse({ groups: JSON.parse(raw) });
      return parsed.success ? parsed.data.groups : [];
    } catch {
      return [];
    }
  });
  const mentionGroupsRef = useRef<MentionGroup[]>(mentionGroups);
  mentionGroupsRef.current = mentionGroups;
  const [mentionGroupsLoaded, setMentionGroupsLoaded] = useState<boolean>(
    initialMentionGroupsLoaded ?? isTest,
  );
  const mentionGroupsLoadedRef = useRef<boolean>(mentionGroupsLoaded);
  mentionGroupsLoadedRef.current = mentionGroupsLoaded;
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());

  // Marks a server write as in progress so its button can show the working sign until it lands.
  const track = useCallback((key: string, work: Promise<unknown>) => {
    setPending((prev) => new Set(prev).add(key));
    void work
      .catch(() => undefined)
      .finally(() => {
        setPending((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      });
  }, []);
  const isPending = useCallback((key: string) => pending.has(key), [pending]);

  const connectionModeRef = useRef<ConnectionMode>(connectionMode);
  connectionModeRef.current = connectionMode;
  const modeRef = useRef<ConnectionMode>(connectionMode);
  modeRef.current = demoSandbox ? 'offline' : connectionMode;

  const MAX_CLIENT_DOC_HTML_CACHE = 24;
  interface CachedDocHtmlEntry {
    version: string;
    updatedAt: string;
    htmlHash?: string;
    html: string;
    sectionTitles?: string[];
    hasBoard?: boolean;
    boardJson?: string;
  }
  const docHtmlCacheRef = useRef(new Map<string, CachedDocHtmlEntry>());
  const inFlightDocHtmlRef = useRef(new Map<string, Promise<string | null>>());
  const refreshSeqRef = useRef(0);
  const appliedRefreshSeqRef = useRef(0);

  // Synchronous canonical map of latest document version metadata ONLY (never retains
  // HTML bodies; updated immediately on workspace refresh & hydration before React 19 renders).
  const latestDocVersionsRef = useRef<Map<string, { updatedAt: string; htmlHash?: string }> | null>(
    null,
  );
  if (latestDocVersionsRef.current === null) {
    latestDocVersionsRef.current = new Map(
      data.documents.map((d) => [
        d.id,
        { updatedAt: d.updatedAt, ...(d.htmlHash ? { htmlHash: d.htmlHash } : {}) },
      ]),
    );
    for (const d of data.documents) {
      if (!d.htmlOmitted && d.html && docHtmlCacheRef.current.size < MAX_CLIENT_DOC_HTML_CACHE) {
        docHtmlCacheRef.current.set(d.id, {
          version: d.htmlHash ?? d.updatedAt,
          updatedAt: d.updatedAt,
          ...(d.htmlHash ? { htmlHash: d.htmlHash } : {}),
          html: d.html,
          ...(d.sectionTitles ? { sectionTitles: d.sectionTitles } : {}),
          ...(d.hasBoard ? { hasBoard: true } : {}),
          ...(d.boardJson !== undefined ? { boardJson: d.boardJson } : {}),
        });
      }
    }
  }

  const syncLatestDocs = useCallback((docs: readonly PharosDocument[]) => {
    latestDocVersionsRef.current = new Map(
      docs.map((d) => [
        d.id,
        { updatedAt: d.updatedAt, ...(d.htmlHash ? { htmlHash: d.htmlHash } : {}) },
      ]),
    );
  }, []);

  const setCachedDocHtml = useCallback((docId: string, entry: CachedDocHtmlEntry): void => {
    const cache = docHtmlCacheRef.current;
    cache.delete(docId);
    cache.set(docId, entry);
    while (cache.size > MAX_CLIENT_DOC_HTML_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }, []);

  const pushToast = useCallback((text: string, tone: 'ok' | 'info' = 'ok') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-2), { id, text, tone }]);
    const timer = window.setTimeout(() => {
      toastTimersRef.current.delete(timer);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3200);
    toastTimersRef.current.add(timer);
  }, []);

  pushToastRef.current = pushToast;

  const refreshUiPreferences = useCallback(
    async (signal?: AbortSignal, allowMigrate = false, catchupKey?: string): Promise<void> => {
      const reqSeq = ++prefsReqSeqRef.current;
      const reqEpoch = serverEpochRef.current;
      const { watermark: reqWatermark, unreadable: reqWatermarkUnreadable } =
        readSharedServerPrefsWatermarkStatus();
      let catchupTracked = Boolean(catchupKey);
      const releaseCatchupSlot = () => {
        if (!catchupTracked) return;
        catchupTracked = false;
        if (
          catchupKey &&
          staleCatchupRef.current.key === catchupKey &&
          staleCatchupRef.current.inFlight > 0
        ) {
          staleCatchupRef.current.inFlight -= 1;
        }
      };
      try {
        const res = await fetch('/api/settings/preferences', {
          headers: { Accept: 'application/json', 'X-Pharos-UI': '1' },
          cache: 'no-store',
          signal,
        });
        if (!mountedRef.current) return;
        if (res.status === 401) {
          if (shouldRedirectOn401(reqSeq, reqEpoch)) {
            await redirectIfLoginRequired(res, () => shouldRedirectOn401(reqSeq, reqEpoch));
          }
          return;
        }
        if (res.status === 404 || res.status === 501) {
          releaseCatchupSlot();
          const getRoCheck = isReadonlyResponseSupersededBySharedEpoch({
            reqWatermark,
            reqEpoch,
            currentEpoch: serverEpochRef.current,
            adoptedWatermarkSeq: epochAdoptedAtWatermarkSeqRef.current,
            currentServerRev: serverRevRef.current,
            supersededEpochs: supersededEpochsRef.current,
            respEpoch: null,
          });
          if (
            getRoCheck.movedDuringReq ||
            (getRoCheck.superseded && scheduleBoundedStaleCatchup(getRoCheck.liveKey))
          ) {
            if (getRoCheck.movedDuringReq) {
              scheduleBoundedStaleCatchup(getRoCheck.liveKey);
            }
            return;
          }
          if (
            reqSeq >=
            Math.max(
              lastSuccessPrefsGetReqSeqRef.current,
              lastSuccessPrefsPutReqSeqRef.current,
              epochAdoptedAtReqSeqRef.current,
              lastWritableObservedReqSeqRef.current,
            )
          ) {
            readonlyDetectedAtReqSeqRef.current = Math.max(
              readonlyDetectedAtReqSeqRef.current,
              reqSeq,
            );
            enterReadonlyMode(inFlightPatchRef.current);
            setPrefsHydratedOk(true);
          }
          return;
        }
        if (!res.ok) return;
        const json = (await res.json()) as {
          preferences?: unknown;
          persisted?: unknown;
          revision?: unknown;
          epoch?: unknown;
          writable?: unknown;
        };
        if (!mountedRef.current) return;
        const parsed = UiPreferencesSchema.safeParse(json?.preferences);
        if (!parsed.success) return;

        // Validate epoch ownership BEFORE changing capability flags or read-only markers so a
        // delayed response from an obsolete epoch can never disable a newer writable server.
        const prevEpoch = serverEpochRef.current;
        if (!acceptServerEpoch(json?.epoch, reqSeq, reqWatermark?.seq ?? 0)) {
          releaseCatchupSlot();
          catchUpIfSharedWatermarkAhead();
          return;
        }
        const epochChanged = prevEpoch !== serverEpochRef.current;
        const switchedToNewEpoch = epochChanged && prevEpoch !== null;
        const epochKey = typeof json?.epoch === 'string' && json.epoch ? json.epoch : '__default__';
        const storedReadonlyEpoch = readReadonlyPrefsEpoch();

        lastSuccessPrefsGetReqSeqRef.current = Math.max(
          lastSuccessPrefsGetReqSeqRef.current,
          reqSeq,
        );

        if (json?.writable === false) {
          releaseCatchupSlot();
          const respRev =
            typeof json?.revision === 'number' && Number.isFinite(json.revision)
              ? json.revision
              : undefined;
          const writableFalseRoCheck = isReadonlyResponseSupersededBySharedEpoch({
            reqWatermark,
            reqEpoch,
            currentEpoch: serverEpochRef.current,
            adoptedWatermarkSeq: epochAdoptedAtWatermarkSeqRef.current,
            currentServerRev: serverRevRef.current,
            supersededEpochs: supersededEpochsRef.current,
            respEpoch: serverEpochRef.current,
            respRev,
          });
          if (
            writableFalseRoCheck.movedDuringReq ||
            (writableFalseRoCheck.superseded &&
              scheduleBoundedStaleCatchup(writableFalseRoCheck.liveKey))
          ) {
            if (writableFalseRoCheck.movedDuringReq) {
              scheduleBoundedStaleCatchup(writableFalseRoCheck.liveKey);
            }
            return;
          }
          // Ignore a delayed same-epoch writable:false GET that started before a newer explicit writable response.
          if (!epochChanged && reqSeq < lastWritableObservedReqSeqRef.current) {
            return;
          }
          readonlyDetectedAtReqSeqRef.current = Math.max(
            readonlyDetectedAtReqSeqRef.current,
            reqSeq,
          );
          writeOwnedReadonlyPrefsEpoch(epochKey);
          enterReadonlyMode(inFlightPatchRef.current);
          setPrefsHydratedOk(true);
          return;
        }

        let recoveredFromReadonly = false;
        if (json?.writable === true) {
          const wasUnsupported = prefsPersistenceUnsupportedRef.current;
          if (wasUnsupported) {
            if (!switchedToNewEpoch && reqSeq < readonlyDetectedAtReqSeqRef.current) {
              return;
            }
            prefsPersistenceUnsupportedRef.current = false;
            recoveredFromReadonly = true;
            preMutationUiRef.current = null;
            preBatchSamplesAutoRef.current = null;
          }
          lastWritableObservedReqSeqRef.current = Math.max(
            lastWritableObservedReqSeqRef.current,
            reqSeq,
          );
          serverWritableRef.current = true;
          writeOwnedReadonlyPrefsEpoch(null);
        } else {
          if (epochChanged) {
            serverWritableRef.current = null;
          }
          if (storedReadonlyEpoch === epochKey) {
            enterReadonlyMode(inFlightPatchRef.current);
            setPrefsHydratedOk(true);
            return;
          }
          // Early 501 PUT happened before the initial GET resolved (either in this mount OR before
          // a page reload) -> bind the real epoch so browser-local choices stay protected.
          if (
            prevEpoch === null &&
            storedReadonlyEpoch === '__default__' &&
            epochKey !== '__default__'
          ) {
            writeOwnedReadonlyPrefsEpoch(epochKey);
            enterReadonlyMode(inFlightPatchRef.current);
            setPrefsHydratedOk(true);
            return;
          }
          if (prefsPersistenceUnsupportedRef.current) {
            // Recover automatically when reconnected to a new epoch OR when a newer 200 GET
            // completes after an older 404/501 GET (without a 501 PUT pinning this epoch).
            const newerThanUnsupportedGet =
              storedReadonlyEpoch !== '__default__' &&
              storedReadonlyEpoch !== epochKey &&
              reqSeq > readonlyDetectedAtReqSeqRef.current;
            if (switchedToNewEpoch || newerThanUnsupportedGet) {
              prefsPersistenceUnsupportedRef.current = false;
              recoveredFromReadonly = true;
              preMutationUiRef.current = null;
              preBatchSamplesAutoRef.current = null;
              writeOwnedReadonlyPrefsEpoch(null);
            } else {
              setPrefsHydratedOk(true);
              return;
            }
          }
        }

        const rev =
          typeof json?.revision === 'number' && Number.isFinite(json.revision)
            ? json.revision
            : json?.persisted === true
              ? Math.max(serverRevRef.current, 1)
              : 0;
        if (rev < serverRevRef.current) {
          releaseCatchupSlot();
          const staleRevCheck = isResponseSupersededBySharedWatermark({
            reqWatermark,
            reqEpoch,
            adoptedWatermarkSeq: epochAdoptedAtWatermarkSeqRef.current,
            confirmedWatermarkEpoch: confirmedWatermarkEpochRef.current,
            supersededEpochs: supersededEpochsRef.current,
            respEpoch: serverEpochRef.current,
            respRev: serverRevRef.current,
          });
          if (staleRevCheck.superseded) {
            scheduleBoundedStaleCatchup(staleRevCheck.liveKey);
          }
          return;
        }
        // Switching to a new writable epoch retires any obsolete in-flight overlay & hanging flush
        // loop from the superseded epoch so it can neither block new writes nor resurface if this
        // epoch later becomes read-only.
        if (switchedToNewEpoch) {
          lastPersistedServerKeyRef.current = '';
          failedCacheWritesRef.current = null;
          omittedMigrationFieldsRef.current = null;
          inFlightPatchRef.current = null;
          inFlightEpochRef.current = null;
          inFlightReadonlyGenRef.current = -1;
          releaseActiveFlushLoop();
          if (queuedPatchRef.current) {
            void flushPendingPreferencesRef.current();
          }
        }
        const getWatermarkCheck = isResponseSupersededBySharedWatermark({
          reqWatermark,
          reqEpoch,
          adoptedWatermarkSeq: epochAdoptedAtWatermarkSeqRef.current,
          confirmedWatermarkEpoch: confirmedWatermarkEpochRef.current,
          supersededEpochs: supersededEpochsRef.current,
          respEpoch: serverEpochRef.current,
          respRev: rev,
        });
        if (getWatermarkCheck.confirmedLiveSeq !== undefined) {
          epochAdoptedAtWatermarkSeqRef.current = Math.max(
            epochAdoptedAtWatermarkSeqRef.current,
            getWatermarkCheck.confirmedLiveSeq,
          );
        }
        const getSnapshotKey = `${serverEpochRef.current ?? ''}:${rev}:${JSON.stringify(parsed.data)}`;
        const sameServerSnapshot =
          !switchedToNewEpoch &&
          !recoveredFromReadonly &&
          lastPersistedServerKeyRef.current === getSnapshotKey &&
          !(
            failedCacheWritesRef.current?.key === getSnapshotKey &&
            failedCacheWritesRef.current.targets.size > 0
          );
        serverRevRef.current = rev;
        if (json?.persisted === true) {
          serverPersistedRef.current = true;
          serverPrefsRef.current = parsed.data;
          lastAcceptedServerPrefsRef.current = parsed.data;
          preMutationUiRef.current = null;
          migratedPrefsRef.current = true;
          legacyPrefsRef.current = null;
          legacyFieldBaselinesRef.current = {};
          applyEffectivePreferences(parsed.data, {
            uiOnly: sameServerSnapshot || getWatermarkCheck.superseded,
            serverEpoch: serverEpochRef.current,
            serverRev: rev,
            watermarkWasReadable: !reqWatermarkUnreadable,
          });
          setPrefsHydratedOk(true);
          releaseCatchupSlot();
          if (getWatermarkCheck.superseded) {
            scheduleBoundedStaleCatchup(getWatermarkCheck.liveKey);
          } else {
            staleCatchupRef.current = { key: '', count: 0, inFlight: 0 };
          }
          return;
        }
        if (getWatermarkCheck.superseded) {
          releaseCatchupSlot();
          scheduleBoundedStaleCatchup(getWatermarkCheck.liveKey);
          return;
        }
        // Unpersisted server row: never store blank defaults as rollback state over local/legacy values.
        serverPersistedRef.current = false;
        if (allowMigrate && hasPendingLegacyMigration() && !demoSandboxRef.current) {
          const migResult = await runMigrationIfNeeded(signal);
          if (!mountedRef.current) return;
          if (migResult === 'unsupported') {
            setPrefsHydratedOk(true);
            return;
          }
        }
        if (!prefsPersistenceUnsupportedRef.current && !hasPendingLegacyMigration()) {
          migratedPrefsRef.current = true;
        }
        if (allowMigrate || migratedPrefsRef.current || !hasPendingLegacyMigration()) {
          setPrefsHydratedOk(true);
        }
      } catch {
        // Leave prefsHydratedOk false on network/abort failure so auto-hide never clobbers server state
      } finally {
        releaseCatchupSlot();
      }
    },
    [
      acceptServerEpoch,
      applyEffectivePreferences,
      catchUpIfSharedWatermarkAhead,
      enterReadonlyMode,
      hasPendingLegacyMigration,
      releaseActiveFlushLoop,
      runMigrationIfNeeded,
      scheduleBoundedStaleCatchup,
      shouldRedirectOn401,
      writeOwnedReadonlyPrefsEpoch,
    ],
  );
  refreshUiPreferencesRef.current = refreshUiPreferences;

  const refreshMentionGroups = useCallback(async (signal?: AbortSignal): Promise<void> => {
    try {
      const res = await fetch('/api/settings/mention-groups', {
        headers: { Accept: 'application/json', 'X-Pharos-UI': '1' },
        cache: 'no-store',
        signal,
      });
      if (res.status === 401) {
        await redirectIfLoginRequired(res);
        return;
      }
      if (!res.ok) return;
      const json = (await res.json()) as { groups?: unknown };
      const parsed = UpdateMentionGroupsInputSchema.safeParse({ groups: json?.groups ?? [] });
      if (parsed.success) {
        setMentionGroups(parsed.data.groups);
        setMentionGroupsLoaded(true);
      }
    } catch {
      // Ignore fetch errors when offline or aborted
    }
  }, []);

  const refreshFromServer = useCallback(
    async (signal?: AbortSignal): Promise<boolean> => {
      const seq = ++refreshSeqRef.current;
      try {
        const res = await fetch('/api/workspace', {
          headers: { Accept: 'application/json', 'X-Pharos-UI': '1' },
          cache: 'no-store',
          signal,
        });
        if (res.status === 401) {
          await redirectIfLoginRequired(res);
          return false;
        }
        if (!res.ok) return false;
        const json: unknown = await res.json();
        const parsed = WorkspaceDataSchema.safeParse(json);
        if (!parsed.success) return false;
        // Ignore out-of-order older snapshots
        if (seq < appliedRefreshSeqRef.current) return false;
        appliedRefreshSeqRef.current = seq;

        const cache = docHtmlCacheRef.current;
        const liveIds = new Set(parsed.data.documents.map((d) => d.id));
        for (const cachedId of [...cache.keys()]) {
          if (!liveIds.has(cachedId)) cache.delete(cachedId);
        }

        // First reconcile cache entries against incoming snapshot metadata without allowing
        // an older in-flight workspace snapshot to clobber a newer hydrated document.
        for (const doc of parsed.data.documents) {
          const version = doc.htmlHash ?? doc.updatedAt;
          const hit = cache.get(doc.id);
          if (hit && doc.updatedAt < hit.updatedAt) {
            // Incoming snapshot is older than already-hydrated document: keep newer cached entry
            continue;
          }
          if (!doc.htmlOmitted && doc.html) {
            setCachedDocHtml(doc.id, {
              version,
              updatedAt: doc.updatedAt,
              ...(doc.htmlHash ? { htmlHash: doc.htmlHash } : {}),
              html: doc.html,
              ...(doc.sectionTitles ? { sectionTitles: doc.sectionTitles } : {}),
              ...(doc.hasBoard ? { hasBoard: true } : {}),
              ...(doc.boardJson !== undefined ? { boardJson: doc.boardJson } : {}),
            });
          } else if (hit && hit.version !== version) {
            cache.delete(doc.id);
          }
        }

        // Reconcile React documents strictly against bounded cache (<= MAX_CLIENT_DOC_HTML_CACHE)
        const hydratedDocs = parsed.data.documents.map((doc) => {
          const version = doc.htmlHash ?? doc.updatedAt;
          const hit = cache.get(doc.id);
          if (hit && doc.updatedAt < hit.updatedAt) {
            return {
              ...doc,
              html: hit.html,
              htmlOmitted: undefined,
              updatedAt: hit.updatedAt,
              htmlHash: hit.htmlHash,
              sectionTitles: hit.sectionTitles,
              hasBoard: hit.hasBoard,
              boardJson: hit.boardJson,
            };
          }
          if (hit && hit.version === version) {
            return { ...doc, html: hit.html, htmlOmitted: undefined };
          }
          if (!doc.htmlOmitted && doc.html) {
            return { ...doc, html: '', htmlOmitted: true };
          }
          return doc;
        });

        if (demoSandboxRef.current) {
          connectionModeRef.current = 'server';
          setConnectionMode('server');
          return true;
        }
        const nextSnapshot: WorkspaceData = { ...parsed.data, documents: hydratedDocs };
        const prevSnapshot = prevLiveDataRef.current;
        prevLiveDataRef.current = nextSnapshot;

        // Surface calm on-screen (or background browser) alerts only for live updates after
        // initial hydration, never on first load or when both channels are disabled.
        if (prevSnapshot) {
          const ignoredReopens = readOwnerReopenedDecisionIds();
          for (const id of pendingReopenDecisionIdsRef.current) ignoredReopens.add(id);
          // Clear pending in-tab reopen suppression only once the server snapshot confirms `open`
          for (const id of [...pendingReopenDecisionIdsRef.current]) {
            const dec = nextSnapshot.decisions.find((d) => d.id === id);
            if (dec?.status === 'open') {
              pendingReopenDecisionIdsRef.current.delete(id);
            }
          }

          const prefs = getAlertPrefs();
          if (prefs.screenEnabled || prefs.browserEnabled) {
            const incoming = detectWorkspaceAlerts(prevSnapshot, nextSnapshot, {
              samplesHidden: samplesHiddenRef.current,
              ignoreReopenDecisionIds: ignoredReopens,
              seenDedupeKeys: seenAlertKeysRef.current,
            });
            if (incoming.length > 0) {
              let batchKeysAdded = 0;
              for (const alert of incoming) {
                seenAlertKeysRef.current.add(alert.dedupeKey);
                batchKeysAdded += 1;
                if (alert.absorbedDedupeKeys) {
                  for (const key of alert.absorbedDedupeKeys) {
                    seenAlertKeysRef.current.add(key);
                    batchKeysAdded += 1;
                  }
                }
              }
              const maxSeenKeys = Math.max(500, batchKeysAdded);
              while (seenAlertKeysRef.current.size > maxSeenKeys) {
                const oldest = seenAlertKeysRef.current.values().next().value;
                if (!oldest) break;
                seenAlertKeysRef.current.delete(oldest);
              }
              setLiveAlerts((prev) => [...prev, ...incoming].slice(-MAX_VISIBLE_LIVE_ALERTS));
            }
          }
        }

        // Update synchronous ref BEFORE queuing React setData so same-batch
        // loadDocumentHtml responses immediately see the newer version.
        syncLatestDocs(hydratedDocs);
        setData(nextSnapshot);
        connectionModeRef.current = 'server';
        setConnectionMode('server');
        setRevision((r) => r + 1);
        return true;
      } catch {
        return false;
      }
    },
    [setCachedDocHtml, syncLatestDocs],
  );

  const loadDocumentHtml = useCallback(
    async (docId: string, retryOnStale = true): Promise<string | null> => {
      if (modeRef.current !== 'server') return null;
      const existingInFlight = inFlightDocHtmlRef.current.get(docId);
      if (existingInFlight) return existingInFlight;

      const isStaleAgainst = (
        current: { updatedAt: string; htmlHash?: string },
        hydrated: { updatedAt: string; htmlHash?: string },
      ): boolean =>
        hydrated.updatedAt < current.updatedAt ||
        (hydrated.updatedAt === current.updatedAt &&
          Boolean(current.htmlHash) &&
          Boolean(hydrated.htmlHash) &&
          current.htmlHash !== hydrated.htmlHash);

      let shouldRetryStale = false;
      const task = (async (): Promise<string | null> => {
        try {
          const res = await fetch(`/api/documents/${encodeURIComponent(docId)}`, {
            headers: { Accept: 'application/json' },
            cache: 'no-store',
          });
          if (!res.ok) return null;
          const body = (await res.json()) as { document?: unknown };
          const parsed = DocumentSchema.safeParse(body?.document);
          if (!parsed.success || !parsed.data.html) return null;
          const hydrated = parsed.data;
          const fetchedVersion = hydrated.htmlHash ?? hydrated.updatedAt;

          // Check synchronously against latestDocVersionsRef (updated immediately by
          // refreshFromServer, even inside the same React 19 batch before render).
          const latestCurrent = latestDocVersionsRef.current?.get(hydrated.id);
          if (!latestCurrent) return null;
          if (isStaleAgainst(latestCurrent, hydrated)) {
            shouldRetryStale = retryOnStale;
            return null;
          }

          setCachedDocHtml(hydrated.id, {
            version: fetchedVersion,
            updatedAt: hydrated.updatedAt,
            ...(hydrated.htmlHash ? { htmlHash: hydrated.htmlHash } : {}),
            html: hydrated.html,
            ...(hydrated.sectionTitles ? { sectionTitles: hydrated.sectionTitles } : {}),
            ...(hydrated.hasBoard ? { hasBoard: true } : {}),
            ...(hydrated.boardJson !== undefined ? { boardJson: hydrated.boardJson } : {}),
          });
          latestDocVersionsRef.current?.set(hydrated.id, {
            updatedAt: hydrated.updatedAt,
            ...(hydrated.htmlHash ? { htmlHash: hydrated.htmlHash } : {}),
          });

          // Snapshot allowed cache IDs OUTSIDE setData so the React state updater is
          // strictly pure (reads zero mutable refs, safe under React 19 StrictMode).
          const allowedHydratedIds = new Set(docHtmlCacheRef.current.keys());

          setData((prev) => {
            const current = prev.documents.find((d) => d.id === hydrated.id);
            const canApplyHydrated = Boolean(current) && !isStaleAgainst(current!, hydrated);

            let changed = false;
            const nextDocs = prev.documents.map((d) => {
              if (d.id === hydrated.id) {
                if (canApplyHydrated) {
                  changed = true;
                  return {
                    ...d,
                    html: hydrated.html,
                    htmlOmitted: undefined,
                    updatedAt: hydrated.updatedAt,
                    htmlHash: hydrated.htmlHash,
                    sectionTitles: hydrated.sectionTitles,
                    hasBoard: hydrated.hasBoard,
                    boardJson: hydrated.boardJson,
                  };
                }
                return d;
              }
              if (d.html && !allowedHydratedIds.has(d.id)) {
                changed = true;
                return { ...d, html: '', htmlOmitted: true };
              }
              return d;
            });
            return changed ? { ...prev, documents: nextDocs } : prev;
          });
          return hydrated.html;
        } catch {
          return null;
        } finally {
          inFlightDocHtmlRef.current.delete(docId);
        }
      })();

      inFlightDocHtmlRef.current.set(docId, task);
      const result = await task;
      if (result === null && shouldRetryStale) {
        return loadDocumentHtml(docId, false);
      }
      return result;
    },
    [setCachedDocHtml],
  );

  const readStateQueueRef = useRef(
    new Map<
      string,
      {
        seq: number;
        /** Every request not yet answered, in the order made. */
        pending: Set<Promise<void>>;
        /** Mark unread requests not yet answered. */
        unread: number;
        /** "Opened" requests waiting behind a Mark unread, not sent yet. */
        waiting: Set<AbortController>;
        /** Original read state captured before the first optimistic clear, preserved across retries. */
        rollbackSnapshot?: { at?: string; rev?: number };
      }
    >(),
  );
  const documentUnreadListenersRef = useRef(new Map<string, Set<() => void>>());

  const getReadStateQueue = useCallback((docId: string) => {
    const queues = readStateQueueRef.current;
    let entry = queues.get(docId);
    if (!entry) {
      entry = { seq: 0, pending: new Set(), unread: 0, waiting: new Set() };
      queues.set(docId, entry);
    }
    return entry;
  }, []);

  const subscribeDocumentUnread = useCallback((docId: string, listener: () => void) => {
    const map = documentUnreadListenersRef.current;
    let set = map.get(docId);
    if (!set) {
      set = new Set();
      map.set(docId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) map.delete(docId);
    };
  }, []);

  const handleRemoteDocumentUnread = useCallback(
    (docId: string) => {
      const q = getReadStateQueue(docId);
      // Supersede any in-flight local DELETE rollback or queued POST /seen for this report.
      q.seq += 1;
      q.rollbackSnapshot = undefined;
      for (const c of q.waiting) c.abort();
      q.waiting.clear();
      const listeners = documentUnreadListenersRef.current.get(docId);
      if (listeners) {
        for (const fn of [...listeners]) fn();
      }
    },
    [getReadStateQueue],
  );

  // Connect to live local M2 server & SSE stream when available (skipped in unit test mode)
  useEffect(() => {
    if (isTest) return;
    const controller = new AbortController();
    let closeStream: () => void = () => undefined;
    let active = true;

    const refreshAgentConnection = (signal?: AbortSignal) => {
      void fetch('/api/agent-connection', {
        headers: { Accept: 'application/json', 'X-Pharos-UI': '1' },
        cache: 'no-store',
        ...(signal ? { signal } : {}),
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((json: unknown) => {
          if (!active || demoSandboxRef.current || !json || typeof json !== 'object') return;
          const { lastConnectedAt: at, client } = json as {
            lastConnectedAt?: unknown;
            client?: unknown;
          };
          if (typeof at === 'string') {
            setAgentClient(typeof client === 'string' ? client : null);
            setAgentConnectedAt(at);
          }
        })
        .catch(() => undefined);
    };

    // Single-flight + trailing coalescer so rapid SSE update bursts never storm `/api/workspace`.
    let workspaceRefreshInFlight = false;
    let workspaceRefreshTrailing = false;
    const scheduleWorkspaceRefresh = () => {
      if (!active) return;
      if (workspaceRefreshInFlight) {
        workspaceRefreshTrailing = true;
        return;
      }
      workspaceRefreshInFlight = true;
      void refreshFromServer().finally(() => {
        workspaceRefreshInFlight = false;
        if (workspaceRefreshTrailing && active) {
          workspaceRefreshTrailing = false;
          scheduleWorkspaceRefresh();
        }
      });
    };

    // Fire optional agent discovery in parallel without ever blocking workspace render or SSE
    refreshAgentConnection(controller.signal);

    void fetch('/api/local-agents', {
      headers: { Accept: 'application/json', 'X-Pharos-UI': '1' },
      cache: 'no-store',
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: unknown) => {
        if (!active || demoSandboxRef.current) return;
        const parsed = parseLocalAgentSetupInfo(json);
        if (parsed) setLocalAgents(parsed);
      })
      .catch(() => undefined);

    void refreshFromServer(controller.signal).then((connected) => {
      if (!active) return;
      setHydrating(false);
      if (!connected) {
        setMentionGroupsLoaded(true);
        setPrefsHydratedOk(true);
        return;
      }
      void refreshMentionGroups(controller.signal);
      void refreshUiPreferences(controller.signal, true);
      if (typeof EventSource === 'undefined') return;
      let dropped = false;
      closeStream = openLiveStream({
        onConnected: () => {
          if (!active) return;
          setSseConnected(true);
          // Reconcile preferences (and retry legacy migration if first GET/PUT failed) on both
          // initial stream attach and reconnects; refresh full workspace & mention groups after a drop.
          void refreshUiPreferences(undefined, true);
          if (dropped) {
            scheduleWorkspaceRefresh();
            void refreshMentionGroups();
            syncReviewModeIfShown();
          }
          dropped = false;
        },
        onUpdate: (detail) => {
          if (!active) return;
          const reason = detail?.reason;
          if (reason === 'agent_connected') {
            refreshAgentConnection();
            return;
          }
          if (reason === 'mention_groups_updated') {
            void refreshMentionGroups();
            return;
          }
          if (reason === 'preferences_updated') {
            void refreshUiPreferences(undefined, true);
            return;
          }
          if (reason === 'review_mode_updated' && !detail?.syncPreferences) {
            syncReviewModeIfShown();
            return;
          }
          if (reason === 'document_read_state_updated' && detail?.entityId) {
            handleRemoteDocumentUnread(detail.entityId);
          }
          scheduleWorkspaceRefresh();
          if (reason === 'external_db_commit' || detail?.syncPreferences) {
            if (reason === 'external_db_commit') void refreshMentionGroups();
            // Both cases mean another Pharos process wrote to the workspace: the review policy
            // may be among what it changed, so a screen showing it reads the server again.
            syncReviewModeIfShown();
            void refreshUiPreferences(undefined, true);
          }
        },
        onDrop: () => {
          if (!active) return;
          dropped = true;
          setSseConnected(false);
          if (isSigningOut()) return;
          // Probe workspace once on drop so an expired/revoked session redirects cleanly instead of retrying forever.
          scheduleWorkspaceRefresh();
        },
      });
    });

    return () => {
      active = false;
      controller.abort();
      closeStream();
    };
  }, [handleRemoteDocumentUnread, isTest, refreshFromServer, refreshMentionGroups, refreshUiPreferences]);

  // Keep starter examples tucked away on a blank workspace locally without writing an
  // unsolicited server preference row (HIDE_SAMPLES_AUTO_KEY prevents migrating this auto value).
  useEffect(() => {
    if (!hydrating && prefsHydratedOk && !demoSandbox && samplesChoice === null && ownProjectCount === 0) {
      // Recheck live storage before auto-hiding so another tab's explicit choice ("Show examples"
      // or "Hide examples") recorded during delayed hydration is never overwritten.
      try {
        const raw = window.localStorage.getItem(HIDE_SAMPLES_KEY);
        const isAuto = window.localStorage.getItem(HIDE_SAMPLES_AUTO_KEY) === '1';
        if ((raw === '1' && !isAuto) || raw === '0') {
          samplesAutoHiddenRef.current = false;
          setSamplesChoice(raw);
          return;
        }
      } catch {
        // Ignore storage errors
      }
      samplesAutoHiddenRef.current = true;
      setSamplesChoice('1');
      try {
        window.localStorage.setItem(HIDE_SAMPLES_KEY, '1');
        window.localStorage.setItem(HIDE_SAMPLES_AUTO_KEY, '1');
      } catch {
        // Ignore storage errors
      }
    }
  }, [hydrating, prefsHydratedOk, demoSandbox, samplesChoice, ownProjectCount]);

  // Only the first screen needs it: ask the server when an agent last connected, on load,
  // on every live update, and on a slow timer (an agent over stdio sends no event).
  useEffect(() => {
    if (connectionMode !== 'server' || demoSandbox || agentConnectedAt || ownProjectCount > 0) return;
    let active = true;
    const check = () => {
      fetch('/api/agent-connection', { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .then((json: unknown) => {
          if (!active || demoSandboxRef.current || !json || typeof json !== 'object') return;
          const { lastConnectedAt: at, client } = json as {
            lastConnectedAt?: unknown;
            client?: unknown;
          };
          if (typeof at !== 'string') return;
          setAgentClient(typeof client === 'string' ? client : null);
          setAgentConnectedAt(at);
        })
        .catch(() => undefined);
    };
    check();
    const timer = window.setInterval(check, agentPollMs);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [connectionMode, demoSandbox, agentConnectedAt, revision, ownProjectCount, agentPollMs]);

  const refreshLocalAgents = useCallback(() => {
    if (connectionMode !== 'server' || demoSandboxRef.current) return;
    fetch('/api/local-agents', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: unknown) => {
        if (demoSandboxRef.current) return;
        const parsed = parseLocalAgentSetupInfo(json);
        if (parsed) setLocalAgents(parsed);
      })
      .catch(() => undefined);
  }, [connectionMode]);

  const connectLocalAgents = useCallback(
    async (agents?: string[]): Promise<boolean> => {
      if (demoSandboxRef.current) {
        const targets =
          agents && agents.length > 0
            ? agents
            : localAgents.detected.length > 0
              ? localAgents.detected
              : ['antigravity', 'claude', 'codex'];
        setLocalAgents({
          available: true,
          detected: targets,
          configured: targets,
        });
        setAgentClient(targets[0] ?? 'antigravity');
        setAgentConnectedAt(new Date().toISOString());
        pushToast('Agents connected');
        return true;
      }
      if (connectionMode !== 'server') return false;
      try {
        const res = await fetch('/api/local-agents/connect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(agents && agents.length > 0 ? { agents } : {}),
        });
        if (!res.ok) {
          pushToast('Could not connect local agents', 'info');
          return false;
        }
        const json: unknown = await res.json();
        const parsed = parseLocalAgentSetupInfo(json);
        if (parsed) setLocalAgents(parsed);
        pushToast('Local agents configured');
        return true;
      } catch {
        pushToast('Could not connect local agents', 'info');
        return false;
      }
    },
    [connectionMode, localAgents.detected, pushToast],
  );

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  useEffect(() => {
    if (connectionMode === 'server' || demoSandbox) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      // Ignore quota errors
    }
  }, [connectionMode, demoSandbox, data]);

  const today = useMemo(
    () => (connectionMode === 'server' ? new Date().toISOString().slice(0, 10) : REFERENCE_TODAY),
    [connectionMode],
  );

  const setTheme = useCallback(
    (next: ThemeMode) => {
      void updateUiPreferences({ theme: next });
    },
    [updateUiPreferences],
  );

  const toggleTheme = useCallback(() => {
    const next: ThemeMode = themeRef.current === 'dark' ? 'light' : 'dark';
    void updateUiPreferences({ theme: next });
  }, [updateUiPreferences]);

  const resetDemo = useCallback(() => {
    // Live SQLite DB cannot be wiped from the UI (gap_02); use `pnpm db:reset` CLI with automatic backup.
    if (modeRef.current === 'server') return;

    setPreviewFileId(null);
    docHtmlCacheRef.current.clear();
    syncLatestDocs(INITIAL_WORKSPACE.documents);
    setData(INITIAL_WORKSPACE);
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore
    }
    pushToast('Sample workspace reset', 'info');
  }, [pushToast, syncLatestDocs]);

  const getProject = useCallback(
    (id: string) => data.projects.find((p) => p.id === id),
    [data.projects],
  );
  const getFile = useCallback((id: string) => data.files.find((f) => f.id === id), [data.files]);
  const getDocument = useCallback(
    (id: string) => data.documents.find((d) => d.id === id),
    [data.documents],
  );

  const togglePinDocument = useCallback(
    (docId: string) => {
      setData((prev) => ({
        ...prev,
        documents: prev.documents.map((d) => (d.id === docId ? { ...d, pinned: !d.pinned } : d)),
      }));
      pushToast('Pinned state updated', 'info');
      if (modeRef.current === 'server') {
        track(
          `pin:${docId}`,
          fetch(`/api/documents/${encodeURIComponent(docId)}/pin`, { method: 'POST' }).then(() =>
            refreshFromServer(),
          ),
        );
      }
    },
    [pushToast, refreshFromServer, track],
  );

  const unpinDocuments = useCallback(
    async (docIds: readonly string[]) => {
      const unique = [...new Set(docIds)];
      if (unique.length === 0) return;
      const targetSet = new Set(unique);
      setData((prev) => ({
        ...prev,
        documents: prev.documents.map((d) =>
          targetSet.has(d.id) && d.pinned ? { ...d, pinned: false } : d,
        ),
      }));
      if (modeRef.current !== 'server') {
        pushToast(
          unique.length === 1 ? 'Report unpinned' : `Unpinned ${unique.length} reports`,
          'info',
        );
        return;
      }
      const work = (async () => {
        let failed = 0;
        const BATCH = 8;
        for (let i = 0; i < unique.length; i += BATCH) {
          const results = await Promise.allSettled(
            unique.slice(i, i + BATCH).map((id) =>
              fetch(`/api/documents/${encodeURIComponent(id)}/pin`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ pinned: false }),
              }),
            ),
          );
          for (const r of results) {
            if (r.status === 'rejected' || !r.value.ok) failed += 1;
          }
        }
        await refreshFromServer();
        if (failed > 0) {
          pushToast(`Could not unpin ${failed} ${failed === 1 ? 'report' : 'reports'}`, 'info');
        } else {
          pushToast(
            unique.length === 1 ? 'Report unpinned' : `Unpinned ${unique.length} reports`,
            'info',
          );
        }
      })();
      track('pin:bulk', work);
      await work;
    },
    [pushToast, refreshFromServer, track],
  );

  const answerDecision = useCallback(
    (decisionId: string, optionId: string, note?: string) => {
      const now = new Date().toISOString();
      const previousDecision = dataRef.current.decisions.find((d) => d.id === decisionId);
      setData((prev) => ({
        ...prev,
        decisions: prev.decisions.map((d): Decision =>
          d.id === decisionId
            ? {
                ...d,
                status: 'decided',
                chosenOptionId: optionId,
                decidedBy: 'owner',
                ownerNote: note?.trim() || undefined,
                updatedAt: now,
              }
            : d,
        ),
      }));
      const rollbackDecision = () => {
        if (!previousDecision) return;
        setData((prev) => ({
          ...prev,
          decisions: prev.decisions.map((d) => (d.id === decisionId ? previousDecision : d)),
        }));
      };
      if (modeRef.current === 'server') {
        track(
          `decision:${decisionId}`,
          fetch(`/api/decisions/${encodeURIComponent(decisionId)}/answer`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Pharos-UI': '1' },
            body: JSON.stringify({
              chosenOptionId: optionId,
              ownerNote: note?.trim() || undefined,
            }),
          })
            .then(async (res) => {
              if (res.status === 401) {
                const redirected = await redirectIfLoginRequired(res);
                if (redirected) return;
                pushToast('Session expired — please sign in again', 'info');
                if (!(await refreshFromServer())) rollbackDecision();
                return;
              }
              if (res.ok) {
                pushToast('Decision recorded');
                await refreshFromServer();
              } else {
                pushToast('Could not save decision — check connection', 'info');
                if (!(await refreshFromServer())) rollbackDecision();
              }
            })
            .catch(async () => {
              pushToast('Could not save decision — check connection', 'info');
              if (!(await refreshFromServer())) rollbackDecision();
            }),
        );
      } else {
        pushToast('Decision recorded');
      }
    },
    [pushToast, refreshFromServer, track],
  );

  const deferDecision = useCallback(
    (decisionId: string, note?: string) => {
      const now = new Date().toISOString();
      setData((prev) => ({
        ...prev,
        decisions: prev.decisions.map((d): Decision =>
          d.id === decisionId
            ? {
                ...d,
                status: 'deferred',
                chosenOptionId: undefined,
                decidedBy: 'owner',
                ownerNote: note?.trim() || undefined,
                updatedAt: now,
              }
            : d,
        ),
      }));
      pushToast('Decision deferred for later', 'info');
      if (modeRef.current === 'server') {
        track(
          `decision:${decisionId}`,
          fetch(`/api/decisions/${encodeURIComponent(decisionId)}/defer`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ownerNote: note?.trim() || undefined }),
          }).then(() => refreshFromServer()),
        );
      }
    },
    [pushToast, refreshFromServer, track],
  );

  const declineDecision = useCallback(
    (decisionId: string, note?: string) => {
      const now = new Date().toISOString();
      setData((prev) => ({
        ...prev,
        decisions: prev.decisions.map((d): Decision =>
          d.id === decisionId
            ? {
                ...d,
                status: 'declined',
                chosenOptionId: undefined,
                decidedBy: 'owner',
                ownerNote: note?.trim() || undefined,
                updatedAt: now,
              }
            : d,
        ),
      }));
      pushToast('Decision declined', 'info');
      if (modeRef.current === 'server') {
        track(
          `decision:${decisionId}`,
          fetch(`/api/decisions/${encodeURIComponent(decisionId)}/decline`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ownerNote: note?.trim() || undefined }),
          }).then(() => refreshFromServer()),
        );
      }
    },
    [pushToast, refreshFromServer, track],
  );

  const reopenDecision = useCallback(
    (decisionId: string) => {
      const now = new Date().toISOString();
      markLocalReopenDecision(decisionId);
      setData((prev) => ({
        ...prev,
        decisions: prev.decisions.map((d): Decision =>
          d.id === decisionId
            ? {
                ...d,
                status: 'open',
                chosenOptionId: undefined,
                decidedBy: undefined,
                updatedAt: now,
              }
            : d,
        ),
      }));
      pushToast('Decision reopened', 'info');
      if (modeRef.current === 'server') {
        track(
          `decision:${decisionId}`,
          fetch(`/api/decisions/${encodeURIComponent(decisionId)}/reopen`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
          })
            .then((res) => {
              if (!res.ok) {
                clearLocalReopenDecision(decisionId);
              } else {
                markLocalReopenDecision(decisionId);
              }
              return refreshFromServer();
            })
            .catch(() => {
              clearLocalReopenDecision(decisionId);
              return refreshFromServer();
            }),
        );
      }
    },
    [clearLocalReopenDecision, markLocalReopenDecision, pushToast, refreshFromServer, track],
  );

  const markProjectViewed = useCallback((projectId: string) => {
    const now = new Date().toISOString();
    setData((prev) => ({
      ...prev,
      projects: prev.projects.map((p) => (p.id === projectId ? { ...p, lastViewedAt: now } : p)),
    }));
    if (modeRef.current === 'server') {
      void fetch(`/api/projects/${encodeURIComponent(projectId)}/seen`, {
        method: 'POST',
        keepalive: true,
      }).catch(() => {});
    }
  }, []);

  // Read-state requests for one report are kept in order where order matters: "Mark unread"
  // (DELETE /seen) waits until every "opened" request (POST /seen) already on its way has been
  // answered, so a slow POST can never land on the server after it. An "opened" request made
  // while a Mark unread is pending waits behind it, and one still waiting is cancelled by a newer
  // Mark unread. Otherwise an "opened" request leaves at once (it may be the tab closing).
  // Each request gets a sequence number; only the newest may roll the screen back on failure.
  const enqueueReadState = useCallback(
    (docId: string, kind: 'seen' | 'unread', send: (signal: AbortSignal) => Promise<void>) => {
      const q = getReadStateQueue(docId);
      const seq = ++q.seq;
      if (kind === 'unread') {
        // Cancelling cannot take back a request the server already has, so only unsent ones
        for (const c of q.waiting) c.abort();
        q.waiting.clear();
      } else {
        q.rollbackSnapshot = undefined;
      }
      const controller = new AbortController();
      const run = async () => {
        q.waiting.delete(controller);
        if (controller.signal.aborted) return;
        try {
          await send(controller.signal);
        } catch {
          // Failures are handled inside `send`; later requests still go
        }
      };
      const before = [...q.pending];
      const mustWait = kind === 'unread' ? before.length > 0 : q.unread > 0;
      if (kind === 'unread') q.unread += 1;
      let task: Promise<void>;
      if (!mustWait) {
        // Sent in this same call, so a request made on pagehide still leaves before unload
        task = run();
      } else {
        if (kind === 'seen') q.waiting.add(controller);
        task = Promise.allSettled(before).then(run);
      }
      const done = task.finally(() => {
        q.pending.delete(done);
        if (kind === 'unread') q.unread -= 1;
      });
      q.pending.add(done);
      return { seq, isLatest: () => readStateQueueRef.current.get(docId)?.seq === seq };
    },
    [getReadStateQueue],
  );

  const markDocumentUnread = useCallback(
    (docId: string) => {
      const q = getReadStateQueue(docId);
      setData((prev) => ({
        ...prev,
        documents: prev.documents.map((d) => {
          if (d.id !== docId) return d;
          if (q.rollbackSnapshot === undefined && (d.lastViewedAt !== undefined || d.lastViewedRevision !== undefined)) {
            q.rollbackSnapshot = { at: d.lastViewedAt, rev: d.lastViewedRevision };
          }
          const { lastViewedAt: _at, lastViewedRevision: _rev, ...rest } = d;
          return rest;
        }),
      }));
      if (modeRef.current !== 'server' || demoSandboxRef.current) return;
      const ticket = enqueueReadState(docId, 'unread', async () => {
        let ok = false;
        try {
          const res = await fetch(`/api/documents/${encodeURIComponent(docId)}/seen`, {
            method: 'DELETE',
            keepalive: true,
          });
          ok = res.ok;
        } catch {
          ok = false;
        }
        if (ok) {
          q.rollbackSnapshot = undefined;
          return;
        }
        if (!ticket.isLatest()) return;
        // Failed and nothing newer since: put the report back as read, as the server still has it
        const restore = q.rollbackSnapshot;
        q.rollbackSnapshot = undefined;
        if (restore?.at !== undefined || restore?.rev !== undefined) {
          setData((prev) => ({
            ...prev,
            documents: prev.documents.map((d) =>
              d.id === docId && d.lastViewedAt === undefined && d.lastViewedRevision === undefined
                ? {
                    ...d,
                    ...(restore.at !== undefined ? { lastViewedAt: restore.at } : {}),
                    ...(restore.rev !== undefined ? { lastViewedRevision: restore.rev } : {}),
                  }
                : d,
            ),
          }));
        }
        pushToast('Could not mark unread — check connection', 'info');
      });
    },
    [enqueueReadState, getReadStateQueue, pushToast],
  );

  const markDocumentViewed = useCallback((docId: string, revisionNumber?: number) => {
    const now = new Date().toISOString();
    setData((prev) => ({
      ...prev,
      documents: prev.documents.map((d) => {
        if (d.id !== docId) return d;
        const currentRev = d.revisionNumber ?? 1;
        const target =
          revisionNumber !== undefined ? Math.min(currentRev, revisionNumber) : currentRev;
        const nextViewedRev = Math.max(d.lastViewedRevision ?? 0, target);
        // Only advance lastViewedAt to `now` when the owner has caught up to the latest revision;
        // always keep lastViewedAt strictly monotonic even under client/server clock skew.
        const candidateViewedAt =
          nextViewedRev < currentRev ? (d.lastViewedAt ?? d.lastContentUpdatedAt ?? now) : now;
        const nextViewedAt =
          d.lastViewedAt && candidateViewedAt < d.lastViewedAt ? d.lastViewedAt : candidateViewedAt;
        return {
          ...d,
          lastViewedAt: nextViewedAt,
          lastViewedRevision: nextViewedRev,
        };
      }),
    }));
    if (modeRef.current === 'server' && !demoSandboxRef.current) {
      const hasRev =
        revisionNumber !== undefined && Number.isInteger(revisionNumber) && revisionNumber >= 1;
      enqueueReadState(docId, 'seen', async (signal) => {
        await fetch(`/api/documents/${encodeURIComponent(docId)}/seen`, {
          method: 'POST',
          ...(hasRev
            ? {
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ revisionNumber }),
              }
            : {}),
          keepalive: true,
          signal,
        });
      });
    }
  }, [enqueueReadState]);

  const saveDocumentFields = useCallback(
    async (docId: string, values: DocumentFieldValuesInput): Promise<boolean> => {
      const now = new Date().toISOString();
      const applyLocally = (nextFieldValues?: DocumentFieldValuesMap, updatedAt = now) => {
        setData((prev) => {
          const targetDoc = prev.documents.find((d) => d.id === docId);
          if (!targetDoc) return prev;
          const merged: DocumentFieldValuesMap = nextFieldValues ?? {
            ...(targetDoc.fieldValues ?? {}),
          };
          if (!nextFieldValues) {
            for (const [k, v] of Object.entries(values)) {
              merged[k] = { value: v, updatedAt, updatedBy: 'owner' };
            }
          }
          return {
            ...prev,
            projects: prev.projects.map((p) =>
              p.id === targetDoc.projectId ? { ...p, updatedAt } : p,
            ),
            documents: prev.documents.map((d) =>
              d.id === docId ? { ...d, fieldValues: merged, updatedAt } : d,
            ),
          };
        });
      };

      if (modeRef.current === 'server') {
        try {
          const res = await fetch(`/api/documents/${encodeURIComponent(docId)}/fields`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ values }),
          });
          if (!res.ok) return false;
          const json = (await res.json()) as {
            fieldValues?: DocumentFieldValuesMap;
            updatedAt?: string;
          };
          applyLocally(json.fieldValues, json.updatedAt ?? now);
          return true;
        } catch {
          return false;
        }
      }

      applyLocally();
      return true;
    },
    [],
  );

  const updateProjectAppearance = useCallback(
    (projectId: string, patch: { icon?: string | null; accent?: AccentColor }) => {
      setData((prev) => ({
        ...prev,
        projects: prev.projects.map((p) => {
          if (p.id !== projectId) return p;
          const next = { ...p };
          if (patch.accent !== undefined) next.accent = patch.accent;
          if (patch.icon === null) {
            delete next.icon;
          } else if (patch.icon !== undefined) {
            next.icon = patch.icon;
          }
          return next;
        }),
      }));
      if (modeRef.current === 'server') {
        track(
          `appearance:${projectId}`,
          fetch(`/api/projects/${encodeURIComponent(projectId)}/appearance`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch),
          }).then(() => refreshFromServer()),
        );
      }
    },
    [refreshFromServer, track],
  );

  const addItemComment = useCallback(
    async (itemId: string, body: string, to?: string): Promise<ItemComment | null> => {
      const trimmed = body.trim();
      if (!trimmed) return null;
      const item = dataRef.current.items.find((i) => i.id === itemId);
      const explicitRecipient = to?.trim() || undefined;
      const resolvedLocalRecipient =
        explicitRecipient ??
        resolveMentions(trimmed, {
          author: 'owner',
          reviewers: item?.reviewers,
          assignee: item?.assignee,
          claimedBy: item?.claimedBy,
          groups: mentionGroupsRef.current,
        }).to;
      const fallback: ItemComment = {
        id: `cmt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        itemId,
        author: 'owner',
        ...(resolvedLocalRecipient ? { to: resolvedLocalRecipient } : {}),
        body: trimmed,
        createdAt: new Date().toISOString(),
      };

      const appendComment = (saved: ItemComment) => {
        setData((prev) => ({
          ...prev,
          items: prev.items.map((item) => {
            if (item.id !== itemId) return item;
            const existing = item.comments ?? [];
            if (existing.some((c) => c.id === saved.id)) return item;
            return { ...item, comments: [...existing, saved] };
          }),
        }));
      };

      if (modeRef.current === 'server') {
        try {
          const res = await fetch(`/api/items/${encodeURIComponent(itemId)}/comments`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(
              explicitRecipient ? { body: trimmed, to: explicitRecipient } : { body: trimmed },
            ),
          });
          if (!res.ok) {
            pushToast('Could not save comment', 'info');
            return null;
          }
          const json = (await res.json()) as { comment?: ItemComment };
          const saved = json.comment ?? fallback;
          appendComment(saved);
          void refreshFromServer();
          return saved;
        } catch {
          pushToast('Could not save comment', 'info');
          return null;
        }
      }

      appendComment(fallback);
      return fallback;
    },
    [pushToast, refreshFromServer],
  );

  const addThreadComment = useCallback(
    async (
      target: { kind: 'document' | 'decision'; id: string },
      body: string,
      to?: string,
    ): Promise<ThreadComment | null> => {
      const trimmed = body.trim();
      if (!trimmed) return null;
      const explicitRecipient = to?.trim() || undefined;
      const resolvedLocalRecipient =
        explicitRecipient ??
        resolveMentions(trimmed, {
          author: 'owner',
          groups: mentionGroupsRef.current,
        }).to;
      const now = new Date().toISOString();
      const localId = `cmt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const append = (saved: ThreadComment) => {
        setData((prev) =>
          target.kind === 'document'
            ? {
                ...prev,
                documents: prev.documents.map((doc) => {
                  if (doc.id !== target.id) return doc;
                  const existing = doc.comments ?? [];
                  if (existing.some((c) => c.id === saved.id)) return doc;
                  return { ...doc, comments: [...existing, { ...saved, documentId: doc.id }] };
                }),
              }
            : {
                ...prev,
                decisions: prev.decisions.map((dec) => {
                  if (dec.id !== target.id) return dec;
                  const existing = dec.comments ?? [];
                  if (existing.some((c) => c.id === saved.id)) return dec;
                  return { ...dec, comments: [...existing, { ...saved, decisionId: dec.id }] };
                }),
              },
        );
      };
      const fallback: ThreadComment = {
        id: localId,
        author: 'owner',
        ...(resolvedLocalRecipient ? { to: resolvedLocalRecipient } : {}),
        body: trimmed,
        createdAt: now,
      };
      if (modeRef.current === 'server') {
        const path = target.kind === 'document' ? 'documents' : 'decisions';
        try {
          const res = await fetch(`/api/${path}/${encodeURIComponent(target.id)}/comments`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(
              explicitRecipient ? { body: trimmed, to: explicitRecipient } : { body: trimmed },
            ),
          });
          if (!res.ok) {
            pushToast('Could not save comment', 'info');
            return null;
          }
          const json = (await res.json()) as { comment?: ThreadComment };
          const saved = json.comment ?? fallback;
          append(saved);
          void refreshFromServer();
          return saved;
        } catch {
          pushToast('Could not save comment', 'info');
          return null;
        }
      }
      append(fallback);
      return fallback;
    },
    [pushToast, refreshFromServer],
  );

  const resolveComment = useCallback(
    (commentId: string) => {
      const now = new Date().toISOString();
      const mark = <C extends { id: string; resolvedAt?: string; resolvedBy?: string }>(
        list: C[] | undefined,
      ): C[] | undefined =>
        list?.some((c) => c.id === commentId)
          ? list.map((c) =>
              c.id === commentId && !c.resolvedAt ? { ...c, resolvedAt: now, resolvedBy: 'owner' } : c,
            )
          : list;
      setData((prev) => ({
        ...prev,
        items: prev.items.map((i) => {
          const comments = mark(i.comments);
          return comments === i.comments ? i : { ...i, comments };
        }),
        documents: prev.documents.map((d) => {
          const comments = mark(d.comments);
          return comments === d.comments ? d : { ...d, comments };
        }),
        decisions: prev.decisions.map((d) => {
          const comments = mark(d.comments);
          return comments === d.comments ? d : { ...d, comments };
        }),
      }));
      if (modeRef.current === 'server') {
        track(
          `comment:${commentId}`,
          fetch(`/api/comments/${encodeURIComponent(commentId)}/resolve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          })
            .then((res) => {
              if (!res.ok) pushToast('Could not mark the comment resolved', 'info');
            })
            .then(() => refreshFromServer()),
        );
      }
    },
    [pushToast, refreshFromServer, track],
  );

  const updateComment = useCallback(
    async (commentId: string, rawBody: string, rawTo?: string | null): Promise<boolean> => {
      const body = rawBody.trim();
      if (!body) return false;
      const recipient = rawTo === null ? null : rawTo?.trim() || undefined;
      const now = new Date().toISOString();

      const apply = <T extends { id: string; body: string; to?: string; updatedAt?: string }>(
        list: T[] | undefined,
      ): T[] | undefined => {
        if (!list?.some((c) => c.id === commentId)) return list;
        return list.map((c) => {
          if (c.id !== commentId) return c;
          const { to: prevTo, ...rest } = c;
          const nextTo = recipient === null ? undefined : (recipient ?? prevTo);
          return {
            ...(rest as T),
            body,
            ...(nextTo ? { to: nextTo } : {}),
            updatedAt: now,
          };
        });
      };

      if (modeRef.current === 'server') {
        try {
          const payload =
            recipient === null
              ? { body, to: null }
              : recipient !== undefined
                ? { body, to: recipient }
                : { body };
          const res = await fetch(`/api/comments/${encodeURIComponent(commentId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          if (!res.ok) {
            pushToast('Could not save comment edits', 'info');
            return false;
          }
          setData((prev) => ({
            ...prev,
            items: prev.items.map((i) => {
              const comments = apply(i.comments);
              return comments === i.comments ? i : { ...i, comments };
            }),
            documents: prev.documents.map((d) => {
              const comments = apply(d.comments);
              return comments === d.comments ? d : { ...d, comments };
            }),
            decisions: prev.decisions.map((d) => {
              const comments = apply(d.comments);
              return comments === d.comments ? d : { ...d, comments };
            }),
          }));
          void refreshFromServer();
          return true;
        } catch {
          pushToast('Could not save comment edits', 'info');
          return false;
        }
      }

      setData((prev) => ({
        ...prev,
        items: prev.items.map((i) => {
          const comments = apply(i.comments);
          return comments === i.comments ? i : { ...i, comments };
        }),
        documents: prev.documents.map((d) => {
          const comments = apply(d.comments);
          return comments === d.comments ? d : { ...d, comments };
        }),
        decisions: prev.decisions.map((d) => {
          const comments = apply(d.comments);
          return comments === d.comments ? d : { ...d, comments };
        }),
      }));
      return true;
    },
    [pushToast, refreshFromServer],
  );

  const saveMentionGroups = useCallback(
    async (nextGroups: MentionGroup[]): Promise<boolean> => {
      const checked = UpdateMentionGroupsInputSchema.safeParse({ groups: nextGroups });
      if (!checked.success) {
        pushToast(checked.error.issues[0]?.message ?? 'Invalid mention group', 'info');
        return false;
      }
      if (modeRef.current === 'server') {
        if (!mentionGroupsLoadedRef.current) {
          pushToast('Still loading mention groups from server', 'info');
          return false;
        }
        try {
          const res = await fetch('/api/settings/mention-groups', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'X-Pharos-UI': '1' },
            body: JSON.stringify({ groups: checked.data.groups }),
          });
          if (!res.ok) {
            let msg = 'Could not save mention groups';
            try {
              const err = (await res.json()) as { error?: string };
              if (err?.error) msg = err.error;
            } catch {
              // ignore non-JSON error
            }
            pushToast(msg, 'info');
            return false;
          }
          const json = (await res.json()) as { groups?: MentionGroup[] };
          const saved = json.groups ?? checked.data.groups;
          setMentionGroups(saved);
          try {
            window.localStorage.setItem('pharos-v2-mention-groups', JSON.stringify(saved));
          } catch {
            // ignore storage errors
          }
          pushToast('Mention groups saved', 'ok');
          return true;
        } catch {
          pushToast('Could not save mention groups', 'info');
          return false;
        }
      }
      setMentionGroups(checked.data.groups);
      try {
        window.localStorage.setItem(
          'pharos-v2-mention-groups',
          JSON.stringify(checked.data.groups),
        );
      } catch {
        // ignore storage errors
      }
      pushToast('Mention groups saved', 'ok');
      return true;
    },
    [pushToast],
  );

  const reviewItem = useCallback(
    async (itemId: string, input: ReviewItemInput): Promise<boolean> => {
      if (input.action === 'revoke' && input.markDone) {
        pushToast('Cannot withdraw review confirmation and mark done together', 'info');
        return false;
      }
      if (input.note !== undefined && input.action !== 'confirm') {
        pushToast('Review note can only be provided when confirming a review', 'info');
        return false;
      }

      const now = new Date().toISOString();

      const computeNextItem = (it: Item): { next?: Item; error?: string } => {
        const reviewers = it.reviewers ?? [];
        if (input.reviewPolicy !== undefined && reviewers.length === 0) {
          return { error: `Cannot set review policy on "${it.title}" because it has no listed reviewers.` };
        }
        let confirmations = [...(it.reviewConfirmations ?? [])];
        const ownerEntry = reviewers.find((r) => r.trim().toLowerCase() === 'owner');

        if (input.action === 'confirm') {
          if (!ownerEntry) {
            return { error: `Only listed reviewers can confirm review for "${it.title}".` };
          }
          if (
            it.assignee?.trim().toLowerCase() === 'owner' ||
            it.claimedBy?.trim().toLowerCase() === 'owner'
          ) {
            return { error: 'Assignee or active worker cannot confirm their own review.' };
          }
          confirmations = [
            ...confirmations.filter((c) => c.reviewer.trim().toLowerCase() !== 'owner'),
            {
              reviewer: ownerEntry,
              confirmedAt: now,
              ...(input.note ? { note: input.note } : {}),
            },
          ];
        } else if (input.action === 'revoke') {
          if (!ownerEntry) {
            return { error: `Only listed reviewers can withdraw confirmation for "${it.title}".` };
          }
          if (it.status === 'done') {
            return { error: 'Cannot withdraw review confirmation on a done task; reopen it first.' };
          }
          if (!confirmations.some((c) => c.reviewer.trim().toLowerCase() === 'owner')) {
            return { error: 'No recorded owner review confirmation to withdraw.' };
          }
          confirmations = confirmations.filter((c) => c.reviewer.trim().toLowerCase() !== 'owner');
        }

        const nextPolicy = input.reviewPolicy ?? it.reviewPolicy;
        const gate = evaluateItemReviewGate({
          reviewers,
          reviewPolicy: nextPolicy,
          reviewConfirmations: confirmations,
        });

        if (it.status === 'done' && input.reviewPolicy === 'all' && !gate.satisfied) {
          return {
            error: `Cannot require all reviewers on already-done task "${it.title}" while ${gate.pendingReviewers.join(', ')} have not confirmed.`,
          };
        }
        if (input.markDone && !gate.satisfied) {
          return {
            error: `Cannot mark task "${it.title}" done yet: still waiting on ${gate.pendingReviewers.join(', ')}.`,
          };
        }

        const markDone = Boolean(input.markDone && it.status !== 'done');
        return {
          next: {
            ...it,
            ...(reviewers.length > 0 && nextPolicy ? { reviewPolicy: nextPolicy } : {}),
            ...(gate.confirmations.length > 0
              ? { reviewConfirmations: gate.confirmations }
              : { reviewConfirmations: undefined }),
            ...(markDone
              ? {
                  status: 'done' as const,
                  claimedBy: undefined,
                  claimedAt: undefined,
                  doneAt: it.doneAt ?? now,
                }
              : {}),
            updatedAt: now,
          },
        };
      };

      const toastSuccess = () => {
        if (input.action === 'confirm') {
          pushToast(input.markDone ? 'Review confirmed · marked done' : 'Review confirmed', 'ok');
        } else if (input.action === 'revoke') {
          pushToast('Review confirmation withdrawn', 'info');
        } else if (input.markDone) {
          pushToast('Task marked done', 'ok');
        } else if (input.reviewPolicy) {
          pushToast(
            input.reviewPolicy === 'all'
              ? 'Review rule set to all reviewers'
              : 'Review rule set to any one reviewer',
            'info',
          );
        }
      };

      if (modeRef.current === 'server') {
        try {
          const res = await fetch(`/api/items/${encodeURIComponent(itemId)}/review`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(input),
          });
          if (!res.ok) {
            let msg = 'Could not update review status';
            try {
              const err = (await res.json()) as { error?: string };
              if (err?.error) msg = err.error;
            } catch {
              // ignore non-JSON error body
            }
            pushToast(msg, 'info');
            return false;
          }
          const payload = (await res.json()) as { item?: Item };
          if (payload?.item) {
            const nextItem = payload.item;
            setData((prev) => ({
              ...prev,
              items: prev.items.map((it) => (it.id === itemId ? nextItem : it)),
            }));
          } else {
            setData((prev) => ({
              ...prev,
              items: prev.items.map((it) => {
                if (it.id !== itemId) return it;
                const computed = computeNextItem(it);
                return computed.next ?? it;
              }),
            }));
          }
          toastSuccess();
          void refreshFromServer();
          return true;
        } catch {
          pushToast('Could not update review status', 'info');
          return false;
        }
      }

      let errorMsg: string | null = null;
      let applied = false;
      setData((prev) => {
        const target = prev.items.find((it) => it.id === itemId);
        if (!target) {
          errorMsg = 'Task not found';
          return prev;
        }
        const computed = computeNextItem(target);
        if (computed.error || !computed.next) {
          errorMsg = computed.error ?? 'Could not update review status';
          return prev;
        }
        applied = true;
        return {
          ...prev,
          items: prev.items.map((it) => (it.id === itemId ? computed.next! : it)),
        };
      });
      if (!applied) {
        if (errorMsg) pushToast(errorMsg, 'info');
        return false;
      }
      toastSuccess();
      return true;
    },
    [pushToast, refreshFromServer],
  );

  const shownData = useMemo(
    () => (samplesHidden ? withoutSamples(data) : data),
    [data, samplesHidden],
  );
  const sampleProjectCount = useMemo(
    () => data.projects.filter((p) => p.isSample).length,
    [data.projects],
  );
  const exampleProjectId = useMemo(
    () => data.projects.find((p) => p.isSample)?.id ?? null,
    [data.projects],
  );

  const editWorkspace = useCallback((fn: (prev: WorkspaceData) => WorkspaceData) => {
    setData((prev) => fn(prev));
  }, []);
  const refreshWorkspace = useCallback(() => refreshFromServer(), [refreshFromServer]);

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      data: shownData,
      sampleProjectCount,
      samplesHidden,
      setSamplesHidden,
      ownProjectCount,
      exampleProjectId,
      agentConnectedAt,
      agentClient,
      localAgents,
      refreshLocalAgents,
      connectLocalAgents,
      today,
      theme,
      setTheme,
      connectionMode,
      hydrating,
      sseConnected,
      revision,
      toggleTheme,
      resetDemo,
      getProject,
      getFile,
      getDocument,
      loadDocumentHtml,
      togglePinDocument,
      unpinDocuments,
      answerDecision,
      deferDecision,
      declineDecision,
      reopenDecision,
      markProjectViewed,
      markDocumentViewed,
      markDocumentUnread,
      subscribeDocumentUnread,
      saveDocumentFields,
      updateProjectAppearance,
      addItemComment,
      addThreadComment,
      resolveComment,
      updateComment,
      reviewItem,
      mentionGroups,
      mentionGroupsLoaded,
      saveMentionGroups,
      updateUiPreferences,
      previewFileId,
      openFilePreview: (fileId) => setPreviewFileId(fileId),
      closeFilePreview: () => setPreviewFileId(null),
      pending,
      isPending,
      editWorkspace,
      refreshWorkspace,
      demoSandbox,
      setDemoSandbox,
      setSimulatedAgentConnection,
      setSimulatedLocalAgents,
      toasts,
      pushToast,
      liveAlerts,
      previewAlert,
      dismissLiveAlert,
      dismissPreviewAlert,
      clearLiveAlerts,
      previewLiveAlert,
    }),
    [
      shownData,
      sampleProjectCount,
      samplesHidden,
      setSamplesHidden,
      ownProjectCount,
      exampleProjectId,
      agentConnectedAt,
      agentClient,
      localAgents,
      refreshLocalAgents,
      connectLocalAgents,
      today,
      theme,
      setTheme,
      connectionMode,
      hydrating,
      sseConnected,
      revision,
      toggleTheme,
      resetDemo,
      getProject,
      getFile,
      getDocument,
      loadDocumentHtml,
      togglePinDocument,
      unpinDocuments,
      answerDecision,
      deferDecision,
      declineDecision,
      reopenDecision,
      markProjectViewed,
      markDocumentViewed,
      markDocumentUnread,
      subscribeDocumentUnread,
      saveDocumentFields,
      updateProjectAppearance,
      addItemComment,
      addThreadComment,
      resolveComment,
      updateComment,
      reviewItem,
      mentionGroups,
      mentionGroupsLoaded,
      saveMentionGroups,
      updateUiPreferences,
      previewFileId,
      pending,
      isPending,
      editWorkspace,
      refreshWorkspace,
      demoSandbox,
      setDemoSandbox,
      setSimulatedAgentConnection,
      setSimulatedLocalAgents,
      toasts,
      pushToast,
      liveAlerts,
      previewAlert,
      dismissLiveAlert,
      dismissPreviewAlert,
      clearLiveAlerts,
      previewLiveAlert,
    ],
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error('useWorkspace must be used inside WorkspaceProvider');
  return ctx;
}

/** Optional workspace lookup for map sub-views that tests may mount standalone. */
export function useOptionalWorkspace(): WorkspaceContextValue | null {
  return useContext(WorkspaceContext);
}

export function findItem(items: readonly Item[], id: string | null): Item | undefined {
  if (!id) return undefined;
  return items.find((i) => i.id === id);
}
