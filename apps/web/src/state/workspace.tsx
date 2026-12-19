import {
  createContext,
  useCallback,
  useContext,
  useEffect,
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
  WorkspaceData,
} from '@pharos/schema';
import {
  DocumentSchema,
  UpdateMentionGroupsInputSchema,
  WorkspaceDataSchema,
  evaluateItemReviewGate,
  resolveMentions,
} from '@pharos/schema';
import { INITIAL_WORKSPACE, REFERENCE_TODAY } from '../data/fixtures';
import {
  MAX_VISIBLE_LIVE_ALERTS,
  clearOwnerReopenedDecision,
  detectWorkspaceAlerts,
  getAlertPrefs,
  readOwnerReopenedDecisionIds,
  recordOwnerReopenedDecision,
  type LiveAlert,
} from '../lib/liveAlerts';
import { isSigningOut, redirectIfLoginRequired } from '../lib/serverInfo';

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
const HIDE_SAMPLES_KEY = 'pharos-v2-hide-samples';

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

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export interface WorkspaceProviderProps {
  children: ReactNode;
  initialData?: WorkspaceData;
  initialConnectionMode?: ConnectionMode;
  /** Overrides mentionGroupsLoaded in tests to verify hydration guards. */
  initialMentionGroupsLoaded?: boolean;
  /** How often to ask the server whether an agent connected while none has (tests shorten it). */
  agentPollMs?: number;
}

export function WorkspaceProvider({
  children,
  initialData,
  initialConnectionMode,
  initialMentionGroupsLoaded,
  agentPollMs = 4000,
}: WorkspaceProviderProps) {
  const isTest = import.meta.env.MODE === 'test';
  const [data, setData] = useState<WorkspaceData>(() => initialData ?? loadInitialData());
  const [theme, setTheme] = useState<ThemeMode>(loadInitialTheme);
  const [samplesChoice, setSamplesChoice] = useState<'1' | '0' | null>(loadSamplesChoice);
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
    agentConnectedAt: string | null;
    agentClient: string | null;
    localAgents: LocalAgentSetupInfo;
  } | null>(null);

  const setSamplesHidden = useCallback((hidden: boolean) => {
    const v = hidden ? '1' : '0';
    setSamplesChoice(v);
    if (demoSandboxRef.current) return;
    try {
      window.localStorage.setItem(HIDE_SAMPLES_KEY, v);
    } catch {
      // Ignore storage errors
    }
  }, []);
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

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const timer of timers) {
        if (typeof window !== 'undefined') window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const setDemoSandbox = useCallback((active: boolean) => {
    if (active) {
      if (!demoSandboxRef.current) {
        preDemoSnapshotRef.current = {
          data: dataRef.current,
          samplesChoice: samplesChoiceRef.current,
          agentConnectedAt: agentConnectedAtRef.current,
          agentClient: agentClientRef.current,
          localAgents: localAgentsRef.current,
        };
      }
      demoSandboxRef.current = true;
      setDemoSandboxState(true);
      setLiveAlerts([]);
      return;
    }
    const snap = preDemoSnapshotRef.current;
    preDemoSnapshotRef.current = null;
    if (snap) {
      setData(snap.data);
      setSamplesChoice(snap.samplesChoice);
      setAgentConnectedAt(snap.agentConnectedAt);
      setAgentClient(snap.agentClient);
      setLocalAgents(snap.localAgents);
    }
    demoSandboxRef.current = false;
    setDemoSandboxState(false);
    setLiveAlerts([]);
  }, []);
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
        return;
      }
      void refreshMentionGroups(controller.signal);
      if (typeof EventSource === 'undefined') return;
      let dropped = false;
      closeStream = openLiveStream({
        onConnected: () => {
          if (!active) return;
          setSseConnected(true);
          // Changes made while the stream was down sent no event: read them now.
          if (dropped) {
            scheduleWorkspaceRefresh();
            void refreshMentionGroups();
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
          scheduleWorkspaceRefresh();
          if (reason === 'external_db_commit') {
            void refreshMentionGroups();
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
  }, [isTest, refreshFromServer, refreshMentionGroups]);

  // Keep the samples hidden after the first own project lands, unless the person chose otherwise.
  useEffect(() => {
    if (!hydrating && samplesChoice === null && ownProjectCount === 0) setSamplesHidden(true);
  }, [hydrating, samplesChoice, ownProjectCount, setSamplesHidden]);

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
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch {
      // Ignore storage errors
    }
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

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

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
      void fetch(`/api/documents/${encodeURIComponent(docId)}/seen`, {
        method: 'POST',
        ...(hasRev
          ? {
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ revisionNumber }),
            }
          : {}),
        keepalive: true,
      }).catch(() => {});
    }
  }, []);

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
            headers: { 'Content-Type': 'application/json' },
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
