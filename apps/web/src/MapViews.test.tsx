import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { Item, WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { WorkspaceProvider } from './state/workspace';
import { ViewPicker } from './components/map/ViewPicker';
import { MAP_VIEWS, DEFAULT_VIEW, availableViews, resolveView, shownViews, viewById } from './components/map/registry';
import { MAP_VIEWS_KEY, readViewPrefs } from './components/map/prefs';
import {
  hasDates,
  hasDependencies,
  hasEvidence,
  hasPeople,
  hasStages,
  isSoftwareProject,
} from './components/map/availability';
import type { MapData, MapViewDef } from './components/map/types';
import { groupOnStages, mapContextFor } from './lib/mapPlaces';
import { pickAt } from './lib/pickOnScreen';
import {
  PLAN_ROWS_MAX,
  PLAN_W_DONE,
  PLAN_W_MOST,
  computePlanLayout,
  planRectOf,
  planStageWidth,
} from './components/map/views/plan/planLayout';

/**
 * The map's frame and its views: one dropdown in the map bar picks the view (Plan, List and the
 * views added later), remembered per project, with views hidden per project; the selection and
 * its panel stay across a switch; Plan is the first layer of the stage map.
 */

let lastLocation = '';
function LocationProbe() {
  const loc = useLocation();
  lastLocation = `${loc.pathname}${loc.search}`;
  return null;
}

let widthDesc: PropertyDescriptor | undefined;
beforeEach(() => {
  widthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1100 });
});
afterEach(() => {
  cleanup();
  if (widthDesc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', widthDesc);
  else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  vi.restoreAllMocks();
  window.localStorage.clear();
});

function renderAt(entry: string, data: WorkspaceData = INITIAL_WORKSPACE) {
  return render(
    <WorkspaceProvider initialData={data}>
      <MemoryRouter initialEntries={[entry]}>
        <LocationProbe />
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

const picker = () => screen.getByRole('button', { name: /^View: / });
function openMenu() {
  fireEvent.click(picker());
  return screen.getByRole('menu', { name: 'Views' });
}
function chooseView(label: string) {
  openMenu();
  fireEvent.click(screen.getByRole('menuitemradio', { name: label }));
}
/** Plan and List: the views built here. Views added later may sit between them; they are left out. */
const CORE = ['plan', 'list'];
const core = (ids: readonly string[]) => ids.filter((id) => CORE.includes(id));
const coreLabels = (labels: readonly (string | null)[]) => labels.filter((l) => l === 'Plan' || l === 'List');
const viewShown = (c: HTMLElement) => c.querySelector('[data-map-view]')?.getAttribute('data-map-view');

function mapDataFor(data: WorkspaceData, projectId: string): MapData {
  const ctx = mapContextFor(data, projectId)!;
  return {
    project: data.projects.find((p) => p.id === projectId)!,
    stages: [...ctx.stages],
    items: ctx.items.map((i) => ({
      ...i,
      dependsOnItemIds: i.dependsOnItemIds ?? [],
      relatedDocumentIds: i.relatedDocumentIds ?? [],
      evidenceFileIds: i.evidenceFileIds ?? [],
    })),
    documents: ctx.documents.map((d) => ({ ...d, sourceFileIds: d.sourceFileIds ?? [] })),
    decisions: ctx.decisions.map((d) => ({ ...d, sourceFileIds: d.sourceFileIds ?? [] })),
    files: [...(ctx.files ?? [])],
  };
}

describe('The registry: each view a module, shown only when the project has its data', () => {
  it('finds every view folder by itself, in dropdown order, each with id, label, icon, rule and component', () => {
    const ids = MAP_VIEWS.map((v) => v.id);
    expect(core(ids)).toEqual(['plan', 'list']);
    // Each id once, in dropdown order; Plan first, List last
    expect(new Set(ids).size).toBe(ids.length);
    const orders = MAP_VIEWS.map((v) => v.order);
    expect([...orders].sort((a, b) => a - b)).toEqual(orders);
    expect(ids[0]).toBe('plan');
    expect(ids[ids.length - 1]).toBe('list');
    for (const v of MAP_VIEWS) {
      expect(typeof v.label).toBe('string');
      expect(v.icon).toBeTruthy();
      expect(typeof v.isAvailable).toBe('function');
      expect(v.Component).toBeTruthy();
    }
    expect(DEFAULT_VIEW).toBe('plan');
    // The old address value still opens the plan
    expect(viewById('map')?.id).toBe('plan');
  });

  it('the availability rules: stages, links, reports or decisions, assignees, dates, software', () => {
    const base = mapDataFor(INITIAL_WORKSPACE, 'prj_permit');
    expect(hasStages(base)).toBe(true);
    expect(hasStages({ ...base, stages: [] })).toBe(false);
    expect(hasDependencies(base)).toBe(true);
    expect(hasDependencies({ ...base, items: base.items.map((i) => ({ ...i, dependsOnItemIds: [] })) })).toBe(false);
    expect(hasEvidence(base)).toBe(true);
    expect(hasEvidence({ ...base, documents: [], decisions: [] })).toBe(false);
    const nobody = base.items.map((i) => ({ ...i, assignee: undefined }));
    expect(hasPeople({ ...base, items: nobody })).toBe(false);
    expect(hasPeople({ ...base, items: [{ ...nobody[0]!, assignee: 'gemini' }] })).toBe(true);
    const undated = base.items.map((i) => ({ ...i, doneAt: undefined, dueDate: undefined }));
    const noTargets = base.stages.map((s) => ({ ...s, targetDate: undefined }));
    expect(hasDates({ items: undated, stages: noTargets })).toBe(false);
    expect(hasDates({ items: [{ ...undated[0]!, dueDate: '2026-12-18' }], stages: noTargets })).toBe(true);
    expect(hasDates({ items: undated, stages: [{ ...noTargets[0]!, targetDate: '2026-12-18' }] })).toBe(true);
  });

  it('a software project: a merge decision or report, or a Product, Engineering or Software category', () => {
    const d = mapDataFor(INITIAL_WORKSPACE, 'prj_permit');
    const legal = { ...d, project: { ...d.project, category: 'Legal' }, documents: [], decisions: [] };
    expect(isSoftwareProject(legal)).toBe(false);
    for (const category of ['Product', 'engineering', ' Software ']) {
      expect([category, isSoftwareProject({ ...legal, project: { ...legal.project, category } })]).toEqual([category, true]);
    }
    for (const category of ['Operations', 'Compliance', 'Strategy', '']) {
      expect([category, isSoftwareProject({ ...legal, project: { ...legal.project, category } })]).toEqual([category, false]);
    }
    const dec = d.decisions[0]!;
    expect(isSoftwareProject({ ...legal, decisions: [{ ...dec, title: 'Merge feat/plan-view into main' }] })).toBe(true);
    expect(isSoftwareProject({ ...legal, decisions: [{ ...dec, title: 'Emerge from review' }] })).toBe(false);
    const doc = d.documents[0]!;
    for (const title of ['Ready to merge: plan view', 'Merge Review — dropdown', 'Merged: list view']) {
      expect([title, isSoftwareProject({ ...legal, documents: [{ ...doc, title }] })]).toEqual([title, true]);
    }
  });

  it('which view is on: the address, then the stored choice, then Plan; a hidden or missing one falls back', () => {
    const data = mapDataFor(INITIAL_WORKSPACE, 'prj_permit');
    const available = availableViews(data);
    expect(core(available.map((v) => v.id))).toEqual(['plan', 'list']);
    expect(resolveView(available, 'list', 'plan')?.id).toBe('list');
    expect(resolveView(available, undefined, 'list')?.id).toBe('list');
    expect(resolveView(available, undefined, undefined)?.id).toBe('plan');
    expect(resolveView(available, 'no-such-view', undefined)?.id).toBe('plan');
    // Hidden: not shown, so not chosen
    const shown = shownViews(available, ['plan']);
    expect(core(shown.map((v) => v.id))).toEqual(['list']);
    expect(resolveView(shown, undefined, 'plan')?.id).toBe(shown[0]!.id);
    // Never none: hiding every view keeps the first
    expect(shownViews(available, available.map((v) => v.id)).map((v) => v.id)).toEqual(['plan']);
    // A project with no stages has no plan: the list
    expect(core(availableViews({ ...data, stages: [] }).map((v) => v.id))).toEqual(['list']);
  });
});

describe('The view dropdown in the map bar', () => {
  it('lists the views, a menu to show or hide each one, and no separate Map and List buttons', () => {
    renderAt('/projects/prj_permit');
    expect(screen.queryByRole('button', { name: 'Map' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'List' })).toBeNull();
    expect(picker().getAttribute('aria-haspopup')).toBe('menu');
    const menu = openMenu();
    const options = within(menu).getAllByRole('menuitemradio');
    expect(options[0]!.textContent).toBe('Plan');
    expect(options[options.length - 1]!.textContent).toBe('List');
    expect(options.filter((o) => o.getAttribute('aria-checked') === 'true').map((o) => o.textContent)).toEqual(['Plan']);
    // No boards yet: no empty heading
    expect(within(menu).queryByRole('group', { name: 'Boards made by agents' })).toBeNull();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Show or hide views' }));
    const settings = screen.getByRole('menu', { name: 'Show or hide views' });
    expect(coreLabels(within(settings).getAllByRole('menuitemcheckbox').map((b) => b.getAttribute('aria-label')))).toEqual(['Plan', 'List']);
    // Escape closes the menu only
    fireEvent.keyDown(menu, { key: 'Escape' });
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Views' })).toBeNull();
  });

  it('boards made by agents sit in their own group, once there are any', () => {
    const views = MAP_VIEWS as MapViewDef[];
    const onChange = vi.fn();
    render(
      <ViewPicker
        value="plan"
        views={views}
        available={views}
        hidden={[]}
        boards={[{ id: 'doc_board_1', title: 'Path to a public release', by: 'Gemini' }]}
        onChange={onChange}
        onHiddenChange={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'View: Plan' }));
    const group = screen.getByRole('group', { name: 'Boards made by agents' });
    const board = within(group).getByRole('menuitemradio', { name: /Path to a public release/ });
    expect(board.textContent).toContain('Gemini');
    fireEvent.click(board);
    expect(onChange).toHaveBeenCalledWith('board:doc_board_1');
  });
});

describe('The chosen view and the hidden views are kept per project, in this browser', () => {
  it('a choice is remembered for its project only and comes back on the next visit', () => {
    const first = renderAt('/projects/prj_permit');
    expect(viewShown(first.container)).toBe('plan');
    chooseView('List');
    expect(viewShown(first.container)).toBe('list');
    expect(lastLocation).toBe('/projects/prj_permit?view=list');
    expect(readViewPrefs('prj_permit')).toEqual({ view: 'list', hidden: [] });
    expect(window.localStorage.getItem(`${MAP_VIEWS_KEY}:prj_permit`)).toBeTruthy();
    cleanup();

    // Back later, with no view in the address: the List again
    const again = renderAt('/projects/prj_permit');
    expect(viewShown(again.container)).toBe('list');
    expect(screen.getByRole('button', { name: 'View: List' })).toBeTruthy();
    cleanup();

    // Another project keeps its own: the Plan
    const other = renderAt('/projects/prj_rem');
    expect(viewShown(other.container)).toBe('plan');
    cleanup();

    // Choosing the Plan again clears the address and is kept too
    const back = renderAt('/projects/prj_permit');
    chooseView('Plan');
    expect(lastLocation).toBe('/projects/prj_permit');
    expect(readViewPrefs('prj_permit').view).toBe('plan');
  });

  it('a hidden view leaves the dropdown for that project; the last view shown cannot be hidden', () => {
    renderAt('/projects/prj_permit');
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Show or hide views' }));
    const settings = screen.getByRole('menu', { name: 'Show or hide views' });
    const options = () =>
      within(screen.getByRole('menu', { name: 'Views' })).getAllByRole('menuitemradio').map((o) => o.textContent);
    fireEvent.click(within(settings).getByRole('menuitemcheckbox', { name: 'List' }));
    expect(readViewPrefs('prj_permit').hidden).toEqual(['list']);
    expect(options()).not.toContain('List');
    // Hide every other view: Plan is the last one shown, and its box cannot be cleared
    for (const box of within(settings).getAllByRole('menuitemcheckbox')) {
      if (box.getAttribute('aria-label') !== 'Plan' && box.getAttribute('aria-checked') === 'true') fireEvent.click(box);
    }
    const plan = within(settings).getByRole('menuitemcheckbox', { name: 'Plan' }) as HTMLButtonElement;
    expect(plan.disabled).toBe(true);
    fireEvent.click(plan);
    expect(options()).toEqual(['Plan']);
    cleanup();

    // Kept: the next visit lists only Plan; another project still lists List
    renderAt('/projects/prj_permit');
    expect(within(openMenu()).getAllByRole('menuitemradio').map((o) => o.textContent)).toEqual(['Plan']);
    cleanup();
    renderAt('/projects/prj_rem');
    expect(within(openMenu()).getAllByRole('menuitemradio').map((o) => o.textContent)).toContain('List');
  });

  it('a hidden view asked for in the address falls back to the first view shown', () => {
    window.localStorage.setItem(`${MAP_VIEWS_KEY}:prj_permit`, JSON.stringify({ hidden: ['list'] }));
    const { container } = renderAt('/projects/prj_permit?view=list');
    expect(viewShown(container)).toBe('plan');
  });
});

describe('The selection keeps its place across views', () => {
  it('a task chosen on the plan stays chosen in the List, its panel open, and comes back outlined on the plan', () => {
    const { container } = renderAt('/projects/prj_permit');
    const row = container.querySelector<HTMLElement>('[data-plan-row="item:itm_prm_4"]')!;
    fireEvent.click(row);
    // A row opens the task beside the plan; the plan stays on its layer
    expect(container.querySelector('.map-plane')!.getAttribute('data-map-layer')).toBe('1');
    const title = INITIAL_WORKSPACE.items.find((i) => i.id === 'itm_prm_4')!.title;
    const heading = () =>
      within(screen.getByLabelText('Selection details')).getAllByRole('heading').some((h) => h.textContent === title)
        ? title
        : null;
    expect(heading()).toBe(title);
    expect(container.querySelector('[data-plan-row="item:itm_prm_4"]')!.hasAttribute('data-selected')).toBe(true);
    expect(lastLocation).toBe('/projects/prj_permit?task=itm_prm_4');

    chooseView('List');
    expect(viewShown(container)).toBe('list');
    expect(screen.getByLabelText('Selection details').getAttribute('data-panel-kind')).toBe('item');
    expect(heading()).toBe(title);
    // Its row in the list is the current one
    expect(container.querySelector('[data-task-row="itm_prm_4"]')!.getAttribute('aria-current')).toBe('true');
    expect(new URLSearchParams(lastLocation.split('?')[1]).get('view')).toBe('list');
    expect(new URLSearchParams(lastLocation.split('?')[1]).get('task')).toBe('itm_prm_4');

    chooseView('Plan');
    // Back on the plan (not inside the task): the row outlined, the panel still open
    expect(container.querySelector('.map-plane')!.getAttribute('data-map-layer')).toBe('1');
    expect(container.querySelector('[data-plan-row="item:itm_prm_4"]')!.hasAttribute('data-selected')).toBe(true);
    expect(heading()).toBe(title);
  });

  it('switching to the plan brings the selected row into the middle of the box', () => {
    const { container } = renderAt('/projects/prj_permit?view=list');
    fireEvent.click(container.querySelector<HTMLElement>('[data-task-row="itm_prm_9"]')!);
    chooseView('Plan');
    const plane = container.querySelector<HTMLElement>('.map-plane')!;
    const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/.exec(plane.style.transform)!;
    const row = container.querySelector<HTMLElement>('[data-plan-row="item:itm_prm_9"]')!;
    const s = Number(m[3]);
    const centreX = Number(m[1]) + (parseFloat(row.style.left) + parseFloat(row.style.width) / 2) * s;
    // The row is inside the part of the box the panel leaves free
    expect(centreX).toBeGreaterThan(0);
    expect(centreX).toBeLessThan(1100 - 360);
  });

  it('a done task selected on the plan shows in the List too (the list opens on all tasks)', () => {
    const { container } = renderAt('/projects/prj_permit');
    const done = INITIAL_WORKSPACE.items.find((i) => i.projectId === 'prj_permit' && i.status === 'done')!;
    // The phase's Done pile is small enough to show its rows
    const row = container.querySelector<HTMLElement>(`[data-plan-row="item:${done.id}"]`)!;
    expect(row).toBeTruthy();
    fireEvent.click(row);
    chooseView('List');
    expect(container.querySelector(`[data-task-row="${done.id}"]`)!.getAttribute('aria-current')).toBe('true');
  });
});

describe('List as a view', () => {
  it('is today\'s list: tasks by phase, its filters in the bar, the panel beside it, ?view=list in the address', () => {
    const { container } = renderAt('/projects/prj_permit?view=list');
    expect(screen.getByRole('region', { name: 'Task list' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Project map' })).toBeNull();
    expect(screen.getAllByRole('combobox', { name: /^Show tasks/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'What the task marks mean' })).toBeTruthy();
    for (const name of ['Up one layer', 'Zoom in', 'View options']) expect(screen.queryByRole('button', { name })).toBeNull();
    fireEvent.click(container.querySelector<HTMLElement>('[data-task-row="itm_prm_3"]')!);
    const panel = screen.getByLabelText('Selection details');
    // Beside the list, not over it
    expect(panel.className).not.toContain('absolute');
  });

  it('"show me where" from the List lands on the plan and keeps the plan as the choice', () => {
    window.localStorage.setItem(`${MAP_VIEWS_KEY}:prj_permit`, JSON.stringify({ view: 'list', hidden: [] }));
    const { container } = renderAt('/projects/prj_permit?find=task:itm_prm_4');
    expect(viewShown(container)).toBe('plan');
    expect(container.querySelector('[data-map-located="item:itm_prm_4"]')).toBeTruthy();
    expect(readViewPrefs('prj_permit').view).toBe('plan');
  });
});

/** The permit project with a crowded phase 3: many open tasks, many done ones, many reports. */
function crowded(): WorkspaceData {
  const data = structuredClone(INITIAL_WORKSPACE);
  const tmpl = data.items.find((i) => i.id === 'itm_prm_3')!;
  const add = (id: string, status: Item['status']) =>
    data.items.push({ ...tmpl, id, title: `Extra ${id}`, status, dependsOnItemIds: [], relatedDocumentIds: [], comments: [] });
  for (let n = 0; n < 15; n++) add(`itm_x_open_${n}`, 'open');
  for (let n = 0; n < 6; n++) add(`itm_x_done_${n}`, 'done');
  return data;
}
function planOf(data: WorkspaceData, open?: ReadonlySet<string>) {
  const ctx = mapContextFor(data, 'prj_permit')!;
  return computePlanLayout({
    stages: ctx.stages,
    items: ctx.items,
    documents: ctx.documents,
    decisions: ctx.decisions,
    files: ctx.files,
    stageRelated: groupOnStages(ctx),
    planOpen: open,
    currentStageId: ctx.project.currentStageId ?? undefined,
  });
}

describe('Plan: what is left, stage by stage', () => {
  it('phases with open work get the most room; a phase with none is narrow', () => {
    expect(planStageWidth(0, 10)).toBe(PLAN_W_DONE);
    expect(planStageWidth(10, 10)).toBe(PLAN_W_MOST);
    expect(planStageWidth(2, 10)).toBeGreaterThan(PLAN_W_DONE);
    expect(planStageWidth(2, 10)).toBeLessThan(PLAN_W_MOST);
    const layout = planOf(crowded());
    const w = (id: string) => layout.stageRects.get(id)!.w;
    expect(w('stg_prm_3')).toBe(PLAN_W_MOST);
    for (const id of ['stg_prm_1', 'stg_prm_2', 'stg_prm_4', 'stg_prm_5']) expect(w(id)).toBeLessThan(w('stg_prm_3'));
  });

  it('the rule of 3: 3 or fewer as rows in place, more fold into a stack with one square each; Not done folds past 12', () => {
    const layout = planOf(crowded());
    const piles = layout.plan!.piles.filter((p) => p.stageId === 'stg_prm_3');
    const notDone = piles.find((p) => p.kind === 'notdone')!;
    expect(notDone.rows).toHaveLength(PLAN_ROWS_MAX);
    expect(notDone.stack!.members).toHaveLength(notDone.count - PLAN_ROWS_MAX);
    const done = piles.find((p) => p.kind === 'done')!;
    expect(done.count).toBeGreaterThan(3);
    expect(done.rows).toHaveLength(0);
    expect(done.stack!.members).toEqual(done.members);
    // Small piles elsewhere: rows, no stack
    for (const p of layout.plan!.piles.filter((x) => x.count <= 3)) {
      expect([p.key, p.rows.length, Boolean(p.stack)]).toEqual([p.key, p.count, false]);
    }
    // Opened in place: the stack becomes rows under a header that folds it
    const opened = planOf(crowded(), new Set(['stg_prm_3:done', 'stg_prm_3:notdone']));
    const openDone = opened.plan!.piles.find((p) => p.key === 'stg_prm_3:done')!;
    expect(openDone.rows.map((r) => r.key)).toEqual(done.members);
    expect(openDone.stack).toBeUndefined();
    expect(opened.plan!.piles.find((p) => p.key === 'stg_prm_3:notdone')!.rows).toHaveLength(notDone.count);
    // Every thing has a place: its row, or its stack
    for (const key of done.members) expect(planRectOf(layout, key)).toEqual(done.stack!.rect);
  });

  it('on screen: a click on a stack opens it in place as rows; its header folds it again; a phase header goes in', () => {
    const { container } = renderAt('/projects/prj_permit', crowded());
    const stack = container.querySelector<HTMLElement>('[data-plan-stack="stg_prm_3:done"]')!;
    expect(stack.querySelectorAll('[data-plan-square]').length).toBeGreaterThan(3);
    const before = container.querySelectorAll('[data-plan-row]').length;
    fireEvent.click(stack);
    expect(container.querySelector('[data-plan-stack="stg_prm_3:done"]')).toBeNull();
    expect(container.querySelectorAll('[data-plan-row]').length).toBeGreaterThan(before);
    expect(container.querySelector('.map-plane')!.getAttribute('data-map-layer')).toBe('1');
    const head = container.querySelector<HTMLElement>('[data-plan-pile-head="stg_prm_3:done"] button')!;
    expect(head.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(head);
    expect(container.querySelector('[data-plan-stack="stg_prm_3:done"]')).toBeTruthy();
    // Click-to-enter works as before: the phase header goes into the phase
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-phase="stg_prm_3"]')!);
    expect(container.querySelector('.map-plane')!.getAttribute('data-map-layer')).toBe('2');
  });

  it('Copy reference can pick a task, decision or report row on the plan', () => {
    const { container } = renderAt('/projects/prj_permit');
    const rows = [...container.querySelectorAll<HTMLElement>('[data-plan-row]')];
    const keys = rows.map((r) => pickAt(r, '/projects/prj_permit')?.key);
    expect(keys).toContain('task:itm_prm_4');
    const kinds = new Set(keys.map((k) => k?.split(':')[0]));
    for (const kind of ['task', 'decision']) expect(kinds.has(kind)).toBe(true);
    for (const k of keys) expect(k).toMatch(/^(task|decision|report):/);
  });

  it('a progress line on top: one mark per phase, the done stretch heavy, the total and where the project is', () => {
    const { container } = renderAt('/projects/prj_permit');
    const stages = INITIAL_WORKSPACE.stages.filter((s) => s.projectId === 'prj_permit');
    expect(container.querySelectorAll('[data-plan-mark]').length).toBe(stages.length);
    expect(container.querySelectorAll('[data-plan-line]').length).toBe(stages.length - 1);
    const items = INITIAL_WORKSPACE.items.filter((i) => i.projectId === 'prj_permit' && i.stageId);
    const done = items.filter((i) => i.status === 'done').length;
    expect(container.querySelector('[data-plan-total]')!.textContent).toContain(`${done} of ${items.length} tasks done`);
    const project = INITIAL_WORKSPACE.projects.find((p) => p.id === 'prj_permit')!;
    if (project.currentStageId) {
      expect(container.querySelector('[data-plan-here]')!.getAttribute('data-plan-here')).toBe(project.currentStageId);
    }
  });
});
