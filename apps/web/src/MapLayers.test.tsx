import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { LAYER_FADE_MS, LIST_W, MAP_LIST_KEY, SensecapeRoadmap } from './components/SensecapeRoadmap';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { waitingCounts } from './lib/counts';
import {
  ATT_GAP,
  LAYER_MOVE_MS,
  MAX_ROWS,
  PILE_ORDER,
  anchorPan,
  easeOut,
  fitLayerView,
  rectOf,
  tweenView,
  computeLayerLayout,
  layerOf,
  looseInStage,
  nudgeIntoView,
  parentPath,
  spotlightKeys,
} from './lib/mapDepth';
import { groupOnStages, mapContextFor } from './lib/mapPlaces';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { WorkspaceProvider } from './state/workspace';

/**
 * Layers on the project map, entered by clicking (after Sensecape's levels of canvases): it
 * opens on the phases; a click on a phase opens all its tasks in two piles, Not done (cards with
 * their lines) and Done (folded into a stack until clicked), with the linked tasks of other
 * phases faded, decisions and reports beside their task and the rest in their own piles; a click
 * on a task opens its details and what is connected to it. Up one layer, Escape, Backspace and
 * the trail go back; a click is the way down. A layer change starts from what the person sees
 * and eases the view to fit the new layer (never past 100%).
 *
 * The permit project: phase 1 has tasks 1 and 6, phase 2 has 2 and 7, phase 3 has 3, 5 and 4,
 * phase 4 has 8, phase 5 has 9. 3 waits on 7, 5 on 1, 4 on 3, 5 and 2, 8 on 4, 9 on 8, 7 on 6,
 * 2 on 1.
 */

const at = '2026-12-08T10:00:00.000Z';

function stubReducedMotion(reduce: boolean) {
  const mm = vi.fn((query: string) => ({
    matches: reduce && query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }));
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: mm });
}

const realMatchMedia = window.matchMedia;
beforeEach(() => stubReducedMotion(false));
afterEach(() => {
  cleanup();
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: realMatchMedia });
  vi.useRealTimers();
  window.localStorage.clear();
});

/** The permit project with outcomes and a done-when on task 4. */
function permitData(): WorkspaceData {
  const data = structuredClone(INITIAL_WORKSPACE);
  const item = data.items.find((i) => i.id === 'itm_prm_4')!;
  item.outcomes = ['Packet stamped by the city', 'Copy filed with the board'];
  item.doneWhen = 'The city returns the stamped packet';
  item.assignee = 'gemini';
  item.priority = 'high';
  return data;
}

function renderMap(data: WorkspaceData = permitData()) {
  const project = data.projects.find((p) => p.id === 'prj_permit')!;
  return render(
    <MemoryRouter>
      <WorkspaceProvider initialData={data}>
        <SensecapeRoadmap
          project={project}
          stages={data.stages.filter((s) => s.projectId === project.id).sort((a, b) => a.order - b.order)}
          items={data.items.filter((i) => i.projectId === project.id)}
          documents={data.documents.filter((d) => d.projectId === project.id)}
          decisions={data.decisions.filter((d) => d.projectId === project.id)}
          files={data.files.filter((f) => f.projectId === project.id)}
        />
      </WorkspaceProvider>
    </MemoryRouter>,
  );
}

const mapBox = () => screen.getByRole('region', { name: 'Project map' });
const plane = (c: HTMLElement) => c.querySelector<HTMLElement>('.map-plane')!;
const layer = (c: HTMLElement) => Number(plane(c).getAttribute('data-map-layer'));
const zoomText = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-zoom-percent]')!.textContent;
const taskIds = (c: HTMLElement) =>
  [...c.querySelectorAll<HTMLElement>('[data-map-task]')].map((e) => e.getAttribute('data-map-task')).sort();
const outsideIds = (c: HTMLElement) =>
  [...c.querySelectorAll<HTMLElement>('[data-map-task][data-map-outside]')]
    .map((e) => e.getAttribute('data-map-task'))
    .sort();
const phase = (c: HTMLElement, id: string) => c.querySelector<HTMLElement>(`[data-map-phase="${id}"]`)!;
const task = (c: HTMLElement, id: string) => c.querySelector<HTMLElement>(`[data-map-task="${id}"]`)!;
const up = () => screen.getByRole('button', { name: 'Up one layer' }) as HTMLButtonElement;
const press = (key: string, times = 1) => {
  const box = mapBox();
  box.focus();
  for (let i = 0; i < times; i++) fireEvent.keyDown(box, { key });
};
/** The pointer moves over the map (a layer that just opened ignores the card under a resting pointer). */
const pointerMoves = () => fireEvent.pointerMove(mapBox(), { clientX: 1, clientY: 1 });

