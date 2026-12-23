import { useCallback, useRef } from 'react';
import {
  areCommitShasEquivalent,
  inferFileLocationType,
  normalizeProjectDeployments,
  validateFileLocation,
  type AttachedFile,
  type DeploymentEnvironment,
  type DeploymentStageKey,
  type ResolveTidySuggestionsInput,
  type TidySuggestion,
  type UpsertDeploymentEnvironmentInput,
  type WorkspaceData,
} from '@pharos/schema';
import { sidebarLayer } from './sidebarLayer';
import { useWorkspace } from './workspace';

export const MAX_BOOKMARK_TITLE_LEN = 200;
export const MAX_BOOKMARK_URL_LEN = 2000;
export const PENDING_BOOKMARK_ID_PREFIX = 'file_bm_pending_';

export function isPendingBookmarkId(id: string): boolean {
  return id.startsWith(PENDING_BOOKMARK_ID_PREFIX);
}

/** The things the owner can rename or delete from their … menu (projects have their own, in the sidebar). */
export type OwnerThing = 'report' | 'task';

const PATH: Record<OwnerThing, string> = { report: 'documents', task: 'items' };

async function send(method: string, url: string, body?: unknown): Promise<void> {
  const res = await fetch(url, {
    method,
    headers:
      body === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`${method} ${url} ${res.status}`);
}

async function sendJsonStatus<T>(
  method: string,
  url: string,
  body?: unknown,
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const res = await fetch(url, {
    method,
    headers:
      body === undefined
        ? { Accept: 'application/json' }
        : { 'Content-Type': 'application/json', Accept: 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let data: T | null = null;
  try {
    data = (await res.json()) as T;
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data };
}

export interface ForceReleaseOutcome {
  outcome: 'released' | 'already_released' | 'conflict' | 'error';
  previousClaimedBy?: string | null;
}

export interface DeploymentProbeResultItem {
  key: DeploymentStageKey;
  healthUrl?: string;
  ok: boolean;
  skipped?: boolean;
  status: DeploymentEnvironment['status'];
  httpStatus?: number;
  version?: string;
  commitSha?: string;
  note?: string;
  checkedAt: string;
}

export interface ProbeDeploymentsOutcome {
  ok: boolean;
  deployments: DeploymentEnvironment[];
  results: DeploymentProbeResultItem[];
  error?: string;
}

function renamed(data: WorkspaceData, kind: OwnerThing, id: string, title: string): WorkspaceData {
  return kind === 'report'
    ? { ...data, documents: data.documents.map((d) => (d.id === id ? { ...d, title } : d)) }
    : { ...data, items: data.items.map((i) => (i.id === id ? { ...i, title } : i)) };
}

function archived(
  data: WorkspaceData,
  kind: OwnerThing,
  id: string,
  at: string | null,
): WorkspaceData {
  const set = <T extends { id: string; archivedAt?: string }>(row: T): T => {
    if (row.id !== id) return row;
    const next = { ...row };
    if (at) next.archivedAt = row.archivedAt ?? at;
    else delete next.archivedAt;
    return next;
  };
  return kind === 'report'
    ? { ...data, documents: data.documents.map(set) }
    : { ...data, items: data.items.map(set) };
}

/** The workspace after the owner answered these suggestions, as the server will save it. */
function tidied(
  data: WorkspaceData,
  rows: readonly TidySuggestion[],
  approve: boolean,
  at: string,
): WorkspaceData {
  const ids = new Set(rows.map((r) => r.id));
  const next = {
    ...data,
    tidySuggestions: (data.tidySuggestions ?? []).filter((s) => !ids.has(s.id)),
  };
  if (!approve) return next;
  const cards = new Set(rows.filter((r) => r.kind === 'decision').map((r) => r.targetId));
  return rows
    .filter((r) => r.kind === 'report')
    .reduce<WorkspaceData>((acc, r) => archived(acc, 'report', r.targetId, at), {
      ...next,
      decisions: next.decisions.map((d) =>
        cards.has(d.id) && d.status === 'open'
          ? { ...d, status: 'declined' as const, decidedBy: 'owner' as const, updatedAt: at }
          : d,
      ),
    });
}

/**
 * Takes back what `tidied` did at that time, or what the server says it took back (`at` null).
 * Only the fields tidying changed are restored, and a thing the owner changed since is left alone.
 */
function untidied(
  data: WorkspaceData,
  before: WorkspaceData,
  rows: readonly TidySuggestion[],
  at: string | null,
): WorkspaceData {
  const targets = new Set(rows.map((r) => r.targetId));
  const oldCards = new Map(before.decisions.map((d) => [d.id, d]));
  const documents = data.documents.map((d) => {
    if (!targets.has(d.id) || !d.archivedAt || (at !== null && d.archivedAt !== at)) return d;
    const { archivedAt: _archivedAt, ...open } = d;
    return open;
  });
  const decisions = data.decisions.map((d) => {
    const old = targets.has(d.id) ? oldCards.get(d.id) : undefined;
    if (!old || d.status !== 'declined' || (at !== null && d.updatedAt !== at)) return d;
    const { decidedBy: _decidedBy, ...card } = d;
    return {
      ...card,
      status: old.status,
      updatedAt: old.updatedAt,
      ...(old.decidedBy ? { decidedBy: old.decidedBy } : {}),
    };
  });
  const active = new Set([
    ...documents.flatMap((d) => ('archivedAt' in d && d.archivedAt ? [] : [d.id])),
    ...decisions.filter((d) => d.status === 'open').map((d) => d.id),
  ]);
  const listed = new Set((data.tidySuggestions ?? []).map((s) => s.targetId));
  return {
    ...data,
    documents,
    decisions,
    tidySuggestions: [
      ...rows.filter((r) => active.has(r.targetId) && !listed.has(r.targetId)),
      ...(data.tidySuggestions ?? []),
    ],
  };
}

/** Counts answers, so a slow one that finishes late does not replace the Undo of a newer one. */
let tidyAnswers = 0;

async function sendJson<T>(method: string, url: string, body?: unknown): Promise<T | null> {
  const res = await sendJsonStatus<T>(method, url, body);
  if (!res.ok) throw new Error(`${method} ${url} ${res.status}`);
  return res.data;
}

/** The workspace without the thing, and without the links other tasks kept to it. */
export function withoutThing(data: WorkspaceData, kind: OwnerThing, id: string): WorkspaceData {
  if (kind === 'report') {
    return {
      ...data,
      documents: data.documents.filter((d) => d.id !== id),
      items: data.items.map((i) =>
        i.relatedDocumentIds.includes(id)
          ? { ...i, relatedDocumentIds: i.relatedDocumentIds.filter((x) => x !== id) }
          : i,
      ),
      decisions: data.decisions.map((d) => {
        if (d.documentId !== id) return d;
        const next = { ...d };
        delete next.documentId;
        return next;
      }),
    };
  }
  return {
    ...data,
    items: data.items
      .filter((i) => i.id !== id)
      .map((i) =>
        i.dependsOnItemIds.includes(id)
          ? { ...i, dependsOnItemIds: i.dependsOnItemIds.filter((x) => x !== id) }
          : i,
      ),
  };
}

/** The workspace without one attached file, and without dangling file links on items/reports/decisions/requests. */
export function withoutFile(data: WorkspaceData, fileId: string): WorkspaceData {
  return {
    ...data,
    files: data.files.filter((f) => f.id !== fileId),
    items: data.items.map((i) =>
      i.evidenceFileIds.includes(fileId)
        ? { ...i, evidenceFileIds: i.evidenceFileIds.filter((x) => x !== fileId) }
        : i,
    ),
    documents: data.documents.map((d) =>
      d.sourceFileIds.includes(fileId)
        ? { ...d, sourceFileIds: d.sourceFileIds.filter((x) => x !== fileId) }
        : d,
    ),
    decisions: data.decisions.map((d) =>
      d.sourceFileIds.includes(fileId)
        ? { ...d, sourceFileIds: d.sourceFileIds.filter((x) => x !== fileId) }
        : d,
    ),
    requests: data.requests.map((r) =>
      r.referenceFileIds.includes(fileId)
        ? { ...r, referenceFileIds: r.referenceFileIds.filter((x) => x !== fileId) }
        : r,
    ),
  };
}

/**
 * Rename and delete for reports and tasks. Each shows at once; with the server connected it is
 * then saved, and read again from the server when saving fails. A rename can be taken back with
 * the same Undo sign the sidebar uses; a delete is asked first by the caller and has no Undo.
 */
export function useOwnerActions() {
  const { data, connectionMode, demoSandbox, editWorkspace, refreshWorkspace, pushToast } =
    useWorkspace();
  const dataRef = useRef(data);
  dataRef.current = data;
  const server = connectionMode === 'server' && !demoSandbox;

  const run = useCallback(
    async (local: (d: WorkspaceData) => WorkspaceData, save: () => Promise<void>) => {
      editWorkspace(local);
      if (!server) return true;
      try {
        await save();
        void refreshWorkspace();
        return true;
      } catch {
        void refreshWorkspace();
        pushToast('Could not save', 'info');
        return false;
      }
    },
    [editWorkspace, pushToast, refreshWorkspace, server],
  );

  const titleOf = useCallback(
    (kind: OwnerThing, id: string) =>
      (kind === 'report'
        ? data.documents.find((d) => d.id === id)?.title
        : data.items.find((i) => i.id === id)?.title) ?? '',
    [data.documents, data.items],
  );

  const setTitle = useCallback(
    (kind: OwnerThing, id: string, title: string) =>
      run(
        (d) => renamed(d, kind, id, title),
        () => send('PATCH', `/api/${PATH[kind]}/${encodeURIComponent(id)}`, { title }),
      ),
    [run],
  );

  const rename = useCallback(
    async (kind: OwnerThing, id: string, next: string) => {
      const old = titleOf(kind, id);
      const trimmed = next.trim();
      if (!trimmed || trimmed === old) return;
      if (await setTitle(kind, id, trimmed))
        sidebarLayer.showUndo({
          label: `Renamed ${old} to ${trimmed}`,
          undo: async () => void (await setTitle(kind, id, old)),
        });
    },
    [setTitle, titleOf],
  );

  const saveArchived = useCallback(
    (kind: OwnerThing, id: string, on: boolean) =>
      run(
        (d) => archived(d, kind, id, on ? new Date().toISOString() : null),
        () => send('POST', `/api/${PATH[kind]}/${encodeURIComponent(id)}/archive`, { archived: on }),
      ),
    [run],
  );

  /** Archives a report or task (hidden by default, kept), or brings it back; Undo takes it back. */
  const setArchived = useCallback(
    async (kind: OwnerThing, id: string, on: boolean) => {
      const title = titleOf(kind, id);
      if (await saveArchived(kind, id, on))
        sidebarLayer.showUndo({
          label: `${on ? 'Archived' : 'Unarchived'} ${title}`,
          undo: async () => void (await saveArchived(kind, id, !on)),
        });
    },
    [saveArchived, titleOf],
  );

  /**
   * Bulk archives or restores multiple reports or tasks with a single Undo action.
   * Only targets items whose archived state actually changes, handles partial failures
   * cleanly via Promise.allSettled, and scopes Undo strictly to succeeded IDs.
   */
  const setArchivedMany = useCallback(
    async (kind: OwnerThing, ids: readonly string[], on: boolean) => {
      const rows = kind === 'report' ? data.documents : data.items;
      const byId = new Map(rows.map((r) => [r.id, r]));
      const changedIds = [...new Set(ids)].filter((id) => {
        const row = byId.get(id);
        return Boolean(row) && Boolean(row?.archivedAt) !== on;
      });
      if (changedIds.length === 0) return false;

      const applyIds = async (targetIds: readonly string[], nextOn: boolean): Promise<string[]> => {
        const at = nextOn ? new Date().toISOString() : null;
        editWorkspace((d) => targetIds.reduce((acc, id) => archived(acc, kind, id, at), d));
        if (!server) return [...targetIds];

        const succeeded: string[] = [];
        let failed = 0;
        const BATCH = 8;
        for (let i = 0; i < targetIds.length; i += BATCH) {
          const chunk = targetIds.slice(i, i + BATCH);
          const results = await Promise.allSettled(
            chunk.map((id) =>
              send('POST', `/api/${PATH[kind]}/${encodeURIComponent(id)}/archive`, {
                archived: nextOn,
              }),
            ),
          );
          results.forEach((res, idx) => {
            if (res.status === 'fulfilled') succeeded.push(chunk[idx]!);
            else failed += 1;
          });
        }
        await refreshWorkspace();
        if (failed > 0) {
          const noun = kind === 'report' ? (failed === 1 ? 'report' : 'reports') : (failed === 1 ? 'task' : 'tasks');
          pushToast(`Could not ${nextOn ? 'archive' : 'unarchive'} ${failed} ${noun}`, 'info');
        }
        return succeeded;
      };

      const succeeded = await applyIds(changedIds, on);
      if (succeeded.length > 0) {
        const noun = kind === 'report' ? (succeeded.length === 1 ? 'report' : 'reports') : (succeeded.length === 1 ? 'task' : 'tasks');
        sidebarLayer.showUndo({
          label: `${on ? 'Archived' : 'Unarchived'} ${succeeded.length} ${noun}`,
          undo: async () => void (await applyIds(succeeded, !on)),
        });
      }
      return succeeded.length > 0;
    },
    [data.documents, data.items, editWorkspace, pushToast, refreshWorkspace, server],
  );

  /**
   * Answers agents' tidy suggestions in one request. Approve archives the reports and dismisses
   * the cards; keep leaves them where they are. One Undo takes the whole answer back.
   */
  const answerTidy = useCallback(
    async (rows: readonly TidySuggestion[], approve: boolean) => {
      if (rows.length === 0) return;
      const before = data;
      const at = new Date().toISOString();
      const answer = ++tidyAnswers;
      const post = async (body: ResolveTidySuggestionsInput) => {
        const res = await fetch('/api/tidy-suggestions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Pharos-UI': '1' },
          body: JSON.stringify(body),
        });
        if (!res.ok) throw new Error(`tidy ${body.action} ${res.status}`);
        return (await res.json()) as {
          resolutionId: string | null;
          ids: string[];
          skippedIds: string[];
        };
      };
      let done = rows;
      let resolutionId: string | null = null;
      editWorkspace((d) => tidied(d, rows, approve, at));
      if (server) {
        try {
          const saved = await post({ action: approve ? 'approve' : 'keep', ids: rows.map((r) => r.id) });
          resolutionId = saved.resolutionId;
          done = rows.filter((r) => saved.ids.includes(r.id));
          if (saved.skippedIds.length > 0)
            pushToast(`${saved.skippedIds.length} had already changed and stayed as they are`, 'info');
        } catch {
          pushToast('Could not save', 'info');
          done = [];
        }
        // Put back what was not saved at once; the refresh may fail too.
        const failed = rows.filter((r) => !done.includes(r));
        if (failed.length > 0) editWorkspace((d) => untidied(d, before, failed, at));
        await refreshWorkspace();
      }
      if (done.length === 0 || answer !== tidyAnswers) return;
      const what = done.length === 1 ? done[0]!.targetTitle : `${done.length} suggestions`;
      const undo = async () => {
        if (!server) {
          editWorkspace((d) => untidied(d, before, done, at));
          return;
        }
        try {
          const undone = await post({ action: 'undo', resolutionId: resolutionId! });
          const back = done.filter((r) => undone.ids.includes(r.id));
          editWorkspace((d) => untidied(d, before, back, null));
          if (back.length < done.length)
            pushToast(`Could not undo ${done.length - back.length}: changed since`, 'info');
        } catch {
          pushToast('Could not undo', 'info');
          if (answer === tidyAnswers) offerUndo();
        }
        await refreshWorkspace();
      };
      const offerUndo = () =>
        sidebarLayer.showUndo({ label: `${approve ? 'Tidied' : 'Kept'} ${what}`, undo });
      offerUndo();
    },
    [data, editWorkspace, pushToast, refreshWorkspace, server],
  );

  const saveTopic = useCallback(
    (projectId: string, from: string, to: string) => {
      const move = <T extends { projectId: string; folder: string; topic?: string }>(row: T): T =>
        row.projectId === projectId && row.folder === from
          ? { ...row, folder: to, ...(row.topic !== undefined ? { topic: to } : {}) }
          : row;
      return run(
        (d) => ({ ...d, documents: d.documents.map(move), files: d.files.map(move) }),
        () =>
          send('POST', `/api/projects/${encodeURIComponent(projectId)}/topics/rename`, { from, to }),
      );
    },
    [run],
  );

  /** Renames a topic in one project: its reports and sources move with it. Undo moves them back. */
  const renameTopic = useCallback(
    async (projectId: string, from: string, next: string) => {
      const to = next.trim();
      if (!to || to === from) return false;
      const ok = await saveTopic(projectId, from, to);
      if (ok)
        sidebarLayer.showUndo({
          label: `Renamed ${from} to ${to}`,
          undo: async () => void (await saveTopic(projectId, to, from)),
        });
      return ok;
    },
    [saveTopic],
  );

  /** Deletes for good. Only call it after the owner confirmed in the delete question. */
  const remove = useCallback(
    (kind: OwnerThing, id: string) => {
      // An earlier Undo could name this one, which is gone: drop it
      sidebarLayer.clearUndo();
      return run(
        (d) => withoutThing(d, kind, id),
        () => send('DELETE', `/api/${PATH[kind]}/${encodeURIComponent(id)}?confirm=1`),
      );
    },
    [run],
  );

  /** Deletes a file for good after owner confirmation (`DELETE /api/files/:id?confirm=1`). */
  const removeFile = useCallback(
    async (fileId: string) => {
      if (isPendingBookmarkId(fileId)) return false;
      sidebarLayer.clearUndo();
      const snap = dataRef.current;
      const existingIndex = snap.files.findIndex((f) => f.id === fileId);
      const existingFile = existingIndex >= 0 ? snap.files[existingIndex] : undefined;
      const itemRefIds = new Set(
        snap.items.filter((i) => i.evidenceFileIds.includes(fileId)).map((i) => i.id),
      );
      const docRefIds = new Set(
        snap.documents.filter((d) => d.sourceFileIds.includes(fileId)).map((d) => d.id),
      );
      const decRefIds = new Set(
        snap.decisions.filter((d) => d.sourceFileIds.includes(fileId)).map((d) => d.id),
      );
      const reqRefIds = new Set(
        snap.requests.filter((r) => r.referenceFileIds.includes(fileId)).map((r) => r.id),
      );

      editWorkspace((d) => withoutFile(d, fileId));
      if (!server) return true;
      try {
        await send('DELETE', `/api/files/${encodeURIComponent(fileId)}?confirm=1`);
        const refreshed = await refreshWorkspace();
        if (!refreshed) {
          pushToast('Removed, but could not refresh workspace', 'info');
        }
        return true;
      } catch {
        // Explicit operation-specific rollback even if workspace refresh also fails
        if (existingFile) {
          editWorkspace((d) => {
            if (d.files.some((f) => f.id === fileId)) return d;
            const files = [...d.files];
            files.splice(Math.min(existingIndex, files.length), 0, existingFile);
            return {
              ...d,
              files,
              items: d.items.map((i) =>
                itemRefIds.has(i.id) && !i.evidenceFileIds.includes(fileId)
                  ? { ...i, evidenceFileIds: [...i.evidenceFileIds, fileId] }
                  : i,
              ),
              documents: d.documents.map((doc) =>
                docRefIds.has(doc.id) && !doc.sourceFileIds.includes(fileId)
                  ? { ...doc, sourceFileIds: [...doc.sourceFileIds, fileId] }
                  : doc,
              ),
              decisions: d.decisions.map((dec) =>
                decRefIds.has(dec.id) && !dec.sourceFileIds.includes(fileId)
                  ? { ...dec, sourceFileIds: [...dec.sourceFileIds, fileId] }
                  : dec,
              ),
              requests: d.requests.map((req) =>
                reqRefIds.has(req.id) && !req.referenceFileIds.includes(fileId)
                  ? { ...req, referenceFileIds: [...req.referenceFileIds, fileId] }
                  : req,
              ),
            };
          });
        }
        void refreshWorkspace();
        pushToast('Could not delete bookmark', 'info');
        return false;
      }
    },
    [editWorkspace, pushToast, refreshWorkspace, server],
  );

  /** Creates a saved web/cloud bookmark via `POST /api/files` (zero new MCP tools). */
  const addBookmark = useCallback(
    async (input: {
      projectId: string;
      name: string;
      location: string;
      topic?: string;
      summary?: string;
    }) => {
      const location = input.location.trim();
      const name = input.name.trim();
      const topic = input.topic?.trim() || 'Bookmarks';
      const summary = input.summary?.trim() || `Saved link: ${name}`;
      if (!name || name.length > MAX_BOOKMARK_TITLE_LEN) return false;
      if (!location || location.length > MAX_BOOKMARK_URL_LEN) return false;
      const locationType = inferFileLocationType(location, false);
      if (locationType !== 'web' && locationType !== 'cloud') return false;
      const locCheck = validateFileLocation(locationType, location);
      if (!locCheck.ok) return false;

      const now = new Date().toISOString();
      const prefix = server ? PENDING_BOOKMARK_ID_PREFIX : 'file_bm_';
      const tempId = `${prefix}${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const optimistic: AttachedFile = {
        id: tempId,
        projectId: input.projectId,
        name,
        folder: topic,
        topic,
        fileType: 'note',
        sizeLabel: 'Web link',
        hasContent: false,
        locationType,
        location,
        certainty: 'sourced',
        updatedAt: now,
        summary,
        previewSections: [],
      };
      editWorkspace((d) => ({ ...d, files: [optimistic, ...d.files] }));
      if (!server) return true;

      try {
        const res = await sendJson<{ file?: AttachedFile }>('POST', '/api/files', {
          projectId: input.projectId,
          name,
          topic,
          fileType: 'note',
          locationType,
          location,
          summary,
        });
        if (res?.file) {
          const savedFile = res.file;
          editWorkspace((d) => ({
            ...d,
            files: d.files.some((f) => f.id === savedFile.id)
              ? d.files.filter((f) => f.id !== tempId).map((f) => (f.id === savedFile.id ? savedFile : f))
              : d.files.map((f) => (f.id === tempId ? savedFile : f)),
          }));
        }
        const refreshed = await refreshWorkspace();
        if (!refreshed && !res?.file) {
          editWorkspace((d) => ({ ...d, files: d.files.filter((f) => f.id !== tempId) }));
          pushToast('Saved, but could not refresh workspace', 'info');
        } else if (!refreshed) {
          pushToast('Saved, but could not refresh workspace', 'info');
        }
        return true;
      } catch {
        // Explicit rollback of the unsaved optimistic entry even if refresh fails
        editWorkspace((d) => ({ ...d, files: d.files.filter((f) => f.id !== tempId) }));
        void refreshWorkspace();
        pushToast('Could not save bookmark', 'info');
        return false;
      }
    },
    [editWorkspace, pushToast, refreshWorkspace, server],
  );

  /** Edits only the changed fields of a bookmark via `PATCH /api/files/:id`. */
  const updateBookmark = useCallback(
    async (
      fileId: string,
      patch: { name?: string; location?: string; topic?: string; summary?: string },
    ) => {
      if (isPendingBookmarkId(fileId)) return false;
      const body: Record<string, string> = {};
      const localPatch: Partial<AttachedFile> = {};

      if (patch.name !== undefined) {
        const name = patch.name.trim();
        if (!name || name.length > MAX_BOOKMARK_TITLE_LEN) return false;
        body.name = name;
        localPatch.name = name;
      }
      if (patch.location !== undefined) {
        const location = patch.location.trim();
        if (!location || location.length > MAX_BOOKMARK_URL_LEN) return false;
        const locationType = inferFileLocationType(location, false);
        if (locationType !== 'web' && locationType !== 'cloud') return false;
        const locCheck = validateFileLocation(locationType, location);
        if (!locCheck.ok) return false;
        body.location = location;
        body.locationType = locationType;
        localPatch.location = location;
        localPatch.locationType = locationType;
      }
      if (patch.topic !== undefined) {
        const topic = patch.topic.trim() || 'Bookmarks';
        body.topic = topic;
        localPatch.folder = topic;
        localPatch.topic = topic;
      }
      if (patch.summary !== undefined) {
        const summary = patch.summary.trim();
        if (!summary) return false;
        body.summary = summary;
        localPatch.summary = summary;
      }
      if (Object.keys(body).length === 0) return true;

      const previousFile = dataRef.current.files.find((f) => f.id === fileId);
      const now = new Date().toISOString();
      editWorkspace((d) => ({
        ...d,
        files: d.files.map((f) => (f.id === fileId ? { ...f, ...localPatch, updatedAt: now } : f)),
      }));
      if (!server) return true;

      try {
        const res = await sendJson<{ file?: AttachedFile }>(
          'PATCH',
          `/api/files/${encodeURIComponent(fileId)}`,
          body,
        );
        if (res?.file) {
          const savedFile = res.file;
          editWorkspace((d) => ({
            ...d,
            files: d.files.map((f) => (f.id === fileId ? savedFile : f)),
          }));
        }
        const refreshed = await refreshWorkspace();
        if (!refreshed) {
          pushToast('Updated, but could not refresh workspace', 'info');
        }
        return true;
      } catch {
        // Explicit rollback to prior snapshot even if workspace refresh fails
        if (previousFile) {
          editWorkspace((d) => ({
            ...d,
            files: d.files.map((f) => (f.id === fileId ? previousFile : f)),
          }));
        }
        void refreshWorkspace();
        pushToast('Could not update bookmark', 'info');
        return false;
      }
    },
    [editWorkspace, pushToast, refreshWorkspace, server],
  );

  /** Owner force-release for a stale or abandoned agent claim (`POST /api/items/:id/release`). */
  const forceReleaseClaim = useCallback(
    async (
      itemId: string,
      opts?: {
        reopenIfInProgress?: boolean;
        expectedClaimedBy?: string;
        expectedClaimedAt?: string;
      },
    ): Promise<ForceReleaseOutcome> => {
      const reopenIfInProgress = opts?.reopenIfInProgress !== false;
      const previousItem = dataRef.current.items.find((i) => i.id === itemId);
      if (!previousItem || !previousItem.claimedBy) {
        return { outcome: 'already_released', previousClaimedBy: null };
      }

      const expectedClaimedBy = opts?.expectedClaimedBy ?? previousItem.claimedBy;
      const expectedClaimedAt = opts?.expectedClaimedAt ?? previousItem.claimedAt;
      if (
        previousItem.claimedBy !== expectedClaimedBy ||
        (expectedClaimedAt !== undefined && previousItem.claimedAt !== expectedClaimedAt)
      ) {
        return { outcome: 'conflict' };
      }

      const prevClaimedBy = previousItem.claimedBy;
      const prevClaimedAt = previousItem.claimedAt;
      const prevStatus = previousItem.status;
      const prevUpdatedAt = previousItem.updatedAt;
      const opUpdatedAt = new Date().toISOString();

      editWorkspace((d) => ({
        ...d,
        items: d.items.map((i) => {
          if (i.id !== itemId) return i;
          const next = {
            ...i,
            status:
              reopenIfInProgress && i.status === 'in_progress'
                ? ('open' as const)
                : i.status,
            updatedAt: opUpdatedAt,
          };
          delete next.claimedBy;
          delete next.claimedAt;
          return next;
        }),
      }));
      if (!server) {
        return { outcome: 'released', previousClaimedBy: prevClaimedBy };
      }

      const rollbackClaimFieldsOnly = () => {
        editWorkspace((d) => ({
          ...d,
          items: d.items.map((i) => {
            if (i.id !== itemId) return i;
            // Preserve concurrent newer claims/edits; only roll back our own optimistic clear
            if (i.claimedBy !== undefined || i.updatedAt !== opUpdatedAt) return i;
            return {
              ...i,
              claimedBy: prevClaimedBy,
              ...(prevClaimedAt !== undefined ? { claimedAt: prevClaimedAt } : {}),
              status: prevStatus,
              updatedAt: prevUpdatedAt,
            };
          }),
        }));
      };

      try {
        const res = await sendJsonStatus<{
          id?: string;
          released?: boolean;
          previousClaimedBy?: string | null;
          status?: WorkspaceData['items'][number]['status'];
        }>('POST', `/api/items/${encodeURIComponent(itemId)}/release`, {
          reopenIfInProgress,
          expectedClaimedBy,
          ...(expectedClaimedAt ? { expectedClaimedAt } : {}),
        });

        if (res.status === 409) {
          rollbackClaimFieldsOnly();
          void refreshWorkspace();
          pushToast('Claim changed — refreshed latest state', 'info');
          return { outcome: 'conflict' };
        }
        if (!res.ok || !res.data || typeof res.data.released !== 'boolean') {
          rollbackClaimFieldsOnly();
          void refreshWorkspace();
          pushToast('Could not release claim', 'info');
          return { outcome: 'error' };
        }

        const authoritativeStatus = res.data.status;
        if (authoritativeStatus) {
          editWorkspace((d) => ({
            ...d,
            items: d.items.map((i) =>
              i.id === itemId ? { ...i, status: authoritativeStatus } : i,
            ),
          }));
        }

        const refreshed = await refreshWorkspace();
        if (!refreshed && res.data.released) {
          pushToast('Claim released, but could not refresh workspace', 'info');
        }
        return {
          outcome: res.data.released ? 'released' : 'already_released',
          previousClaimedBy: res.data.previousClaimedBy ?? prevClaimedBy,
        };
      } catch {
        rollbackClaimFieldsOnly();
        void refreshWorkspace();
        pushToast('Could not release claim', 'info');
        return { outcome: 'error' };
      }
    },
    [editWorkspace, pushToast, refreshWorkspace, server],
  );

  const updateProjectDeployments = useCallback(
    async (
      projectId: string,
      updates: readonly UpsertDeploymentEnvironmentInput[],
    ): Promise<boolean> => {
      if (updates.length === 0) return true;
      const now = new Date().toISOString();
      const affectedKeys = new Set<DeploymentStageKey>(updates.map((u) => u.key));
      const prevProject = dataRef.current.projects.find((p) => p.id === projectId);
      const prevByKey = new Map<DeploymentStageKey, DeploymentEnvironment | undefined>();
      for (const key of affectedKeys) {
        prevByKey.set(key, prevProject?.deployments?.find((e) => e.key === key));
      }

      const applyLocal = (d: WorkspaceData): WorkspaceData => ({
        ...d,
        projects: d.projects.map((p) => {
          if (p.id !== projectId) return p;
          const byKey = new Map<DeploymentStageKey, DeploymentEnvironment>(
            (p.deployments ?? []).map((e) => [e.key, e]),
          );
          const pick = (inc: string | null | undefined, prev: string | undefined) =>
            inc === null ? undefined : inc !== undefined ? inc : prev;
          for (const u of updates) {
            const prev = byKey.get(u.key);
            const version = pick(u.version, prev?.version);
            const commitSha = pick(u.commitSha, prev?.commitSha);
            const commitChanged =
              commitSha !== undefined &&
              (!prev?.commitSha || !areCommitShasEquivalent(prev.commitSha, commitSha));
            const versionChanged =
              (version !== undefined && version !== prev?.version) || commitChanged;
            const zone = pick(u.zone, prev?.zone);
            const label = pick(u.label, prev?.label);
            const branch = pick(u.branch, prev?.branch);
            const url = pick(u.url, prev?.url);
            const healthUrl = pick(u.healthUrl, prev?.healthUrl);
            const note = pick(u.note, prev?.note);
            const probeNote = pick(u.probeNote, prev?.probeNote);
            const deployedAt =
              u.deployedAt === null
                ? undefined
                : u.deployedAt !== undefined
                  ? u.deployedAt
                  : versionChanged
                    ? now
                    : prev?.deployedAt;
            const checkedAt = pick(u.checkedAt, prev?.checkedAt);
            const updatedBy = u.updatedBy ?? 'owner';
            byKey.set(u.key, {
              key: u.key,
              ...(zone ? { zone } : {}),
              ...(label ? { label } : {}),
              status: u.status ?? prev?.status ?? 'unknown',
              ...(version ? { version } : {}),
              ...(commitSha ? { commitSha } : {}),
              ...(branch ? { branch } : {}),
              ...(url ? { url } : {}),
              ...(healthUrl ? { healthUrl } : {}),
              ...(note ? { note } : {}),
              ...(probeNote ? { probeNote } : {}),
              ...(updatedBy ? { updatedBy } : {}),
              ...(deployedAt ? { deployedAt } : {}),
              ...(checkedAt ? { checkedAt } : {}),
              updatedAt: now,
            });
          }
          return { ...p, deployments: normalizeProjectDeployments([...byKey.values()]) };
        }),
      });

      const rollbackAffected = () => {
        editWorkspace((d) => ({
          ...d,
          projects: d.projects.map((p) => {
            if (p.id !== projectId) return p;
            const byKey = new Map<DeploymentStageKey, DeploymentEnvironment>(
              (p.deployments ?? []).map((e) => [e.key, e]),
            );
            for (const key of affectedKeys) {
              // Only roll back keys whose current record still belongs to our pending optimistic write
              const cur = byKey.get(key);
              if (cur && cur.updatedAt !== now) continue;
              const prev = prevByKey.get(key);
              if (prev) byKey.set(key, prev);
              else byKey.delete(key);
            }
            return { ...p, deployments: normalizeProjectDeployments([...byKey.values()]) };
          }),
        }));
      };

      const reconcileServer = (saved: readonly DeploymentEnvironment[]) => {
        editWorkspace((d) => ({
          ...d,
          projects: d.projects.map((p) => {
            if (p.id !== projectId) return p;
            const byKey = new Map<DeploymentStageKey, DeploymentEnvironment>(
              (p.deployments ?? []).map((e) => [e.key, e]),
            );
            for (const incoming of saved) {
              const cur = byKey.get(incoming.key);
              // Always accept authoritative server records for mutated keys if ours is still the optimistic write,
              // or for any key where incoming is at least as fresh as current state.
              if (
                !cur ||
                (affectedKeys.has(incoming.key) && cur.updatedAt === now) ||
                incoming.updatedAt >= cur.updatedAt
              ) {
                byKey.set(incoming.key, incoming);
              }
            }
            return { ...p, deployments: normalizeProjectDeployments([...byKey.values()]) };
          }),
        }));
      };

      editWorkspace(applyLocal);
      if (!server) return true;

      try {
        const res = await sendJsonStatus<{
          projectId?: string;
          deployments?: DeploymentEnvironment[];
        }>('PATCH', `/api/projects/${encodeURIComponent(projectId)}/deployments`, {
          deployments: updates,
        });
        if (!res.ok || !res.data || !Array.isArray(res.data.deployments)) {
          rollbackAffected();
          void Promise.resolve(refreshWorkspace()).catch(() => undefined);
          pushToast('Could not save deployment stage', 'info');
          return false;
        }
        reconcileServer(res.data.deployments);
        void Promise.resolve(refreshWorkspace()).catch(() => undefined);
        return true;
      } catch {
        rollbackAffected();
        void Promise.resolve(refreshWorkspace()).catch(() => undefined);
        pushToast('Could not save deployment stage', 'info');
        return false;
      }
    },
    [editWorkspace, pushToast, refreshWorkspace, server],
  );

  const probeProjectDeployments = useCallback(
    async (
      projectId: string,
      keys?: readonly DeploymentStageKey[],
    ): Promise<ProbeDeploymentsOutcome> => {
      if (!server) {
        return {
          ok: false,
          deployments: dataRef.current.projects.find((p) => p.id === projectId)?.deployments ?? [],
          results: [],
          error: 'Connect to the Pharos server to probe remote health URLs',
        };
      }
      try {
        const res = await sendJsonStatus<{
          deployments?: DeploymentEnvironment[];
          results?: DeploymentProbeResultItem[];
          error?: string;
        }>(
          'POST',
          `/api/projects/${encodeURIComponent(projectId)}/deployments/probe`,
          keys && keys.length > 0 ? { keys: [...keys] } : {},
        );
        if (!res.ok || !res.data || !Array.isArray(res.data.deployments)) {
          return {
            ok: false,
            deployments:
              dataRef.current.projects.find((p) => p.id === projectId)?.deployments ?? [],
            results: [],
            error: res.data?.error ?? `Probe failed (HTTP ${res.status})`,
          };
        }
        const deployments = res.data.deployments;
        const results = Array.isArray(res.data.results) ? res.data.results : [];
        editWorkspace((d) => ({
          ...d,
          projects: d.projects.map((p) => {
            if (p.id !== projectId) return p;
            const byKey = new Map<DeploymentStageKey, DeploymentEnvironment>(
              (p.deployments ?? []).map((e) => [e.key, e]),
            );
            for (const incoming of deployments) {
              const cur = byKey.get(incoming.key);
              if (!cur || incoming.updatedAt >= cur.updatedAt) {
                byKey.set(incoming.key, incoming);
              }
            }
            return { ...p, deployments: normalizeProjectDeployments([...byKey.values()]) };
          }),
        }));
        void Promise.resolve(refreshWorkspace()).catch(() => undefined);
        return { ok: true, deployments, results };
      } catch {
        return {
          ok: false,
          deployments: dataRef.current.projects.find((p) => p.id === projectId)?.deployments ?? [],
          results: [],
          error: 'Could not reach Pharos server to run health checks',
        };
      }
    },
    [editWorkspace, refreshWorkspace, server],
  );

  return {
    rename,
    remove,
    removeFile,
    addBookmark,
    updateBookmark,
    forceReleaseClaim,
    updateProjectDeployments,
    probeProjectDeployments,
    setArchived,
    setArchivedMany,
    answerTidy,
    renameTopic,
  };
}
