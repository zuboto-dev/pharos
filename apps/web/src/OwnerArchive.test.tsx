import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { openTaskCount, ownerComments, waitingCounts } from './lib/counts';
import { PortfolioPage } from './pages/PortfolioPage';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

function renderApp(path: string, data: WorkspaceData, server = false) {
  return render(
    <WorkspaceProvider initialData={data} {...(server ? { initialConnectionMode: 'server' as const } : {})}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<PortfolioPage />} />
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

type Call = { method: string; url: string; body?: unknown };
function stubServer(): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === '/api/workspace') return new Response('{}', { status: 500 });
      if (method !== 'GET' && !url.endsWith('/seen'))
        calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return Response.json({});
    }),
  );
  vi.stubGlobal('EventSource', undefined);
  return calls;
}

const fresh = () => structuredClone(INITIAL_WORKSPACE);
const libItem = (id: string) => document.querySelector(`[data-library-item="${id}"]`);
const undoButton = () => document.querySelector<HTMLButtonElement>('[data-undo-sign] button');
const pick = (selector: string, name: RegExp) => {
  fireEvent.click(document.querySelector(selector)!);
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name }));
};
const posts = (calls: Call[], part: string) =>
  calls.filter((c) => c.method === 'POST' && c.url.includes(part));

describe('Archive for reports', () => {
  it('Archive in the row menu hides the report; Undo brings it back', async () => {
    const calls = stubServer();
    renderApp('/projects/prj_permit/docs', fresh(), true);
    pick('[data-owner-menu="report:doc_prm_sched"]', /^Archive$/);
    await waitFor(() => expect(libItem('doc_prm_sched')).toBeNull());
    expect(posts(calls, '/archive')).toEqual([
      { method: 'POST', url: '/api/documents/doc_prm_sched/archive', body: { archived: true } },
    ]);
    await waitFor(() => expect(undoButton()).toBeTruthy());
    fireEvent.click(undoButton()!);
    await waitFor(() => expect(libItem('doc_prm_sched')).toBeTruthy());
    expect(posts(calls, '/archive').at(-1)!.body).toEqual({ archived: false });
  });

  it('the delete question offers Archive instead, which archives and deletes nothing', async () => {
    const calls = stubServer();
    renderApp('/projects/prj_permit/docs', fresh(), true);
    pick('[data-owner-menu="report:doc_prm_sched"]', /Delete/);
    const dialog = screen.getByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive instead' }));
    await waitFor(() => expect(posts(calls, '/archive')).toHaveLength(1));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    expect(libItem('doc_prm_sched')).toBeNull();
  });

  it('archived reports are hidden by default; "Show archived" shows them faded, with Unarchive', () => {
    const data = fresh();
    data.documents.find((d) => d.id === 'doc_prm_sched')!.archivedAt = '2026-12-09T10:00:00.000Z';
    renderApp('/projects/prj_permit/docs', data);
    expect(libItem('doc_prm_sched')).toBeNull();
    expect(libItem('doc_prm_escrow')).toBeTruthy();
    const toggle = screen.getByRole('button', { name: 'Show archived reports (1)' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.querySelector('svg')).toBeTruthy();
    fireEvent.click(toggle);
    expect(libItem('doc_prm_sched')!.hasAttribute('data-archived')).toBe(true);
    expect(libItem('doc_prm_escrow')!.hasAttribute('data-archived')).toBe(false);
    fireEvent.click(document.querySelector('[data-owner-menu="report:doc_prm_sched"]')!);
    const names = within(screen.getByRole('menu'))
      .getAllByRole('menuitem')
      .map((i) => i.textContent);
    expect(names).toEqual(['Rename', 'Unarchive', 'Delete']);
  });

  it('there is no archived toggle when nothing is archived', () => {
    renderApp('/projects/prj_permit/docs', fresh());
    expect(document.querySelector('[data-show-archived]')).toBeNull();
  });
});

describe('Archive for tasks', () => {
  it('archives a task from its panel menu, with Undo; the delete question offers Archive instead', async () => {
    const calls = stubServer();
    renderApp('/projects/prj_rem?task=itm_rem_3', fresh(), true);
    pick('[data-owner-menu="task:itm_rem_3"]', /^Archive$/);
    await waitFor(() =>
      expect(posts(calls, '/archive')).toEqual([
        { method: 'POST', url: '/api/items/itm_rem_3/archive', body: { archived: true } },
      ]),
    );
    await waitFor(() => expect(undoButton()).toBeTruthy());
    expect(undoButton()!.getAttribute('aria-label')).toContain('Archived');
    fireEvent.click(undoButton()!);
    await waitFor(() => expect(posts(calls, '/archive').at(-1)!.body).toEqual({ archived: false }));
    cleanup();

    const calls2 = stubServer();
    renderApp('/projects/prj_rem?task=itm_rem_2', fresh(), true);
    pick('[data-owner-menu="task:itm_rem_2"]', /Delete/);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Archive instead' }));
    await waitFor(() => expect(posts(calls2, '/archive')).toHaveLength(1));
    expect(calls2.some((c) => c.method === 'DELETE')).toBe(false);
  });

  it('the roadmap list hides archived tasks until "Show archived" is on', () => {
    const data = fresh();
    data.items.find((i) => i.id === 'itm_rem_3')!.archivedAt = '2026-12-09T10:00:00.000Z';
    renderApp('/projects/prj_rem?view=list', data);
    expect(document.querySelector('[data-task-row="itm_rem_3"]')).toBeNull();
    const shown = document.querySelectorAll('[data-task-row]').length;
    expect(shown).toBeGreaterThan(0);
    const toggle = screen.getByRole('button', { name: 'Show archived tasks (1)' });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelectorAll('[data-task-row]').length).toBe(shown + 1);
    expect(document.querySelector('[data-task-row="itm_rem_3"]')!.hasAttribute('data-archived')).toBe(true);
  });
});

