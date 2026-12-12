import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { Project, WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { COLLAPSED_GROUPS_KEY } from './lib/projectGroups';
import { buildSidebarTree } from './lib/sidebarTree';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { PortfolioPage } from './pages/PortfolioPage';
import { WorkspaceProvider, type ConnectionMode } from './state/workspace';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function renderApp(data: WorkspaceData, path = '/', mode?: ConnectionMode) {
  return render(
    <WorkspaceProvider initialData={data} initialConnectionMode={mode}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<PortfolioPage />} />
            <Route path="/projects/:projectId" element={<div />} />
            <Route path="/inbox" element={<NeedsYouPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

/**
 * Projects arranged by the owner: two pinned (a parent with a sub-project, and a sub-project of an
 * unpinned parent), a named section across two categories, a named section of one project, a
 * category section with a parent and two sub-projects, one project alone in its category, and one
 * archived. The list order differs from sortOrder, as it does right after a drag.
 */
function arranged(): WorkspaceData {
  const base = INITIAL_WORKSPACE.projects.find((p) => p.id === 'prj_prod')!;
  const make = (id: string, name: string, extra: Partial<Project>): Project => ({
    ...(INITIAL_WORKSPACE.projects.find((p) => p.id === id) ?? base),
    id,
    slug: id,
    name,
    isSample: false,
    lastViewedAt: undefined,
    icon: undefined,
    parentProjectId: null,
    pinned: false,
    ...extra,
  });
  const projects: Project[] = [
    make('prj_permit', 'Alpha', { category: 'Business', sortOrder: 6 }),
    make('prj_z', 'Zulu', {
      category: 'Business',
      sortOrder: 12,
      archivedAt: '2026-12-01T00:00:00.000Z',
    }),
    make('prj_strat', 'Hotel', { category: 'Strategy', sortOrder: 11 }),
    make('prj_f1', 'Foxtrot One', { category: 'Business', sortOrder: 9, parentProjectId: 'prj_f' }),
    make('prj_rem', 'Charlie', { category: 'Research', sectionName: 'Focus', sortOrder: 3 }),
    make('prj_g', 'Golf', {
      category: 'Business',
      sortOrder: 10,
      parentProjectId: 'prj_f',
      pinned: true,
    }),
    make('prj_e', 'Echo', { category: 'Operations', sectionName: 'Solo', sortOrder: 7 }),
    make('prj_f', 'Foxtrot', { category: 'Business', sortOrder: 4 }),
    make('prj_ops', 'Delta', { category: 'Personal', sectionName: 'Focus', sortOrder: 2 }),
    make('prj_b1', 'Bravo Kid', { category: 'Product', sortOrder: 1, parentProjectId: 'prj_prod' }),
    make('prj_f2', 'Foxtrot Two', { category: 'Research', sortOrder: 8, parentProjectId: 'prj_f' }),
    make('prj_prod', 'Bravo', { category: 'Product', sortOrder: 0, pinned: true }),
  ];
  return { ...INITIAL_WORKSPACE, projects };
}

/** The live projects in the order the sidebar shows them. */
const TREE_ORDER = [
  // Pinned: the pinned parent with its sub-project, then the pinned sub-project of Foxtrot
  'prj_prod',
  'prj_b1',
  'prj_g',
  // Focus (named, two categories)
  'prj_ops',
  'prj_rem',
  // Business: Foxtrot with its sub-projects by sortOrder, then Alpha
  'prj_f',
  'prj_f2',
  'prj_f1',
  'prj_permit',
  // Solo (named, one project)
  'prj_e',
  // Strategy (one project, no header)
  'prj_strat',
];

const sidebar = () => document.querySelector('aside nav') as HTMLElement;
const sidebarRows = (scope: ParentNode = sidebar()) =>
  [...scope.querySelectorAll('[data-sidebar-project]')].map((el) =>
    el.getAttribute('data-sidebar-project'),
  );
const portfolioRows = (scope: ParentNode = document) =>
  [...scope.querySelectorAll('[data-portfolio-project]')].map((el) =>
    el.getAttribute('data-portfolio-project'),
  );
const portfolioHeaders = () =>
  [...document.querySelectorAll('[data-portfolio-group] button[data-group]')].map((b) =>
    b.getAttribute('data-group'),
  );
const sidebarHeaders = () =>
  [...sidebar().querySelectorAll('[data-section-header]')].map((h) =>
    h.getAttribute('data-section-header'),
  );
const portfolioToggle = (name: string) =>
  document.querySelector(`[data-portfolio-group="${name}"] button[data-group]`) as HTMLElement;
const sidebarToggle = (name: string) =>
  sidebar().querySelector(`[data-section-header="${name}"] button[data-group]`) as HTMLElement;

describe('Portfolio groups match the sidebar', () => {
  it('builds the expected tree from the arranged projects', () => {
    const tree = buildSidebarTree(arranged().projects);
    expect(tree.pinned.map((e) => [e.project.id, e.children.map((c) => c.id)])).toEqual([
      ['prj_prod', ['prj_b1']],
      ['prj_g', []],
    ]);
    expect(tree.sections.map((s) => [s.name, s.count, s.named])).toEqual([
      ['Focus', 2, true],
      ['Business', 4, false],
      ['Solo', 1, true],
      ['Strategy', 1, false],
    ]);
    expect(tree.archived.map((p) => p.id)).toEqual(['prj_z']);
  });

  it('lists the projects in the same order as the sidebar: Pinned first, then sections by sortOrder, sub-projects under their parent', () => {
    renderApp(arranged());
    expect(sidebarRows()).toEqual(TREE_ORDER);
    expect(portfolioRows()).toEqual(TREE_ORDER);
    // Sections in the same order on both, with the same headers
    expect(
      [...document.querySelectorAll('[data-portfolio-group]')].map((g) =>
        g.getAttribute('data-portfolio-group'),
      ),
    ).toEqual(['Focus', 'Business', 'Solo', 'Strategy']);
    expect(portfolioHeaders()).toEqual(['Focus', 'Business', 'Solo']);
    expect(sidebarHeaders()).toEqual(['Focus', 'Business', 'Solo']);
  });

  it('shows Pinned at the top of the Portfolio, always open, with both pinned kinds', () => {
    renderApp(arranged());
    const pinned = document.querySelector('[data-portfolio-pinned]')!;
    expect(pinned).toBeTruthy();
    expect(pinned.hasAttribute('data-portfolio-group')).toBe(false);
    // No fold arrow: Pinned is always open
    expect(pinned.querySelector('button[data-group]')).toBeNull();
    expect(pinned.textContent).toContain('Pinned');
    // The same count as the sidebar's Pinned heading
    const sideCount = sidebar().querySelector('[data-sidebar-pinned] .tabular')!.textContent;
    expect(pinned.querySelector('.tabular')!.textContent).toBe(sideCount);
    expect(sideCount).toBe('2');
    // The pinned parent with its sub-project, and the pinned sub-project of an unpinned parent
    expect(portfolioRows(pinned)).toEqual(['prj_prod', 'prj_b1', 'prj_g']);
    expect(sidebarRows(sidebar().querySelector('[data-sidebar-pinned]')!)).toEqual([
      'prj_prod',
      'prj_b1',
      'prj_g',
    ]);
    expect(pinned.querySelector('[data-portfolio-project="prj_b1"]')!.getAttribute('data-child-of')).toBe(
      'prj_prod',
    );
    expect(pinned.querySelector('[data-portfolio-project="prj_g"]')!.hasAttribute('data-child-of')).toBe(
      false,
    );
    // Its rows sit beside a guide line and are indented like a group's
    expect(pinned.querySelector('[data-group-guide]')).toBeTruthy();
    expect(pinned.querySelectorAll('[data-in-group]')).toHaveLength(3);
    // Pinned comes before every section
    const first = document.querySelector('[data-portfolio-group]')!;
    expect(pinned.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('gives owner-named sections a header, even with one project, and leaves a lone category without one', () => {
    renderApp(arranged());
    const solo = document.querySelector('[data-portfolio-group="Solo"]')!;
    expect(solo.querySelector('button[data-group="Solo"]')).toBeTruthy();
    expect(solo.querySelector('[data-portfolio-group-members="Solo"]')).toBeTruthy();
    expect(solo.querySelector('[data-group-count="Solo"]')!.textContent).toBe('1');
    // Focus spans two categories under one header
    const focus = document.querySelector('[data-portfolio-group="Focus"]')!;
    expect(portfolioRows(focus)).toEqual(['prj_ops', 'prj_rem']);
    expect(focus.querySelector('[data-group-count="Focus"]')!.textContent).toBe('2');
    // Strategy holds one project and was not named: no header, no indent
    const strategy = document.querySelector('[data-portfolio-group="Strategy"]')!;
    expect(strategy.querySelector('button[data-group]')).toBeNull();
    expect(strategy.querySelector('[data-in-group]')).toBeNull();
    expect(portfolioRows(strategy)).toEqual(['prj_strat']);
  });

  it('nests sub-projects one level under their parent in sortOrder', () => {
    renderApp(arranged());
    const business = document.querySelector('[data-portfolio-group="Business"]')!;
    expect(portfolioRows(business)).toEqual(['prj_f', 'prj_f2', 'prj_f1', 'prj_permit']);
    expect(
      [...business.querySelectorAll('[data-child-of="prj_f"]')].map((el) =>
        el.getAttribute('data-portfolio-project'),
      ),
    ).toEqual(['prj_f2', 'prj_f1']);
    expect(business.querySelector('[data-group-count="Business"]')!.textContent).toBe('4');
  });

  it('follows a move made in the sidebar at once, without a reload', () => {
    renderApp(arranged(), '/', 'offline');
    const business = () => document.querySelector('[data-portfolio-group="Business"]')!;
    expect(portfolioRows(business())).toEqual(['prj_f', 'prj_f2', 'prj_f1', 'prj_permit']);
    // Alt + Arrow Up on Alpha in the sidebar: it steps above Foxtrot and its sub-projects
    fireEvent.keyDown(sidebar().querySelector('[data-sidebar-project="prj_permit"]')!, {
      key: 'ArrowUp',
      altKey: true,
    });
    const expected = ['prj_permit', 'prj_f', 'prj_f2', 'prj_f1'];
    expect(sidebarRows(sidebar().querySelector('[data-sidebar-section="Business"]')!)).toEqual(
      expected,
    );
    expect(portfolioRows(business())).toEqual(expected);
    expect(portfolioRows()).toEqual(sidebarRows());
  });

  it('follows a new sortOrder in the data, with the list order unchanged', () => {
    const data = arranged();
    // Solo moves to the very first section place; Alpha moves before Foxtrot
    data.projects = data.projects.map((p) =>
      p.id === 'prj_e' ? { ...p, sortOrder: -1 } : p.id === 'prj_permit' ? { ...p, sortOrder: 3.5 } : p,
    );
    renderApp(data);
    const expected = [
      'prj_prod',
      'prj_b1',
      'prj_g',
      'prj_e',
      'prj_ops',
      'prj_rem',
      'prj_permit',
      'prj_f',
      'prj_f2',
      'prj_f1',
      'prj_strat',
    ];
    expect(sidebarRows()).toEqual(expected);
    expect(portfolioRows()).toEqual(expected);
  });

  it('leaves archived projects out of the Portfolio rows and count, while the sidebar keeps them in Archived', () => {
    renderApp(arranged());
    expect(portfolioRows()).not.toContain('prj_z');
    const heading = [...document.querySelectorAll('main .ph-heading')].find(
      (h) => h.textContent === 'Projects',
    )!;
    expect(heading.nextElementSibling!.textContent).toBe(String(TREE_ORDER.length));
    // The sidebar's Archived drawer holds it
    const archived = sidebar().querySelector('[data-sidebar-archived]') as HTMLElement;
    expect(archived).toBeTruthy();
    fireEvent.click(within(archived).getByRole('button', { name: /^Archived/ }));
    expect(sidebarRows(archived)).toEqual(['prj_z']);
  });

  it('folds and unfolds sections together in the sidebar and on the Portfolio, a one-project named section included', () => {
    renderApp(arranged());
    // Fold on the Portfolio: the sidebar folds too
    fireEvent.click(portfolioToggle('Focus'));
    expect(portfolioToggle('Focus').getAttribute('aria-expanded')).toBe('false');
    expect(sidebarToggle('Focus').getAttribute('aria-expanded')).toBe('false');
    expect(portfolioRows()).not.toContain('prj_ops');
    expect(sidebarRows()).not.toContain('prj_ops');
    expect(JSON.parse(window.localStorage.getItem(COLLAPSED_GROUPS_KEY)!)).toEqual(['Focus']);

    // Fold the one-project Solo section from the sidebar: the Portfolio folds it too
    fireEvent.click(sidebarToggle('Solo'));
    expect(portfolioToggle('Solo').getAttribute('aria-expanded')).toBe('false');
    expect(portfolioRows()).not.toContain('prj_e');
    expect(sidebarRows()).not.toContain('prj_e');
    expect(JSON.parse(window.localStorage.getItem(COLLAPSED_GROUPS_KEY)!)).toEqual([
      'Focus',
      'Solo',
    ]);

    // Unfold both from the other side
    fireEvent.click(sidebarToggle('Focus'));
    fireEvent.click(portfolioToggle('Solo'));
    expect(portfolioRows()).toEqual(TREE_ORDER);
    expect(sidebarRows()).toEqual(TREE_ORDER);
    expect(window.localStorage.getItem(COLLAPSED_GROUPS_KEY)).toBeNull();
  });
});

describe('Inbox project dropdown matches the sidebar', () => {
  it('lists Pinned, then sections with sub-projects under their parent, then archived projects', () => {
    const data = arranged();
    renderApp(data, '/inbox');
    fireEvent.click(screen.getByRole('combobox', { name: /^Project/ }));
    const list = screen.getByRole('listbox', { name: 'Project' });
    const names = within(list)
      .getAllByRole('option')
      .map((o) => o.textContent);
    const nameOf = (id: string) => data.projects.find((p) => p.id === id)!.name;
    expect(names).toEqual(['All projects', ...[...TREE_ORDER, 'prj_z'].map(nameOf)]);
    // Sub-projects shown under a parent are marked; a pinned sub-project of an unpinned parent is not
    expect(list.querySelectorAll('[data-picker-child]')).toHaveLength(3);
  });
});