describe('The map opens on the plan: every phase with what is left in it', () => {
  it('shows the phases on a progress line, with their rows under them; no task card, no arrow', () => {
    const { container } = renderMap();
    expect(layer(container)).toBe(1);
    expect(container.querySelectorAll('[data-map-phase]').length).toBe(5);
    // Rows, not cards: no task, report, decision or file card of layer 2 or 3
    expect(container.querySelector('[data-map-task], [data-map-report], [data-map-decision], [data-map-file]')).toBeNull();
    expect(container.querySelectorAll('[data-plan-row]').length).toBeGreaterThan(4);
    // The progress line replaces the arrows: one mark per phase, a line between each two
    expect(plane(container).querySelectorAll('path[marker-end]').length).toBe(0);
    expect(container.querySelectorAll('[data-plan-mark]').length).toBe(5);
    expect(container.querySelectorAll('[data-plan-line]').length).toBe(4);
    // Phase headers: the title as a heading, its progress under it
    const p = phase(container, 'stg_prm_3');
    expect(within(p).getByRole('heading')).toBeTruthy();
    expect(p.querySelector('[data-plan-progress]')).toBeTruthy();
    // No depth mark and no per-layer buttons
    expect(container.querySelector('[data-depth-mark]')).toBeNull();
    for (const name of ['Phases', 'Tasks', 'Details']) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('zoom only scales: every zoom from 40% to 200% shows the same cards', () => {
    const { container } = renderMap();
    const cards = () => container.querySelectorAll('[data-map-card]').length;
    const before = cards();
    press('-', 8);
    expect(zoomText(container)).toBe('40%');
    for (let i = 0; i < 16; i++) {
      expect({ zoom: zoomText(container), layer: layer(container), cards: cards() }).toEqual({
        zoom: zoomText(container),
        layer: 1,
        cards: before,
      });
      press('+');
    }
    expect(zoomText(container)).toBe('200%');
    // The same inside a phase
    fireEvent.click(phase(container, 'stg_prm_3'));
    const inside = taskIds(container);
    press('-', 10);
    press('+', 20);
    expect(layer(container)).toBe(2);
    expect(taskIds(container)).toEqual(inside);
  });
});

describe('A click on a phase opens its tasks, and only the linked tasks of other phases', () => {
  it('shows its tasks with their lines, plus faded linked tasks with their phase; the row of phases stays on top', () => {
    const { container } = renderMap();
    fireEvent.click(phase(container, 'stg_prm_3'));
    expect(layer(container)).toBe(2);
    // Its own tasks 3, 5, 4; what they wait on in other phases (7, 1, 2) and what waits on them (8)
    expect(taskIds(container)).toEqual(['itm_prm_1', 'itm_prm_2', 'itm_prm_3', 'itm_prm_4', 'itm_prm_5', 'itm_prm_7', 'itm_prm_8']);
    expect(outsideIds(container)).toEqual(['itm_prm_1', 'itm_prm_2', 'itm_prm_7', 'itm_prm_8']);
    // Not linked to this phase: not shown
    expect(task(container, 'itm_prm_6')).toBeNull();
    expect(task(container, 'itm_prm_9')).toBeNull();
    // A faded card carries its phase's name and is drawn faded and dashed
    const seven = task(container, 'itm_prm_7');
    expect(seven.querySelector('[data-map-outside-phase="stg_prm_2"]')!.textContent).toContain('Escrow Spend');
    expect(Number(seven.style.opacity)).toBeLessThan(1);
    expect(seven.style.borderStyle).toBe('dashed');
    expect(task(container, 'itm_prm_3').style.opacity).toBe('1');
    // Who does it and priority on its own task cards
    const four = task(container, 'itm_prm_4');
    expect(four.querySelector('[data-assignee-mark="gemini"]')).toBeTruthy();
    expect(four.querySelector('[data-priority-mark="high"]')).toBeTruthy();
    // Dependency lines: 7→3, 1→5, 3→4, 5→4, 2→4, 4→8, plus four arrows in the row of phases;
    // never one between two faded tasks of other phases (1→2)
    expect(plane(container).querySelectorAll('path[marker-end]').length).toBe(10);
    expect(plane(container).querySelector('path[d][marker-end]')).toBeTruthy();
    // The row of phases stays on top as context; this phase is marked as the one you are in
    expect(container.querySelectorAll('[data-map-phase]').length).toBe(5);
    expect(container.querySelector('[data-map-here]')!.getAttribute('data-map-phase')).toBe('stg_prm_3');
    expect(parseFloat(phase(container, 'stg_prm_3').style.height)).toBeLessThan(60);
  });

  it('a faded task of another phase opens that phase; a phase in the row on top opens too', () => {
    const { container } = renderMap();
    fireEvent.click(phase(container, 'stg_prm_3'));
    fireEvent.click(task(container, 'itm_prm_8'));
    expect(layer(container)).toBe(2);
    expect(container.querySelector('[data-map-here]')!.getAttribute('data-map-phase')).toBe('stg_prm_4');
    expect(outsideIds(container)).toEqual(['itm_prm_4', 'itm_prm_9']);
    expect(screen.queryByLabelText('Selection details')).toBeNull();
    fireEvent.click(phase(container, 'stg_prm_1'));
    expect(container.querySelector('[data-map-here]')!.getAttribute('data-map-phase')).toBe('stg_prm_1');
    // The phase you are in opens its summary in the panel
    fireEvent.click(phase(container, 'stg_prm_1'));
    expect(screen.getByLabelText('Selection details').getAttribute('data-panel-kind')).toBe('stage');
  });

  it('every report, decision and file of a phase keeps a place: beside its task, or in its pile', () => {
    const data = permitData();
    const ctx = mapContextFor(data, 'prj_permit')!;
    const rel = groupOnStages(ctx);
    const loose = looseInStage('stg_prm_3', { items: ctx.items, stageRelated: rel });
    expect(loose.docs.map((d) => d.id).sort()).toEqual(['doc_prm_capital', 'doc_prm_checklist']);
    const { container } = renderMap(data);
    fireEvent.click(phase(container, 'stg_prm_3'));
    expect(container.querySelector('[data-map-report="doc_prm_capital"]')).toBeTruthy();
    expect(container.querySelector('[data-map-report="doc_prm_checklist"]')).toBeTruthy();
    // A report its tasks link to sits beside the first of them
    expect(container.querySelector('[data-map-report="doc_prm_escrow"]')!.getAttribute('data-map-chip')).toBe('itm_prm_3');
  });

  it('a phase with many linked tasks wraps them into columns instead of one tall column', () => {
    const data = permitData();
    for (let n = 0; n < 20; n++) {
      data.items.push({
        ...structuredClone(data.items.find((i) => i.id === 'itm_prm_5')!),
        id: `itm_many_${n}`,
        dependsOnItemIds: ['itm_prm_3'],
        relatedDocumentIds: [],
        evidenceFileIds: [],
      });
    }
    const ctx = mapContextFor(data, 'prj_permit')!;
    const layout = computeLayerLayout({ stageId: 'stg_prm_3' }, { ...ctx, files: ctx.files ?? [], stageRelated: groupOnStages(ctx) });
    const columns = new Map<number, number>();
    for (const [id, r] of layout.itemRects) if (!layout.outside.has(id)) columns.set(r.x, (columns.get(r.x) ?? 0) + 1);
    expect(Math.max(...columns.values())).toBeLessThanOrEqual(MAX_ROWS);
    expect(columns.size).toBeGreaterThanOrEqual(4);
  });
});

/**
 * Phase 3 of the permit project plus five done tasks (the newest is done_4; task 4 waits on
 * done_0 and done_1; done_2 has a comment for the owner) and a task with no link at all.
 */
function pileData(): WorkspaceData {
  const data = permitData();
  data.requests = data.requests.filter((r) => r.projectId !== 'prj_permit');
  const base = data.items.find((i) => i.id === 'itm_prm_5')!;
  for (let n = 0; n < 5; n++) {
    data.items.push({
      ...structuredClone(base),
      id: `itm_done_${n}`,
      title: `Finished task ${n}`,
      status: 'done',
      doneAt: `2026-12-0${n + 1}T10:00:00.000Z`,
      dependsOnItemIds: [],
      relatedDocumentIds: [],
      evidenceFileIds: [],
      comments: [],
      assignee: undefined,
    });
  }
  data.items.push({
    ...structuredClone(base),
    id: 'itm_free',
    title: 'A task with no line',
    status: 'open',
    dependsOnItemIds: [],
    relatedDocumentIds: [],
    evidenceFileIds: [],
    comments: [],
  });
  data.items.find((i) => i.id === 'itm_prm_4')!.dependsOnItemIds!.push('itm_done_0', 'itm_done_1');
  data.items.find((i) => i.id === 'itm_done_2')!.comments = [
    { id: 'c_done', itemId: 'itm_done_2', author: 'gemini', to: 'owner', body: 'Please look', createdAt: at },
  ];
  return data;
}

const markSum = (c: HTMLElement) =>
  [...c.querySelectorAll<HTMLElement>('[data-map-waiting]')].reduce(
    (n, m) => n + Number(m.querySelector('[data-waiting-count]')!.textContent),
    0,
  );

describe('Inside a phase: all its tasks in two piles, Not done and Done', () => {
  it('lays out every task: not done as cards (blocked first) with their lines, done folded into one stack', () => {
    const data = pileData();
    const ctx = mapContextFor(data, 'prj_permit')!;
    const input = { ...ctx, files: ctx.files ?? [], stageRelated: groupOnStages(ctx) };
    const layout = computeLayerLayout({ stageId: 'stg_prm_3' }, input);
    // Blocked first, then in progress, then the rest (ties keep their order); done newest first
    expect(layout.stageTasks.notDone).toEqual(['itm_prm_3', 'itm_prm_4', 'itm_prm_5', 'itm_free']);
    expect(layout.stageTasks.done).toEqual(['itm_done_4', 'itm_done_3', 'itm_done_2', 'itm_done_1', 'itm_done_0']);
    for (const id of layout.stageTasks.notDone) expect(layout.itemRects.has(id)).toBe(true);
    for (const id of layout.stageTasks.done) {
      expect(layout.itemRects.has(id)).toBe(false);
      expect(layout.foldedInto.get(`item:${id}`)).toBe('pile:done');
    }
    const done = layout.piles.find((p) => p.kind === 'done')!;
    expect({ folded: done.folded, count: done.count, stack: Boolean(done.stack) }).toEqual({ folded: true, count: 5, stack: true });
    // Opened, the done tasks are cards too
    const open = computeLayerLayout({ stageId: 'stg_prm_3' }, { ...input, openPiles: new Set(['done']) });
    for (const id of layout.stageTasks.done) expect(open.itemRects.has(id)).toBe(true);
    expect(open.piles.find((p) => p.kind === 'done')!.folded).toBe(false);
  });

  it('shows the piles with quiet headers; Done is a stack with its count and top title; a click spreads it, its header folds it', async () => {
    const { container } = renderMap(pileData());
    fireEvent.click(phase(container, 'stg_prm_3'));
    const head = (kind: string) => container.querySelector<HTMLElement>(`[data-map-pile-head="${kind}"]`)!;
    expect(head('notdone').querySelector('[data-pile-count]')!.textContent).toBe('4');
    expect(head('done').querySelector('[data-pile-count]')!.textContent).toBe('5');
    expect(head('notdone').querySelector('svg')).toBeTruthy();
    // All not-done tasks are cards (the one with no line too); the done ones are in the stack
    for (const id of ['itm_prm_3', 'itm_prm_5', 'itm_prm_4', 'itm_free']) expect(task(container, id)).toBeTruthy();
    expect(task(container, 'itm_done_0')).toBeNull();
    const stack = container.querySelector<HTMLElement>('[data-map-pile="done"]')!;
    expect(stack.getAttribute('role')).toBe('group');
    expect(stack.querySelector('[data-pile-stack-count]')!.textContent).toBe('5');
    expect(stack.querySelector('[data-pile-top]')!.textContent).toBe('Finished task 4');
    // Lines: 7→3, 1→5, 3→4, 5→4, 2→4, 4→8, one from the Done pile to 4 (for done_0 and done_1),
    // plus four arrows in the row of phases
    expect(plane(container).querySelectorAll('path[marker-end]').length).toBe(11);
    // Spread out: every done task is a card; the header folds it back
    fireEvent.click(stack);
    for (let n = 0; n < 5; n++) expect(task(container, `itm_done_${n}`)).toBeTruthy();
    expect(container.querySelector('[data-map-pile="done"]')).toBeNull();
    // Now the lines run to each done card
    expect(plane(container).querySelectorAll('path[marker-end]').length).toBe(12);
    const headButton = head('done').querySelector<HTMLButtonElement>('button')!;
    expect(headButton.getAttribute('aria-expanded')).toBe('true');
    expect(headButton.className).toContain('h-ctl-sm');
    fireEvent.click(headButton);
    // The cards gather back into the stack, then the pile folds
    await waitFor(() => expect(task(container, 'itm_done_0')).toBeNull());
    expect(container.querySelector('[data-map-pile="done"]')).toBeTruthy();
  });

  it('a folded pile carries the sum of the orange marks inside it; spread out, each card carries its own', () => {
    const data = pileData();
    const total = waitingCounts(data, 'prj_permit').total;
    const { container } = renderMap(data);
    expect(markSum(container)).toBe(total);
    fireEvent.click(phase(container, 'stg_prm_3'));
    expect(markSum(container)).toBe(total);
    const pileMark = container.querySelector<HTMLElement>('[data-map-waiting="pile:done"]')!;
    expect(pileMark.getAttribute('data-waiting-keys')).toBe('comment:c_done');
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-pile="done"]')!);
    expect(container.querySelector('[data-map-waiting="pile:done"]')).toBeNull();
    expect(container.querySelector('[data-map-waiting="item:itm_done_2"]')).toBeTruthy();
    expect(markSum(container)).toBe(total);
  });

  it('linked tasks of other phases stay, faded; a phase opened again starts with Done folded', () => {
    const { container } = renderMap(pileData());
    fireEvent.click(phase(container, 'stg_prm_3'));
    expect(outsideIds(container)).toEqual(['itm_prm_1', 'itm_prm_2', 'itm_prm_7', 'itm_prm_8']);
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-pile="done"]')!);
    fireEvent.click(phase(container, 'stg_prm_1'));
    fireEvent.click(phase(container, 'stg_prm_3'));
    expect(container.querySelector('[data-map-pile="done"]')).toBeTruthy();
  });
});

/**
 * Phase 3 with a waiting decision and four answered ones of its own (no task links to them):
 * more than 3, so the answered ones fold.
 */
function decisionPileData(): WorkspaceData {
  const data = pileData();
  const base = data.decisions.find((d) => d.id === 'dec_prm_1')!;
  const mk = (id: string, status: 'open' | 'decided', comments: typeof base.comments = []) => {
    const d = structuredClone(base);
    d.id = id;
    d.title = `Decision ${id}`;
    d.documentId = undefined;
    d.stageId = 'stg_prm_3';
    d.status = status;
    d.comments = comments;
    data.decisions.push(d);
  };
  mk('dec_waiting', 'open');
  mk('dec_old_1', 'decided');
  mk('dec_old_2', 'decided', [
    { id: 'c_old', decisionId: 'dec_old_2', author: 'claude', to: 'owner', body: 'One more thing', createdAt: at } as never,
  ]);
  mk('dec_old_3', 'decided');
  mk('dec_old_4', 'decided');
  return data;
}