describe('Archived items leave the waiting counts', () => {
  it('comments to the owner on an archived task or report and its open task stop counting', () => {
    const data = fresh();
    const item = data.items.find((i) => i.projectId === 'prj_rem' && i.status !== 'done')!;
    const doc = data.documents.find((d) => d.projectId === 'prj_rem')!;
    item.comments = [
      { id: 'c1', itemId: item.id, author: 'agent', to: 'owner', body: 'Look', createdAt: '2026-12-09T09:00:00Z' },
    ];
    doc.comments = [
      { id: 'c2', author: 'agent', to: 'owner', body: 'Read', createdAt: '2026-12-09T09:00:00Z' } as never,
    ];
    const before = waitingCounts(data, 'prj_rem');
    const tasksBefore = openTaskCount(data.items, 'prj_rem');
    expect(ownerComments(data, 'prj_rem').map((c) => c.id)).toEqual(expect.arrayContaining(['c1', 'c2']));
    item.archivedAt = '2026-12-09T10:00:00.000Z';
    doc.archivedAt = '2026-12-09T10:00:00.000Z';
    expect(waitingCounts(data, 'prj_rem').comments).toBe(before.comments - 2);
    expect(openTaskCount(data.items, 'prj_rem')).toBe(tasksBefore - 1);
  });
});

