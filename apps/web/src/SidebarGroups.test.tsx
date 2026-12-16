import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { computeProjectProgress, type Project, type WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { ChildTracks } from './components/ChildTracks';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { COLLAPSED_GROUPS_KEY, groupProjects } from './lib/projectGroups';
import { PortfolioPage } from './pages/PortfolioPage';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location">{`${loc.pathname}${loc.search}`}</div>;
}

function renderApp(data: WorkspaceData, path = '/') {
  return render(
    <WorkspaceProvider initialData={data}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<PortfolioPage />} />
            <Route path="/projects/:projectId" element={<ChildTracksProbe />} />
            <Route path="/inbox" element={<NeedsYouPage />} />
          </Route>
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

function ChildTracksProbe() {
  const loc = useLocation();
  const id = loc.pathname.split('/')[2]!;
  return <ChildTracks projectId={id} />;
}

const location = () => screen.getByTestId('location').textContent;
const sidebar = () => document.querySelector('aside nav') as HTMLElement;
const sidebarRows = () =>
  [...sidebar().querySelectorAll('[data-sidebar-project]')].map((el) =>
    el.getAttribute('data-sidebar-project'),
  );

/** The five example projects as the person's own, in three groups, with two parts under one. */
function grouped(): WorkspaceData {
  const cat: Record<string, string> = {
    prj_permit: 'Business',
    prj_rem: 'Business',
    prj_ops: 'Business',
    prj_strat: 'Personal',
    prj_prod: 'Pharos',
  };
  const projects: Project[] = INITIAL_WORKSPACE.projects.map((p) => ({
    ...p,
    isSample: false,
    lastViewedAt: undefined,
    category: cat[p.id] ?? p.category,
  }));
  const product = projects.find((p) => p.category === 'Pharos')!;
  const child = (id: string, name: string, category: string): Project => ({
    ...product,
    id,
    slug: id,
    name,
    category,
    icon: undefined,
    currentStageId: `${id}_st`,
    parentProjectId: product.id,
  });
  // The second part has its own category, and still sits under its parent
  projects.push(child('prj_web', 'Web App', 'Pharos'), child('prj_srv', 'Server', 'Research'));
  return {
    ...INITIAL_WORKSPACE,
    projects,
    stages: [
      ...INITIAL_WORKSPACE.stages,
      ...['prj_web', 'prj_srv'].map((pid, n) => ({
        id: `${pid}_st`,
        projectId: pid,
        title: 'Build',
        order: 0,
        status: 'active' as const,
        summary: 'Build it',
        targetDate: `2026-12-${20 + n}`,
      })),
    ],
    items: [
      ...INITIAL_WORKSPACE.items,
      ...[0, 1, 2, 3].map((n) => ({
        ...INITIAL_WORKSPACE.items[0]!,
        id: `itm_web_${n}`,
        projectId: 'prj_web',
        stageId: 'prj_web_st',
        title: `Web step ${n}`,
        status: n < 2 ? ('done' as const) : ('open' as const),
        dueDate: `2026-12-${10 + n}`,
        dependsOnItemIds: [],
        relatedDocumentIds: [],
        comments: [],
      })),
    ],
  };
}

function many(count: number): WorkspaceData {
  const base = grouped();
  const extra: Project[] = Array.from({ length: count - base.projects.length }, (_, n) => ({
    ...base.projects[0]!,
    id: `prj_gen_${n + 1}`,
    slug: `generated-${n + 1}`,
    name: `Generated Project ${String(n + 1).padStart(2, '0')}`,
    category: ['Business', 'Personal', 'Research'][n % 3]!,
    currentStageId: null,
    parentProjectId: null,
    lastViewedAt: undefined,
    icon: undefined,
  }));
  return { ...base, projects: [...base.projects, ...extra] };
}

describe('Groups and sub-projects in the sidebar and on the Portfolio', () => {
  it('groups projects by category, keeps each sub-project under its parent one level deep, and keeps one whose parent is missing', () => {
    const data = grouped();
    const groups = groupProjects(data.projects);
    expect(groups.map((g) => [g.name, g.count])).toEqual([
      ['Business', 3],
      ['Personal', 1],
      ['Pharos', 3],
    ]);
    const pharos = groups.find((g) => g.name === 'Pharos')!;
    expect(pharos.entries).toHaveLength(1);
    expect(pharos.entries[0]!.children.map((c) => c.id)).toEqual(['prj_web', 'prj_srv']);

    // Parent not in the list (for example a hidden example project): the part stands alone
    const orphan = groupProjects(data.projects.filter((p) => p.category !== 'Pharos'));
    expect(orphan.find((g) => g.name === 'Research')!.entries[0]!.project.id).toBe('prj_srv');
  });

  it('shows a group header only for a group of two or more projects', () => {
    renderApp(grouped());
    // Personal holds one project: no header, the project still in group order
    expect(within(sidebar()).queryByRole('button', { name: /^Personal/ })).toBeNull();
    expect(sidebarRows()).toContain('prj_strat');
    expect(sidebarRows().indexOf('prj_strat')).toBeGreaterThan(sidebarRows().indexOf('prj_ops'));
    expect(sidebarRows().indexOf('prj_strat')).toBeLessThan(sidebarRows().indexOf('prj_prod'));
    const personal = document.querySelector('[data-portfolio-group="Personal"]')!;
    expect(personal.querySelector('button[data-group]')).toBeNull();
    expect(personal.querySelector('[data-portfolio-project="prj_strat"]')).toBeTruthy();
    // Groups of two or more keep their header
    expect(within(sidebar()).getByRole('button', { name: /^Business/ })).toBeTruthy();
    cleanup();

    // Five projects in five categories: no headers anywhere, the usual order
    const own = {
      ...INITIAL_WORKSPACE,
      projects: INITIAL_WORKSPACE.projects.map((p) => ({ ...p, isSample: false })),
    };
    renderApp(own);
    expect(document.querySelectorAll('button[data-group]')).toHaveLength(0);
    expect(sidebarRows()).toEqual(own.projects.map((p) => p.id));
  });

  it('folds a sidebar group with its quiet count, and remembers it after a reload', () => {
    const data = grouped();
    const first = renderApp(data);
    const header = within(sidebar()).getByRole('button', { name: /^Business/ });
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(header.querySelector('[data-group-count="Business"]')!.textContent).toBe('3');
    expect(sidebarRows()).toContain('prj_permit');

    fireEvent.click(header);
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(sidebarRows()).not.toContain('prj_permit');
    expect(JSON.parse(window.localStorage.getItem(COLLAPSED_GROUPS_KEY)!)).toEqual(['Business']);
    // Shared with the Portfolio: its Business group folded too
    expect(document.querySelector('[data-portfolio-project="prj_permit"]')).toBeNull();

    first.unmount();
    renderApp(data);
    const again = within(sidebar()).getByRole('button', { name: /^Business/ });
    expect(again.getAttribute('aria-expanded')).toBe('false');
    expect(sidebarRows()).not.toContain('prj_permit');
    fireEvent.click(again);
    expect(sidebarRows()).toContain('prj_permit');
    expect(window.localStorage.getItem(COLLAPSED_GROUPS_KEY)).toBeNull();
  });

  it('nests parts under their parent in the sidebar and on the Portfolio, one level only', () => {
    renderApp(grouped());
    // Sidebar: the parts follow their parent and are indented
    const rows = sidebarRows();
    expect(rows.indexOf('prj_web')).toBe(rows.indexOf('prj_prod') + 1);
    expect(rows.indexOf('prj_srv')).toBe(rows.indexOf('prj_prod') + 2);
    const webRow = sidebar().querySelector('[data-sidebar-project="prj_web"]')!;
    expect(webRow.className).toContain('pl-6');
    // The part with another category is not a group of its own
    expect(within(sidebar()).queryByRole('button', { name: /^Research/ })).toBeNull();

    // Portfolio: the Pharos group holds the parent and then its two parts
    const group = document.querySelector('[data-portfolio-group="Pharos"]')!;
    const ids = [...group.querySelectorAll('[data-portfolio-project]')].map((el) =>
      el.getAttribute('data-portfolio-project'),
    );
    expect(ids).toEqual(['prj_prod', 'prj_web', 'prj_srv']);
    expect(group.querySelectorAll('[data-child-of="prj_prod"]')).toHaveLength(2);
    // Folding on the Portfolio hides the parent and its parts
    fireEvent.click(within(group as HTMLElement).getByRole('button', { name: /^Pharos/ }));
    expect(group.querySelectorAll('[data-portfolio-project]')).toHaveLength(0);
  });

  it('shows the whole tree at 3, 10 and 40 projects: Pinned, sections with fold arrow and guide line, sub-projects, Archived; no search box', () => {
    for (const n of [3, 10, 40]) {
      const data = n === 3 ? { ...grouped(), projects: grouped().projects.slice(0, 3) } : many(n);
      expect(data.projects).toHaveLength(n);
      // From 10 up, one project pinned and one archived, so both blocks show too
      if (n >= 10)
        data.projects = data.projects.map((p, i) =>
          i === 3
            ? { ...p, pinned: true }
            : i === n - 1
              ? { ...p, archivedAt: '2026-12-01T00:00:00.000Z' }
              : p,
        );
      renderApp(data);
      const side = sidebar();
      expect(within(side).queryByRole('combobox', { name: 'Find a project' })).toBeNull();
      expect(Boolean(side.querySelector('[data-sidebar-pinned]'))).toBe(n >= 10);
      expect(Boolean(side.querySelector('[data-sidebar-archived]'))).toBe(n >= 10);
      // Every live project has its row, whatever the count
      const live = data.projects.filter((p) => !p.archivedAt).map((p) => p.id);
      expect(sidebarRows().sort()).toEqual([...live].sort());
      // Sections with two or more projects have a header with a fold arrow and a guide line
      const headers = [...side.querySelectorAll('[data-section-header]')].map((h) =>
        h.getAttribute('data-section-header'),
      );
      expect(headers.length).toBeGreaterThan(0);
      for (const name of headers) {
        expect(within(side).getByRole('button', { name: new RegExp(`^${name}`) })).toBeTruthy();
        expect(side.querySelector(`[data-group-guide="${name}"]`)).toBeTruthy();
        expect(side.querySelector(`[data-group-end="${name}"]`)).toBeTruthy();
      }
      if (n >= 10) {
        expect(headers).toEqual(
          expect.arrayContaining(
            n === 40 ? ['Business', 'Personal', 'Research', 'Pharos'] : ['Business', 'Pharos'],
          ),
        );
        // Sub-projects stay under their parent, indented
        const rows = sidebarRows();
        expect(rows.indexOf('prj_web')).toBe(rows.indexOf('prj_prod') + 1);
        expect(side.querySelector('[data-sidebar-project="prj_web"]')!.className).toContain('pl-6');
      }
      cleanup();
    }
  });

  it('at 40 projects only the project list scrolls: Copy reference, Portfolio, Inbox and the Projects heading stay outside it', () => {
    renderApp(many(40));
    const aside = document.querySelector('aside[data-sidebar]') as HTMLElement;
    const scroller = aside.querySelector('[data-sidebar-scroll]') as HTMLElement;
    expect(scroller.className).toContain('overflow-y-auto');
    expect(scroller.className).toContain('min-h-0');
    expect(scroller.querySelectorAll('[data-sidebar-project]')).toHaveLength(40);
    // The links and button above the list are not inside it, and nothing around it scrolls
    for (const name of [/^Portfolio/, /^Inbox/]) {
      expect(scroller.contains(within(aside).getByRole('link', { name }))).toBe(false);
    }
    expect(scroller.contains(within(aside).getByRole('button', { name: /Copy reference/ }))).toBe(false);
    expect(scroller.contains(within(aside).getByText('Projects'))).toBe(false);
    expect(sidebar().className).not.toContain('overflow-y-auto');
  });

  it('reaches a project deep in a folded group of 40 by unfolding it and clicking its row', () => {
    window.localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify(['Research', 'Pharos']));
    renderApp(many(40));
    // prj_gen_18 is in Research, folded
    expect(sidebarRows()).not.toContain('prj_gen_18');
    fireEvent.click(within(sidebar()).getByRole('button', { name: /^Research/ }));
    fireEvent.click(sidebar().querySelector('[data-sidebar-project="prj_gen_18"]')!);
    expect(location()).toBe('/projects/prj_gen_18');
    // The open project's group stays open even if folded again from elsewhere
    expect(sidebarRows()).toContain('prj_gen_18');
  });
});