describe('Inside a phase: decisions and reports beside their task, the rest in their own piles', () => {
  it('a decision or report linked to a task sits right next to it, joined by a short line', () => {
    const data = decisionPileData();
    const ctx = mapContextFor(data, 'prj_permit')!;
    const layout = computeLayerLayout({ stageId: 'stg_prm_3' }, { ...ctx, files: ctx.files ?? [], stageRelated: groupOnStages(ctx) });
    const t3 = layout.itemRects.get('itm_prm_3')!;
    const near = (key: string, taskId: string) => {
      const r = rectOf(layout, key)!;
      expect(layout.attachedTo.get(key)).toBe(taskId);
      const t = layout.itemRects.get(taskId)!;
      expect(r.x).toBe(t.x + t.w + ATT_GAP);
      expect(r.y).toBeGreaterThanOrEqual(t.y);
      expect(r.y + r.h).toBeLessThanOrEqual(t.y + t.h);
    };
    near('decision:dec_prm_1', 'itm_prm_3');
    near('doc:doc_prm_escrow', 'itm_prm_3');
    near('doc:doc_prm_sched', 'itm_prm_4');
    expect(t3).toBeTruthy();
    const { container } = renderMap(data);
    fireEvent.click(phase(container, 'stg_prm_3'));
    const chip = container.querySelector<HTMLElement>('[data-map-decision="dec_prm_1"]')!;
    expect(chip.getAttribute('data-map-chip')).toBe('itm_prm_3');
    // A short dashed line from the task to each chip
    expect(plane(container).querySelectorAll('path[stroke-dasharray]').length).toBeGreaterThanOrEqual(3);
  });

  it('the rest go into Decisions, Reports and Files piles, one column each, waiting decisions first, answered folded', () => {
    const data = decisionPileData();
    const ctx = mapContextFor(data, 'prj_permit')!;
    const input = { ...ctx, files: ctx.files ?? [], stageRelated: groupOnStages(ctx) };
    const layout = computeLayerLayout({ stageId: 'stg_prm_3' }, input);
    const pile = (kind: string) => layout.piles.find((p) => p.kind === kind)!;
    expect(pile('decisions').members).toEqual([
      'decision:dec_waiting',
      'decision:dec_old_1',
      'decision:dec_old_2',
      'decision:dec_old_3',
      'decision:dec_old_4',
    ]);
    // The waiting decision is a card; the answered ones are folded into a stack under it
    expect(layout.decRects.has('dec_waiting')).toBe(true);
    expect(pile('answered')).toMatchObject({ folded: true, count: 4 });
    expect(layout.foldedInto.get('decision:dec_old_1')).toBe('pile:answered');
    expect(layout.decRects.get('dec_waiting')!.y).toBeLessThan(pile('answered').stack!.y);
    // Reports: the newest first; files only because there are some
    const reports = pile('reports').members;
    expect(reports.sort()).toEqual(['doc:doc_prm_capital', 'doc:doc_prm_checklist']);
    expect(pile('files')).toBeTruthy();
    const xs = new Set(pile('reports').members.map((k) => rectOf(layout, k)!.x));
    expect(xs.size).toBe(1);
    // A phase with no files has no Files pile
    const noFiles = computeLayerLayout({ stageId: 'stg_prm_3' }, { ...input, files: [], stageRelated: groupOnStages({ ...ctx, files: [] }) });
    expect(noFiles.piles.some((p) => p.kind === 'files')).toBe(false);
    // Spread out, the answered decisions are cards in the same column
    const open = computeLayerLayout({ stageId: 'stg_prm_3' }, { ...input, openPiles: new Set(['answered']) });
    expect(open.decRects.get('dec_old_1')!.x).toBe(open.decRects.get('dec_waiting')!.x);
  });

  it('on screen: headers with icon and count, no kind words on each card, the unread dot, and marks that add up', () => {
    const data = decisionPileData();
    data.documents.find((d) => d.id === 'doc_prm_capital')!.lastViewedAt = undefined;
    data.documents.find((d) => d.id === 'doc_prm_checklist')!.lastViewedAt = at;
    const total = waitingCounts(data, 'prj_permit').total;
    const { container } = renderMap(data);
    fireEvent.click(phase(container, 'stg_prm_3'));
    for (const kind of ['decisions', 'reports', 'files']) {
      const head = container.querySelector<HTMLElement>(`[data-map-pile-head="${kind}"]`)!;
      expect(head.querySelector('svg')).toBeTruthy();
      expect(Number(head.querySelector('[data-pile-count]')!.textContent)).toBeGreaterThan(0);
    }
    for (const el of container.querySelectorAll<HTMLElement>('[data-map-decision], [data-map-report]')) {
      expect(el.textContent).not.toMatch(/Decision ·|Report ·/);
    }
    expect(container.querySelector('[data-map-report="doc_prm_capital"] [data-unread-mark]')).toBeTruthy();
    expect(container.querySelector('[data-map-report="doc_prm_checklist"] [data-unread-mark]')).toBeNull();
    // The waiting decision carries its own mark; the comment on an answered one marks the folded stack
    expect(container.querySelector('[data-map-waiting="decision:dec_waiting"]')).toBeTruthy();
    expect(container.querySelector('[data-map-waiting="pile:answered"]')!.getAttribute('data-waiting-keys')).toBe('comment:c_old');
    expect(markSum(container)).toBe(total);
    // Spread out the answered decisions: each is a card, and the marks still add up
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-pile="answered"]')!);
    expect(container.querySelector('[data-map-decision="dec_old_1"]')).toBeTruthy();
    expect(container.querySelector('[data-map-waiting="decision:dec_old_2"]')).toBeTruthy();
    expect(markSum(container)).toBe(total);
  });
});

/**
 * Phase 3 with six reports of its own (two not opened yet, two with a comment to the owner) and
 * five files of its own: both piles have more than 3, so both fold.
 */
function stackData(extraReports = 4, extraFiles = 4): WorkspaceData {
  const data = decisionPileData();
  for (const d of data.documents) if (d.projectId === 'prj_permit') d.lastViewedAt = at;
  const baseDoc = data.documents.find((d) => d.id === 'doc_prm_capital')!;
  for (let n = 0; n < extraReports; n++) {
    const doc = structuredClone(baseDoc);
    doc.id = `doc_more_${n}`;
    doc.title = `More report ${n}`;
    doc.updatedAt = `2026-12-${String(n + 7).padStart(2, '0')}`;
    doc.lastViewedAt = n % 2 === 1 ? undefined : at;
    doc.comments =
      n % 2 === 0
        ? [{ id: `c_more_${n}`, documentId: doc.id, author: 'codex', to: 'owner', body: 'Have a look', createdAt: at } as never]
        : [];
    data.documents.push(doc);
  }
  const baseFile = data.files.find((f) => f.id === 'file_prm_escrow')!;
  for (let n = 0; n < extraFiles; n++) {
    const file = structuredClone(baseFile);
    file.id = `file_more_${n}`;
    file.name = `More file ${n}.pdf`;
    data.files.push(file);
  }
  return data;
}

function stackInput(data: WorkspaceData) {
  const ctx = mapContextFor(data, 'prj_permit')!;
  return { ...ctx, files: ctx.files ?? [], stageRelated: groupOnStages(ctx) };
}

