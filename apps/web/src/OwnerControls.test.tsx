import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { SettingsPage } from './pages/SettingsPage';
import { withoutThing } from './state/ownerActions';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location">{`${loc.pathname}${loc.search}`}</div>;
}

function renderApp(path: string, data: WorkspaceData = structuredClone(INITIAL_WORKSPACE), server = false) {
  return render(
    <WorkspaceProvider initialData={data} {...(server ? { initialConnectionMode: 'server' as const } : {})}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
            <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Route>
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

type Call = { method: string; url: string; body?: unknown };

/** A server that says yes to every save and records what it was sent. */
function stubServer(health: Record<string, unknown> = {}): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === '/api/workspace') return new Response('{}', { status: 500 });
      if (url.includes('/api/health')) return Response.json(health);
      if (url.includes('/api/agent-connection')) return Response.json({ lastConnectedAt: null, client: null });
      if (method !== 'GET' && !url.endsWith('/seen'))
        calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return Response.json({});
    }),
  );
  vi.stubGlobal('EventSource', undefined);
  return calls;
}

const menuButton = (thing: string) =>
  document.querySelector<HTMLButtonElement>(`[data-owner-menu="${thing}"]`)!;
const pick = (thing: string, name: RegExp) => {
  fireEvent.click(menuButton(thing));
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name }));
};
const deletes = (calls: Call[]) => calls.filter((c) => c.method === 'DELETE');
const undoButton = () => document.querySelector<HTMLButtonElement>('[data-undo-sign] button');

