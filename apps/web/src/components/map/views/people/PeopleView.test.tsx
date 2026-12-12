import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { Item, ItemComment, WorkspaceData } from '@pharos/schema';
import { AppShell } from '../../../AppShell';
import { INITIAL_WORKSPACE } from '../../../../data/fixtures';
import { ProjectProgressPage } from '../../../../pages/ProjectProgressPage';
import { WorkspaceProvider } from '../../../../state/workspace';
import { mapContextFor } from '../../../../lib/mapPlaces';
import { pickAt } from '../../../../lib/pickOnScreen';
import { hasPeopleOrNotes } from '../../availability';
import { availableViews, MAP_VIEWS } from '../../registry';
import type { MapData } from '../../types';
import { computePeopleLayout, hubKeyOf, peopleModel } from './peopleLayout';

/**
 * The People view: the owner and each agent named in the project as hubs, the tasks each holds,
 * what the owner asked of each, and the notes waiting between them by direction. Only the
 * People view is checked here; other views may come and go.
 */

let lastLocation = '';
function LocationProbe() {
  const loc = useLocation();
  lastLocation = `${loc.pathname}${loc.search}`;
  return null;
}

let widthDesc: PropertyDescriptor | undefined;
let scrolled: string[] = [];
beforeEach(() => {
  widthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1100 });
  scrolled = [];
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value: function (this: Element) {
      scrolled.push(this.getAttribute('data-comment') ?? this.tagName);
    },
  });
});
afterEach(() => {
  cleanup();
  if (widthDesc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', widthDesc);
  else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const note = (id: string, itemId: string, author: string, to?: string, resolved = false): ItemComment => ({
  id,
  itemId,
  author,
  to,
  body: 'Please look at this',
  createdAt: '2026-12-01T10:00:00.000Z',
  ...(resolved ? { resolvedAt: '2026-12-02T10:00:00.000Z', resolvedBy: 'claude' } : {}),
});

/** prj_permit with people on its tasks: Claude, Gemini, the owner, Codex (a note only), and an archived task. */
const PATCH: Record<string, Partial<Item>> = {
  itm_prm_4: { assignee: 'Claude', createdBy: 'owner' }, // in progress
  itm_prm_5: { assignee: 'claude-opus', createdBy: 'gemini' }, // open: the same hub as Claude
  itm_prm_3: { assignee: undefined, claimedBy: 'Gemini', createdBy: 'owner' }, // blocked, claimed only
  itm_prm_1: { assignee: 'Claude' }, // done
  itm_prm_8: {
    assignee: 'owner',
    comments: [
      note('c_g2c_1', 'itm_prm_8', 'gemini', 'claude'),
      note('c_g2c_2', 'itm_prm_8', 'Gemini', 'Claude'),
      note('c_c2o', 'itm_prm_8', 'claude', 'owner'),
      note('c_g2c_done', 'itm_prm_8', 'gemini', 'claude', true),
      note('c_c2all', 'itm_prm_8', 'claude', 'all'),
    ],
  },
  itm_prm_6: {
    comments: [note('c_g2c_3', 'itm_prm_6', 'gemini', 'claude'), note('c_codex', 'itm_prm_6', 'codex')],
  },
  itm_prm_2: {
    archivedAt: '2026-11-30T10:00:00.000Z',
    assignee: 'Samira Patel',
    comments: [note('c_arch', 'itm_prm_2', 'gemini', 'claude'), note('c_arch_o', 'itm_prm_2', 'gemini', 'owner')],
  },
};

function peopleWorkspace(): WorkspaceData {
  const items = INITIAL_WORKSPACE.items.map((i) => (PATCH[i.id] ? { ...i, ...PATCH[i.id] } : i));
  const base = INITIAL_WORKSPACE.decisions.find((d) => d.projectId === 'prj_permit') ?? INITIAL_WORKSPACE.decisions[0]!;
  const decisions = [
    ...INITIAL_WORKSPACE.decisions.filter((d) => d.projectId !== 'prj_permit'),
    { ...base, id: 'dec_people_open', projectId: 'prj_permit', status: 'open' as const, decidedBy: undefined, chosenOptionId: undefined },
    { ...base, id: 'dec_people_done', projectId: 'prj_permit', status: 'decided' as const, decidedBy: 'owner' as const },
  ];
  return { ...INITIAL_WORKSPACE, items, decisions };
}

function mapDataFor(data: WorkspaceData, projectId: string): MapData {
  const ctx = mapContextFor(data, projectId)!;
  return {
    project: data.projects.find((p) => p.id === projectId)!,
    stages: [...ctx.stages],
    // Archived tasks included, as when the List view's archive toggle is on
    items: data.items
      .filter((i) => i.projectId === projectId)
      .map((i) => ({
        ...i,
        dependsOnItemIds: i.dependsOnItemIds ?? [],
        relatedDocumentIds: i.relatedDocumentIds ?? [],
        evidenceFileIds: i.evidenceFileIds ?? [],
      })),
    documents: ctx.documents.map((d) => ({ ...d, sourceFileIds: d.sourceFileIds ?? [] })),
    decisions: data.decisions
      .filter((d) => d.projectId === projectId)
      .map((d) => ({ ...d, sourceFileIds: d.sourceFileIds ?? [] })),
    files: [...(ctx.files ?? [])],
  };
}

function renderAt(entry: string, data: WorkspaceData = peopleWorkspace()) {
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

const people = () => MAP_VIEWS.find((v) => v.id === 'people')!;

describe('People: the view and when it shows', () => {
  it('is found by the registry at place 40, a drawn view', () => {
    const v = people();
    expect(v.label).toBe('People');
    expect(v.order).toBe(40);
    expect(v.canvas).toBe(true);
  });

  it('shows when a task (not archived) has an assignee or a note, and not otherwise', () => {
    const d = mapDataFor(peopleWorkspace(), 'prj_permit');
    expect(hasPeopleOrNotes(d)).toBe(true);
    expect(availableViews(d).some((v) => v.id === 'people')).toBe(true);
    const nobody = d.items.map((i) => ({ ...i, assignee: undefined, comments: [] }));
    expect(hasPeopleOrNotes({ items: nobody })).toBe(false);
    expect(availableViews({ ...d, items: nobody }).some((v) => v.id === 'people')).toBe(false);
    // A note alone is enough
    expect(hasPeopleOrNotes({ items: [{ ...nobody[0]!, comments: [note('n', nobody[0]!.id, 'gemini')] }] })).toBe(true);
    // An archived task does not count
    expect(hasPeopleOrNotes({ items: [{ ...nobody[0]!, assignee: 'Claude', archivedAt: '2026-11-30T10:00:00.000Z' }] })).toBe(false);
  });
});

describe('People: hubs, counts and notes', () => {
  it('finds the owner and each agent named on a task, one hub per agent family; "all" is no one', () => {
    expect(hubKeyOf('owner')).toBe('owner');
    expect(hubKeyOf('Claude Opus')).toBe('claude');
    expect(hubKeyOf('claude-opus')).toBe('claude');
    expect(hubKeyOf('Antigravity')).toBe('gemini');
    expect(hubKeyOf('all')).toBeNull();
    expect(hubKeyOf('  ')).toBeNull();
    const m = peopleModel(mapDataFor(peopleWorkspace(), 'prj_permit'));
    expect(m.hubs.map((h) => h.key)).toEqual(['owner', 'claude', 'gemini', 'codex']);
    expect(m.hubs.map((h) => h.name)).toEqual(['You', 'Claude', 'Gemini', 'Codex']);
  });

  it('counts what each holds (assignee, else who claimed it): in progress, open with blocked, done; and what the owner asked', () => {
    const m = peopleModel(mapDataFor(peopleWorkspace(), 'prj_permit'));
    const counts = Object.fromEntries(
      m.hubs.map((h) => [h.key, [h.inProgress, h.open, h.done, h.askedByOwner, h.notDone.map((i) => i.id)]]),
    );
    expect(counts).toEqual({
      owner: [0, 1, 0, 0, ['itm_prm_8']],
      claude: [1, 1, 1, 1, ['itm_prm_4', 'itm_prm_5']],
      gemini: [0, 1, 0, 1, ['itm_prm_3']],
      codex: [0, 0, 0, 0, []],
    });
    expect([m.openDecisions.map((d) => d.id), m.decisionsAsked, m.answeredByOwner]).toEqual([['dec_people_open'], 2, 1]);
  });

  it('counts the notes waiting by direction: unresolved, addressed, per task; archived tasks left out', () => {
    const m = peopleModel(mapDataFor(peopleWorkspace(), 'prj_permit'));
    expect(m.flows.map((f) => [`${f.from}>${f.to}`, f.count, f.tasks.length])).toEqual([
      ['gemini>claude', 3, 2],
      ['claude>owner', 1, 1],
    ]);
    expect(m.flows[1]!.tasks.map((t) => [t.item.id, t.count, t.firstNoteId])).toEqual([['itm_prm_8', 1, 'c_c2o']]);
    const g2c = m.flows[0]!;
    expect(Object.fromEntries(g2c.tasks.map((t) => [t.item.id, [t.count, t.firstNoteId]]))).toEqual({
      itm_prm_8: [2, 'c_g2c_1'],
      itm_prm_6: [1, 'c_g2c_3'],
    });
    // Nothing from the archived task: no hub for its assignee, no notes from it
    const all = m.flows.flatMap((f) => f.tasks.map((t) => t.item.id));
    expect(all).not.toContain('itm_prm_2');
    expect(m.hubs.some((h) => h.name === 'Samira Patel')).toBe(false);
  });

  it('places the note waiting on the owner on its task under the owner, with a line from its writer', () => {
    const layout = computePeopleLayout(peopleModel(mapDataFor(peopleWorkspace(), 'prj_permit')));
    const ownerRow = layout.rows.find((r) => r.key === 'task:owner:itm_prm_8')!;
    expect(ownerRow.waitsOnOwner).toBe(1);
    const wire = layout.wires.find((w) => w.kind === 'owner')!;
    expect(wire.key).toBe('owner:claude:itm_prm_8');
    expect(wire.label).toBe('1 note waits on you');
    // The line ends at the row's edge, at its middle
    expect(wire.d.endsWith(`${ownerRow.box.x + ownerRow.box.w},${ownerRow.box.y + ownerRow.box.h / 2}`) || wire.d.endsWith(`${ownerRow.box.x},${ownerRow.box.y + ownerRow.box.h / 2}`)).toBe(true);
    expect(layout.wires.filter((w) => w.kind === 'asked').map((w) => [w.key, w.label])).toEqual([
      ['asked:claude', 'you asked for 1 of its tasks'],
      ['asked:gemini', 'you asked for 1 of its tasks'],
    ]);
    expect(layout.wires.find((w) => w.key === 'in:gemini>claude')?.label).toBe('3 waiting');
  });
});

describe('People: on the page', () => {
  it('draws the hubs with person marks, counts, rows that can be picked, and no archived task even when archived are shown', () => {
    const { container } = renderAt('/projects/prj_permit?view=list');
    // Show archived in the List, then switch to People: still left out
    fireEvent.click(container.querySelector<HTMLElement>('[data-show-archived]')!);
    fireEvent.click(screen.getByRole('button', { name: /^View: / }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'People' }));
    expect(container.querySelector('[data-map-view]')?.getAttribute('data-map-view')).toBe('people');
    const hubs = [...container.querySelectorAll('[data-people-hub]')].map((h) => h.getAttribute('data-people-hub'));
    expect(hubs.sort()).toEqual(['claude', 'codex', 'gemini', 'owner']);
    const claude = container.querySelector<HTMLElement>('[data-people-hub="claude"]')!;
    expect(claude.querySelector('[data-person-mark="claude"]')).not.toBeNull();
    expect(container.querySelector('[data-people-hub="owner"] [data-person-mark="owner"]')).not.toBeNull();
    expect(container.querySelector('[data-people-counts="claude"]')!.textContent).toBe('1 in progress1 open1 done');
    expect(container.querySelector('[data-people-counts="gemini"]')!.textContent).toBe('0 in progress1 open0 done');
    expect(container.querySelector('[data-people-heading="flow:gemini>claude"]')!.textContent).toContain('3 on 2 tasks');
    expect(container.querySelector('[data-people-badge="owner"]')!.textContent).toBe('1 note waits on you');
    expect(container.querySelector('[data-people-legend]')!.textContent).toContain('Codex holds no task here');
    // The archived task appears nowhere
    expect(container.querySelector('[data-people-view] [data-plan-pick="task:itm_prm_2"]')).toBeNull();
    // Pick: each row and the decision count give their finder key
    const row = container.querySelector<HTMLElement>('[data-people-row="task:claude:itm_prm_4"]')!;
    expect(pickAt(row.querySelector('button'), '/projects/prj_permit')?.key).toBe('task:itm_prm_4');
    const noteRow = container.querySelector<HTMLElement>('[data-people-row="note:gemini>claude:itm_prm_6"]')!;
    expect(pickAt(noteRow, '/projects/prj_permit')?.key).toBe('task:itm_prm_6');
    const decisions = container.querySelector<HTMLElement>('[data-people-decisions]')!;
    expect(pickAt(decisions, '/projects/prj_permit')?.key).toBe('decision:dec_people_open');
  });

  it('a task row opens the task in the panel; a note row opens its task at the first waiting note; the decision count opens the decision', async () => {
    const { container } = renderAt('/projects/prj_permit?view=people');
    expect(container.querySelector('[data-map-view]')?.getAttribute('data-map-view')).toBe('people');
    fireEvent.click(within(container.querySelector<HTMLElement>('[data-people-row="task:claude:itm_prm_4"]')!).getByRole('button'));
    expect(screen.getByLabelText('Selection details').getAttribute('data-panel-kind')).toBe('item');
    expect(container.querySelector('[data-people-row="task:claude:itm_prm_4"]')!.hasAttribute('data-selected')).toBe(true);

    fireEvent.click(within(container.querySelector<HTMLElement>('[data-people-row="note:gemini>claude:itm_prm_8"]')!).getByRole('button'));
    const panel = screen.getByLabelText('Selection details');
    expect(panel.querySelector('[data-comment-thread="item"]')).not.toBeNull();
    expect(panel.querySelector('[data-comment="c_g2c_1"]')).not.toBeNull();
    await vi.waitFor(() => expect(scrolled).toContain('c_g2c_1'));
    expect(lastLocation).toContain('itm_prm_8');

    fireEvent.click(container.querySelector<HTMLElement>('[data-people-decisions]')!);
    expect(lastLocation).toContain('decision=dec_people_open');
    expect(screen.getByLabelText('Selection details').getAttribute('data-panel-kind')).toBe('decision');
  });
});