describe('Reports and files fold like Done: one rule for every pile', () => {
  it('a pile of more than 3 opens folded, newest report on top; spread out, its cards are one column', () => {
    const input = stackInput(stackData());
    const layout = computeLayerLayout({ stageId: 'stg_prm_3' }, input);
    const pile = (kind: string) => layout.piles.find((p) => p.kind === kind)!;
    const reports = pile('reports');
    expect(reports).toMatchObject({ folded: true, foldable: true, count: 6 });
    expect(reports.members[0]).toBe('doc:doc_more_3');
    expect(reports.stack).toBeTruthy();
    for (const k of reports.members) {
      expect(layout.docRects.has(k.slice(4))).toBe(false);
      expect(layout.foldedInto.get(k)).toBe('pile:reports');
    }
    const files = pile('files');
    expect(files).toMatchObject({ folded: true, foldable: true });
    expect(files.count).toBeGreaterThan(3);
    for (const k of files.members) expect(layout.foldedInto.get(k)).toBe('pile:files');
    // Spread out (all of them, not only the first few): one card each, in one column
    const open = computeLayerLayout({ stageId: 'stg_prm_3' }, { ...input, openPiles: new Set(['reports', 'files']) });
    expect(open.piles.find((p) => p.kind === 'reports')!.folded).toBe(false);
    expect(new Set(reports.members.map((k) => rectOf(open, k)!.x)).size).toBe(1);
    expect(files.members.every((k) => open.fileRects.has(k.slice(5)))).toBe(true);
    expect(files.members.length).toBe(files.count);
  });

  it('the rule of 3: 3 or fewer are always spread out with a plain header; 4 fold; Not done never folds', () => {
    // Two reports of its own: spread out, nothing to fold
    const few = computeLayerLayout({ stageId: 'stg_prm_3' }, stackInput(stackData(0, 0)));
    expect(few.piles.find((p) => p.kind === 'reports')).toMatchObject({ folded: false, foldable: false, count: 2 });
    // Exactly 3 reports: still spread out; exactly 4: a stack
    const three = computeLayerLayout({ stageId: 'stg_prm_3' }, stackInput(stackData(1, 0)));
    expect(three.piles.find((p) => p.kind === 'reports')).toMatchObject({ folded: false, foldable: false, count: 3 });
    const four = computeLayerLayout({ stageId: 'stg_prm_3' }, stackInput(stackData(2, 0)));
    expect(four.piles.find((p) => p.kind === 'reports')).toMatchObject({ folded: true, foldable: true, count: 4 });
    // Done with 3 tasks: spread out too
    const data = stackData();
    data.items = data.items.filter((i) => !['itm_done_3', 'itm_done_4'].includes(i.id));
    const done3 = computeLayerLayout({ stageId: 'stg_prm_3' }, stackInput(data));
    expect(done3.piles.find((p) => p.kind === 'done')).toMatchObject({ folded: false, foldable: false, count: 3 });
    for (const id of done3.stageTasks.done) expect(done3.itemRects.has(id)).toBe(true);
    // Not done: never folds, however many
    const many = stackData();
    const base = many.items.find((i) => i.id === 'itm_free')!;
    for (let n = 0; n < 6; n++) many.items.push({ ...structuredClone(base), id: `itm_more_${n}` });
    const notDone = computeLayerLayout({ stageId: 'stg_prm_3' }, stackInput(many)).piles.find((p) => p.kind === 'notdone')!;
    expect(notDone).toMatchObject({ folded: false, foldable: false });
    expect(notDone.count).toBeGreaterThan(3);
  });

  it('on screen: the Reports stack shows its count, the newest title, the not-opened count and the summed marks', () => {
    const data = stackData();
    const total = waitingCounts(data, 'prj_permit').total;
    const { container } = renderMap(data);
    fireEvent.click(phase(container, 'stg_prm_3'));
    const stack = container.querySelector<HTMLElement>('[data-map-pile="reports"]')!;
    expect(stack.querySelector('[data-pile-stack-count]')!.textContent).toBe('6');
    expect(stack.querySelector('[data-pile-top]')!.textContent).toBe('More report 3');
    // Two reports not opened yet: the blue dot with 2, its words in the tooltip
    const unread = stack.querySelector<HTMLElement>('[data-pile-unread]')!;
    expect(unread.textContent).toBe('2');
    expect(unread.querySelector('[data-unread-mark]')).toBeTruthy();
    expect(unread.getAttribute('title')).toBeTruthy();
    // No report card while folded; the two comments to the owner add up on the stack
    expect(container.querySelector('[data-map-report="doc_more_0"]')).toBeNull();
    const mark = container.querySelector<HTMLElement>('[data-map-waiting="pile:reports"]')!;
    expect(mark.querySelector('[data-waiting-count]')!.textContent).toBe('2');
    expect(markSum(container)).toBe(total);
    // The Files stack: its count and the top file's name
    const files = container.querySelector<HTMLElement>('[data-map-pile="files"]')!;
    expect(Number(files.querySelector('[data-pile-stack-count]')!.textContent)).toBeGreaterThan(3);
    expect(files.querySelector('[data-pile-top]')!.textContent).toBeTruthy();
  });

  it('a click spreads the reports out; the header folds them back; the marks still add up', async () => {
    const data = stackData();
    const total = waitingCounts(data, 'prj_permit').total;
    const { container } = renderMap(data);
    fireEvent.click(phase(container, 'stg_prm_3'));
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-pile="reports"]')!);
    expect(container.querySelector('[data-map-pile="reports"]')).toBeNull();
    for (let n = 0; n < 4; n++) expect(container.querySelector(`[data-map-report="doc_more_${n}"]`)).toBeTruthy();
    expect(container.querySelector('[data-map-report="doc_more_1"] [data-unread-mark]')).toBeTruthy();
    expect(container.querySelector('[data-map-waiting="pile:reports"]')).toBeNull();
    expect(container.querySelector('[data-map-waiting="doc:doc_more_0"]')).toBeTruthy();
    expect(markSum(container)).toBe(total);
    expect(container.querySelector('[data-map-report="doc_more_0"]')!.getAttribute('data-pile-member')).toBe('reports');
    const headButton = container.querySelector<HTMLElement>('[data-map-pile-head="reports"] button')!;
    expect(headButton.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(headButton);
    await waitFor(() => expect(container.querySelector('[data-map-report="doc_more_0"]')).toBeNull());
    expect(container.querySelector('[data-map-pile="reports"]')).toBeTruthy();
    // Files the same way
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-pile="files"]')!);
    expect(container.querySelector('[data-map-pile="files"]')).toBeNull();
    expect(container.querySelector('[data-map-file="file_more_0"]')).toBeTruthy();
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-pile-head="files"] button')!);
    await waitFor(() => expect(container.querySelector('[data-map-file="file_more_0"]')).toBeNull());
  });

  it('a spread pile stays spread while you stay in the phase (into a task and back up); another phase folds it', () => {
    const { container } = renderMap(stackData());
    fireEvent.click(phase(container, 'stg_prm_3'));
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-pile="reports"]')!);
    fireEvent.click(task(container, 'itm_prm_4'));
    expect(layer(container)).toBe(3);
    fireEvent.click(up());
    expect(layer(container)).toBe(2);
    expect(container.querySelector('[data-map-pile="reports"]')).toBeNull();
    expect(container.querySelector('[data-map-report="doc_more_0"]')).toBeTruthy();
    fireEvent.click(phase(container, 'stg_prm_1'));
    fireEvent.click(phase(container, 'stg_prm_3'));
    expect(container.querySelector('[data-map-pile="reports"]')).toBeTruthy();
  });
});

const listRows = (c: HTMLElement) =>
  [...c.querySelectorAll<HTMLElement>('[data-map-list-task]')].map((e) => e.getAttribute('data-map-list-task'));
const listRow = (c: HTMLElement, id: string) => c.querySelector<HTMLElement>(`[data-map-list-task="${id}"]`)!;

