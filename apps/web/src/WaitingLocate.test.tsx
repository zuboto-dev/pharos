import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { LOCATE_MS } from './components/SensecapeRoadmap';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { waitingCounts } from './lib/counts';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { WorkspaceProvider } from './state/workspace';

/**
 * "Show me where": a row in the header's waiting list (or the Inbox) opens the thing in the
 * side panel AND finds it on the map: the lowest level that shows it, brought into view and
 * outlined for a moment. Every waiting thing carries one orange mark on the map.
 */

const DECISION_ID = 'dec_prm_1';
const DECISION_TITLE = 'Deposit #3 Filing Timing';
const at = '2026-12-08T10:00:00.000Z';

let lastLocation = '';
function LocationProbe() {
  const loc = useLocation();
  lastLocation = `${loc.pathname}${loc.search}`;
  return null;
}

let widthDesc: PropertyDescriptor | undefined;
beforeEach(() => {
  // jsdom lays nothing out: give the map box a width so it can be moved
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

function renderAt(entry: string, data: WorkspaceData) {
  return render(
    <WorkspaceProvider initialData={data}>
      <MemoryRouter initialEntries={[entry]}>
        <LocationProbe />
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
            <Route path="/inbox" element={<NeedsYouPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

/** The permit project with a decision and comments for the owner on a task, a report and the decision. */
function withEverything() {
  const data = structuredClone(INITIAL_WORKSPACE);
  data.requests = data.requests.filter((r) => r.projectId !== 'prj_permit');
  const item = data.items.find((i) => i.id === 'itm_prm_4')!;
  item.comments = [
    { id: 'c_task', itemId: item.id, author: 'gemini', to: 'owner', body: 'Please check exhibit 22', requiresAck: true, createdAt: at },
    { id: 'c_not_owner', itemId: item.id, author: 'claude', to: 'codex', body: 'Not for the owner', createdAt: at },
  ];
  const doc = data.documents.find((d) => d.id === 'doc_prm_escrow')!;
  doc.comments = [
    ...(doc.comments ?? []),
    { id: 'c_doc', documentId: doc.id, author: 'codex', to: 'owner', body: 'Numbers updated', requiresAck: true, createdAt: at },
  ];
  const dec = data.decisions.find((d) => d.id === DECISION_ID)!;
  dec.comments = [
    { id: 'c_dec', decisionId: dec.id, author: 'claude', to: 'owner', body: 'One more option', requiresAck: true, createdAt: at },
  ];
  return data;
}

/** Only a task comment waits (like the owner's Pharos Product project). */
function commentsOnly() {
  const data = structuredClone(INITIAL_WORKSPACE);
  for (const d of data.decisions) if (d.projectId === 'prj_permit') d.status = 'decided';
  data.requests = data.requests.filter((r) => r.projectId !== 'prj_permit');
  const item = data.items.find((i) => i.id === 'itm_prm_4')!;
  item.comments = [
    { id: 'c_task', itemId: item.id, author: 'gemini', to: 'owner', body: 'Please check exhibit 22', createdAt: at },
  ];
  return data;
}

const plane = (c: HTMLElement) => c.querySelector<HTMLElement>('.map-plane')!.style.transform;
/** The layer the map shows: 1 phases, 2 inside a phase, 3 inside a task. */
const layerShown = (c: HTMLElement) => Number(c.querySelector('.map-plane')!.getAttribute('data-map-layer'));
const here = (c: HTMLElement) => c.querySelector('[data-map-here]')?.getAttribute('data-map-phase') ?? null;
const enterPhase = (c: HTMLElement, id: string) =>
  fireEvent.click(c.querySelector<HTMLElement>(`[data-map-phase="${id}"]`)!);
const enterTask = (c: HTMLElement, id: string) =>
  fireEvent.click(c.querySelector<HTMLElement>(`[data-map-task="${id}"]`)!);
const located = (c: HTMLElement) =>
  [...c.querySelectorAll<HTMLElement>('[data-map-located]')].map((e) => e.getAttribute('data-map-located'));

function openList(c: HTMLElement) {
  const header = c.querySelector('header')!;
  fireEvent.click(header.querySelector<HTMLElement>('[data-project-waiting="prj_permit"]')!);
  return header.querySelector<HTMLElement>('[data-waiting-list="prj_permit"]')!;
}

/** The outline sits exactly over the card it points at. */
function outlineCovers(c: HTMLElement, key: string, card: HTMLElement) {
  const ring = c.querySelector<HTMLElement>(`[data-map-located="${key}"]`)!;
  expect(ring).toBeTruthy();
  expect(parseFloat(ring.style.left)).toBe(parseFloat(card.style.left) - 4);
  expect(parseFloat(ring.style.top)).toBe(parseFloat(card.style.top) - 4);
  expect(ring.className).toContain('ph-locate-ring');
}

describe('Show me where: a row in the header list finds its thing on the map', () => {
  it('a comment row opens the task panel, opens the task on the map and outlines its card', () => {
    const { container } = renderAt('/projects/prj_permit', commentsOnly());
    // The map opens on the phases: no task cards
    expect(layerShown(container)).toBe(1);
    expect(container.querySelector('[data-map-task="itm_prm_4"]')).toBeNull();
    const before = plane(container);

    const list = openList(container);
    fireEvent.click(list.querySelector<HTMLElement>('[data-waiting-row="comment:c_task"]')!);

    // The task's panel, as before
    const panel = screen.getByLabelText('Selection details');
    expect(panel.getAttribute('data-panel-kind')).toBe('item');
    expect(within(panel).getByRole('heading', { name: 'Permit Packet Lock' })).toBeTruthy();
    // The map: inside the task (its panel is open alongside), the card outlined
    expect({ layer: layerShown(container), here: here(container) }).toEqual({ layer: 3, here: 'stg_prm_3' });
    const card = container.querySelector<HTMLElement>('[data-map-task="itm_prm_4"]')!;
    expect(located(container)).toEqual(['item:itm_prm_4']);
    outlineCovers(container, 'item:itm_prm_4', card);
    expect(plane(container)).not.toBe(before);
    // The "show me where" part of the address is used up; the task stays in it
    expect(lastLocation).toBe('/projects/prj_permit?task=itm_prm_4');
  });

  it('a decision row opens the decision panel and outlines every task linked to it', () => {
    const { container } = renderAt('/projects/prj_permit', withEverything());
    const before = plane(container);
    const list = openList(container);
    fireEvent.click(list.querySelector<HTMLElement>(`[data-waiting-row="decision:${DECISION_ID}"]`)!);

    expect(
      within(screen.getByLabelText('Selection details')).getByRole('region', {
        name: `Decision details: ${DECISION_TITLE}`,
      }),
    ).toBeTruthy();
    expect({ layer: layerShown(container), here: here(container) }).toEqual({ layer: 2, here: 'stg_prm_3' });
    expect(located(container)).toEqual(['item:itm_prm_3', 'item:itm_prm_5', 'item:itm_prm_4']);
    outlineCovers(container, 'item:itm_prm_3', container.querySelector<HTMLElement>('[data-map-task="itm_prm_3"]')!);
    expect(plane(container)).not.toBe(before);
    expect(lastLocation).toBe(`/projects/prj_permit?decision=${DECISION_ID}`);
  });

  it('a comment row on a report outlines its chip beside its first task, with no side panel (a report opens on its page)', () => {
    const data = withEverything();
    const { container } = renderAt('/projects/prj_permit', data);
    expect(layerShown(container)).toBe(1);
    const before = plane(container);
    fireEvent.click(openList(container).querySelector<HTMLElement>('[data-waiting-row="comment:c_doc"]')!);
    expect(screen.queryByLabelText('Selection details')).toBeNull();
    // Inside its phase, where the report sits beside the first task linked to it
    expect(layerShown(container)).toBe(2);
    expect(container.querySelector('[data-map-report="doc_prm_escrow"]')!.getAttribute('data-map-chip')).toBe('itm_prm_3');
    expect(located(container)).toEqual(['doc:doc_prm_escrow']);
    outlineCovers(container, 'doc:doc_prm_escrow', container.querySelector<HTMLElement>('[data-map-report="doc_prm_escrow"]')!);
    expect(plane(container)).not.toBe(before);
    expect(lastLocation).toBe('/projects/prj_permit');
  });

  it('works from the List view and from another page: it lands on the map', () => {
    const { container } = renderAt('/projects/prj_permit?view=list', commentsOnly());
    expect(screen.queryByRole('region', { name: 'Project map' })).toBeNull();
    fireEvent.click(openList(container).querySelector<HTMLElement>('[data-waiting-row="comment:c_task"]')!);
    expect(screen.getByRole('region', { name: 'Project map' })).toBeTruthy();
    expect(located(container)).toEqual(['item:itm_prm_4']);
    expect(lastLocation).toBe('/projects/prj_permit?task=itm_prm_4');
    cleanup();

    // From the Library: the row goes to the project page and finds the thing there
    const lib = renderAt('/projects/prj_permit/docs', withEverything());
    fireEvent.click(openList(lib.container).querySelector<HTMLElement>(`[data-waiting-row="decision:${DECISION_ID}"]`)!);
    expect(lastLocation).toBe(`/projects/prj_permit?decision=${DECISION_ID}`);
    expect(located(lib.container)).toEqual(['item:itm_prm_3', 'item:itm_prm_5', 'item:itm_prm_4']);
  });

  it('the outline lasts about two seconds', async () => {
    const { container } = renderAt('/projects/prj_permit', commentsOnly());
    fireEvent.click(openList(container).querySelector<HTMLElement>('[data-waiting-row="comment:c_task"]')!);
    expect(located(container)).toEqual(['item:itm_prm_4']);
    expect(LOCATE_MS).toBe(2000);
    await waitFor(() => expect(located(container)).toEqual([]), { timeout: LOCATE_MS + 1000 });
    // The task panel stays open
    expect(screen.getByLabelText('Selection details').getAttribute('data-panel-kind')).toBe('item');
  });
});

describe('A click on an orange mark opens the thing and leaves the map where it is', () => {
  it('clicking the marks inside a phase keeps the layer and the map where they are, and outlines nothing', () => {
    const { container } = renderAt('/projects/prj_permit', withEverything());
    enterPhase(container, 'stg_prm_3');
    const before = plane(container);
    const marks = [...container.querySelectorAll<HTMLElement>('[data-map-waiting]')];
    const isReport = (m: HTMLElement) => m.getAttribute('data-map-waiting')!.startsWith('doc:');
    expect(marks.filter((m) => !isReport(m)).length).toBeGreaterThan(0);
    for (const mark of marks.filter((m) => !isReport(m))) {
      fireEvent.click(mark);
      expect(screen.getByLabelText('Selection details')).toBeTruthy();
    }
    expect(plane(container)).toBe(before);
    expect({ layer: layerShown(container), here: here(container) }).toEqual({ layer: 2, here: 'stg_prm_3' });
    expect(located(container)).toEqual([]);
    // A report's mark opens the report's page
    const reportMark = marks.find(isReport)!;
    fireEvent.click(reportMark);
    expect(lastLocation).toBe(`/projects/prj_permit/docs/${reportMark.getAttribute('data-map-waiting')!.slice(4)}`);
  });
});

describe('Every waiting thing carries one orange mark on the map', () => {
  const markSum = (c: HTMLElement) =>
    [...c.querySelectorAll<HTMLElement>('[data-map-waiting] [data-waiting-count]')].reduce(
      (n, el) => n + Number(el.textContent),
      0,
    );

  it('the marks add up to the header number at every level, for decisions and comments (on tasks, reports and decisions)', () => {
    const data = withEverything();
    const counts = waitingCounts(data, 'prj_permit');
    // Each kind is present: 1 decision and 3 comments (task, report, decision)
    expect(counts.decisions).toBe(1);
    expect(counts.comments).toBe(3);
    const { container } = renderAt('/projects/prj_permit', data);
    const header = container.querySelector<HTMLElement>('header [data-project-waiting="prj_permit"] [data-waiting-count]')!;
    expect(header.textContent).toBe(String(counts.total));
    expect({ layer: 1, sum: markSum(container) }).toEqual({ layer: 1, sum: counts.total });
    enterPhase(container, 'stg_prm_3');
    expect({ layer: 2, sum: markSum(container) }).toEqual({ layer: 2, sum: counts.total });
    enterTask(container, 'itm_prm_4');
    expect({ layer: 3, sum: markSum(container) }).toEqual({ layer: 3, sum: counts.total });
  });

  it('a comment for the owner marks its task card, named in the tooltip; a click opens the task', () => {
    const { container } = renderAt('/projects/prj_permit', commentsOnly());
    const markKeys = () =>
      [...container.querySelectorAll<HTMLElement>('[data-map-waiting]')].map((m) => m.getAttribute('data-map-waiting'));
    // On the phases: on its phase
    expect(markKeys()).toEqual(['stage:stg_prm_3']);
    enterPhase(container, 'stg_prm_3');
    const marks = [...container.querySelectorAll<HTMLElement>('[data-map-waiting]')];
    expect(marks.map((m) => m.getAttribute('data-map-waiting'))).toEqual(['item:itm_prm_4']);
    expect(marks[0]!.getAttribute('title')).toBe('Comment from gemini');
    expect(marks[0]!.querySelector('[data-waiting-count]')!.textContent).toBe('1');
    // The same mark as a decision's: the shared orange number
    const sidebar = container.querySelector<HTMLElement>('[data-sidebar-project="prj_permit"] [data-waiting-count]')!;
    expect(marks[0]!.querySelector('[data-waiting-count]')!.className).toBe(sidebar.className);
    fireEvent.click(marks[0]!);
    expect(screen.getByLabelText('Selection details').getAttribute('data-panel-kind')).toBe('item');
    // The mark click opened the task's panel and kept the layer
    expect(layerShown(container)).toBe(2);
    // Passive comments without requiresAck auto-clear like blue dots when the task panel opens
    expect(container.querySelector('[data-map-waiting="item:itm_prm_4"]')).toBeNull();
  });

});

describe('Report requests are not shown or counted', () => {
  it('an open request in the data adds no mark, no list row, no map box and nothing to the number', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    for (const d of data.decisions) if (d.projectId === 'prj_permit') d.status = 'decided';
    expect(data.requests.some((r) => r.projectId === 'prj_permit' && r.status === 'open')).toBe(true);
    expect(waitingCounts(data, 'prj_permit').total).toBe(0);
    const { container } = renderAt('/projects/prj_permit', data);
    expect(container.querySelector('header [data-project-waiting]')).toBeNull();
    const nothing = () => {
      expect(container.querySelector('[data-map-waiting]')).toBeNull();
      expect(container.querySelector('[data-map-request]')).toBeNull();
      expect(screen.queryByText(/Report asked for/)).toBeNull();
    };
    nothing();
    enterPhase(container, 'stg_prm_3');
    nothing();
    enterTask(container, 'itm_prm_4');
    nothing();
    // An old address that pointed at a request finds nothing and moves nothing
    cleanup();
    const again = renderAt('/projects/prj_permit?find=request%3Areq_prm_1', data);
    expect(located(again.container)).toEqual([]);
    expect(screen.queryByLabelText('Selection details')).toBeNull();
  });
});

describe('Each row in the waiting list shows where the thing is', () => {
  it('shows the phase, then the task (or report), in small grey text after the title', () => {
    const data = withEverything();
    const { container } = renderAt('/projects/prj_permit', data);
    const list = openList(container);
    const place = (key: string) =>
      list.querySelector<HTMLElement>(`[data-waiting-row="${key}"] [data-waiting-place]`)?.textContent;
    expect(place('comment:c_task')).toBe('Evidence Lock · Permit Packet Lock');
    expect(place(`decision:${DECISION_ID}`)).toBe('Evidence Lock · Deposit #3 Escrow Receipt');
    expect(place('comment:c_dec')).toBe('Evidence Lock · Deposit #3 Escrow Receipt');
    const doc = data.documents.find((d) => d.id === 'doc_prm_escrow')!;
    // A report's place names the phase the map opens for it
    expect(place('comment:c_doc')).toBe(
      `${data.stages.find((st) => st.id === 'stg_prm_3')!.title} · ${doc.title}`,
    );
    fireEvent.click(list.querySelector<HTMLElement>('[data-waiting-row="comment:c_doc"]')!);
    expect(here(container)).toBe('stg_prm_3');
    const list2 = container.querySelector<HTMLElement>('[data-waiting-list="prj_permit"]') ?? openList(container);
    // Small grey text, after the title
    const el = list2.querySelector<HTMLElement>('[data-waiting-row="comment:c_task"] [data-waiting-place]')!;
    expect(el.className).toContain('text-small');
    expect(el.getAttribute('style')).toContain('var(--mute)');
    expect(el.previousElementSibling?.textContent).toBe('gemini: Please check exhibit 22');
  });
});

describe('The Inbox finds things the same way', () => {
  it('a task comment row in the Inbox opens the task panel on the project page and outlines its card', () => {
    const { container } = renderAt('/inbox', commentsOnly());
    const row = container.querySelector<HTMLElement>('[data-comment-row="c_task"]')!;
    fireEvent.click(within(row).getByRole('link'));
    expect(lastLocation).toBe('/projects/prj_permit?task=itm_prm_4');
    expect(screen.getByLabelText('Selection details').getAttribute('data-panel-kind')).toBe('item');
    expect({ layer: layerShown(container), here: here(container) }).toEqual({ layer: 3, here: 'stg_prm_3' });
    expect(located(container)).toEqual(['item:itm_prm_4']);
  });
});