describe('Owner … menu on reports and tasks', () => {
  it('is a quiet icon button with a tooltip on the report bar, each Library row and the task panel', () => {
    renderApp('/projects/prj_permit/docs/doc_prm_escrow');
    const bar = menuButton('report:doc_prm_escrow');
    expect(bar.getAttribute('aria-label')).toBe('Report actions');
    expect(bar.getAttribute('title')).toBe('Report actions');
    expect(bar.querySelector('svg')).toBeTruthy();
    expect(bar.textContent).toBe('');
    cleanup();

    renderApp('/projects/prj_permit/docs');
    const docs = INITIAL_WORKSPACE.documents.filter((d) => d.projectId === 'prj_permit');
    for (const d of docs) {
      const row = document.querySelector(`[data-library-item="${d.id}"]`)!;
      const slot = row.querySelector('[data-slot="more"]')!;
      expect(slot.querySelector(`[data-owner-menu="report:${d.id}"]`)).toBeTruthy();
      // Shown on hover or focus only
      expect(slot.firstElementChild!.className).toContain('opacity-0');
      expect(slot.firstElementChild!.className).toContain('group-hover:opacity-100');
      // The open menu sits above the rows under it
      expect(slot.className).toContain('focus-within:z-30');
    }
    cleanup();

    renderApp('/projects/prj_rem?task=itm_rem_3');
    const task = menuButton('task:itm_rem_3');
    expect(task.getAttribute('aria-label')).toBe('Task actions');
    fireEvent.click(task);
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Rename', 'Archive', 'Delete']);
    for (const i of items) expect(i.querySelector('svg')).toBeTruthy();
  });

  it('delete never runs without confirmation: opening the menu, Cancel and Escape send nothing', async () => {
    const calls = stubServer();
    renderApp('/projects/prj_permit/docs', structuredClone(INITIAL_WORKSPACE), true);
    const id = 'doc_prm_sched';

    fireEvent.click(menuButton(`report:${id}`));
    expect(deletes(calls)).toHaveLength(0);
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: /Delete/ }));
    let dialog = screen.getByRole('alertdialog', { name: /^Delete / });
    // The safe button has the focus, and the report is still there
    expect(document.activeElement?.textContent).toBe('Cancel');
    expect(document.querySelector(`[data-library-item="${id}"]`)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();

    pick(`report:${id}`, /Delete/);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.querySelector(`[data-library-item="${id}"]`)).toBeTruthy();
    expect(deletes(calls)).toHaveLength(0);

    pick(`report:${id}`, /Delete/);
    dialog = screen.getByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deletes(calls)).toHaveLength(1));
    expect(deletes(calls)[0]!.url).toBe(`/api/documents/${id}?confirm=1`);
    expect(document.querySelector(`[data-library-item="${id}"]`)).toBeNull();
  });

  it('renames a report from its row; the Undo sign takes the old name back', async () => {
    const calls = stubServer();
    renderApp('/projects/prj_permit/docs', structuredClone(INITIAL_WORKSPACE), true);
    const id = 'doc_prm_sched';
    const old = INITIAL_WORKSPACE.documents.find((d) => d.id === id)!.title;
    pick(`report:${id}`, /Rename/);
    const field = screen.getByRole('textbox', { name: 'New report name' });
    fireEvent.change(field, { target: { value: 'Permit schedule, final' } });
    fireEvent.submit(field.closest('form')!);
    await waitFor(() => expect(undoButton()).toBeTruthy());
    expect(document.querySelector(`[data-library-item="${id}"]`)!.textContent).toContain(
      'Permit schedule, final',
    );
    expect(calls.at(-1)).toEqual({
      method: 'PATCH',
      url: `/api/documents/${id}`,
      body: { title: 'Permit schedule, final' },
    });
    fireEvent.click(undoButton()!);
    await waitFor(() =>
      expect(calls.at(-1)).toEqual({ method: 'PATCH', url: `/api/documents/${id}`, body: { title: old } }),
    );
    expect(document.querySelector(`[data-library-item="${id}"]`)!.textContent).toContain(old);
  });

  it('Escape in the rename box keeps the old name and sends nothing', () => {
    const calls = stubServer();
    renderApp('/projects/prj_permit/docs/doc_prm_escrow', structuredClone(INITIAL_WORKSPACE), true);
    pick('report:doc_prm_escrow', /Rename/);
    fireEvent.change(screen.getByRole('textbox', { name: 'New report name' }), {
      target: { value: 'Other' },
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(0);
  });

  it('deleting the open report from its page bar asks first, then goes back to the Library', async () => {
    const calls = stubServer();
    renderApp('/projects/prj_permit/docs/doc_prm_escrow', structuredClone(INITIAL_WORKSPACE), true);
    pick('report:doc_prm_escrow', /Delete/);
    expect(deletes(calls)).toHaveLength(0);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/projects/prj_permit/docs'));
    await waitFor(() => expect(deletes(calls).map((c) => c.url)).toEqual(['/api/documents/doc_prm_escrow?confirm=1']));
  });

  it('renames and deletes a task from the task panel header, with Undo for the rename', async () => {
    const calls = stubServer();
    renderApp('/projects/prj_rem?task=itm_rem_3', structuredClone(INITIAL_WORKSPACE), true);
    pick('task:itm_rem_3', /Rename/);
    const field = screen.getByRole('textbox', { name: 'New task name' });
    fireEvent.change(field, { target: { value: 'Batch 03–04 handed over' } });
    fireEvent.submit(field.closest('form')!);
    await waitFor(() => expect(undoButton()).toBeTruthy());
    expect(calls.at(-1)).toEqual({
      method: 'PATCH',
      url: '/api/items/itm_rem_3',
      body: { title: 'Batch 03–04 handed over' },
    });
    expect(document.querySelector('aside[aria-label="Selection details"] h3')!.textContent).toBe(
      'Batch 03–04 handed over',
    );

    pick('task:itm_rem_3', /Delete/);
    expect(deletes(calls)).toHaveLength(0);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deletes(calls).map((c) => c.url)).toEqual(['/api/items/itm_rem_3?confirm=1']));
    // The panel closes and an Undo that named the task is gone
    await waitFor(() => expect(document.querySelector('[data-task-details="itm_rem_3"]')).toBeNull());
    expect(undoButton()).toBeNull();
  });

  it('a deleted task leaves no dangling links in other tasks; a deleted report none in tasks or decisions', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const noTask = withoutThing(data, 'task', 'itm_rem_3');
    expect(noTask.items.some((i) => i.id === 'itm_rem_3')).toBe(false);
    for (const i of noTask.items) expect(i.dependsOnItemIds).not.toContain('itm_rem_3');
    const linked = data.items.find((i) => i.relatedDocumentIds.length > 0)!;
    const docId = linked.relatedDocumentIds[0]!;
    const noDoc = withoutThing(data, 'report', docId);
    expect(noDoc.documents.some((d) => d.id === docId)).toBe(false);
    for (const i of noDoc.items) expect(i.relatedDocumentIds).not.toContain(docId);
    for (const d of noDoc.decisions) expect(d.documentId).not.toBe(docId);
  });
});

describe('Settings: one-click backup download', () => {
  it('is an icon link with a tooltip that downloads /api/backup', async () => {
    stubServer({
      ok: true,
      homeDir: '/home/me/.pharos-v2',
      dbPath: '/home/me/.pharos-v2/pharos.db',
      filesDir: '/home/me/.pharos-v2/files',
      backupsDir: '/home/me/.pharos-v2/backups',
      backupCount: 3,
      latestBackupAt: null,
      mcpEndpoint: '/mcp',
      toolCount: 7,
    });
    renderApp('/settings', structuredClone(INITIAL_WORKSPACE), true);
    const link = await screen.findByRole('link', { name: 'Download a backup of the workspace' });
    expect(link.getAttribute('href')).toBe('/api/backup');
    expect(link.hasAttribute('download')).toBe(true);
    expect(link.getAttribute('title')).toBe('Download a backup of the workspace');
    expect(link.querySelector('svg')).toBeTruthy();
    expect(link.textContent).toBe('');
  });
});