describe('The list of the phase\'s tasks: off by default, one icon button toggles it, remembered', () => {
  it('is off by default; the button shows it with all tasks by pile, and hides it again', () => {
    const { container } = renderMap(pileData());
    expect(container.querySelector('[data-map-list-toggle]')).toBeNull();
    fireEvent.click(phase(container, 'stg_prm_3'));
    expect(container.querySelector('[data-map-list]')).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Show list' });
    expect(toggle.getAttribute('title')).toBe('Show list');
    expect(/[A-Za-z]/.test(toggle.textContent ?? '')).toBe(false);
    fireEvent.click(toggle);
    const list = container.querySelector<HTMLElement>('[data-map-list]')!;
    expect(mapBox().contains(list)).toBe(true);
    expect(parseFloat(list.style.width)).toBe(LIST_W);
    expect([...list.querySelectorAll('[data-map-list-pile]')].map((g) => g.getAttribute('data-map-list-pile'))).toEqual(['notdone', 'done']);
    expect(listRows(container)).toEqual([
      'itm_prm_3', 'itm_prm_4', 'itm_prm_5', 'itm_free',
      'itm_done_4', 'itm_done_3', 'itm_done_2', 'itm_done_1', 'itm_done_0',
    ]);
    expect(listRow(container, 'itm_prm_4').querySelector('[data-assignee-mark="gemini"]')).toBeTruthy();
    expect(window.localStorage.getItem(MAP_LIST_KEY)).toBe('1');
    // A line opens its task like a card
    fireEvent.click(listRow(container, 'itm_done_1').querySelector('button')!);
    expect(layer(container)).toBe(3);
    fireEvent.click(up());
    fireEvent.click(screen.getByRole('button', { name: 'Hide list' }));
    expect(container.querySelector('[data-map-list]')).toBeNull();
    expect(window.localStorage.getItem(MAP_LIST_KEY)).toBeNull();
  });

  it('turning the list on moves the view, eased, so the list never covers the Not done cards', () => {
    withWidth();
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    try {
      const { container } = renderMap(pileData());
      fireEvent.click(phase(container, 'stg_prm_3'));
      act(() => {
        vi.advanceTimersByTime(600);
      });
      fireEvent.click(screen.getByRole('button', { name: 'Show list' }));
      act(() => {
        vi.advanceTimersByTime(600);
      });
      for (const id of ['itm_prm_3', 'itm_prm_5', 'itm_prm_4', 'itm_free']) {
        expect([id, onScreen(container, task(container, id)).x >= LIST_W]).toEqual([id, true]);
      }
    } finally {
      restoreWidth();
    }
  });

  it('the choice is remembered in the browser', () => {
    window.localStorage.setItem(MAP_LIST_KEY, '1');
    const { container } = renderMap(pileData());
    fireEvent.click(phase(container, 'stg_prm_3'));
    expect(container.querySelector('[data-map-list]')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hide list' }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('A click on a task opens its details and what is connected to it', () => {
  it('shows its outcomes, done-when, its chain, and its reports, decisions and files; its panel opens alongside', () => {
    const { container } = renderMap();
    fireEvent.click(phase(container, 'stg_prm_3'));
    fireEvent.click(task(container, 'itm_prm_4'));
    expect(layer(container)).toBe(3);
    const details = container.querySelector<HTMLElement>('[data-map-task-details="itm_prm_4"]')!;
    expect(within(details).getByText('Packet stamped by the city')).toBeTruthy();
    expect(within(details).getByText('The city returns the stamped packet')).toBeTruthy();
    expect(task(container, 'itm_prm_4').hasAttribute('data-map-focus')).toBe(true);
    // What it waits on (3, 5, 2) and what waits on it (8)
    expect(taskIds(container)).toEqual(['itm_prm_2', 'itm_prm_3', 'itm_prm_4', 'itm_prm_5', 'itm_prm_8']);
    expect(outsideIds(container)).toEqual(['itm_prm_2', 'itm_prm_8']);
    // Only the lines to and from it (3→4, 5→4, 2→4, 4→8), plus four arrows in the row of phases
    expect(plane(container).querySelectorAll('path[marker-end]').length).toBe(8);
    // Its reports, decision and files
    expect(container.querySelector('[data-map-report="doc_prm_escrow"]')).toBeTruthy();
    expect(container.querySelector('[data-map-report="doc_prm_sched"]')).toBeTruthy();
    expect(container.querySelector('[data-map-decision="dec_prm_1"]')).toBeTruthy();
    expect(container.querySelector('[data-map-file="file_prm_escrow"]')).toBeTruthy();
    expect(container.querySelector('[data-map-file="file_prm_zoning"]')).toBeTruthy();
    expect(container.querySelector('[data-map-report="doc_prm_capital"]')).toBeNull();
    // Single click enters, and the task's one home, its panel, opens alongside
    const panel = screen.getByLabelText('Selection details');
    expect(panel.getAttribute('data-panel-kind')).toBe('item');
    // A click on a task of the chain goes into that task
    fireEvent.click(task(container, 'itm_prm_3'));
    expect(container.querySelector('[data-map-focus]')!.getAttribute('data-map-task')).toBe('itm_prm_3');
  });
});

describe('Up one layer, Escape, Backspace and the trail; a click is the way down', () => {
  it('one Up button and no Down button: clicking goes down, Up comes back', () => {
    const { container } = renderMap();
    expect(screen.queryByRole('button', { name: 'Down one layer' })).toBeNull();
    expect(container.querySelector('[data-layer-down]')).toBeNull();
    const controls = container.querySelector<HTMLElement>('[data-layer-controls]')!;
    expect([...controls.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Up one layer']);
    expect(up().disabled).toBe(true);
    fireEvent.click(phase(container, 'stg_prm_3'));
    expect(layer(container)).toBe(2);
    expect(up().disabled).toBe(false);
    fireEvent.click(task(container, 'itm_prm_5'));
    expect(layer(container)).toBe(3);
    expect(container.querySelector('[data-map-focus]')!.getAttribute('data-map-task')).toBe('itm_prm_5');
    fireEvent.click(up());
    expect(layer(container)).toBe(2);
    // Leaving the task closes its panel, so it never covers the phase
    expect(screen.queryByLabelText('Selection details')).toBeNull();
    fireEvent.click(up());
    expect(layer(container)).toBe(1);
    expect(up().disabled).toBe(true);
  });
  it('Escape and Backspace go up one layer; at the top Escape is left for full screen', () => {
    const { container } = renderMap();
    fireEvent.click(phase(container, 'stg_prm_3'));
    fireEvent.click(task(container, 'itm_prm_4'));
    expect(layer(container)).toBe(3);
    press('Escape');
    expect(layer(container)).toBe(2);
    press('Backspace');
    expect(layer(container)).toBe(1);
    const box = mapBox();
    box.focus();
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    box.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    // Full screen: Escape inside a layer goes up first, the next at the top leaves full screen
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
    fireEvent.click(phase(container, 'stg_prm_2'));
    press('Escape');
    expect(layer(container)).toBe(1);
    expect(container.querySelector('[data-map-full-screen]')).toBeTruthy();
    press('Escape');
    expect(container.querySelector('[data-map-full-screen]')).toBeNull();
  });

  it('a wordless trail shows where you are; each step goes back to it', () => {
    const { container } = renderMap();
    const trail = () => container.querySelector<HTMLElement>('[data-layer-trail]')!;
    const steps = () => [...trail().querySelectorAll<HTMLButtonElement>('button')];
    expect(steps().map((b) => b.getAttribute('aria-label'))).toEqual(['All phases']);
    fireEvent.click(phase(container, 'stg_prm_3'));
    fireEvent.click(task(container, 'itm_prm_4'));
    expect(steps().map((b) => b.getAttribute('data-trail-step'))).toEqual(['1', '2', '3']);
    expect(steps()[1]!.getAttribute('aria-label')).toMatch(/^Phase 3: /);
    expect(steps()[2]!.getAttribute('aria-label')).toContain('Task: ');
    for (const b of steps()) {
      expect(/[A-Za-z]/.test(b.textContent ?? '')).toBe(false);
      expect(b.getAttribute('title')).toBeTruthy();
      expect(b.className).toContain('h-ctl-sm');
    }
    fireEvent.click(steps()[1]!);
    expect(layer(container)).toBe(2);
    fireEvent.click(steps()[0]!);
    expect(layer(container)).toBe(1);
  });

  it('path helpers: a task is layer 3, its parent its phase, then all phases', () => {
    expect(layerOf({})).toBe(1);
    expect(layerOf({ stageId: 's' })).toBe(2);
    expect(layerOf({ stageId: 's', taskId: 't' })).toBe(3);
    expect(parentPath({ stageId: 's', taskId: 't' })).toEqual({ stageId: 's' });
    expect(parentPath({ stageId: 's' })).toEqual({});
  });
});

describe('Spotlight within a layer', () => {
  it('walks up and down the chain', () => {
    const data = permitData();
    const ctx = mapContextFor(data, 'prj_permit')!;
    const keys = spotlightKeys('item:itm_prm_3', { ...ctx, stageRelated: groupOnStages(ctx) });
    for (const id of ['itm_prm_3', 'itm_prm_7', 'itm_prm_6', 'itm_prm_4', 'itm_prm_8', 'itm_prm_9']) {
      expect([id, keys.has(`item:${id}`)]).toEqual([id, true]);
    }
    for (const id of ['itm_prm_1', 'itm_prm_2', 'itm_prm_5']) {
      expect([id, keys.has(`item:${id}`)]).toEqual([id, false]);
    }
  });

  it('hovering a task inside a phase lights its chain and lines, dims the rest, and moves nothing', () => {
    const { container } = renderMap();
    fireEvent.click(phase(container, 'stg_prm_3'));
    pointerMoves();
    const before = plane(container).style.transform;
    fireEvent.mouseEnter(task(container, 'itm_prm_3'));
    for (const id of ['itm_prm_3', 'itm_prm_7', 'itm_prm_4', 'itm_prm_8']) {
      expect([id, task(container, id).getAttribute('data-spotlight')]).toEqual([id, 'on']);
    }
    for (const id of ['itm_prm_1', 'itm_prm_5']) {
      expect([id, task(container, id).getAttribute('data-spotlight'), task(container, id).style.opacity]).toEqual([id, 'off', '0.28']);
    }
    expect(plane(container).querySelectorAll('path[stroke="var(--accent)"]').length).toBeGreaterThanOrEqual(3);
    expect(plane(container).style.transform).toBe(before);
    fireEvent.mouseLeave(task(container, 'itm_prm_3'));
    expect(task(container, 'itm_prm_5').style.opacity).toBe('1');
  });

  it('on the phases, pointing at a phase lights the phases its tasks wait on and lead to', () => {
    const { container } = renderMap();
    fireEvent.mouseEnter(phase(container, 'stg_prm_4'));
    for (const id of ['stg_prm_2', 'stg_prm_3', 'stg_prm_4', 'stg_prm_5']) {
      expect([id, phase(container, id).getAttribute('data-spotlight')]).toEqual([id, 'on']);
    }
  });

  it('right after a layer opens, the card under a resting pointer does not light up until the pointer moves', () => {
    const { container } = renderMap();
    fireEvent.click(phase(container, 'stg_prm_3'));
    fireEvent.mouseEnter(task(container, 'itm_prm_3'));
    expect(task(container, 'itm_prm_1').getAttribute('data-spotlight')).toBeNull();
    pointerMoves();
    fireEvent.mouseEnter(task(container, 'itm_prm_3'));
    expect(task(container, 'itm_prm_1').getAttribute('data-spotlight')).toBe('off');
  });
});

const fsSpecifier = 'node:fs';
const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
  existsSync: (path: string) => boolean;
  readFileSync: (path: string, encoding: 'utf8') => string;
};
const indexCss = fs.readFileSync(
  fs.existsSync('src/index.css') ? 'src/index.css' : 'apps/web/src/index.css',
  'utf8',
);

/** The plane's place and zoom: translate(x, y) scale(s). */
function view(c: HTMLElement) {
  const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/.exec(plane(c).style.transform)!;
  return { x: Number(m[1]), y: Number(m[2]), s: Number(m[3]) };
}
/** Where a card's top-left corner is on screen, inside the map box. */
function onScreen(c: HTMLElement, el: HTMLElement) {
  const v = view(c);
  return { x: v.x + parseFloat(el.style.left) * v.s, y: v.y + parseFloat(el.style.top) * v.s };
}
function expectNear(a: { x: number; y: number }, b: { x: number; y: number }, px = 3) {
  expect(Math.abs(a.x - b.x)).toBeLessThanOrEqual(px);
  expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(px);
}
/** No glide, no expand, no scale animation of the view: only a short fade, never a transform. */
function expectNoViewMotion(c: HTMLElement) {
  const p = plane(c);
  expect(p.style.transition).toBe('');
  expect(p.className).not.toMatch(/ph-layer|animate-|transition/);
  const wrap = p.parentElement!;
  expect(wrap.style.transform).toBe('');
  expect(wrap.style.transformOrigin).toBe('');
  expect(wrap.className).not.toMatch(/ph-layer-(down|up)/);
  expect(c.querySelector('[data-layer-anim]')).toBeNull();
}
/** Zoom out to about half size with the - key. */
function zoomOutToHalf(c: HTMLElement) {
  const pct = () => Number((zoomText(c) ?? '').replace('%', ''));
  for (let i = 0; i < 16 && pct() > 55; i++) press('-');
  expect(pct()).toBeLessThanOrEqual(55);
}

describe('A layer change moves the view smoothly from what you see to the fit of the new layer', () => {
  beforeEach(() => {
    withWidth();
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  });
  afterEach(restoreWidth);

  /** The fit of the layer shown, at most 100%, in the 1100 px box (40 px of margin). */
  const fitOf = (c: HTMLElement) => {
    // Inside a task its panel takes the right of the box
    const boxW = layer(c) === 3 ? 1100 - 360 : 1100;
    return Math.min(1, Math.floor(((boxW - 40) / parseFloat(plane(c).style.width)) * 100) / 100);
  };
  /** Frames of the move, about 16 ms apart, until it ends; the zoom of each. */
  const runFrames = (c: HTMLElement) => {
    const scales: number[] = [];
    for (let i = 0; i < 40; i++) {
      act(() => {
        vi.advanceTimersByTime(16);
      });
      scales.push(view(c).s);
    }
    return scales;
  };

  it('starts at the current zoom with the clicked card where it was, then eases to the fit (never past 100%)', () => {
    const { container } = renderMap();
    zoomOutToHalf(container);
    const s0 = view(container).s;
    const card = onScreen(container, phase(container, 'stg_prm_3'));
    fireEvent.click(phase(container, 'stg_prm_3'));
    expect(layer(container)).toBe(2);
    // The first frame: the same zoom, and the phase is at the very spot its card was
    expect(view(container).s).toBe(s0);
    expectNear(onScreen(container, phase(container, 'stg_prm_3')), card, 1);
    expectNoViewMotion(container);
    const scales = runFrames(container);
    const end = fitOf(container);
    expect(end).toBeLessThanOrEqual(1);
    expect(scales[scales.length - 1]).toBe(end);
    // Eased out: always moving toward the end, never past it, never back
    for (let i = 1; i < scales.length; i++) expect(scales[i]!).toBeGreaterThanOrEqual(scales[i - 1]!);
    expect(Math.max(...scales)).toBeLessThanOrEqual(end);
    // It takes about a third of a second
    expect(LAYER_MOVE_MS).toBeGreaterThanOrEqual(300);
    expect(LAYER_MOVE_MS).toBeLessThanOrEqual(400);
    const settledAt = scales.findIndex((s) => s === end);
    expect(settledAt * 16).toBeGreaterThanOrEqual(LAYER_MOVE_MS - 32);
    expect(settledAt * 16).toBeLessThanOrEqual(LAYER_MOVE_MS + 32);
  });

  it('going up does the reverse: the card you came from shrinks back into its spot, then the parent fits', () => {
    const { container } = renderMap();
    fireEvent.click(phase(container, 'stg_prm_3'));
    runFrames(container);
    fireEvent.click(task(container, 'itm_prm_4'));
    runFrames(container);
    const s1 = view(container).s;
    const focus = onScreen(container, task(container, 'itm_prm_4'));
    press('Escape');
    expect(layer(container)).toBe(2);
    expect(view(container).s).toBe(s1);
    expectNear(onScreen(container, task(container, 'itm_prm_4')), focus, 1);
    const scales = runFrames(container);
    expect(scales[scales.length - 1]).toBe(fitOf(container));
  });

  it('the fit is capped at 100%: a small layer is never zoomed in to fill the box', () => {
    const { container } = renderMap();
    zoomOutToHalf(container);
    fireEvent.click(phase(container, 'stg_prm_5'));
    runFrames(container);
    expect(parseFloat(plane(container).style.width)).toBeLessThan(1060);
    expect(view(container).s).toBe(1);
    expect(zoomText(container)).toBe('100%');
  });

  it('every layer rests at the top: the plan, inside a phase, inside a task', () => {
    const { container } = renderMap(pileData());
    const boxH = parseFloat(mapBox().style.height);
    // The plan: at the top too, its progress line first, its rows growing down into the box
    expect(boxH).toBeGreaterThan(parseFloat(plane(container).style.height));
    expect(layer(container)).toBe(1);
    expect(view(container).y).toBe(16);
    // Into a phase: the move ends with the layer at the top, at the normal 16 px padding
    fireEvent.click(phase(container, 'stg_prm_3'));
    runFrames(container);
    expect(view(container).y).toBe(16);
    // Spreading a pile out does not move the view: the cards grow down into the box
    const before = view(container);
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-pile="done"]')!);
    expect(view(container)).toEqual(before);
    // Into a task: the same
    fireEvent.click(task(container, 'itm_prm_4'));
    runFrames(container);
    expect(layer(container)).toBe(3);
    expect(view(container).y).toBe(16);
    // Back up to the plan: at the top again
    fireEvent.click(up());
    runFrames(container);
    fireEvent.click(up());
    runFrames(container);
    expect(layer(container)).toBe(1);
    expect(view(container).y).toBe(16);
  });

  it('a wheel, a press or a key during the move stops it at once, where it is', () => {
    for (const input of ['wheel', 'press', 'key'] as const) {
      const { container } = renderMap();
      zoomOutToHalf(container);
      fireEvent.click(phase(container, 'stg_prm_3'));
      act(() => {
        vi.advanceTimersByTime(80);
      });
      if (input === 'wheel') fireEvent.wheel(mapBox(), { deltaY: 4 });
      else if (input === 'press') fireEvent.pointerDown(mapBox(), { clientX: 5, clientY: 5 });
      else fireEvent.keyDown(mapBox(), { key: 'Shift' });
      const stopped = view(container);
      runFrames(container);
      expect([input, view(container)]).toEqual([input, stopped]);
      expect(stopped.s).toBeLessThan(fitOf(container));
      cleanup();
    }
  });

  it('the move math: zoom and the anchor card move together, eased out, from the first frame to the last', () => {
    expect(easeOut(0)).toBe(0);
    expect(easeOut(1)).toBe(1);
    for (let n = 1; n < 10; n++) {
      const t = n / 10;
      expect(easeOut(t)).toBeGreaterThan(t);
      expect(easeOut(t)).toBeLessThan(1);
    }
    const from = { scale: 0.5, pan: { x: 100, y: 40 } };
    const to = { scale: 1, pan: { x: -200, y: 10 } };
    const anchor = { x: 300, y: 60 };
    const spot = (v: typeof from) => ({ x: v.pan.x + anchor.x * v.scale, y: v.pan.y + anchor.y * v.scale });
    expect(tweenView(from, to, anchor, 0)).toEqual(from);
    expectNear(spot(tweenView(from, to, anchor, 1)), spot(to), 0.001);
    // Halfway: the anchor card is halfway between its two spots on screen
    const mid = spot(tweenView(from, to, anchor, 0.5));
    expectNear(mid, { x: (spot(from).x + spot(to).x) / 2, y: (spot(from).y + spot(to).y) / 2 }, 0.001);
    // The fit: as wide as the box allows, never past 100%
    const area = { left: 0, top: 0, right: 1100, bottom: 440 };
    expect(fitLayerView({ width: 500, height: 200 }, area, { x: 20, y: 16 }, 0.4).scale).toBe(1);
    expect(fitLayerView({ width: 2120, height: 200 }, area, { x: 20, y: 16 }, 0.4).scale).toBe(0.5);
    // Down: every layer from the top at the padding (the plan too)
    expect(fitLayerView({ width: 500, height: 200, layer: 1 }, area, { x: 20, y: 16 }, 0.4).pan.y).toBe(16);
    expect(fitLayerView({ width: 500, height: 200, layer: 2 }, area, { x: 20, y: 16 }, 0.4).pan.y).toBe(16);
    expect(fitLayerView({ width: 500, height: 200, layer: 3 }, area, { x: 20, y: 16 }, 0.4).pan.y).toBe(16);
  });

  it('with reduced motion set: the new layer is shown at its fit at once, no frames, no fade, no card transitions', () => {
    stubReducedMotion(true);
    const { container } = renderMap(pileData());
    const check = () => {
      expect(container.querySelector('[class*="ph-layer-"], [data-layer-fade]')).toBeNull();
      expectNoViewMotion(container);
      for (const el of container.querySelectorAll<HTMLElement>('[data-map-card], [data-map-list-task]')) {
        expect(el.className).not.toMatch(/duration-/);
      }
    };
    check();
    zoomOutToHalf(container);
    fireEvent.click(phase(container, 'stg_prm_3'));
    expect(view(container).s).toBe(fitOf(container));
    check();
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-pile="done"]')!);
    expect(task(container, 'itm_done_0')).toBeTruthy();
    check();
    fireEvent.click(task(container, 'itm_prm_4'));
    expect(view(container).s).toBe(fitOf(container));
    check();
    fireEvent.click(up());
    check();
  });

  it('the map never fades or animates by CSS on a layer change, so the clicked card stays in sight; the list fades by opacity only', () => {
    expect(LAYER_FADE_MS).toBeLessThanOrEqual(150);
    expect(indexCss).not.toMatch(/ph-layer-(down|up)/);
    const frames = [...indexCss.matchAll(/@keyframes (ph-layer-[\w-]+)\s*\{([\s\S]*?)\n\}/g)];
    expect(frames.length).toBeGreaterThan(0);
    for (const [, name, body] of frames) {
      expect([name, /transform|scale|translate/.test(body!)]).toEqual([name, false]);
      expect(body).toMatch(/opacity/);
    }
    const { container } = renderMap();
    fireEvent.click(phase(container, 'stg_prm_3'));
    const wrap = plane(container).parentElement!;
    expect(wrap.className).not.toMatch(/ph-layer|animate-|transition/);
    expect(wrap.style.opacity).toBe('');
    expect(wrap.style.animation).toBe('');
    expectNoViewMotion(container);
  });

  it('the anchor and nudge math: a card keeps its corner; only what falls off moves', () => {
    const from = { layer: 1 } as unknown as Parameters<typeof anchorPan>[2];
    const rect = (x: number, y: number) => new Map([['a', { x, y, w: 100, h: 50 }]]);
    const a = { ...from, stageRects: rect(300, 16), itemRects: new Map(), docRects: new Map(), decRects: new Map(), fileRects: new Map(), piles: [] };
    const b = { ...from, stageRects: rect(40, 16), itemRects: new Map(), docRects: new Map(), decRects: new Map(), fileRects: new Map(), piles: [] };
    const pan = anchorPan({ x: 10, y: 20 }, 0.5, a, b, [{ key: 'stage:a' }]);
    expect(pan.x + 40 * 0.5).toBe(160);
    expect(pan.y).toBe(20);
    expect(anchorPan({ x: 10, y: 20 }, 0.5, a, b, [{ key: 'item:x' }])).toEqual({ x: 10, y: 20 });
    expect(anchorPan({ x: 10, y: 20 }, 1, a, b, [{ key: 'stage:a', screen: { x: 500, y: 100 } }])).toEqual({ x: 460, y: 84 });
    const area = { left: 0, top: 0, right: 1000, bottom: 400 };
    const pad = { x: 20, y: 16 };
    expect(nudgeIntoView({ x: 100, y: 50 }, 1, { width: 500, height: 200 }, area, pad)).toEqual({ x: 100, y: 50 });
    expect(nudgeIntoView({ x: 600, y: 50 }, 1, { width: 500, height: 200 }, area, pad)).toEqual({ x: 480, y: 50 });
    expect(nudgeIntoView({ x: 300, y: 50 }, 1, { width: 1500, height: 200 }, area, pad)).toEqual({ x: 20, y: 50 });
  });
});


// ---- On the project page: "show me where" and the orange marks at each layer ----

let widthDesc: PropertyDescriptor | undefined;
function withWidth() {
  widthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1100 });
}
function restoreWidth() {
  if (widthDesc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', widthDesc);
  else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
}

function renderPage(data: WorkspaceData, entry = '/projects/prj_permit') {
  return render(
    <WorkspaceProvider initialData={data}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

/** A task comment, a report comment, a decision linked to tasks and a decision on a phase only. */
function waitingData() {
  const data = permitData();
  data.requests = data.requests.filter((r) => r.projectId !== 'prj_permit');
  data.items.find((i) => i.id === 'itm_prm_4')!.comments = [
    { id: 'c_task', itemId: 'itm_prm_4', author: 'gemini', to: 'owner', body: 'Please check exhibit 22', requiresAck: true, createdAt: at },
  ];
  const doc = data.documents.find((d) => d.id === 'doc_prm_escrow')!;
  doc.comments = [
    ...(doc.comments ?? []),
    { id: 'c_doc', documentId: doc.id, author: 'codex', to: 'owner', body: 'Numbers updated', createdAt: at },
  ];
  const base = data.decisions.find((d) => d.id === 'dec_prm_1')!;
  const phaseOnly = structuredClone(base);
  phaseOnly.id = 'dec_phase_only';
  phaseOnly.title = 'Walkthrough date';
  phaseOnly.documentId = undefined;
  phaseOnly.stageId = 'stg_prm_5';
  phaseOnly.comments = [];
  data.decisions.push(phaseOnly);
  return data;
}

const located = (c: HTMLElement) =>
  [...c.querySelectorAll<HTMLElement>('[data-map-located]')].map((e) => e.getAttribute('data-map-located'));

function showMeWhere(c: HTMLElement, rowKey: string) {
  const header = c.querySelector('header')!;
  fireEvent.click(header.querySelector<HTMLElement>('[data-project-waiting="prj_permit"]')!);
  const list = header.querySelector<HTMLElement>('[data-waiting-list="prj_permit"]')!;
  fireEvent.click(list.querySelector<HTMLElement>(`[data-waiting-row="${rowKey}"]`)!);
}

function outlineCovers(c: HTMLElement, key: string, card: HTMLElement) {
  const ring = c.querySelector<HTMLElement>(`[data-map-located="${key}"]`)!;
  expect(ring).toBeTruthy();
  expect(parseFloat(ring.style.left)).toBe(parseFloat(card.style.left) - 4);
  expect(parseFloat(ring.style.top)).toBe(parseFloat(card.style.top) - 4);
  expect(parseFloat(ring.style.height)).toBe(parseFloat(card.style.height) + 8);
}

const here = (c: HTMLElement) => c.querySelector('[data-map-here]')?.getAttribute('data-map-phase') ?? null;
const focusTask = (c: HTMLElement) => c.querySelector('[data-map-focus]')?.getAttribute('data-map-task') ?? null;

describe('"Show me where" opens the layer that shows the thing, then outlines it', () => {
  beforeEach(withWidth);
  afterEach(restoreWidth);

  const cases: Array<{
    name: string;
    row: string;
    key: string;
    card: string;
    layer: 1 | 2 | 3;
    stage: string | null;
    focus: string | null;
  }> = [
    { name: 'a comment on a task opens that task (its panel opens alongside)', row: 'comment:c_task', key: 'item:itm_prm_4', card: '[data-map-task="itm_prm_4"]', layer: 3, stage: 'stg_prm_3', focus: 'itm_prm_4' },
    { name: 'a decision opens inside its phase and outlines its tasks there', row: 'decision:dec_prm_1', key: 'item:itm_prm_3', card: '[data-map-task="itm_prm_3"]', layer: 2, stage: 'stg_prm_3', focus: null },
    { name: 'a decision on a phase only opens that phase and outlines its own box', row: 'decision:dec_phase_only', key: 'decision:dec_phase_only', card: '[data-map-decision="dec_phase_only"]', layer: 2, stage: 'stg_prm_5', focus: null },
    { name: 'a report opens inside its phase and outlines its chip beside its task', row: 'comment:c_doc', key: 'doc:doc_prm_escrow', card: '[data-map-report="doc_prm_escrow"]', layer: 2, stage: 'stg_prm_3', focus: null },
  ];
  for (const t of cases) {
    it(t.name, () => {
      const { container } = renderPage(waitingData());
      expect(layer(container)).toBe(1);
      showMeWhere(container, t.row);
      expect({ layer: layer(container), stage: here(container), focus: focusTask(container) }).toEqual({
        layer: t.layer,
        stage: t.stage,
        focus: t.focus,
      });
      expect(located(container)).toContain(t.key);
      outlineCovers(container, t.key, container.querySelector<HTMLElement>(t.card)!);
    });
  }

  it('a done task in the folded pile: opens its phase, spreads the Done pile and outlines its card', () => {
    const { container } = renderPage(pileData(), '/projects/prj_permit?find=task:itm_done_1');
    expect({ layer: layer(container), stage: here(container) }).toEqual({ layer: 2, stage: 'stg_prm_3' });
    expect(container.querySelector('[data-map-pile="done"]')).toBeNull();
    expect(located(container)).toEqual(['item:itm_done_1']);
    outlineCovers(container, 'item:itm_done_1', task(container, 'itm_done_1'));
  });

  it('a report in the folded Reports pile: opens its phase, spreads the pile and outlines its card', () => {
    const { container } = renderPage(stackData(), '/projects/prj_permit?find=report:doc_more_0');
    expect({ layer: layer(container), stage: here(container) }).toEqual({ layer: 2, stage: 'stg_prm_3' });
    expect(container.querySelector('[data-map-pile="reports"]')).toBeNull();
    // Only the pile it is in opens
    expect(container.querySelector('[data-map-pile="files"]')).toBeTruthy();
    expect(located(container)).toEqual(['doc:doc_more_0']);
    outlineCovers(container, 'doc:doc_more_0', container.querySelector<HTMLElement>('[data-map-report="doc_more_0"]')!);
  });

  it('a file in the folded Files pile: opens its phase, spreads the pile and outlines its card', () => {
    const { container } = renderPage(stackData(), '/projects/prj_permit?find=file:file_more_1');
    expect({ layer: layer(container), stage: here(container) }).toEqual({ layer: 2, stage: 'stg_prm_3' });
    expect(container.querySelector('[data-map-pile="files"]')).toBeNull();
    expect(container.querySelector('[data-map-pile="reports"]')).toBeTruthy();
    expect(located(container)).toEqual(['file:file_more_1']);
    outlineCovers(container, 'file:file_more_1', container.querySelector<HTMLElement>('[data-map-file="file_more_1"]')!);
  });

  it('inside the phase already, a report in the folded pile spreads it out where you are', () => {
    const { container } = renderPage(stackData());
    fireEvent.click(phase(container, 'stg_prm_3'));
    expect(container.querySelector('[data-map-pile="reports"]')).toBeTruthy();
    showMeWhere(container, 'comment:c_more_2');
    expect({ layer: layer(container), stage: here(container) }).toEqual({ layer: 2, stage: 'stg_prm_3' });
    expect(container.querySelector('[data-map-pile="reports"]')).toBeNull();
    expect(located(container)).toEqual(['doc:doc_more_2']);
    outlineCovers(container, 'doc:doc_more_2', container.querySelector<HTMLElement>('[data-map-report="doc_more_2"]')!);
  });

  it('from the waiting list it keeps the zoom and moves at once, never gliding', () => {
    const { container } = renderPage(pileData());
    const zoom = zoomText(container);
    showMeWhere(container, 'comment:c_done');
    expect({ layer: layer(container), focus: focusTask(container) }).toEqual({ layer: 3, focus: 'itm_done_2' });
    expect(zoomText(container)).toBe(zoom);
    expect(plane(container).style.transition).toBe('');
    expect(plane(container).parentElement!.style.transform).toBe('');
  });

  it('a task asked for without its panel opens inside its phase; one already shown in its own layer stays there', () => {
    const plain = renderPage(waitingData(), '/projects/prj_permit?find=task:itm_prm_5');
    expect({ layer: layer(plain.container), stage: here(plain.container) }).toEqual({ layer: 2, stage: 'stg_prm_3' });
    expect(located(plain.container)).toEqual(['item:itm_prm_5']);
    cleanup();

    const { container } = renderPage(waitingData());
    fireEvent.click(phase(container, 'stg_prm_3'));
    fireEvent.click(task(container, 'itm_prm_4'));
    showMeWhere(container, 'comment:c_task');
    expect({ layer: layer(container), focus: focusTask(container) }).toEqual({ layer: 3, focus: 'itm_prm_4' });
    expect(located(container)).toEqual(['item:itm_prm_4']);
  });
});

describe('Orange marks add up at every layer', () => {
  beforeEach(withWidth);
  afterEach(restoreWidth);

  it('the marks add up to the header number at each layer, and a phase mark is the sum of what is inside it', () => {
    const data = waitingData();
    const counts = waitingCounts(data, 'prj_permit');
    expect(counts.total).toBe(4);
    const { container } = renderPage(data);
    const marks = () =>
      [...container.querySelectorAll<HTMLElement>('[data-map-waiting]')].map((m) => ({
        key: m.getAttribute('data-map-waiting')!,
        count: Number(m.querySelector('[data-waiting-count]')!.textContent),
        things: m.getAttribute('data-waiting-keys')!.split(' '),
      }));
    const sum = () => marks().reduce((n, m) => n + m.count, 0);
    const things = () => marks().flatMap((m) => m.things).sort();
    const all = ['comment:c_doc', 'comment:c_task', 'decision:dec_phase_only', 'decision:dec_prm_1'];
    // Layer 1: on the phases
    expect({ sum: sum(), things: things() }).toEqual({ sum: 4, things: all });
    const onPhase3 = marks().find((m) => m.key === 'stage:stg_prm_3')!;
    expect(onPhase3.count).toBe(3);
    // Inside phase 3: its three spread over its cards, the fourth stays on phase 5 in the row on top
    fireEvent.click(phase(container, 'stg_prm_3'));
    expect({ sum: sum(), things: things() }).toEqual({ sum: 4, things: all });
    const insidePhase3 = marks().filter((m) => m.key !== 'stage:stg_prm_5');
    expect(insidePhase3.reduce((n, m) => n + m.count, 0)).toBe(onPhase3.count);
    expect(marks().find((m) => m.key === 'item:itm_prm_4')!.things).toContain('comment:c_task');
    // No mark on a faded task of another phase
    for (const m of marks()) expect(container.querySelector(`[data-map-task="${m.key.slice(5)}"][data-map-outside]`)).toBeNull();
    // Inside task 4: the report comment on its report box, the decision on its box, the task comment on the task
    fireEvent.click(task(container, 'itm_prm_4'));
    expect({ sum: sum(), things: things() }).toEqual({ sum: 4, things: all });
    expect(container.querySelector('[data-map-waiting="doc:doc_prm_escrow"]')).toBeTruthy();
    expect(container.querySelector('[data-map-waiting="decision:dec_prm_1"]')).toBeTruthy();
    expect(container.querySelector('[data-map-waiting="item:itm_prm_4"]')).toBeTruthy();
    // And at every zoom
    press('-', 8);
    for (let i = 0; i < 16; i++) {
      expect(sum()).toBe(4);
      press('+');
    }
  });

  it('a done task\'s mark sits on the folded Done pile, then on its card; the marks add up to the header number', () => {
    const data = pileData();
    const total = waitingCounts(data, 'prj_permit').total;
    const { container } = renderPage(data);
    expect(markSum(container)).toBe(total);
    fireEvent.click(phase(container, 'stg_prm_3'));
    expect(markSum(container)).toBe(total);
    expect(container.querySelector('[data-map-waiting="pile:done"]')).toBeTruthy();
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-pile="done"]')!);
    expect(container.querySelector('[data-map-waiting="item:itm_done_2"]')).toBeTruthy();
    expect(markSum(container)).toBe(total);
  });
});

describe('Map bar and panel controls are icon buttons, and map cards are not buttons', () => {
  it('every control in the map bar and the panel header has a tooltip and a name, and no words on it', () => {
    const { container } = renderMap();
    fireEvent.click(screen.getByRole('button', { name: 'View options' }));
    fireEvent.click(screen.getByRole('button', { name: 'Blocked' }));
    fireEvent.click(phase(container, 'stg_prm_3'));
    fireEvent.click(task(container, 'itm_prm_4'));
    const bar = container.querySelector<HTMLElement>('section > div')!;
    const panelHeader = screen.getByLabelText('Selection details').firstElementChild as HTMLElement;
    // The view dropdown is the one control with words: a menu button with the view's name
    const picker = screen.getByRole('button', { name: 'View: Plan' });
    expect(picker.getAttribute('aria-haspopup')).toBe('menu');
    expect(picker.getAttribute('title')).toBeTruthy();
    const controls = [
      ...[...bar.querySelectorAll<HTMLElement>('button')].filter((b) => b !== picker),
      ...panelHeader.querySelectorAll<HTMLElement>('button'),
    ];
    expect(controls.length).toBeGreaterThan(12);
    for (const b of controls) {
      const name = b.getAttribute('aria-label');
      expect([name, Boolean(b.getAttribute('title'))]).toEqual([name, true]);
      expect(name).toBeTruthy();
      expect([name, /[A-Za-z]/.test(b.textContent ?? '')]).toEqual([name, false]);
    }
    expect(container.querySelector('[data-filter-chip="blockers"]')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Up one layer' }).className).toContain('h-ctl-sm');
    expect(screen.queryByRole('button', { name: 'Down one layer' })).toBeNull();
  });

  it('cards are containers with a 28 px control inside at every layer', () => {
    const { container } = renderMap();
    const check = () => {
      const cards = container.querySelectorAll<HTMLElement>('[data-map-phase], [data-map-task], [data-map-report], [data-map-file]');
      expect(cards.length).toBeGreaterThan(4);
      for (const card of cards) {
        expect(card.tagName).not.toBe('BUTTON');
        expect(card.getAttribute('role')).toBe('group');
        expect(card.querySelector('button')).toBeTruthy();
      }
      for (const b of plane(container).querySelectorAll<HTMLElement>('button')) {
        expect([b.getAttribute('aria-label') ?? b.textContent, b.className.includes('h-ctl-sm')]).toEqual([
          b.getAttribute('aria-label') ?? b.textContent,
          true,
        ]);
      }
    };
    check();
    fireEvent.click(phase(container, 'stg_prm_3'));
    check();
    fireEvent.click(task(container, 'itm_prm_4'));
    check();
  });
});

/** Phase 3's layout for this data. */
const phase3 = (data: WorkspaceData) => computeLayerLayout({ stageId: 'stg_prm_3' }, stackInput(data));
const membersOf = (data: WorkspaceData, kind: string) => phase3(data).piles.find((p) => p.kind === kind)!.members;

describe('Every pile is sorted: the top card is the one most worth seeing', () => {
  it('Not done: blocked, then in progress, then high priority (missing = normal), then soonest due (no date last), then stored order', () => {
    const data = pileData();
    const base = data.items.find((i) => i.id === 'itm_free')!;
    const add = (id: string, fields: Partial<(typeof data.items)[number]>) =>
      data.items.push({ ...structuredClone(base), id, title: id, ...fields });
    // itm_prm_3 blocked, normal, due 12-18; itm_prm_4 in progress, high; itm_prm_5 and itm_free open, no priority, due 12-15
    add('n_low_open', { status: 'open', priority: 'low', dueDate: '2026-12-01' });
    add('n_high_nodate', { status: 'open', priority: 'high', dueDate: undefined });
    add('n_high_late', { status: 'open', priority: 'high', dueDate: '2026-12-30' });
    add('n_prog', { status: 'in_progress', priority: 'low' });
    add('n_blk_kind', { status: 'open', kind: 'blocker', priority: 'high' });
    expect(phase3(data).stageTasks.notDone).toEqual([
      'n_blk_kind', 'itm_prm_3',
      'itm_prm_4', 'n_prog',
      'n_high_late', 'n_high_nodate', 'itm_prm_5', 'itm_free', 'n_low_open',
    ]);
  });

  it('Done: the most recently done first (last change when no done time), ties in stored order', () => {
    const data = pileData();
    const base = data.items.find((i) => i.id === 'itm_done_0')!;
    data.items.push({ ...structuredClone(base), id: 'd_tie', doneAt: '2026-12-03T10:00:00.000Z' });
    data.items.push({ ...structuredClone(base), id: 'd_nodone', doneAt: undefined, updatedAt: '2026-12-06T10:00:00.000Z' });
    expect(phase3(data).stageTasks.done).toEqual([
      'd_nodone', 'itm_done_4', 'itm_done_3', 'itm_done_2', 'd_tie', 'itm_done_1', 'itm_done_0',
    ]);
  });

  it('Waiting decisions: soonest due first (no date last), then the oldest asked', () => {
    const data = decisionPileData();
    const base = data.decisions.find((d) => d.id === 'dec_waiting')!;
    for (const id of ['w_nodate_new', 'w_due_late', 'w_due_soon', 'w_due_soon_old', 'w_nodate_old']) {
      data.decisions.push({ ...structuredClone(base), id });
    }
    const set = (id: string, dueDate: string | undefined, updatedAt: string) =>
      Object.assign(data.decisions.find((d) => d.id === id)!, { dueDate, updatedAt });
    set('dec_waiting', undefined, '2026-12-03');
    set('w_nodate_new', undefined, '2026-12-05');
    set('w_due_late', '2026-12-20', '2026-12-01');
    set('w_due_soon', '2026-12-10', '2026-12-04');
    set('w_due_soon_old', '2026-12-10', '2026-12-02');
    set('w_nodate_old', undefined, '2026-12-01');
    expect(membersOf(data, 'decisions').slice(0, 6)).toEqual([
      'decision:w_due_soon_old', 'decision:w_due_soon', 'decision:w_due_late',
      'decision:w_nodate_old', 'decision:dec_waiting', 'decision:w_nodate_new',
    ]);
  });

  it('Answered decisions: the most recently answered first, ties in stored order; the stack shows it on top', () => {
    const data = decisionPileData();
    const set = (id: string, updatedAt: string) => (data.decisions.find((d) => d.id === id)!.updatedAt = updatedAt);
    set('dec_old_1', '2026-12-01');
    set('dec_old_2', '2026-12-04');
    set('dec_old_3', '2026-12-04');
    set('dec_old_4', '2026-12-02');
    const order = ['decision:dec_old_2', 'decision:dec_old_3', 'decision:dec_old_4', 'decision:dec_old_1'];
    expect(membersOf(data, 'answered')).toEqual(order);
    expect(membersOf(data, 'decisions')).toEqual(['decision:dec_waiting', ...order]);
  });

  it('Reports: newest first, ties in stored order', () => {
    const data = stackData();
    data.documents.find((d) => d.id === 'doc_more_0')!.updatedAt = '2026-12-10';
    // doc_more_1 12-08, doc_more_2 12-09, doc_more_3 12-10
    expect(membersOf(data, 'reports').slice(0, 4)).toEqual([
      'doc:doc_more_0', 'doc:doc_more_3', 'doc:doc_more_2', 'doc:doc_more_1',
    ]);
  });

  it('Files: the most recently updated first, ties in stored order', () => {
    const data = stackData();
    const set = (id: string, updatedAt: string) => (data.files.find((f) => f.id === id)!.updatedAt = updatedAt);
    set('file_more_0', '2027-01-02');
    set('file_more_1', '2027-01-09');
    set('file_more_2', '2027-01-09');
    set('file_more_3', '2027-01-05');
    expect(membersOf(data, 'files').slice(0, 4)).toEqual([
      'file:file_more_1', 'file:file_more_2', 'file:file_more_3', 'file:file_more_0',
    ]);
  });

  it('Chips beside a task: waiting decisions first, then the newest', () => {
    const data = pileData();
    const answered = data.decisions.find((d) => d.id === 'dec_prm_1')!;
    Object.assign(answered, { status: 'decided', updatedAt: '2026-12-01' });
    data.documents.find((d) => d.id === 'doc_prm_escrow')!.updatedAt = '2026-12-20';
    // An answered decision and a report: the newer report on top
    const two = phase3(data);
    expect(two.docRects.get('doc_prm_escrow')!.y).toBeLessThan(two.decRects.get('dec_prm_1')!.y);
    // An older waiting decision on the same task goes above both
    data.decisions.push({ ...structuredClone(answered), id: 'dec_chip_wait', status: 'open', updatedAt: '2026-11-01' });
    const three = phase3(data);
    const t = three.itemRects.get('itm_prm_3')!;
    expect(three.attachedTo.get('decision:dec_chip_wait')).toBe('itm_prm_3');
    expect(three.decRects.get('dec_chip_wait')!.y).toBe(t.y);
    expect(three.docRects.has('doc_prm_escrow')).toBe(false);
  });

  it('each pile header and list header says its order in the tooltip; the list keeps the map order', () => {
    const { container } = renderMap(decisionPileData());
    fireEvent.click(phase(container, 'stg_prm_3'));
    const head = (kind: string) => container.querySelector<HTMLElement>(`[data-map-pile-head="${kind}"]`)!;
    expect(head('notdone').getAttribute('title')).toBe(`Not done: 4\n${PILE_ORDER.notdone}`);
    expect(head('done').querySelector('button')!.getAttribute('title')).toContain(`\n${PILE_ORDER.done}`);
    expect(head('decisions').getAttribute('title')).toContain(PILE_ORDER.decisions);
    expect(head('answered').querySelector('button')!.getAttribute('title')).toContain(PILE_ORDER.answered);
    expect(PILE_ORDER.reports).toBe('Newest first');
    fireEvent.click(screen.getByRole('button', { name: 'Show list' }));
    const listHead = container.querySelector<HTMLElement>('[data-map-list-pile="notdone"] div')!;
    expect(listHead.getAttribute('title')).toContain(PILE_ORDER.notdone);
    expect(listRows(container)).toEqual([
      'itm_prm_3', 'itm_prm_4', 'itm_prm_5', 'itm_free',
      'itm_done_4', 'itm_done_3', 'itm_done_2', 'itm_done_1', 'itm_done_0',
    ]);
  });
});