describe('Project page of a parent project', () => {
  it('shows its sub-projects on the project page, and none on a project without any', async () => {
    const data = grouped();
    const page = render(
      <WorkspaceProvider initialData={data}>
        <MemoryRouter initialEntries={['/projects/prj_prod']}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    const region = await screen.findByRole('region', { name: 'Sub-projects of this project' });
    expect(region.querySelector('[data-child-track="prj_web"]')).toBeTruthy();
    expect(region.querySelector('[data-child-track="prj_srv"]')).toBeTruthy();
    page.unmount();

    render(
      <WorkspaceProvider initialData={data}>
        <MemoryRouter initialEntries={['/projects/prj_ops']}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    expect(screen.queryByRole('region', { name: 'Sub-projects of this project' })).toBeNull();
  });
});

describe('Inbox project dropdown', () => {
  it('lists each sub-project right under its parent, marked as a sub-project', () => {
    renderApp(grouped(), '/inbox');
    fireEvent.click(screen.getByRole('combobox', { name: /^Project/ }));
    const list = screen.getByRole('listbox', { name: 'Project' });
    const names = within(list)
      .getAllByRole('option')
      .map((o) => o.textContent);
    const parent = names.indexOf('Pharos Product');
    expect(parent).toBeGreaterThan(0);
    expect(names.slice(parent + 1, parent + 3)).toEqual(['Web App', 'Server']);
    expect(list.querySelectorAll('[data-picker-child]')).toHaveLength(2);
    fireEvent.click(within(list).getByRole('option', { name: /Server/ }));
    expect(location()).toBe('/inbox?project=prj_srv');
  });
});

describe('Sub-projects of a parent project', () => {
  it("shows each part's progress and next cutoff, and nothing for a project without parts", () => {
    renderApp(grouped(), '/projects/prj_prod');
    const tracks = screen.getByRole('region', { name: 'Sub-projects of this project' });
    const web = tracks.querySelector('[data-child-track="prj_web"]')!;
    const srv = tracks.querySelector('[data-child-track="prj_srv"]')!;
    expect(web.querySelector('[data-child-progress]')!.getAttribute('data-child-progress')).toBe(
      web.textContent!.match(/(\d+)%/)![1],
    );
    const data = grouped();
    const expected = computeProjectProgress(
      data.stages.filter((s) => s.projectId === 'prj_web'),
      data.items.filter((i) => i.projectId === 'prj_web'),
    ).percent;
    expect(expected).toBeGreaterThan(0);
    expect(web.textContent).toContain(`${expected}%`);
    // The next cutoff is the first open task with a date, and opens that task
    const cutoff = web.querySelector('[data-child-cutoff]') as HTMLAnchorElement;
    expect(cutoff.textContent).toContain('Web step 2');
    expect(cutoff.getAttribute('href')).toBe('/projects/prj_web?task=itm_web_2');
    // A part with no dated task shows its phase target
    expect(srv.querySelector('[data-child-cutoff]')!.textContent).toContain('Build target');
    cleanup();

    renderApp(grouped(), '/projects/prj_web');
    expect(screen.queryByRole('region', { name: 'Sub-projects of this project' })).toBeNull();
  });

  it('hides archived sub-projects from the parent Roadmap view and restores them when unarchived', () => {
    const data = grouped();
    data.projects = data.projects.map((p) =>
      p.id === 'prj_srv' ? { ...p, archivedAt: '2026-12-10T09:00:00.000Z' } : p,
    );
    const { unmount } = renderApp(data, '/projects/prj_prod');
    const tracks = screen.getByRole('region', { name: 'Sub-projects of this project' });
    expect(tracks.querySelector('[data-child-track="prj_web"]')).toBeTruthy();
    expect(tracks.querySelector('[data-child-track="prj_srv"]')).toBeNull();
    expect(tracks.textContent).toContain('Sub-projects 1');
    unmount();

    // When every sub-project is archived, the sub-projects panel disappears and an otherwise empty
    // parent Roadmap shows the quiet empty state instead of an empty map.
    const allArchived = grouped();
    allArchived.projects = allArchived.projects.map((p) =>
      p.parentProjectId === 'prj_prod'
        ? { ...p, archivedAt: '2026-12-10T09:00:00.000Z' }
        : p,
    );
    allArchived.stages = allArchived.stages.filter((s) => s.projectId !== 'prj_prod');
    allArchived.items = allArchived.items.filter((i) => i.projectId !== 'prj_prod');
    allArchived.decisions = allArchived.decisions.filter((d) => d.projectId !== 'prj_prod');
    render(
      <WorkspaceProvider initialData={allArchived}>
        <MemoryRouter initialEntries={['/projects/prj_prod']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    expect(screen.queryByRole('region', { name: 'Sub-projects of this project' })).toBeNull();
    expect(document.querySelector('[data-project-empty]')).toBeTruthy();
  });
});

describe('Portfolio cutoff link, example mark and project key', () => {
  it('opens the task behind the nearest cutoff', () => {
    renderApp(grouped());
    const link = document.querySelector('[data-nearest-cutoff]') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toMatch(/^\/projects\/[^/?]+\?task=[^&]+$/);
    fireEvent.click(link);
    expect(location()).toMatch(/\?task=/);
  });

  it('marks example projects in the sidebar and on the Portfolio, and only those', () => {
    const data = grouped();
    data.projects = data.projects.map((p) => (p.id === 'prj_ops' ? { ...p, isSample: true } : p));
    renderApp(data);
    const marks = document.querySelectorAll('[data-sample-mark]');
    expect(marks).toHaveLength(2);
    expect(
      sidebar().querySelector('[data-sidebar-project="prj_ops"] [data-sample-mark]'),
    ).toBeTruthy();
    expect(
      document.querySelector('[data-portfolio-project="prj_ops"] [data-sample-mark]'),
    ).toBeTruthy();
    expect(marks[0]!.getAttribute('title')).toBe('Example project, not one of yours');
  });

  it('explains the project icon from the Portfolio; projects have no colour of their own', () => {
    renderApp(grouped());
    fireEvent.click(screen.getByRole('button', { name: 'What the project icon means' }));
    expect(screen.getByText(/^Icon: chosen for the project, or set by its category/)).toBeTruthy();
    expect(screen.queryByText(/^Colour:/)).toBeNull();
    expect(screen.getByText(/^Group: the category; the number counts its projects/)).toBeTruthy();
  });
});
