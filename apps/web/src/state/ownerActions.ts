import { useCallback } from 'react';
import type { WorkspaceData } from '@pharos/schema';
import { sidebarLayer } from './sidebarLayer';
import { useWorkspace } from './workspace';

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
    (fileId: string) => {
      sidebarLayer.clearUndo();
      return run(
        (d) => withoutFile(d, fileId),
        () => send('DELETE', `/api/files/${encodeURIComponent(fileId)}?confirm=1`),
      );
    },
    [run],
  );

  return { rename, remove, removeFile, setArchived, setArchivedMany, renameTopic };
}
