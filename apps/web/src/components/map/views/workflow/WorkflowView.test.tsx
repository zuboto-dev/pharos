import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import type { Decision, Item, ItemComment, PharosDocument, WorkspaceData } from '@pharos/schema';
import { AppShell } from '../../../AppShell';
import { INITIAL_WORKSPACE } from '../../../../data/fixtures';
import { ProjectProgressPage } from '../../../../pages/ProjectProgressPage';
import { WorkspaceProvider } from '../../../../state/workspace';
import { mapContextFor } from '../../../../lib/mapPlaces';
import { pickAt } from '../../../../lib/pickOnScreen';
import { isSoftwareProject } from '../../availability';
import { availableViews, MAP_VIEWS } from '../../registry';
import type { MapData } from '../../types';
import { stepKeys, workflowModel } from './workflowModel';

/**
 * Workflow: the eleven steps software work takes, each counted from the project's own data, and a
 * step opened into its decisions, reports and tasks. Only the workflow view is checked here.
 */

const P = 'prj_prod';
const NOW = '2026-12-08T10:00:00.000Z';

const note = (id: string, itemId: string, author: string, to?: string, resolved = false): ItemComment => ({
  id,
  itemId,
  author,
  to,
  body: 'Please look at this',
  createdAt: '2026-12-01T10:00:00.000Z',
  ...(resolved ? { resolvedAt: '2026-12-02T10:00:00.000Z', resolvedBy: 'claude' } : {}),
});
function task(id: string, title: string, extra: Partial<Item>): Item {
  return {
    ...structuredClone(INITIAL_WORKSPACE.items.find((i) => i.id === 'itm_prod_1')!),
    id,
    title,
    dependsOnItemIds: [],
    relatedDocumentIds: [],
    evidenceFileIds: [],
    comments: [],
    ...extra,
  };
}
function report(id: string, title: string, extra: Partial<PharosDocument> = {}): PharosDocument {
  return {
    id,
    projectId: P,
    folder: 'Reviews',
    title,
    kind: 'report',
    summary: title,
    takeaway: title,
    certainty: 'confirmed',
    html: '<p>x</p>',
    sourceFileIds: [],
    qualityWarnings: [],
    pinned: false,
    updatedAt: NOW,
    ...extra,
  };
}
function decision(id: string, title: string, extra: Partial<Decision> = {}): Decision {
  return {
    id,
    projectId: P,
    title,
    context: title,
    options: [
      { id: 'a', label: 'A', summary: 'A' },
      { id: 'b', label: 'B', summary: 'B' },
    ],
    status: 'decided',
    chosenOptionId: 'a',
    sourceFileIds: [],
    updatedAt: NOW,
    ...extra,
  };
}

/**
 * Pharos Product (titles from Pharos Product), on top of its fixture tasks:
 *  - Local Database & File Store: for Claude Opus, but waits on a task in progress (not ready)
 *  - Sidebar navigation API: open, for Gemini, waits on nothing (ready); behind the sidebar merge report
 *  - In-place term popover: open, for the owner (not an agent: not ready)
 *  - Open-source release hygiene: done, for Claude; notes to Claude (open), to Claude (resolved),
 *    to the owner (open) and to Codex (open)
 *  - Anti-slop report system: archived, in progress, with a note to Claude: left out everywhere
 *  - reports: a flagged merge review, a "Ready to merge", and an archived "Merged" one
 *  - decisions: a merge that waits, a merge the owner answered, one of another kind that waits,
 *    and one an agent answered
 */