describe('Topic rename in the Library', () => {
  it('renames a topic from its … menu: reports move, the chosen topic follows, Undo moves them back', async () => {
    const calls = stubServer();
    renderApp('/projects/prj_permit/docs', fresh(), true);
    const topic = 'Financials';
    const inTopic = INITIAL_WORKSPACE.documents.filter((d) => d.projectId === 'prj_permit' && d.folder === topic);
    fireEvent.click(document.querySelector(`[data-library-topic="${topic}"] > button`)!);
    const menu = document.querySelector<HTMLButtonElement>(`[data-topic-menu="${topic}"]`)!;
    expect(menu.getAttribute('aria-label')).toBe('Topic actions');
    fireEvent.click(menu);
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Rename']);
    fireEvent.click(items[0]!);
    const field = screen.getByRole('textbox', { name: 'New topic name' });
    fireEvent.change(field, { target: { value: 'Money' } });
    fireEvent.submit(field.closest('form')!);
    await waitFor(() => expect(document.querySelector('[data-library-topic="Money"]')).toBeTruthy());
    expect(document.querySelector(`[data-library-topic="${topic}"]`)).toBeNull();
    expect(posts(calls, '/topics/rename')).toEqual([
      { method: 'POST', url: '/api/projects/prj_permit/topics/rename', body: { from: topic, to: 'Money' } },
    ]);
    // Still on the renamed topic, with its reports
    for (const d of inTopic) expect(libItem(d.id)).toBeTruthy();
    await waitFor(() => expect(undoButton()).toBeTruthy());
    fireEvent.click(undoButton()!);
    await waitFor(() => expect(document.querySelector(`[data-library-topic="${topic}"]`)).toBeTruthy());
    expect(posts(calls, '/topics/rename').at(-1)!.body).toEqual({ from: 'Money', to: topic });
  });

  it("refuses another topic's name: the Rename button stays off", () => {
    const calls = stubServer();
    renderApp('/projects/prj_permit/docs', fresh(), true);
    const topics = [...document.querySelectorAll('[data-library-topic]')].map((el) =>
      el.getAttribute('data-library-topic'),
    );
    expect(topics.length).toBeGreaterThan(1);
    pick(`[data-topic-menu="${topics[0]}"]`, /Rename/);
    const field = screen.getByRole('textbox', { name: 'New topic name' });
    fireEvent.change(field, { target: { value: topics[1] } });
    const dialog = screen.getByRole('dialog', { name: 'Rename topic' });
    expect((within(dialog).getByRole('button', { name: 'Rename' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(field.closest('form')!);
    expect(posts(calls, '/topics/rename')).toHaveLength(0);
  });
});

describe('Portfolio groups read as groups', () => {
  it('members sit indented under their header beside a guide line, with a gap before ungrouped rows', () => {
    const data = fresh();
    for (const p of data.projects) p.isSample = false;
    // Two projects share a category (a group with a header); the rest stand alone
    for (const p of data.projects)
      p.category = p.id === 'prj_permit' || p.id === 'prj_rem' ? 'Business' : `Own ${p.id}`;
    renderApp('/', data);
    const groups = [...document.querySelectorAll<HTMLElement>('[data-portfolio-group]')];
    const headed = groups.filter((g) => g.querySelector('[data-group]'));
    const lone = groups.filter((g) => !g.querySelector('[data-group]'));
    expect(headed.length).toBeGreaterThan(0);
    expect(lone.length).toBeGreaterThan(0);
    for (const g of headed) {
      const members = g.querySelector<HTMLElement>('[data-portfolio-group-members]')!;
      expect(members).toBeTruthy();
      expect(members.className).toContain('mb-4');
      const guide = members.querySelector<HTMLElement>('[data-group-guide]')!;
      expect(guide.className).toContain('w-px');
      expect(guide.style.background).toBe('var(--line)');
      const rows = [...g.querySelectorAll('[data-portfolio-project]')];
      expect(rows.length).toBeGreaterThan(1);
      for (const r of rows) expect(r.hasAttribute('data-in-group')).toBe(true);
    }
    for (const g of lone) {
      expect(g.querySelector('[data-group-guide]')).toBeNull();
      for (const r of g.querySelectorAll('[data-portfolio-project]'))
        expect(r.hasAttribute('data-in-group')).toBe(false);
    }
  });
});

describe('Portfolio leaves archived projects out', () => {
  it('an archived project is not listed and not counted', () => {
    const data = fresh();
    for (const p of data.projects) p.isSample = false;
    const { unmount } = renderApp('/', data);
    const count = () =>
      Number(
        [...document.querySelectorAll('.ph-heading')]
          .filter((el) => el.textContent === 'Projects')
          .map((el) => el.nextElementSibling)
          .find((el) => el?.classList.contains('tabular'))!.textContent,
      );
    const before = count();
    expect(document.querySelector('[data-portfolio-project="prj_strat"]')).toBeTruthy();
    unmount();

    data.projects.find((p) => p.id === 'prj_strat')!.archivedAt = '2026-12-09T10:00:00.000Z';
    renderApp('/', data);
    expect(document.querySelector('[data-portfolio-project="prj_strat"]')).toBeNull();
    expect(count()).toBe(before - 1);
  });
});
