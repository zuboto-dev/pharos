import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { PortfolioPage } from './pages/PortfolioPage';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

/** What a blank server returns: nothing at all. */
function blank(): WorkspaceData {
  return {
    projects: [],
    stages: [],
    items: [],
    documents: [],
    requests: [],
    decisions: [],
    files: [],
  } as unknown as WorkspaceData;
}

/** A blank server after one call that creates a project and nothing else. */
function oneProject(): WorkspaceData {
  const data = blank();
  data.projects = [
    {
      id: 'prj_new',
      name: 'Garden planner',
      slug: 'garden-planner',
      category: 'General',
      summary: 'Plan the spring garden',
      goal: 'Plan the spring garden',
      status: 'on_track',
      accent: 'blue',
      currentStageId: null,
      isSample: false,
      updatedAt: '2026-12-08T20:00:00.000Z',
    },
  ] as WorkspaceData['projects'];
  return data;
}

function renderAt(entry: string, data: WorkspaceData) {
  return render(
    <WorkspaceProvider initialData={data}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
            <Route path="/inbox" element={<NeedsYouPage />} />
            <Route path="/" element={<PortfolioPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

function main() {
  return screen.getByRole('main');
}

/** Quiet: no paragraphs in the page body and no buttons that ask agents for anything. */
function expectQuiet(body: HTMLElement) {
  expect(body.querySelectorAll('p').length).toBe(0);
  const asks = within(body)
    .queryAllByRole('button')
    .filter((b) => /request|ask/i.test(`${b.textContent} ${b.getAttribute('aria-label') ?? ''}`));
  expect(asks.map((b) => b.textContent)).toEqual([]);
}

describe('First-run screens on an empty workspace', () => {
  it('Portfolio with no projects shows the start steps and nothing broken', () => {
    renderAt('/', blank());
    expect(within(main()).getByText('Start with Pharos')).toBeTruthy();
    expect(within(main()).queryByText(/undefined|NaN/)).toBeNull();
  });

  for (const [name, data] of [
    ['no projects', blank],
    ['one bare project', oneProject],
  ] as const) {
    it(`Inbox with ${name}: one quiet line, not two empty sections`, () => {
      const { container } = renderAt('/inbox', data());
      expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Inbox');
      const empty = container.querySelector<HTMLElement>('[data-inbox-empty]')!;
      expect(empty.textContent).toBe('Nothing waiting on you');
      expect(screen.queryByRole('region', { name: 'Decisions' })).toBeNull();
      expect(screen.queryByRole('region', { name: 'Comments' })).toBeNull();
      expect(screen.queryByText('No decisions to answer')).toBeNull();
      expect(screen.queryByText('No comments for you')).toBeNull();
      const body = container.querySelector<HTMLElement>('[data-inbox-empty]')!.parentElement!;
      expectQuiet(body);
    });
  }

  it('Inbox filtered to decisions still names what is empty', () => {
    renderAt('/inbox', blank());
    fireEvent.click(screen.getByRole('combobox', { name: /Show/ }));
    fireEvent.click(screen.getByRole('option', { name: /Decisions/ }));
    expect(screen.getByText('No decisions to answer')).toBeTruthy();
    expect(document.querySelector('[data-inbox-empty]')).toBeNull();
  });

  it('Library of a new project: one line for reports, no empty Topics heading', () => {
    const { container } = renderAt('/projects/prj_new/docs', oneProject());
    expect(within(main()).queryByText('Topics')).toBeNull();
    const reports = container.querySelector<HTMLElement>('[data-library-empty="reports"]')!;
    expect(reports.textContent).toBe('No reports here yet');
    expectQuiet(reports);
    // Pinned: the same one line, nothing doubled
    fireEvent.click(within(main()).getByRole('button', { name: /Pinned/ }));
    expect(container.querySelectorAll('[data-library-empty]').length).toBe(1);
    // Sources: one line instead of a header over an empty list
    fireEvent.click(within(main()).getByRole('button', { name: /Sources/ }));
    const sources = container.querySelector<HTMLElement>('[data-library-empty="sources"]')!;
    expect(sources.textContent).toBe('No sources yet');
    expect(container.querySelectorAll('[data-source-row]').length).toBe(0);
    expectQuiet(sources);
  });

  it('Project page with no tasks: one quiet line instead of an empty map', () => {
    const { container } = renderAt('/projects/prj_new', oneProject());
    const empty = container.querySelector<HTMLElement>('[data-project-empty]')!;
    expect(empty.textContent).toBe('No tasks yet');
    expectQuiet(empty);
    // No map controls acting on nothing
    expect(within(main()).queryByRole('button', { name: /zoom/i })).toBeNull();
    expect(container.querySelectorAll('[data-project-empty]').length).toBe(1);
  });
});

/** A new project whose only content is two reports: no phases, tasks or decisions. */
function reportsOnly(): WorkspaceData {
  const data = oneProject();
  data.documents = structuredClone(INITIAL_WORKSPACE.documents)
    .slice(0, 2)
    .map((d) => ({ ...d, projectId: 'prj_new', pinned: false }));
  return data;
}

describe('Small screens with little in them', () => {
  it('Library with no reports: no search box and no view icons acting on nothing', () => {
    const { container } = renderAt('/projects/prj_new/docs', oneProject());
    expect(container.querySelector('[data-library-tools]')).toBeNull();
    expect(within(main()).queryByRole('searchbox')).toBeNull();
    expect(within(main()).queryByRole('group', { name: 'How to show reports' })).toBeNull();
    expect(container.querySelector('[data-library-empty="reports"]')).toBeTruthy();
  });

  it('Library with one report or more: the search box and the four view icons are there', () => {
    renderAt('/projects/prj_new/docs', reportsOnly());
    expect(within(main()).getByRole('searchbox', { name: 'Search reports' })).toBeTruthy();
    const views = within(main()).getByRole('group', { name: 'How to show reports' });
    expect(within(views).getAllByRole('button').length).toBe(4);
  });

  it('Portfolio: a project with no phases shows one quiet dash in the phase column', () => {
    const { container } = renderAt('/', oneProject());
    const row = container.querySelector<HTMLElement>('[data-portfolio-project="prj_new"]')!;
    const none = row.querySelector<HTMLElement>('[data-phase-none]')!;
    expect(none.textContent).toBe('—');
    expect(none.getAttribute('title')).toBe('No phases yet');
    expect(none.style.color).toBe('var(--faint)');
    // Not "— / —" stacked: the row holds that one dash and no other
    expect(row.textContent!.match(/—/g)!.length).toBe(1);
  });

  it('Portfolio: a group header is a 28 px button like the others', () => {
    const data = oneProject();
    data.projects.push({ ...data.projects[0]!, id: 'prj_new2', slug: 'garden-2', name: 'Garden two' });
    const { container } = renderAt('/', data);
    const header = container.querySelector<HTMLElement>('[data-portfolio-group="General"] [data-group]')!;
    expect(header.className).toContain('h-ctl-sm');
  });

  it('Project with reports but no tasks: the reports one line each, under "No tasks yet", no empty map', () => {
    const { container } = renderAt('/projects/prj_new', reportsOnly());
    const empty = container.querySelector<HTMLElement>('[data-project-empty]')!;
    expect(empty.textContent).toBe('No tasks yet');
    expect(within(main()).queryByRole('button', { name: /zoom/i })).toBeNull();
    expect(container.querySelector('.map-plane')).toBeNull();
    const list = container.querySelector<HTMLElement>('[data-project-reports]')!;
    const links = within(list).getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual(
      reportsOnly().documents.map((d) => `/projects/prj_new/docs/${d.id}`),
    );
    expectQuiet(list);
  });

  it('Text boxes and dropdowns draw their border in the control colour', () => {
    renderAt('/projects/prj_new/docs', reportsOnly());
    const search = within(main()).getByRole('searchbox', { name: 'Search reports' });
    expect(search.style.borderColor).toBe('var(--line-control)');
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const dialog = screen.getByRole('dialog');
    const combos = within(dialog).getAllByRole('combobox');
    expect(combos.length).toBeGreaterThan(0);
    for (const combo of combos) expect(combo.style.borderColor).toBe('var(--line-control)');
  });
});