function workflowWorkspace(): WorkspaceData {
  const w = structuredClone(INITIAL_WORKSPACE);
  const db = w.items.find((i) => i.id === 'itm_prod_3')!;
  db.assignee = 'Claude Opus';
  w.items.push(
    task('itm_wf_ready', 'Sidebar navigation API', { status: 'open', assignee: 'gemini', relatedDocumentIds: ['doc_wf_sidebar'] }),
    task('itm_wf_owner', 'In-place term popover', { status: 'open', assignee: 'owner' }),
    task('itm_wf_done', 'Open-source release hygiene', {
      status: 'done',
      doneAt: '2026-12-08T09:00:00.000Z',
      assignee: 'Claude',
      relatedDocumentIds: ['doc_wf_hygiene'],
      comments: [
        note('c_to_claude', 'itm_wf_done', 'owner', 'claude'),
        note('c_to_claude_done', 'itm_wf_done', 'owner', 'claude', true),
        note('c_to_owner', 'itm_wf_done', 'claude', 'owner'),
        note('c_to_codex', 'itm_wf_done', 'owner', 'Codex'),
      ],
    }),
    task('itm_wf_arch', 'Anti-slop report system', {
      status: 'in_progress',
      assignee: 'Gemini',
      archivedAt: NOW,
      comments: [note('c_arch', 'itm_wf_arch', 'owner', 'claude')],
    }),
  );
  w.documents.push(
    report('doc_wf_sidebar', 'Merge Review: Sidebar Navigation API', { qualityWarnings: ['No visual element'] }),
    report('doc_wf_hygiene', 'Ready to merge: open-source hygiene', { updatedAt: '2026-12-07T10:00:00.000Z' }),
    report('doc_wf_old', 'Merged: Anti-Slop System', { archivedAt: NOW }),
  );
  w.decisions.push(
    decision('dec_wf_sidebar', 'Merge sidebar navigation API into main?', {
      documentId: 'doc_wf_sidebar',
      status: 'open',
      chosenOptionId: undefined,
      updatedAt: '2026-12-06T10:00:00.000Z',
    }),
    decision('dec_wf_hygiene', 'Merge open-source hygiene into main?', { documentId: 'doc_wf_hygiene', decidedBy: 'owner' }),
    decision('dec_wf_look', 'Pick one look for all of Pharos (six families)', { status: 'open', chosenOptionId: undefined }),
    decision('dec_wf_stack', 'Local Stack & Automation Cap', { decidedBy: 'agent' }),
  );
  return w;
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
    documents: data.documents.filter((d) => d.projectId === projectId).map((d) => ({ ...d, sourceFileIds: d.sourceFileIds ?? [] })),
    decisions: data.decisions.filter((d) => d.projectId === projectId).map((d) => ({ ...d, sourceFileIds: d.sourceFileIds ?? [] })),
    files: [...(ctx.files ?? [])],
  };
}

