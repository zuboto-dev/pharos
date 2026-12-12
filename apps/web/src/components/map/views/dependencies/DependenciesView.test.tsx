import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { Project, Stage, WorkspaceData } from '@pharos/schema';
import { AppShell } from '../../../AppShell';
import { INITIAL_WORKSPACE } from '../../../../data/fixtures';
import { ProjectProgressPage } from '../../../../pages/ProjectProgressPage';
import { WorkspaceProvider } from '../../../../state/workspace';
import { pickAt } from '../../../../lib/pickOnScreen';
import { MAP_VIEWS, availableViews } from '../../registry';
import type { MapData, MapItem, MapViewProps } from '../../types';
import dependencies from './index';
import { computeChains } from './chains';
import { DependenciesView, edgePath } from './DependenciesView';

/**
 * The Dependencies view: tasks as cards joined by "waits on" links. Only this view's id is
 * compared here; the other views are other builders' work.
 */

const ID = 'dependencies';

const stage = (id: string, title: string, order: number): Stage =>
  ({ id, projectId: 'prj_t', title, order, status: 'active', summary: title }) as Stage;
const STAGES = [stage('stg_m1', 'M1 · Foundation', 0), stage('stg_m4', 'M4 · Use gate', 1), stage('stg_m5', 'M5 · Ship', 2)];

function task(
  id: string,
  title: string,
  status: MapItem['status'],
  dependsOnItemIds: string[] = [],
  extra: Partial<MapItem> = {},
): MapItem {
  return {
    id,
    projectId: 'prj_t',
    stageId: 'stg_m5',
    title,
    kind: 'action',
    status,
    summary: title,
    outcomes: [],
    dependsOnItemIds,
    relatedDocumentIds: [],
    evidenceFileIds: [],
    ...extra,
  } as MapItem;
}

function mapData(items: MapItem[]): MapData {
  return {
    project: { id: 'prj_t', name: 'Pharos Product' } as Project,
    stages: STAGES,
    items,
    documents: [],
    decisions: [],
    files: [],
  };
}

/** Pharos Product's shape: the use gate at the end of the longest chain, open and finished chains, tasks on no chain. */
const SAMPLE = mapData([
  task('p1', 'v1 Archive & Clean Reboot', 'done', [], { stageId: 'stg_m1' }),
  task('p3', 'Local Database, File Store & Safe Report Pages', 'done', ['p1'], { stageId: 'stg_m1' }),
  task('p2', 'M1 Desktop Viewer & Design Pass', 'done', ['p1'], { stageId: 'stg_m1' }),
  task('p4', '7 Agent Tools & Style Guide', 'done', ['p3'], { stageId: 'stg_m1' }),
  task('p5', '1-Week Daily-Use Gate', 'open', ['p4', 'p2'], { stageId: 'stg_m4', dueDate: '2026-12-18', assignee: 'owner' }),
  task('e1', 'Generic self-host controls: auth token, env badge, health SHA', 'done'),
  task('e2', 'Personal host rollout: Live Canary & OSS Stage', 'open', ['e1']),
  task('e3', 'Private HTTPS ingress', 'open', ['e2'], { assignee: 'owner' }),
  task('o1', 'Owner escape hatches, global search & backup API', 'open', [], { assignee: 'gemini' }),
  task('o2', 'Owner controls, global search & backup UI', 'done', ['o1'], { assignee: 'claude' }),
  task('f1', 'Source Map & Topics data (local, cloud, remote, web)', 'done'),
  task('f2', 'Library screens: Topics & Source Map actions', 'done', ['f1']),
  task('n1', 'Review & polish remaining reports to eliminate AI slop', 'open'),
  task('n2', 'Immersive Roadmap: semantic zoom & spatial interactions', 'in_progress', [], { stageId: 'stg_m4' }),
  task('n3', 'Sidebar navigation API', 'done'),
]);

