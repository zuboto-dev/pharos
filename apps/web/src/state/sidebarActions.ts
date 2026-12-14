import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { Project, SidebarReorderEntry, WorkspaceData } from '@pharos/schema';
import { applyReorder, sectionOf, type ReorderPlan } from '../lib/sidebarTree';
import { useWorkspace } from './workspace';

/** One change the Undo sign can take back. */
export interface UndoStep {
  /** What happened, for the tooltip and screen readers. */
  label: string;
  undo: () => Promise<void>;
}

export class SaveError extends Error {}

async function send(method: string, url: string, body?: unknown): Promise<unknown> {
  const res = await fetch(url, {
    method,
    headers:
      body === undefined ? { Accept: 'application/json' } : { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new SaveError(`${method} ${url} ${res.status}`);
  try {
    return await res.json();
  } catch {
    return null;
  }
}

type ProjectPatch = Partial<Pick<Project, 'name' | 'pinned'>> & { archived?: boolean };

function patchLocally(p: Project, patch: ProjectPatch, now: string): Project {
  const next: Project = { ...p };
  if (patch.name !== undefined) next.name = patch.name;
  if (patch.archived === true) {
    next.archivedAt = p.archivedAt ?? now;
    next.pinned = false;
  }
  if (patch.archived === false) delete next.archivedAt;
  if (patch.pinned !== undefined) next.pinned = patch.pinned;
  return next;
}

function withoutProject(data: WorkspaceData, id: string): WorkspaceData {
  const keep = <T extends { projectId: string }>(rows: T[]) =>
    rows.filter((r) => r.projectId !== id);
  return {
    projects: data.projects
      .filter((p) => p.id !== id)
      .map((p) => (p.parentProjectId === id ? { ...p, parentProjectId: null } : p)),
    stages: keep(data.stages),
    items: keep(data.items),
    documents: keep(data.documents),
    requests: keep(data.requests),
    decisions: keep(data.decisions),
    files: keep(data.files),
  };
}

/* Sections the owner made that hold no project yet: kept on this computer until one moves in. */
export const EMPTY_SECTIONS_KEY = 'pharos-v2-empty-sections';
const sectionListeners = new Set<() => void>();
let sectionsRaw: string | null | undefined;
let sectionsList: readonly string[] = [];

function readSections(): readonly string[] {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(EMPTY_SECTIONS_KEY);
  } catch {
    raw = null;
  }
  if (raw === sectionsRaw) return sectionsList;
  sectionsRaw = raw;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    sectionsList = Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string')
      : [];
  } catch {
    sectionsList = [];
  }
  return sectionsList;
}

function writeSections(next: readonly string[]) {
  try {
    if (next.length === 0) window.localStorage.removeItem(EMPTY_SECTIONS_KEY);
    else window.localStorage.setItem(EMPTY_SECTIONS_KEY, JSON.stringify(next));
  } catch {
    sectionsRaw = undefined;
    sectionsList = next;
  }
  for (const fn of sectionListeners) fn();
}

function subscribeSections(fn: () => void) {
  sectionListeners.add(fn);
  return () => {
    sectionListeners.delete(fn);
  };
}

/**
 * Every change the sidebar makes to projects and sections. Each one shows at once; with the
 * server connected it is then saved, and taken back (with an info sign) when saving fails. Changes
 * that can be taken back report an UndoStep through `onUndoable`.
 */
export function useSidebarActions(onUndoable: (step: UndoStep) => void) {
  const { data, connectionMode, demoSandbox, editWorkspace, refreshWorkspace, pushToast } =
    useWorkspace();
  const server = connectionMode === 'server' && !demoSandbox;
  const storedSections = useSyncExternalStore(subscribeSections, readSections, readSections);
  const usedSections = useMemo(
    () => new Set(data.projects.filter((p) => !p.archivedAt).map(sectionOf)),
    [data.projects],
  );
  const emptySections = useMemo(
    () => storedSections.filter((s) => !usedSections.has(s)),
    [storedSections, usedSections],
  );

  /** Runs the local change, then the save; reads the server again when the save fails. */
  const run = useCallback(
    async (local: (d: WorkspaceData) => WorkspaceData, save?: () => Promise<unknown>) => {
      editWorkspace(local);
      if (!server || !save) return true;
      try {
        await save();
        void refreshWorkspace();
        return true;
      } catch {
        // The server's copy is the truth: reading it again takes the change back
        void refreshWorkspace();
        pushToast('Could not save', 'info');
        return false;
      }
    },
    [editWorkspace, pushToast, refreshWorkspace, server],
  );

  const reorder = useCallback(
    (entries: SidebarReorderEntry[]) =>
      run(
        (d) => ({ ...d, projects: applyReorder(d.projects, entries) }),
        () => send('POST', '/api/projects/reorder', { updates: entries }),
      ),
    [run],
  );

  const applyPlan = useCallback(
    async (plan: ReorderPlan | null, label: string) => {
      if (!plan) return;
      if (await reorder(plan.updates))
        onUndoable({ label, undo: async () => void (await reorder(plan.previous)) });
    },
    [onUndoable, reorder],
  );

  const patch = useCallback(
    (id: string, body: ProjectPatch) => {
      const now = new Date().toISOString();
      return run(
        (d) => ({
          ...d,
          projects: d.projects.map((p) => (p.id === id ? patchLocally(p, body, now) : p)),
        }),
        () => send('PATCH', `/api/projects/${encodeURIComponent(id)}`, body),
      );
    },
    [run],
  );

  const createProject = useCallback(
    async (name: string, sectionName?: string): Promise<Project | null> => {
      const trimmed = name.trim();
      if (!trimmed) return null;
      const body = { name: trimmed, ...(sectionName ? { sectionName } : {}) };
      const now = new Date().toISOString();
      if (server) {
        try {
          const json = (await send('POST', '/api/projects', body)) as { project?: Project } | null;
          const created = json?.project;
          if (!created) throw new SaveError('no project');
          editWorkspace((d) => ({ ...d, projects: [...d.projects, created] }));
          void refreshWorkspace();
          return created;
        } catch {
          pushToast('Could not save', 'info');
          return null;
        }
      }
      const id = `prj_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const project: Project = {
        id,
        name: trimmed,
        slug: id,
        category: 'General',
        summary: trimmed,
        goal: trimmed,
        status: 'on_track',
        accent: 'blue',
        currentStageId: null,
        isSample: false,
        pinned: false,
        sortOrder: data.projects.reduce((m, p) => Math.max(m, p.sortOrder ?? 0), 0) + 1,
        ...(sectionName ? { sectionName } : {}),
        updatedAt: now,
      };
      editWorkspace((d) => ({ ...d, projects: [...d.projects, project] }));
      return project;
    },
    [data.projects, editWorkspace, pushToast, refreshWorkspace, server],
  );

  const name = (id: string) => data.projects.find((p) => p.id === id)?.name ?? '';

  const setPinned = useCallback(
    async (id: string, pinned: boolean) => {
      if (await patch(id, { pinned }))
        onUndoable({
          label: `${pinned ? 'Pinned' : 'Unpinned'} ${name(id)}`,
          undo: async () => void (await patch(id, { pinned: !pinned })),
        });
    },
    [onUndoable, patch, data.projects],
  );

  const rename = useCallback(
    async (id: string, next: string) => {
      const old = name(id);
      const trimmed = next.trim();
      if (!trimmed || trimmed === old) return;
      if (await patch(id, { name: trimmed }))
        onUndoable({
          label: `Renamed ${old} to ${trimmed}`,
          undo: async () => void (await patch(id, { name: old })),
        });
    },
    [onUndoable, patch, data.projects],
  );

  const setArchived = useCallback(
    async (id: string, archived: boolean) => {
      const wasPinned = Boolean(data.projects.find((p) => p.id === id)?.pinned);
      if (await patch(id, { archived }))
        onUndoable({
          label: `${archived ? 'Archived' : 'Unarchived'} ${name(id)}`,
          undo: async () =>
            void (await patch(
              id,
              archived ? { archived: false, pinned: wasPinned } : { archived: true },
            )),
        });
    },
    [onUndoable, patch, data.projects],
  );

  /** Deletes a project for good: the caller asks first. There is no Undo; the server has no restore. */
  const deleteProject = useCallback(
    (id: string) =>
      run(
        (d) => withoutProject(d, id),
        () => send('DELETE', `/api/projects/${encodeURIComponent(id)}`),
      ),
    [run],
  );

  const addSection = useCallback(
    (section: string) => {
      const trimmed = section.trim();
      if (!trimmed || usedSections.has(trimmed) || readSections().includes(trimmed)) return false;
      writeSections([...readSections(), trimmed]);
      return true;
    },
    [usedSections],
  );

  const dropEmptySection = useCallback((section: string) => {
    writeSections(readSections().filter((s) => s !== section));
  }, []);

  const renameEmptySection = useCallback((from: string, to: string) => {
    const trimmed = to.trim();
    if (!trimmed) return;
    writeSections(readSections().map((s) => (s === from ? trimmed : s)));
  }, []);

  /** Takes a section away: its projects go back to the section of their category. */
  const removeSection = useCallback(
    async (section: string) => {
      if (emptySections.includes(section)) {
        dropEmptySection(section);
        onUndoable({ label: `Removed ${section}`, undo: async () => void addSection(section) });
        return;
      }
      const members = data.projects.filter((p) => p.sectionName?.trim() === section);
      const previous: SidebarReorderEntry[] = members.map((p) => ({
        projectId: p.id,
        sortOrder: p.sortOrder ?? 0,
        sectionName: p.sectionName ?? null,
        parentProjectId: p.parentProjectId ?? null,
        pinned: Boolean(p.pinned),
      }));
      const ok = await run(
        (d) => ({
          ...d,
          projects: d.projects.map((p) => {
            if (p.sectionName?.trim() !== section) return p;
            const next = { ...p };
            delete next.sectionName;
            return next;
          }),
        }),
        () => send('DELETE', `/api/sections/${encodeURIComponent(section)}`),
      );
      if (ok && previous.length > 0)
        onUndoable({
          label: `Removed ${section}`,
          undo: async () => void (await reorder(previous)),
        });
    },
    [addSection, data.projects, dropEmptySection, emptySections, onUndoable, reorder, run],
  );

  return {
    emptySections,
    applyPlan,
    createProject,
    setPinned,
    rename,
    setArchived,
    deleteProject,
    addSection,
    dropEmptySection,
    renameEmptySection,
    removeSection,
  };
}