let lastLocation = '';
/** The browser's Back button, as the router sees it. */
let goBack: () => void = () => undefined;
function LocationProbe() {
  const loc = useLocation();
  const navigate = useNavigate();
  lastLocation = `${loc.pathname}${loc.search}`;
  goBack = () => {
    void navigate(-1);
  };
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
function renderAt(entry: string, data: WorkspaceData = workflowWorkspace()) {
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

const workflow = () => MAP_VIEWS.find((v) => v.id === 'workflow')!;
const step = (c: HTMLElement, n: number) => c.querySelector<HTMLElement>(`[data-workflow-view] [data-workflow-step="${n}"]`)!;
const row = (c: HTMLElement, key: string) => c.querySelector<HTMLElement>(`[data-workflow-row="${key}"]`)!;

describe('Workflow: the view and when it shows', () => {
  it('is found by the registry at place 60, a drawn view', () => {
    const v = workflow();
    expect([v.label, v.order, v.canvas]).toEqual(['Workflow', 60, true]);
  });

  it('shows for a software project only: by its category, or by a merge decision or report', () => {
    const w = workflowWorkspace();
    const prod = mapDataFor(w, P);
    expect(isSoftwareProject(prod)).toBe(true);
    expect(availableViews(prod).some((v) => v.id === 'workflow')).toBe(true);
    const permit = mapDataFor(w, 'prj_permit');
    expect(permit.project.category).toBe('Legal');
    expect(availableViews(permit).some((v) => v.id === 'workflow')).toBe(false);
    const withMerge = { ...permit, decisions: [{ ...decision('d', 'Merge permit checklist into main?'), sourceFileIds: [] }] };
    expect(availableViews(withMerge).some((v) => v.id === 'workflow')).toBe(true);
    const withReport = { ...permit, documents: [{ ...report('r', 'Ready to merge: permit checklist'), sourceFileIds: [] }] };
    expect(availableViews(withReport).some((v) => v.id === 'workflow')).toBe(true);
    // Not offered in the dropdown of a project that is not software
    const { container } = renderAt('/projects/prj_permit?view=list', w);
    fireEvent.click(screen.getByRole('button', { name: /^View: / }));
    expect(screen.queryByRole('menuitemradio', { name: 'Workflow' })).toBeNull();
    expect(container.querySelector('[data-workflow-view]')).toBeNull();
  });
});

describe('Workflow: counts per step', () => {
  it('counts each step from the project data; archived tasks and reports left out', () => {
    const m = workflowModel(mapDataFor(workflowWorkspace(), P));
    expect(m.steps.map((s) => [s.n, s.count])).toEqual([
      [1, 1], // the owner answered one decision
      [2, 2], // two open notes to an agent (Claude, Codex) on one task
      [3, 1], // one open agent task that waits on nothing
      [4, 1], // in progress (the archived one left out)
      [5, null],
      [6, 2], // two merge reports (the archived one left out)
      [7, 1], // one report flagged
      [8, 2], // two merge decisions
      [9, 1], // one still waits
      [10, null],
      [11, 2], // done
    ]);
    expect(m.steps.map((s) => s.kind)).toEqual([
      'person', 'program', 'agent', 'agent', 'program', 'agent', 'program', 'agent', 'person', 'program', 'agent',
    ]);
    expect(m.steps[2]!.who).toBe('Claude, Gemini · agent (AI)');
    expect(m.otherWaiting.map((d) => d.id)).toEqual(['dec_wf_look']);
  });

  it('gives each step its things: decisions, reports, tasks', () => {
    const m = workflowModel(mapDataFor(workflowWorkspace(), P));
    const s = (n: number) => m.steps[n - 1]!;
    expect(stepKeys(s(1))).toEqual(['decision:dec_wf_hygiene']);
    expect(s(2).tasks.map((t) => [t.item.id, t.notes, t.firstNoteId])).toEqual([['itm_wf_done', 2, 'c_to_claude']]);
    expect(stepKeys(s(3))).toEqual(['task:itm_wf_ready']);
    expect(stepKeys(s(4))).toEqual(['task:itm_prod_2']);
    expect(stepKeys(s(7))).toEqual(['report:doc_wf_sidebar']);
    // Step 8: the merge decisions (waiting first), their reports, the tasks behind those reports
    expect(stepKeys(s(8))).toEqual([
      'decision:dec_wf_sidebar',
      'decision:dec_wf_hygiene',
      'report:doc_wf_sidebar',
      'report:doc_wf_hygiene',
      'task:itm_wf_ready',
      'task:itm_wf_done',
    ]);
    expect(stepKeys(s(9))).toEqual(['decision:dec_wf_sidebar', 'report:doc_wf_sidebar', 'task:itm_wf_ready']);
    expect(stepKeys(s(11))).toEqual(['task:itm_wf_done', 'task:itm_prod_1']);
    expect(stepKeys(s(5))).toEqual([]);
    expect(stepKeys(s(10))).toEqual([]);
  });
});

describe('Workflow: on the page', () => {
  it('draws the eleven steps with their counts and who does each; the branch and the join say Pharos keeps no record', () => {
    const { container } = renderAt(`/projects/${P}?view=workflow`);
    expect(container.querySelector('[data-map-view]')?.getAttribute('data-map-view')).toBe('workflow');
    const count = (n: number) => container.querySelector(`[data-workflow-count="${n}"]`)!.textContent;
    expect(count(1)).toBe('1 answered by you');
    expect(count(2)).toBe('2 notes to an agent');
    expect(count(3)).toBe('1 ready task');
    expect(count(4)).toBe('1 in progress');
    expect(count(6)).toBe('2 merge reports');
    expect(count(7)).toBe('1 report flagged');
    expect(count(8)).toBe('2 decisions');
    expect(count(9)).toBe('1 merge waits on you');
    expect(count(11)).toBe('2 done');
    expect(step(container, 2).querySelector('[data-workflow-who]')!.textContent).toBe('Pharos · program (no AI)');
    expect(step(container, 1).querySelector('[data-workflow-who]')!.textContent).toBe('You · person');
    // No place or computer is named on any step
    expect(container.querySelector('[data-workflow-view]')!.textContent).not.toMatch(/Laptop|Browser|WSL|Work folder/);
    // The steps without data: no count, plain words, nothing to open
    for (const n of [5, 10]) {
      const box = step(container, n);
      expect(box.hasAttribute('data-no-record')).toBe(true);
      expect(box.tagName).toBe('DIV');
      expect(count(n)).toBe('No record in Pharos');
      expect(count(n)).not.toMatch(/\d/);
      fireEvent.click(box);
      expect(container.querySelector('[data-workflow-open]')).toBeNull();
    }
    expect(container.querySelector('[data-workflow-legend]')!.textContent).toContain('1 decision of another kind waits on you');
  });

  it('a step opens into its rows (as in the study), the strip switches steps, the back button and Esc return', () => {
    const { container } = renderAt(`/projects/${P}?view=workflow`);
    fireEvent.click(step(container, 8));
    expect(container.querySelector('[data-workflow-view]')!.getAttribute('data-workflow-open')).toBe('8');
    expect(container.querySelector('[data-workflow-crumb]')!.textContent).toContain('Asks you to merge');
    const piles = [...container.querySelectorAll('[data-workflow-pile]')].map((p) => p.textContent);
    expect(piles).toEqual(['Decisions 2', 'Reports 2', 'Tasks 2']);
    const rows = [...container.querySelectorAll('[data-workflow-row]')].map((r) => r.getAttribute('data-workflow-row'));
    expect(rows).toEqual([
      'decision:dec_wf_sidebar',
      'decision:dec_wf_hygiene',
      'report:doc_wf_sidebar',
      'report:doc_wf_hygiene',
      'task:itm_wf_ready',
      'task:itm_wf_done',
    ]);
    expect(row(container, 'decision:dec_wf_sidebar').textContent).toContain('waits on you');
    // The strip: the branch and the join cannot be opened
    expect(container.querySelector<HTMLButtonElement>('[data-workflow-chip="5"]')!.disabled).toBe(true);
    expect(container.querySelector<HTMLButtonElement>('[data-workflow-chip="10"]')!.disabled).toBe(true);
    fireEvent.click(container.querySelector('[data-workflow-chip="2"]')!);
    expect(container.querySelector('[data-workflow-view]')!.getAttribute('data-workflow-open')).toBe('2');
    expect(row(container, 'task:itm_wf_done').textContent).toContain('2 notes');
    fireEvent.click(screen.getByRole('button', { name: 'All steps' }));
    expect(container.querySelector('[data-workflow-open]')).toBeNull();
    fireEvent.click(step(container, 11));
    fireEvent.keyDown(container.querySelector('[data-workflow-view]')!, { key: 'Escape' });
    expect(container.querySelector('[data-workflow-open]')).toBeNull();
  });

  it('a long pile folds past twelve rows; "+ N more" shows the rest', () => {
    const w = workflowWorkspace();
    for (let k = 0; k < 14; k++) w.items.push(task(`itm_wf_many_${k}`, `Source Map & Topics data ${k}`, { status: 'done' }));
    const { container } = renderAt(`/projects/${P}?view=workflow`, w);
    fireEvent.click(step(container, 11));
    expect(container.querySelectorAll('[data-workflow-row]').length).toBe(12);
    const more = container.querySelector<HTMLElement>('[data-workflow-more="tasks"]')!;
    expect(more.textContent).toBe('+ 4 more');
    fireEvent.click(more);
    expect(container.querySelectorAll('[data-workflow-row]').length).toBe(16);
  });

  it('a row opens its thing: a decision in the decision panel, a task in the side panel, a note row at the note', async () => {
    const { container } = renderAt(`/projects/${P}?view=workflow`);
    fireEvent.click(step(container, 8));
    fireEvent.click(row(container, 'decision:dec_wf_sidebar'));
    expect(lastLocation).toContain('decision=dec_wf_sidebar');
    expect(screen.getByLabelText('Selection details').getAttribute('data-panel-kind')).toBe('decision');

    fireEvent.click(row(container, 'task:itm_wf_ready'));
    expect(screen.getByLabelText('Selection details').getAttribute('data-panel-kind')).toBe('item');
    expect(row(container, 'task:itm_wf_ready').style.boxShadow).toContain('var(--accent)');

    fireEvent.click(container.querySelector('[data-workflow-chip="2"]')!);
    fireEvent.click(row(container, 'task:itm_wf_done'));
    expect(lastLocation).toContain('itm_wf_done');
    await vi.waitFor(() => expect(scrolled).toContain('c_to_claude'));

    // Back on all steps, the steps that hold the open task are marked
    fireEvent.click(screen.getByRole('button', { name: 'All steps' }));
    const holding = [...container.querySelectorAll('[data-workflow-step][data-holds-selected]')].map((b) => b.getAttribute('data-workflow-step'));
    expect(holding).toEqual(['2', '6', '8', '11']);
  });

  it("a report row opens the report's page, with no panel; Back returns to Workflow", () => {
    const { container } = renderAt(`/projects/${P}?view=workflow`);
    fireEvent.click(step(container, 8));
    fireEvent.click(row(container, 'report:doc_wf_hygiene'));
    expect(lastLocation).toBe(`/projects/${P}/docs/doc_wf_hygiene`);
    expect(screen.queryByLabelText('Selection details')).toBeNull();

    act(() => goBack());
    expect(lastLocation).toBe(`/projects/${P}?view=workflow`);
    expect(container.querySelector('[data-map-view]')?.getAttribute('data-map-view')).toBe('workflow');
    expect(screen.queryByLabelText('Selection details')).toBeNull();
  });

  it('rows and the waiting decision carry their finder key for Copy reference', () => {
    const { container } = renderAt(`/projects/${P}?view=workflow`);
    const other = container.querySelector<HTMLElement>('[data-workflow-other]')!;
    expect(pickAt(other, `/projects/${P}`)?.key).toBe('decision:dec_wf_look');
    fireEvent.click(step(container, 9));
    const path = `/projects/${P}`;
    expect(pickAt(row(container, 'decision:dec_wf_sidebar'), path)?.key).toBe('decision:dec_wf_sidebar');
    expect(pickAt(row(container, 'report:doc_wf_sidebar'), path)?.key).toBe('report:doc_wf_sidebar');
    expect(pickAt(row(container, 'task:itm_wf_ready').querySelector('span'), path)?.key).toBe('task:itm_wf_ready');
    // The archived task appears nowhere
    expect(container.querySelector('[data-plan-pick="task:itm_wf_arch"]')).toBeNull();
  });
});