function props(data: MapData, over: Partial<MapViewProps> = {}) {
  const left = document.createElement('div');
  const right = document.createElement('div');
  document.body.append(left, right);
  const select = vi.fn();
  const p: MapViewProps = {
    data,
    changed: {},
    onlyChanged: false,
    highlight: 'all',
    archived: { shown: false, count: 0, toggle: () => undefined },
    selected: null,
    select,
    setSelected: vi.fn(),
    openReport: vi.fn(),
    openTask: vi.fn(),
    arrivedBySwitch: false,
    box: { width: 1100, height: 600 },
    fullScreen: false,
    panelWidth: 0,
    bar: { left, right },
    ...over,
  };
  return { p, select, right };
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('Dependencies: the chain rules', () => {
  it('the longest chain counts tasks along links; its whole group goes on top, then open, then finished', () => {
    const c = computeChains(SAMPLE);
    expect(c.longest).toEqual(['p1', 'p3', 'p4', 'p5']);
    expect(c.chains.map((ch) => ch.kind)).toEqual(['longest', 'open', 'open', 'finished']);
    expect(c.chains[0]!.ids.sort()).toEqual(['p1', 'p2', 'p3', 'p4', 'p5']);
    expect(c.chains[1]!.ids).toEqual(['e1', 'e2', 'e3']);
    expect(c.chains[2]!.ids).toEqual(['o1', 'o2']);
    expect(c.chains[3]!.ids).toEqual(['f1', 'f2']);
    // Columns by depth
    expect(c.chains[0]!.column.get('p5')).toBe(3);
    expect(c.chains[0]!.column.get('p2')).toBe(1);
    expect(c.onNoChain).toEqual(['n1', 'n2', 'n3']);
    const kind = (from: string, to: string) => c.edges.find((e) => e.from === from && e.to === to)?.kind;
    expect(kind('p1', 'p3')).toBe('longest');
    expect(kind('p4', 'p5')).toBe('longest');
    expect(kind('p1', 'p2')).toBe('plain');
    expect(kind('e2', 'e3')).toBe('wait');
    expect(kind('e1', 'e2')).toBe('plain');
  });

  it('waits on unfinished work: not done and waiting on a task not done (a blocked task whose links are done is not counted)', () => {
    const c = computeChains(SAMPLE);
    expect([...c.waiting]).toEqual(['e3']);
    const blocked = computeChains(
      mapData([task('a', 'Local Database', 'done'), task('b', 'Report Chart Kit', 'blocked', ['a'])]),
    );
    expect(blocked.waiting.size).toBe(0);
  });

  it('a group that is not all done but waits on nothing unfinished is still an open chain', () => {
    const c = computeChains(
      mapData([
        task('a', '7 Agent Tools & Style Guide', 'done'),
        task('b', '1-Week Daily-Use Gate', 'open', ['a']),
        task('c', 'Source Map & Topics data', 'done'),
        task('d', 'Library screens', 'done', ['c']),
        task('x', 'Sidebar navigation API', 'done'),
        task('y', 'Sidebar project tree', 'done', ['x']),
        task('z', 'Owner controls', 'open', ['y']),
      ]),
    );
    // The longest is x > y > z; a > b is open though nothing waits; c > d is finished
    expect(c.longest).toEqual(['x', 'y', 'z']);
    expect(c.chains.map((ch) => [ch.kind, ch.ids.join(',')])).toEqual([
      ['longest', 'x,y,z'],
      ['open', 'a,b'],
      ['finished', 'c,d'],
    ]);
    expect(c.waiting.size).toBe(0);
  });

  it('a task marked done before the task it waits on is flagged, and the flag wins over the longest chain', () => {
    const c = computeChains(SAMPLE);
    expect([...c.outOfOrder]).toEqual(['o2']);
    expect(c.edges.find((e) => e.from === 'o1' && e.to === 'o2')?.kind).toBe('odd');
    const onTop = computeChains(
      mapData([
        task('a', 'Owner escape hatches', 'open'),
        task('b', 'Owner controls UI', 'done', ['a']),
        task('c', 'Backup restore', 'open', ['b']),
      ]),
    );
    expect(onTop.longest).toEqual(['a', 'b', 'c']);
    expect(onTop.edges.find((e) => e.from === 'a')?.kind).toBe('odd');
    expect(onTop.edges.find((e) => e.from === 'b')?.kind).toBe('longest');
  });

  it('loops of links are guarded: two tasks waiting on each other, and a task waiting on itself', () => {
    const c = computeChains(
      mapData([
        task('a', 'Report Diagram Kit', 'open', ['b']),
        task('b', 'Report Chart Kit', 'open', ['a']),
        task('s', 'One-command launcher', 'open', ['s']),
        task('d', 'Desktop App', 'open', ['b']),
      ]),
    );
    expect(c.hasLoop).toBe(true);
    // a > b > d (or b > a ... ) is the longest without the closing link: three tasks
    expect(c.longest).toHaveLength(3);
    const loops = c.edges.filter((e) => e.loop);
    expect(loops.map((e) => `${e.from}>${e.to}`).sort()).toEqual(['b>a', 's>s']);
    // Each task once, in a column
    const all = c.chains.flatMap((ch) => ch.ids);
    expect(new Set(all).size).toBe(all.length);
    expect(all.sort()).toEqual(['a', 'b', 'd', 's']);
    // And it draws
    const { p } = props(
      mapData([task('a', 'Report Diagram Kit', 'open', ['b']), task('b', 'Report Chart Kit', 'open', ['a']), task('s', 'One-command launcher', 'open', ['s'])]),
    );
    const { container } = render(<DependenciesView {...p} />);
    expect(container.querySelectorAll('[data-dep-node]').length).toBe(3);
    expect(container.querySelector('[data-dep-edge="s>s"]')).toBeTruthy();
  });

  it('links to tasks that are not shown (another project, archived) are left out', () => {
    const c = computeChains(mapData([task('a', 'Report Chart Kit', 'open', ['missing'])]));
    expect(c.edges).toEqual([]);
    expect(c.longest).toEqual([]);
    expect(c.onNoChain).toEqual(['a']);
    const { p } = props(mapData([task('a', 'Report Chart Kit', 'open', ['missing'])]));
    const { container } = render(<DependenciesView {...p} />);
    expect(container.querySelectorAll('[data-dep-node]').length).toBe(0);
    expect(container.querySelector('[data-dep-heading="none"]')!.textContent).toContain('1 of 1 tasks');
  });
});

describe('Dependencies: when it is offered', () => {
  it('is a registered view, order 20, offered only when a task waits on another task', () => {
    expect(MAP_VIEWS.some((v) => v.id === ID)).toBe(true);
    expect(dependencies.id).toBe(ID);
    expect(dependencies.order).toBe(20);
    expect(dependencies.canvas).toBe(true);
    expect(availableViews(SAMPLE).some((v) => v.id === ID)).toBe(true);
    const none = mapData(SAMPLE.items.map((i) => ({ ...i, dependsOnItemIds: [] })));
    expect(availableViews(none).some((v) => v.id === ID)).toBe(false);
  });
});

describe('Dependencies: on screen', () => {
  it('the longest chain on top with its end task and due date, then open and finished chains, the side column and the legend', () => {
    const { p, right } = props(SAMPLE);
    const { container } = render(<DependenciesView {...p} />);
    const heading = (k: string) => container.querySelector(`[data-dep-heading="${k}"]`)!.textContent;
    expect(heading('longest')).toMatch(/^Longest chain\s*4 tasks/);
    expect(heading('longest')).toContain('ends at 1-Week Daily-Use Gate, due Dec 18');
    expect(heading('open')).toMatch(/Open chains\s*1 task\s*waits on unfinished work/);
    expect(heading('finished')).toMatch(/Finished chains\s*1$/);
    expect(heading('none')).toContain('3 of 15 tasks');
    expect(heading('notDone')).toMatch(/Not done, on no chain\s*2$/);
    // The order down the page: longest, open, finished
    const top = (k: string) => parseFloat(container.querySelector<HTMLElement>(`[data-dep-heading="${k}"]`)!.style.top);
    expect(top('longest')).toBeLessThan(top('open'));
    expect(top('open')).toBeLessThan(top('finished'));
    // The longest chain's links in blue, waiting links dashed
    expect(container.querySelectorAll('[data-dep-edge-kind="longest"]').length).toBe(3);
    expect(container.querySelector('[data-dep-edge="e2>e3"]')!.getAttribute('stroke-dasharray')).toBe('4 3');
    expect(container.querySelector('[data-dep-node="e3"]')!.getAttribute('data-dep-tone')).toBe('waits');
    // One square per task on no chain, by phase; the unfinished ones as rows
    expect(container.querySelectorAll('[data-dep-square]').length).toBe(3);
    expect(container.querySelector('[data-dep-side-stage="stg_m4"]')!.querySelectorAll('[data-dep-square]').length).toBe(1);
    expect([...container.querySelectorAll('[data-dep-row]')].map((r) => r.getAttribute('data-dep-row'))).toEqual(['n2', 'n1']);
    expect(container.querySelector('[data-dep-legend]')!.textContent).toContain('done before what it waits on');
    // Zoom controls in the bar
    expect(right.querySelector('[aria-label="Map zoom controls"]')).toBeTruthy();
  });

  it('a link that skips columns runs in the empty strip between rows, never under another card', () => {
    // From column 0, row 1 to column 3, row 0: the run sits in the strip just under row 0
    const from = { x: 0, y: 54, w: 180, h: 40 };
    const to = { x: 630, y: 0, w: 180, h: 40 };
    const d = edgePath(from, to, false);
    const runs = [...d.matchAll(/Q[\d.-]+,([\d.-]+) /g)].map((m) => Number(m[1]));
    // Bends at the source's middle, the strip (47 = 40 + 7), the strip again, the target's middle
    expect(runs).toEqual([74, 47, 47, 20]);
    // The vertical parts sit in the gaps between columns (180..210 and 600..630)
    const xs = [...d.matchAll(/Q([\d.-]+),/g)].map((m) => Number(m[1]));
    for (const x of xs) expect((x > 180 && x < 210) || (x > 600 && x < 630)).toBe(true);
    // A link to the next column stays one curve
    expect(edgePath(from, { ...to, x: 210 }, false)).toMatch(/^M[\d.,]+ C/);
  });

  it('a task done before what it waits on: a red dotted link and a note on the card', () => {
    const { p } = props(SAMPLE);
    const { container } = render(<DependenciesView {...p} />);
    const edge = container.querySelector('[data-dep-edge="o1>o2"]')!;
    expect(edge.getAttribute('data-dep-edge-kind')).toBe('odd');
    expect(edge.getAttribute('stroke-dasharray')).toBe('2 3');
    const node = container.querySelector('[data-dep-node="o2"]')!;
    expect(node.hasAttribute('data-dep-out-of-order')).toBe(true);
    expect(node.querySelector('[data-dep-note]')!.textContent).toContain('done before what it waits on');
  });

  it('a click on a card, a row or a square opens the task beside the map', () => {
    const { p, select } = props(SAMPLE);
    const { container } = render(<DependenciesView {...p} />);
    fireEvent.click(container.querySelector<HTMLElement>('[data-dep-node="p5"]')!);
    expect(select).toHaveBeenLastCalledWith({ kind: 'item', id: 'p5' });
    fireEvent.click(container.querySelector<HTMLElement>('[data-dep-row="n1"] button')!);
    expect(select).toHaveBeenLastCalledWith({ kind: 'item', id: 'n1' });
    fireEvent.click(container.querySelector<HTMLElement>('[data-dep-square][data-plan-pick="task:n3"]')!);
    expect(select).toHaveBeenLastCalledWith({ kind: 'item', id: 'n3' });
    // The empty box closes the panel
    fireEvent.click(screen.getByRole('region', { name: 'Dependencies' }));
    expect(select).toHaveBeenLastCalledWith(null);
  });

  it('Copy reference can pick every card, row and square as its task', () => {
    const { p } = props(SAMPLE);
    const { container } = render(<DependenciesView {...p} />);
    const picks = [...container.querySelectorAll('[data-plan-pick]')].map((el) => pickAt(el, '/projects/prj_t')?.key);
    expect(picks).toContain('task:p5');
    expect(picks).toContain('task:n2');
    expect(picks).toContain('task:n3');
    for (const k of picks) expect(k).toMatch(/^task:/);
    // Every task in the project can be picked here
    expect(new Set(picks).size).toBe(SAMPLE.items.length);
  });

  it('the selected task is outlined, and a switch to this view brings it into the free part of the box', () => {
    const { p } = props(SAMPLE, { selected: { kind: 'item', id: 'f2' }, arrivedBySwitch: true, panelWidth: 360 });
    const { container } = render(<DependenciesView {...p} />);
    const node = container.querySelector<HTMLElement>('[data-dep-node="f2"]')!;
    expect(node.hasAttribute('data-selected')).toBe(true);
    const plane = container.querySelector<HTMLElement>('[data-dep-plane]')!;
    const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/.exec(plane.style.transform)!;
    const s = Number(m[3]);
    const cx = Number(m[1]) + (parseFloat(node.style.left) + parseFloat(node.style.width) / 2) * s;
    expect(Math.abs(cx - (1100 - 360) / 2)).toBeLessThan(2);
  });

  it('"changed since I last looked" marks the changed task and dims the rest when on', () => {
    const { p } = props(SAMPLE, {
      changed: { since: '2026-12-01T00:00:00Z', itemIds: new Set(['e3']) },
      onlyChanged: true,
    });
    const { container } = render(<DependenciesView {...p} />);
    expect(container.querySelector('[data-dep-node="e3"] [data-changed-mark]')).toBeTruthy();
    expect(container.querySelector<HTMLElement>('[data-dep-node="e3"]')!.style.opacity).toBe('1');
    expect(container.querySelector<HTMLElement>('[data-dep-node="p5"]')!.style.opacity).toBe('0.28');
  });
});

// ---- In the project page: the dropdown offers it, and a card opens the task's one home ----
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
  if (widthDesc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', widthDesc);
  else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
});

describe('Dependencies in the project page', () => {
  it('opens from the address, and a click on a card opens the task panel', () => {
    const data: WorkspaceData = INITIAL_WORKSPACE;
    const project = 'prj_permit';
    const waiter = data.items.find((i) => i.projectId === project && (i.dependsOnItemIds ?? []).length > 0)!;
    const { container } = render(
      <WorkspaceProvider initialData={data}>
        <MemoryRouter initialEntries={[`/projects/${project}?view=${ID}`]}>
          <LocationProbe />
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    expect(container.querySelector('[data-map-view]')!.getAttribute('data-map-view')).toBe(ID);
    fireEvent.click(container.querySelector<HTMLElement>(`[data-dep-node="${waiter.id}"]`)!);
    expect(screen.getByLabelText('Selection details').getAttribute('data-panel-kind')).toBe('item');
    expect(new URLSearchParams(lastLocation.split('?')[1]).get('task')).toBe(waiter.id);
  });
});
