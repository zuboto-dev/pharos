import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { Project, WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { UNDO_MS } from './components/SidebarProjects';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { buildSidebarTree, planProjectMove } from './lib/sidebarTree';
import { SIDEBAR_PINNED_KEY } from './lib/sidebar';
import { EMPTY_SECTIONS_KEY } from './state/sidebarActions';
import { WorkspaceProvider, type ConnectionMode } from './state/workspace';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location">{loc.pathname}</div>;
}

function renderApp(data: WorkspaceData, mode: ConnectionMode = 'offline', path = '/') {
  return render(
    <WorkspaceProvider initialData={data} initialConnectionMode={mode}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<div />} />
            <Route path="/projects/:projectId" element={<div />} />
          </Route>
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

/** The five example projects as the person's own: Business (3), Personal (1), Pharos (1 + 2 parts). */
function own(): WorkspaceData {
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
  const product = projects.find((p) => p.id === 'prj_prod')!;
  const part = (id: string, name: string): Project => ({
    ...product,
    id,
    slug: id,
    name,
    icon: undefined,
    currentStageId: null,
    parentProjectId: product.id,
  });
  projects.push(part('prj_web', 'Web App'), part('prj_srv', 'Product 2'));
  return { ...INITIAL_WORKSPACE, projects };
}

const sidebar = () => document.querySelector('aside nav') as HTMLElement;
const rows = (scope: ParentNode = sidebar()) =>
  [...scope.querySelectorAll('[data-sidebar-project]')].map((el) =>
    el.getAttribute('data-sidebar-project'),
  );
const sectionRows = (name: string) =>
  rows(sidebar().querySelector(`[data-sidebar-section="${name}"]`)!);
const pinnedRows = () => {
  const block = sidebar().querySelector('[data-sidebar-pinned]');
  return block ? rows(block) : [];
};
const rowEl = (id: string) => sidebar().querySelector(`[data-sidebar-row="${id}"]`) as HTMLElement;

function openProjectMenu(id: string) {
  fireEvent.click(sidebar().querySelector(`[data-project-menu="${id}"]`)!);
  return screen.getByRole('menu');
}
function pick(menu: HTMLElement, name: RegExp) {
  fireEvent.click(within(menu).getByRole('menuitem', { name }));
}
/** Lets the change finish (it saves after showing). */
const flush = () => act(async () => {});
const undoButton = () =>
  document.querySelector('[data-undo-sign] button') as HTMLButtonElement | null;
const undoNow = async () => {
  await flush();
  return undoButton()!;
};

function drag(from: Element, to: Element) {
  fireEvent.dragStart(from);
  fireEvent.dragOver(to);
  fireEvent.drop(to);
  fireEvent.dragEnd(from);
}

describe('Project tree in the sidebar', () => {
  it('keeps the grouping: sections by category, sub-projects (e.g. Product 2) under their parent, and the orange waiting numbers', async () => {
    renderApp(own());
    expect(sectionRows('Business')).toEqual(['prj_permit', 'prj_rem', 'prj_ops']);
    expect(sectionRows('Pharos')).toEqual(['prj_prod', 'prj_web', 'prj_srv']);
    expect(rowEl('prj_srv').querySelector('[data-sidebar-project]')!.className).toContain('pl-6');
    expect(
      document.querySelector('[data-sidebar-project="prj_permit"] [data-waiting-count]'),
    ).toBeTruthy();
    // Every row has its … menu; no Pinned block or Archived drawer while there is nothing in them
    expect(sidebar().querySelectorAll('[data-project-menu]')).toHaveLength(7);
    expect(sidebar().querySelector('[data-sidebar-pinned]')).toBeNull();
    expect(sidebar().querySelector('[data-sidebar-archived]')).toBeNull();
  });

  it('creates a project from the + menu', async () => {
    renderApp(own());
    fireEvent.click(sidebar().querySelector('[data-sidebar-add]')!);
    pick(screen.getByRole('menu'), /New project/);
    const field = within(sidebar()).getByRole('textbox', { name: 'New project name' });
    fireEvent.change(field, { target: { value: 'Garden Shed' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(within(sidebar()).getByText('Garden Shed')).toBeTruthy();
    expect(within(sidebar()).queryByRole('textbox')).toBeNull();
  });

  it('creates a section from the + menu, shows it as an empty place to drop, and a project dragged in lands there', async () => {
    renderApp(own());
    fireEvent.click(sidebar().querySelector('[data-sidebar-add]')!);
    pick(screen.getByRole('menu'), /New section/);
    const field = within(sidebar()).getByRole('textbox', { name: 'New section name' });
    fireEvent.change(field, { target: { value: 'Later' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(JSON.parse(window.localStorage.getItem(EMPTY_SECTIONS_KEY)!)).toEqual(['Later']);
    const empty = sidebar().querySelector('[data-empty-section="Later"]')!;
    expect(empty).toBeTruthy();

    drag(rowEl('prj_strat'), empty);
    expect(sectionRows('Later')).toEqual(['prj_strat']);
    expect(sidebar().querySelector('[data-empty-section="Later"]')).toBeNull();
    expect(sidebar().querySelector('[data-section-header="Later"]')).toBeTruthy();
  });

  it('pins a project from its … menu into the Pinned block, unpins it, and Undo takes a pin back', async () => {
    renderApp(own());
    pick(openProjectMenu('prj_ops'), /^Pin$/);
    expect(pinnedRows()).toEqual(['prj_ops']);
    expect(sectionRows('Business')).toEqual(['prj_permit', 'prj_rem']);

    fireEvent.click(await undoNow());
    expect(pinnedRows()).toEqual([]);
    expect(sectionRows('Business')).toEqual(['prj_permit', 'prj_rem', 'prj_ops']);

    pick(openProjectMenu('prj_ops'), /^Pin$/);
    pick(openProjectMenu('prj_ops'), /^Unpin$/);
    expect(pinnedRows()).toEqual([]);
  });

  it('renames a project in place; Escape keeps the old name; Undo restores it', async () => {
    renderApp(own());
    pick(openProjectMenu('prj_strat'), /Rename/);
    let field = within(sidebar()).getByRole('textbox', { name: 'Project name' });
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(within(rowEl('prj_strat')).getByText('Q1 Launch Strategy')).toBeTruthy();

    pick(openProjectMenu('prj_strat'), /Rename/);
    field = within(sidebar()).getByRole('textbox', { name: 'Project name' });
    fireEvent.change(field, { target: { value: 'Spring Plan' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(within(rowEl('prj_strat')).getByText('Spring Plan')).toBeTruthy();
    expect((await undoNow()).getAttribute('aria-label')).toBe(
      'Undo: Renamed Q1 Launch Strategy to Spring Plan',
    );
    fireEvent.click(await undoNow());
    expect(within(rowEl('prj_strat')).getByText('Q1 Launch Strategy')).toBeTruthy();
  });

  it('archives a project into the folded Archived drawer, and unarchives it from there', async () => {
    renderApp(own());
    pick(openProjectMenu('prj_rem'), /^Archive$/);
    expect(sectionRows('Business')).toEqual(['prj_permit', 'prj_ops']);
    const drawer = sidebar().querySelector('[data-sidebar-archived]') as HTMLElement;
    const toggle = within(drawer).getByRole('button', { name: /^Archived/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(drawer.querySelector('[data-group-count="Archived"]')!.textContent).toBe('1');
    expect(rows(drawer)).toEqual([]);

    fireEvent.click(toggle);
    expect(rows(drawer)).toEqual(['prj_rem']);
    // Archived rows offer no Pin and no Move
    const menu = openProjectMenu('prj_rem');
    expect(within(menu).queryByRole('menuitem', { name: /^Pin$/ })).toBeNull();
    expect(within(menu).queryByRole('menuitem', { name: /Move/ })).toBeNull();
    pick(menu, /Unarchive/);
    expect(sidebar().querySelector('[data-sidebar-archived]')).toBeNull();
    expect(sectionRows('Business')).toEqual(['prj_permit', 'prj_rem', 'prj_ops']);
  });

  it('asks before deleting: nothing goes until Delete is confirmed, Cancel and Escape keep it', async () => {
    renderApp(own(), 'offline', '/projects/prj_strat');
    pick(openProjectMenu('prj_strat'), /Delete/);
    let dialog = screen.getByRole('alertdialog', { name: 'Delete Q1 Launch Strategy' });
    // Asked first: the project is still there, and the safe button has the focus
    expect(rows()).toContain('prj_strat');
    expect(document.activeElement?.textContent).toBe('Cancel');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(rows()).toContain('prj_strat');

    pick(openProjectMenu('prj_strat'), /Delete/);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(rows()).toContain('prj_strat');

    pick(openProjectMenu('prj_strat'), /Delete/);
    dialog = screen.getByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(rows()).not.toContain('prj_strat');
    // It was open: the page leaves it
    expect(screen.getByTestId('location').textContent).toBe('/');
  });

  it('deleting a parent keeps its sub-projects, on their own', async () => {
    renderApp(own());
    pick(openProjectMenu('prj_prod'), /Delete/);
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('Its 2 sub-projects stay, on their own.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(rows()).toEqual(expect.arrayContaining(['prj_web', 'prj_srv']));
    expect(rows()).not.toContain('prj_prod');
  });

  it('drags a project to another place and into another section, with a drop line, and Undo puts it back', async () => {
    renderApp(own());
    const from = rowEl('prj_permit');
    fireEvent.dragStart(from);
    expect(from.className).toContain('opacity-40');
    fireEvent.dragOver(rowEl('prj_ops'));
    expect(rowEl('prj_ops').querySelector('[data-drop-line]')).toBeTruthy();
    fireEvent.drop(rowEl('prj_ops'));
    fireEvent.dragEnd(from);
    expect(sectionRows('Business')).toEqual(['prj_rem', 'prj_ops', 'prj_permit']);
    expect((await undoNow()).getAttribute('aria-label')).toBe('Undo: Moved Studio Permit & Launch');
    fireEvent.click(await undoNow());
    expect(sectionRows('Business')).toEqual(['prj_permit', 'prj_rem', 'prj_ops']);

    // Onto another section's header: it joins that section
    drag(rowEl('prj_rem'), sidebar().querySelector('[data-section-header="Pharos"]')!);
    expect(sectionRows('Pharos')).toEqual(['prj_prod', 'prj_web', 'prj_srv', 'prj_rem']);
    // Onto the Pinned place that shows while dragging: pinned
    fireEvent.dragStart(rowEl('prj_ops'));
    const pinZone = sidebar().querySelector('[data-sidebar-pinned] > div')!;
    fireEvent.dragOver(pinZone);
    fireEvent.drop(pinZone);
    expect(pinnedRows()).toEqual(['prj_ops']);
  });

  it('reordering projects that stand alone (one in their category) makes no new section header', async () => {
    const data = own();
    // Five lone categories, as on a real workspace with few projects per category
    data.projects = data.projects.map((p, i) =>
      p.parentProjectId ? p : { ...p, category: `Cat ${i}` },
    );
    renderApp(data);
    const headers = () => sidebar().querySelectorAll('[data-section-header]').length;
    const before = headers();
    drag(rowEl('prj_strat'), rowEl('prj_permit'));
    await flush();
    expect(headers()).toBe(before);
    expect(rows().indexOf('prj_strat')).toBe(rows().indexOf('prj_permit') + 1);
  });

  it('moves a section up and down from its … menu, without dragging', async () => {
    renderApp(own());
    const order = () =>
      [...sidebar().querySelectorAll('[data-sidebar-section]')].map((s) =>
        s.getAttribute('data-sidebar-section'),
      );
    fireEvent.click(sidebar().querySelector('[data-section-menu="Pharos"]')!);
    pick(screen.getByRole('menu'), /Move up/);
    expect(order()).toEqual(['Business', 'Pharos', 'Personal']);
    fireEvent.click(sidebar().querySelector('[data-section-menu="Business"]')!);
    const menu = screen.getByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: /Move up/ })).toBeNull();
    pick(menu, /Move down/);
    expect(order()).toEqual(['Pharos', 'Business', 'Personal']);
    fireEvent.click(await undoNow());
    expect(order()).toEqual(['Business', 'Pharos', 'Personal']);
  });

  it('drags a whole section to another place, and Undo puts it back', async () => {
    renderApp(own());
    const order = () =>
      [...sidebar().querySelectorAll('[data-sidebar-section]')].map((s) =>
        s.getAttribute('data-sidebar-section'),
      );
    expect(order()).toEqual(['Business', 'Personal', 'Pharos']);
    drag(
      sidebar().querySelector('[data-section-header="Business"]')!,
      sidebar().querySelector('[data-section-header="Pharos"]')!,
    );
    expect(order()).toEqual(['Personal', 'Pharos', 'Business']);
    expect(sectionRows('Pharos')).toEqual(['prj_prod', 'prj_web', 'prj_srv']);
    fireEvent.click(await undoNow());
    expect(order()).toEqual(['Business', 'Personal', 'Pharos']);
  });

  it('renames and removes a section from its … menu, with Undo', async () => {
    renderApp(own());
    fireEvent.click(sidebar().querySelector('[data-section-menu="Business"]')!);
    pick(screen.getByRole('menu'), /Rename section/);
    const field = within(sidebar()).getByRole('textbox', { name: 'Section name' });
    fireEvent.change(field, { target: { value: 'Work' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(sectionRows('Work')).toEqual(['prj_permit', 'prj_rem', 'prj_ops']);

    fireEvent.click(sidebar().querySelector('[data-section-menu="Work"]')!);
    pick(screen.getByRole('menu'), /Remove section/);
    expect(sidebar().querySelector('[data-sidebar-section="Work"]')).toBeNull();
    expect(sectionRows('Business')).toEqual(['prj_permit', 'prj_rem', 'prj_ops']);
    fireEvent.click(await undoNow());
    expect(sectionRows('Work')).toEqual(['prj_permit', 'prj_rem', 'prj_ops']);
  });

  it('moves without dragging: Move… picks section, parent and place; Alt + arrows step a row', async () => {
    renderApp(own());
    pick(openProjectMenu('prj_strat'), /Move/);
    const dialog = screen.getByRole('dialog', { name: 'Move Q1 Launch Strategy' });
    fireEvent.click(within(dialog).getByRole('combobox', { name: /^Section/ }));
    fireEvent.click(screen.getByRole('option', { name: /^Pharos/ }));
    fireEvent.click(within(dialog).getByRole('combobox', { name: /^Inside/ }));
    fireEvent.click(screen.getByRole('option', { name: /^Pharos Product/ }));
    fireEvent.click(within(dialog).getByRole('combobox', { name: /^Place/ }));
    fireEvent.click(screen.getByRole('option', { name: /After Web App/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
    expect(sectionRows('Pharos')).toEqual(['prj_prod', 'prj_web', 'prj_strat', 'prj_srv']);
    expect(rowEl('prj_strat').querySelector('[data-sidebar-project]')!.className).toContain('pl-6');

    const link = rowEl('prj_ops').querySelector('[data-sidebar-project]')!;
    fireEvent.keyDown(link, { key: 'ArrowUp', altKey: true });
    expect(sectionRows('Business')).toEqual(['prj_permit', 'prj_ops', 'prj_rem']);
    fireEvent.keyDown(rowEl('prj_ops').querySelector('[data-sidebar-project]')!, {
      key: 'ArrowDown',
      altKey: true,
    });
    expect(sectionRows('Business')).toEqual(['prj_permit', 'prj_rem', 'prj_ops']);
  });

  it('opens the menus from the keyboard: arrows move, Enter runs, Escape returns to the button', async () => {
    renderApp(own());
    const button = sidebar().querySelector('[data-project-menu="prj_ops"]') as HTMLButtonElement;
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    fireEvent.keyDown(button, { key: 'ArrowDown' });
    const menu = screen.getByRole('menu');
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual([
      'Pin',
      'Rename',
      'Move…',
      'Archive',
      'Delete…',
    ]);
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(menu, { key: 'End' });
    expect(document.activeElement).toBe(items[4]);
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('the Undo sign is an icon button that leaves on its own', async () => {
    vi.useFakeTimers();
    renderApp(own());
    pick(openProjectMenu('prj_ops'), /^Pin$/);
    const btn = await undoNow();
    expect(btn.textContent).toBe('');
    expect(btn.getAttribute('title')).toContain('Undo: Pinned Company Operations');
    act(() => {
      vi.advanceTimersByTime(UNDO_MS + 10);
    });
    expect(undoButton()).toBeNull();
  });
});

describe('Project tree with more than eight projects', () => {
  /** own() plus extra projects: Business, Personal and Pharos sections, 10 or more projects. */
  function more(count: number): WorkspaceData {
    const base = own();
    const extra: Project[] = Array.from({ length: count - base.projects.length }, (_, n) => ({
      ...base.projects[0]!,
      id: `prj_more_${n + 1}`,
      slug: `more-${n + 1}`,
      name: `Garden Plan ${n + 1}`,
      category: ['Business', 'Personal'][n % 2]!,
      currentStageId: null,
      parentProjectId: null,
      icon: undefined,
    }));
    return { ...base, projects: [...base.projects, ...extra] };
  }

  for (const n of [9, 10]) {
    it(`at ${n} projects drags a row into another section with a drop line, and Undo puts it back`, async () => {
      renderApp(more(n));
      expect(rows()).toHaveLength(n);
      const from = rowEl('prj_permit');
      expect(from.getAttribute('draggable')).toBe('true');
      fireEvent.dragStart(from);
      fireEvent.dragOver(rowEl('prj_ops'));
      expect(rowEl('prj_ops').querySelector('[data-drop-line]')).toBeTruthy();
      fireEvent.drop(rowEl('prj_ops'));
      fireEvent.dragEnd(from);
      expect(sectionRows('Business').indexOf('prj_permit')).toBe(
        sectionRows('Business').indexOf('prj_ops') + 1,
      );
      fireEvent.click(await undoNow());
      expect(sectionRows('Business')[0]).toBe('prj_permit');

      drag(rowEl('prj_rem'), sidebar().querySelector('[data-section-header="Pharos"]')!);
      expect(sectionRows('Pharos')).toContain('prj_rem');
      fireEvent.click(await undoNow());
      expect(sectionRows('Business')).toContain('prj_rem');
    });
  }

  it('at 10 projects the project and section menus are all there, and Undo takes a pin back', async () => {
    renderApp(more(10));
    const menu = openProjectMenu('prj_ops');
    for (const name of [/^Pin$/, /^Rename$/, /^Move…$/, /^Archive$/, /^Delete…$/])
      expect(within(menu).getByRole('menuitem', { name })).toBeTruthy();
    pick(menu, /^Pin$/);
    expect(pinnedRows()).toEqual(['prj_ops']);
    fireEvent.click(await undoNow());
    expect(pinnedRows()).toEqual([]);

    // A section's … menu: rename, move up and down, remove
    const order = () =>
      [...sidebar().querySelectorAll('[data-sidebar-section]')].map((s) =>
        s.getAttribute('data-sidebar-section'),
      );
    const before = order();
    const second = before[1]!;
    fireEvent.click(sidebar().querySelector(`[data-section-menu="${second}"]`)!);
    const sectionMenu = screen.getByRole('menu');
    for (const name of [/Rename section/, /Move up/, /Move down/])
      expect(within(sectionMenu).getByRole('menuitem', { name })).toBeTruthy();
    pick(sectionMenu, /Move up/);
    expect(order()[0]).toBe(second);
    fireEvent.click(await undoNow());
    expect(order()).toEqual(before);

    // Alt + arrows step a row, as with fewer projects
    const link = sidebar().querySelector('[data-sidebar-project="prj_rem"]')!;
    expect(link.getAttribute('aria-keyshortcuts')).toBe('Alt+ArrowUp Alt+ArrowDown');
  });
});

describe('Where a group ends in the sidebar', () => {
  const members = (name: string) =>
    sidebar().querySelector(`[data-group-members="${name}"]`) as HTMLElement | null;

  it('indents group members under a guide line; projects after the group are not under it', () => {
    renderApp(own());
    const order = [...sidebar().querySelectorAll('[data-sidebar-section]')].map((s) =>
      s.getAttribute('data-sidebar-section'),
    );
    // Business (a group) is followed by Personal (one project, no header)
    expect(order.indexOf('Personal')).toBe(order.indexOf('Business') + 1);
    const business = members('Business')!;
    expect(business.className).toContain('ml-3');
    expect(business.querySelector('[data-group-guide="Business"]')).toBeTruthy();
    expect(rows(business)).toEqual(['prj_permit', 'prj_rem', 'prj_ops']);
    // Sub-projects keep their own deeper indent inside the group
    expect(rows(members('Pharos')!)).toEqual(['prj_prod', 'prj_web', 'prj_srv']);
    expect(rowEl('prj_srv').querySelector('[data-sidebar-project]')!.className).toContain('pl-6');
    // The project after the group stands outside: no indent, no line, a gap before it
    expect(rowEl('prj_strat').closest('[data-group-members]')).toBeNull();
    expect(sidebar().querySelector('[data-group-guide="Personal"]')).toBeNull();
    expect(sidebar().querySelector('[data-group-end="Business"]')!.className).toContain('h-2');
  });

  it('folding a group hides its line; unfolding brings it back', () => {
    renderApp(own());
    const toggle = sidebar().querySelector('button[data-group="Business"]')!;
    fireEvent.click(toggle);
    expect(sidebar().querySelector('[data-group-guide="Business"]')).toBeNull();
    expect(members('Business')).toBeNull();
    fireEvent.click(toggle);
    expect(sidebar().querySelector('[data-group-guide="Business"]')).toBeTruthy();
  });

  it('the drop line sits at the indent of where the project lands: into the group, or after it', async () => {
    renderApp(own());
    // Just below the last member: indented, inside the group, and the project joins the group
    fireEvent.dragStart(rowEl('prj_prod'));
    fireEvent.dragOver(rowEl('prj_ops'));
    const into = rowEl('prj_ops').querySelector('[data-drop-line="after"]')!;
    expect(into.closest('[data-group-members="Business"]')).toBeTruthy();
    fireEvent.drop(rowEl('prj_ops'));
    fireEvent.dragEnd(rowEl('prj_prod'));
    expect(sectionRows('Business')).toEqual([
      'prj_permit',
      'prj_rem',
      'prj_ops',
      'prj_prod',
      'prj_web',
      'prj_srv',
    ]);
    fireEvent.click(await undoNow());
    expect(sectionRows('Business')).toEqual(['prj_permit', 'prj_rem', 'prj_ops']);

    // In the space after the group: the line shows on the next project, at its outer indent
    const gap = sidebar().querySelector('[data-group-end="Business"]')!;
    fireEvent.dragStart(rowEl('prj_web'));
    fireEvent.dragOver(gap);
    const after = rowEl('prj_strat').querySelector('[data-drop-line="before"]')!;
    expect(after).toBeTruthy();
    expect(after.closest('[data-group-members]')).toBeNull();
    fireEvent.drop(gap);
    fireEvent.dragEnd(rowEl('prj_web'));
    await flush();
    expect(sectionRows('Business')).toEqual(['prj_permit', 'prj_rem', 'prj_ops']);
    expect(rows().indexOf('prj_web')).toBe(rows().indexOf('prj_strat') - 1);
    expect(rowEl('prj_web').closest('[data-group-members="Business"]')).toBeNull();
  });

  it('below a sub-project at the end of a group the line starts at the sub-project indent, and the drop makes a sub-project', async () => {
    renderApp(own());
    // The Pharos group ends with Product 2, a sub-project of Pharos Product
    expect(sectionRows('Pharos').at(-1)).toBe('prj_srv');
    fireEvent.dragStart(rowEl('prj_strat'));
    fireEvent.dragOver(rowEl('prj_srv'));
    const line = rowEl('prj_srv').querySelector('[data-drop-line="after"]')!;
    expect(line.getAttribute('data-drop-indent')).toBe('sub-project');
    expect(line.className).toContain('left-6');
    // A top-level member's line starts at the member indent
    fireEvent.dragOver(rowEl('prj_ops'));
    const member = rowEl('prj_ops').querySelector('[data-drop-line]')!;
    expect(member.getAttribute('data-drop-indent')).toBe('project');
    expect(member.className).toContain('left-1');
    fireEvent.dragOver(rowEl('prj_srv'));
    fireEvent.drop(rowEl('prj_srv'));
    fireEvent.dragEnd(rowEl('prj_strat'));
    await flush();
    expect(sectionRows('Pharos').at(-1)).toBe('prj_strat');
    expect(rowEl('prj_strat').querySelector('[data-sidebar-project]')!.className).toContain('pl-6');
  });
});

describe('Project tree in the sidebar that slides out from the rail', () => {
  it('menus, drag, Undo and the delete question work there, and stay when it closes', async () => {
    vi.useFakeTimers();
    window.localStorage.setItem(SIDEBAR_PINNED_KEY, '0');
    renderApp(own());
    const peek = () => document.querySelector<HTMLElement>('[data-sidebar="peek"]');
    const openPeek = () => {
      fireEvent.mouseEnter(document.querySelector('[data-rail-nav]')!);
      act(() => {
        vi.advanceTimersByTime(120);
      });
    };
    const closePeek = () => {
      fireEvent.mouseLeave(peek()!);
      act(() => {
        vi.advanceTimersByTime(400);
      });
    };
    openPeek();
    const inPeek = (sel: string) => peek()!.querySelector(sel)!;
    // Drag inside it, then let it close: the Undo sign stays, next to the rail
    drag(inPeek('[data-sidebar-row="prj_permit"]'), inPeek('[data-sidebar-row="prj_ops"]'));
    await flush();
    closePeek();
    expect(peek()).toBeNull();
    expect(undoButton()).toBeTruthy();
    expect(document.querySelector('[data-undo-sign]')!.className).toContain('left-28');
    fireEvent.click(undoButton()!);
    await flush();

    // The … menu in it; the delete question stays after it closes and asks before anything goes
    openPeek();
    fireEvent.click(inPeek('[data-project-menu="prj_strat"]'));
    pick(screen.getByRole('menu'), /Delete/);
    // The question takes the focus, which closes the sliding sidebar; the question stays
    expect(peek()).toBeNull();
    const dialog = screen.getByRole('alertdialog', { name: 'Delete Q1 Launch Strategy' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    openPeek();
    expect(rows(peek()!)).not.toContain('prj_strat');
    expect(rows(peek()!)).toContain('prj_permit');
  });
});

describe('Project tree saves through the sidebar endpoints', () => {
  it('creates, pins, renames, archives, reorders with Undo and deletes through the server', async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
    const data = own();
    const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (url !== '/api/workspace') calls.push({ method, url, body });
      if (url === '/api/workspace') return new Response('{}', { status: 500 });
      if (url === '/api/projects' && method === 'POST')
        return Response.json(
          { project: { ...data.projects[0]!, id: 'prj_new', slug: 'new', name: body.name } },
          { status: 201 },
        );
      return Response.json({});
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('EventSource', undefined);
    renderApp(data, 'server');

    fireEvent.click(sidebar().querySelector('[data-sidebar-add]')!);
    pick(screen.getByRole('menu'), /New project/);
    const field = within(sidebar()).getByRole('textbox', { name: 'New project name' });
    fireEvent.change(field, { target: { value: 'Garden Shed' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(within(sidebar()).getByText('Garden Shed')).toBeTruthy());

    pick(openProjectMenu('prj_ops'), /^Pin$/);
    await waitFor(() => expect(undoButton()).toBeTruthy());
    pick(openProjectMenu('prj_strat'), /^Archive$/);
    await waitFor(() => expect(sidebar().querySelector('[data-sidebar-archived]')).toBeTruthy());

    drag(rowEl('prj_permit'), rowEl('prj_rem'));
    await waitFor(() => expect(undoButton()!.getAttribute('aria-label')).toContain('Moved'));
    fireEvent.click(undoButton()!);
    await waitFor(() =>
      expect(calls.filter((c) => c.url === '/api/projects/reorder')).toHaveLength(2),
    );

    pick(openProjectMenu('prj_rem'), /Delete/);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
    );
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));

    expect(calls[0]).toEqual({
      method: 'POST',
      url: '/api/projects',
      body: { name: 'Garden Shed' },
    });
    expect(calls[1]).toEqual({
      method: 'PATCH',
      url: '/api/projects/prj_ops',
      body: { pinned: true },
    });
    expect(calls[2]).toEqual({
      method: 'PATCH',
      url: '/api/projects/prj_strat',
      body: { archived: true },
    });
    const [moveCall, undoCall] = calls.filter((c) => c.url === '/api/projects/reorder');
    const moved = (moveCall!.body as { updates: Array<{ projectId: string; sortOrder: number }> })
      .updates;
    const back = (undoCall!.body as { updates: Array<{ projectId: string; sortOrder: number }> })
      .updates;
    expect(moved.map((u) => u.projectId).sort()).toEqual(back.map((u) => u.projectId).sort());
    const order = (u: Array<{ projectId: string; sortOrder: number }>) =>
      [...u].sort((a, b) => a.sortOrder - b.sortOrder).map((x) => x.projectId);
    expect(order(moved).indexOf('prj_permit')).toBeGreaterThan(order(moved).indexOf('prj_rem'));
    expect(order(back).indexOf('prj_permit')).toBeLessThan(order(back).indexOf('prj_rem'));
    expect(calls.at(-1)).toEqual({
      method: 'DELETE',
      url: '/api/projects/prj_rem',
      body: undefined,
    });
  });
});

describe('Move plans', () => {
  it('keeps a sub-project under a parent that is archived, and a pinned sub-project keeps its parent', () => {
    const data = own();
    const projects = data.projects.map((p) =>
      p.id === 'prj_prod'
        ? { ...p, archivedAt: '2026-12-01T00:00:00Z' }
        : p.id === 'prj_web'
          ? { ...p, pinned: true }
          : p,
    );
    // Parent archived: its parts stand alone in the Pharos section and keep the link
    const plan = planProjectMove(projects, 'prj_permit', { kind: 'after', refId: 'prj_ops' })!;
    expect(plan.updates.find((u) => u.projectId === 'prj_srv')?.parentProjectId ?? 'prj_prod').toBe(
      'prj_prod',
    );
    const pinnedPart = buildSidebarTree(
      data.projects.map((p) => (p.id === 'prj_web' ? { ...p, pinned: true } : p)),
    ).pinned;
    expect(pinnedPart.map((e) => e.project.id)).toEqual(['prj_web']);
    // Not allowed: a parent inside another project (one level only)
    expect(
      planProjectMove(data.projects, 'prj_prod', { kind: 'inside', parentId: 'prj_ops' }),
    ).toBeNull();
  });
});
