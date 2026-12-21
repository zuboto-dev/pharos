import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import { WorkspaceDataSchema, type WorkspaceData } from '@pharos/schema';
import { App } from './App';
import { AppShell } from './components/AppShell';
import { SensecapeRoadmap } from './components/SensecapeRoadmap';
import { reportPictureDoc } from './components/DecisionPicture';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { PortfolioPage } from './pages/PortfolioPage';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { WorkspaceProvider, useWorkspace } from './state/workspace';
import { DecisionDetailsPanel } from './components/DecisionDetails';
import { useDecisionParam } from './lib/decisionDetails';
import { ownerComments } from './lib/counts';

/** The map opens on the phases: a click on a phase opens its tasks, a click on a task its details. */
function enterPhaseOnMap(stageId = 'stg_prm_3') {
  fireEvent.click(document.querySelector<HTMLElement>(`[data-map-phase="${stageId}"]`)!);
}
/** Picks a view in the map bar's view dropdown (Plan, List, ...). */
function chooseView(label: string) {
  fireEvent.click(screen.getByRole('button', { name: /^View: / }));
  fireEvent.click(screen.getByRole('menuitemradio', { name: label }));
}
function enterTaskOnMap(itemId: string, data: WorkspaceData = INITIAL_WORKSPACE) {
  const item = data.items.find((i) => i.id === itemId)!;
  if (!document.querySelector(`[data-map-task="${itemId}"]`)) enterPhaseOnMap(item.stageId!);
  // A done task sits in the folded Done pile: spread it out first
  const doneStack = document.querySelector<HTMLElement>('[data-map-pile="done"]');
  if (!document.querySelector(`[data-map-task="${itemId}"]`) && doneStack) fireEvent.click(doneStack);
  fireEvent.click(document.querySelector<HTMLElement>(`[data-map-task="${itemId}"]`)!);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.history.pushState({}, '', '/');
});

describe('Pharos v2 M1 Executive Viewer & Sensecape Roadmap', () => {
  it('validates all 5-domain fixtures with task dependencies and concise titles', () => {
    const parsed = WorkspaceDataSchema.parse(INITIAL_WORKSPACE);
    expect(parsed.projects).toHaveLength(5);
    expect(parsed.documents.length).toBeGreaterThanOrEqual(9);
    expect(parsed.items.some((i) => i.dependsOnItemIds.length > 0)).toBe(true);
    expect(parsed.items.some((i) => i.relatedDocumentIds.length > 0)).toBe(true);
    for (const doc of parsed.documents) {
      expect(doc.html).toContain('<!doctype html>');
      expect(doc.html).toContain('Content-Security-Policy');
    }
  });

  it('renders Portfolio with concise naming and all 5 example projects', () => {
    render(<App />);
    expect(screen.getByRole('heading', { name: 'Portfolio' })).toBeTruthy();
    expect(screen.getAllByText('Studio Permit & Launch').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Accessibility Audit').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Company Operations').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Q1 Launch Strategy').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Pharos Product').length).toBeGreaterThan(0);
  });

  it('supports the layers entered by clicking, the list view, and the task panel', () => {
    window.history.pushState({}, '', '/projects/prj_permit');
    render(<App />);

    // The map opens on the plan: rows under each phase, no task card; a click on a phase shows its task cards
    expect(document.querySelector('[data-map-task]')).toBeNull();
    expect(document.querySelector('[data-plan-row="item:itm_prm_4"]')).toBeTruthy();
    enterPhaseOnMap('stg_prm_3');
    expect(screen.getByText('Deposit #3 Escrow Receipt')).toBeTruthy();
    expect(screen.getByText('Permit Packet Lock')).toBeTruthy();

    // Clicking a task opens its layer and the one task panel with what it waits on and unblocks
    fireEvent.click(screen.getByText('Permit Packet Lock'));
    expect(screen.getByLabelText('Selection details')).toBeTruthy();
    expect(screen.getByText(/Depends On/i)).toBeTruthy();
    expect(screen.getByText(/Unblocks/i)).toBeTruthy();
    // Its layer shows its reports and decisions on the map
    expect(document.querySelector('[data-map-report="doc_prm_escrow"]')).toBeTruthy();
    expect(screen.getAllByText('Escrow & Permit Readiness').length).toBeGreaterThan(0);

    // List view: the project's tasks as rows, filtered by one dropdown; the address keeps it
    fireEvent.click(screen.getByRole('button', { name: 'Close details' }));
    chooseView('List');
    expect(window.location.search).toBe('?view=list');
    expect(screen.queryByRole('button', { name: 'Up one layer' })).toBeNull();
    expect(document.querySelector('[data-task-row="itm_prm_3"]')).toBeTruthy();
    fireEvent.click(screen.getByRole('combobox', { name: /^Show tasks/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Done' }));
    expect(screen.queryByText('Deposit #3 Escrow Receipt')).toBeNull();
    chooseView('Plan');
    expect(window.location.search).toBe('');
  });

  it('offers no request UI on any screen: one Copy reference button in the sidebar, and its search has nothing to fill in', () => {
    for (const path of [
      '/',
      '/inbox',
      '/projects/prj_permit',
      '/projects/prj_permit/tasks',
      '/projects/prj_permit/docs',
      '/projects/prj_permit/docs/doc_prm_escrow',
    ]) {
      window.history.pushState({}, '', path);
      render(<App />);
      expect([path, screen.queryAllByRole('button', { name: /Request Report|project check|Ask for a report/i })]).toEqual([path, []]);
      expect([path, screen.queryAllByRole('link', { name: /Request Report/i })]).toEqual([path, []]);
      expect([path, document.querySelectorAll('[data-request-card], [data-map-request]').length]).toEqual([path, 0]);
      expect([path, screen.queryByText(/Report requests/)]).toEqual([path, null]);
      expect([path, screen.queryByRole('dialog')]).toEqual([path, null]);
      // No Ask or request button anywhere; the sidebar's one entry copies a reference
      expect([path, screen.queryAllByRole('button', { name: /\bask\b|request/i })]).toEqual([path, []]);
      const sidebar = document.querySelector('aside')!;
      const entry = within(sidebar).getAllByRole('button', { name: 'Copy reference' });
      expect([path, entry.map((b) => b.textContent)]).toEqual([path, ['Copy reference']]);
      cleanup();
    }
    // The button goes straight into pick mode: no dialog opens
    window.history.pushState({}, '', '/projects/prj_permit/docs/doc_prm_escrow');
    render(<App />);
    const sidebar = document.querySelector('aside')!;
    fireEvent.click(within(sidebar).getByRole('button', { name: 'Copy reference' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.documentElement.hasAttribute('data-picking')).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.documentElement.hasAttribute('data-picking')).toBe(false);
    // ⌘K's search: one field and results, no question, agent, post, report type or folder
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const box = screen.getByRole('dialog', { name: 'Find in Pharos' });
    expect(within(box).queryByText(/report request|new report|update report|folder|type|question/i)).toBeNull();
    expect(
      within(box)
        .queryAllByRole('combobox')
        .map((c) => c.getAttribute('aria-label')),
    ).toEqual(['Find a project, task, decision, report, section or file']);
    expect(within(box).queryAllByRole('textbox')).toEqual([]);
    expect(within(box).queryByRole('button', { name: /Request|Post|Send|Ask/i })).toBeNull();
  });

  it('renders bespoke HTML/SVG report in sandboxed iframe and confirms concise decision inline', () => {
    window.history.pushState({}, '', '/projects/prj_permit/docs/doc_prm_escrow');
    render(<App />);
    const iframe = screen.getByTitle('Escrow & Permit Readiness') as HTMLIFrameElement;
    expect(iframe.tagName).toBe('IFRAME');
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    // Named once in the Connected strip above the report, and as the full row under it
    const below = document.getElementById('report-decision')!;
    expect(within(below).getByText('Deposit #3 Filing Timing')).toBeTruthy();

    // The decision is one row under the report; its panel holds the options
    fireEvent.click(document.querySelector('[data-decision-row="dec_prm_1"] a')!);
    const dialog = screen.getByRole('dialog', { name: 'Decision details: Deposit #3 Filing Timing' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Choose Wait for Stamped Receipt' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Choose' }));
    expect(dialog.querySelector('[data-details-answer]')?.textContent).toContain(
      'Wait for Stamped Receipt',
    );
    expect(
      document.querySelector('[data-decision-row="dec_prm_1"] [data-decision-row-outcome]')
        ?.textContent,
    ).toBe('Wait for Stamped Receipt');
    expect(within(dialog).getByLabelText('Decided by you')).toBeTruthy();
  });

  it('supports declining a decision with owner provenance (gap_06 & gap_10)', () => {
    window.history.pushState({}, '', '/projects/prj_permit/docs/doc_prm_escrow');
    render(<App />);
    fireEvent.click(document.querySelector('[data-decision-row="dec_prm_1"] a')!);
    // Decline opens the reason box; a second press declines (the reason is optional)
    fireEvent.click(screen.getByRole('button', { name: /^Decline$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Decline$/i }));
    const row = document.querySelector<HTMLElement>('[data-decision-row="dec_prm_1"]')!;
    expect(within(row).getByLabelText('Declined')).toBeTruthy();
    expect(row.querySelector('[data-decision-row-outcome]')?.textContent).toBe('Declined');
    const dialog = screen.getByRole('dialog', { name: 'Decision details: Deposit #3 Filing Timing' });
    expect(within(dialog).getByLabelText('Declined by you')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reopen decision' })).toBeTruthy();
  });

  it('recovers cleanly from stale pre-v2 localStorage data missing dependency arrays', () => {
    const legacyPayload = {
      ...INITIAL_WORKSPACE,
      items: INITIAL_WORKSPACE.items.map(
        ({ dependsOnItemIds: _d, relatedDocumentIds: _r, ...rest }) => rest,
      ),
    };
    window.localStorage.setItem('pharos-v2-m1-workspace-v1', JSON.stringify(legacyPayload));
    window.localStorage.setItem(
      'pharos-v2-m1-workspace-v2',
      JSON.stringify({ projects: [{ id: 'bad' }] }),
    );

    window.history.pushState({}, '', '/projects/prj_permit');
    render(<App />);

    enterPhaseOnMap('stg_prm_3');
    expect(screen.getByText('Deposit #3 Escrow Receipt')).toBeTruthy();
    expect(screen.getByText('Permit Packet Lock')).toBeTruthy();
    expect(window.localStorage.getItem('pharos-v2-m1-workspace-v1')).toBeNull();
  });

  it('shows held-by mark in the task panel, preserves comment drafts across close, and sends owner comments via fetch', async () => {
    const claimedWorkspace: WorkspaceData = {
      ...INITIAL_WORKSPACE,
      items: INITIAL_WORKSPACE.items.map((item) =>
        item.id === 'itm_prm_4'
          ? {
              ...item,
              claimedBy: 'Claude',
              claimedAt: '2026-12-08T14:30:00.000Z',
              comments: [
                {
                  id: 'cmt_seed_1',
                  itemId: 'itm_prm_4',
                  author: 'Claude',
                  body: 'Cross-checked 20 of 22 exhibits.',
                  createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
                },
              ],
            }
          : item,
      ),
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/items/itm_prm_4/comments' && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body)) as { body: string };
        return new Response(
          JSON.stringify({
            comment: {
              id: 'cmt_owner_1',
              itemId: 'itm_prm_4',
              author: 'owner',
              body: parsed.body,
              createdAt: new Date().toISOString(),
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <WorkspaceProvider initialData={claimedWorkspace} initialConnectionMode="server">
        <MemoryRouter initialEntries={['/projects/prj_permit?task=itm_prm_4']}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    let panel = screen.getByLabelText('Selection details');
    expect(within(panel).getByRole('heading', { name: 'Permit Packet Lock' })).toBeTruthy();
    const heldByMark = within(panel).getByTitle(/Being worked on by Claude since /i);
    expect(heldByMark).toBeTruthy();
    expect(heldByMark.textContent).toContain('Claude');
    expect(screen.getByText('Cross-checked 20 of 22 exhibits.')).toBeTruthy();

    // Typing a comment survives closing and reopening the panel
    const textarea = screen.getByLabelText('Add a comment') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Please include exhibit 22 before filing.' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Close details' }));
    expect(screen.queryByLabelText('Selection details')).toBeNull();

    fireEvent.click(screen.getByText('Permit Packet Lock'));
    panel = screen.getByLabelText('Selection details');
    const restoredTextarea = screen.getByLabelText('Add a comment') as HTMLTextAreaElement;
    expect(restoredTextarea.value).toBe('Please include exhibit 22 before filing.');

    // Send comment via icon button -> posts to /api/items/:id/comments and renders comment
    fireEvent.click(screen.getByRole('button', { name: 'Send comment' }));

    await waitFor(() => {
      expect(screen.getByText('Please include exhibit 22 before filing.')).toBeTruthy();
    });
    expect(within(panel).getByText('You')).toBeTruthy();
    expect((screen.getByLabelText('Add a comment') as HTMLTextAreaElement).value).toBe('');

    const postCall = fetchMock.mock.calls.find(
      ([u, opts]) => u === '/api/items/itm_prm_4/comments' && opts?.method === 'POST',
    );
    expect(postCall).toBeTruthy();
    // Left untagged, the comment posts as a quiet plain note (no recipient ping)
    expect(JSON.parse(String(postCall?.[1]?.body))).toEqual({
      body: 'Please include exhibit 22 before filing.',
    });
  });

  it('renders held-by mark on roadmap canvas and outline cards and supports offline comments', async () => {
    const claimedWorkspace: WorkspaceData = {
      ...INITIAL_WORKSPACE,
      items: INITIAL_WORKSPACE.items.map((item) =>
        item.id === 'itm_prm_4'
          ? {
              ...item,
              claimedBy: 'Codex',
              claimedAt: '2026-12-08T15:00:00.000Z',
            }
          : item,
      ),
    };
    const project = claimedWorkspace.projects.find((p) => p.id === 'prj_permit')!;
    const stages = claimedWorkspace.stages.filter((s) => s.projectId === project.id);
    const items = claimedWorkspace.items.filter((i) => i.projectId === project.id);
    const documents = claimedWorkspace.documents.filter((d) => d.projectId === project.id);
    const decisions = claimedWorkspace.decisions.filter((d) => d.projectId === project.id);
    const files = claimedWorkspace.files.filter((f) => f.projectId === project.id);

    render(
      <MemoryRouter>
        <WorkspaceProvider initialData={claimedWorkspace}>
          <SensecapeRoadmap
            project={project}
            stages={stages}
            items={items}
            documents={documents}
            decisions={decisions}
            files={files}
          />
        </WorkspaceProvider>
      </MemoryRouter>,
    );

    // Canvas card (inside its phase) shows held-by mark with tooltip
    enterPhaseOnMap('stg_prm_3');
    expect(screen.getByTitle(/Being worked on by Codex since /i)).toBeTruthy();

    // List card shows held-by mark too
    chooseView('List');
    expect(screen.getByTitle(/Being worked on by Codex since /i)).toBeTruthy();

    // Clicking the task opens the one panel with its comment box (works offline)
    fireEvent.click(screen.getByText('Permit Packet Lock'));
    fireEvent.change(screen.getByLabelText('Add a comment'), {
      target: { value: 'Offline note saved locally.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send comment' }));

    await waitFor(() => {
      expect(screen.getByText('Offline note saved locally.')).toBeTruthy();
    });
  });

  it('shows the report before its decision', () => {
    window.history.pushState({}, '', '/projects/prj_permit/docs/doc_prm_escrow');
    render(<App />);
    const frame = screen.getByTitle('Escrow & Permit Readiness');
    const decision = within(document.getElementById('report-decision')!).getByText(
      'Deposit #3 Filing Timing',
    );
    // The report comes first in the page; its decision follows it
    expect(frame.compareDocumentPosition(decision) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps every count of the same thing equal across sidebar, Portfolio, Inbox, project page and Library', () => {
    const seen = new Map<string, Set<string>>();
    for (const path of [
      '/',
      '/inbox',
      '/projects/prj_permit',
      '/projects/prj_permit/tasks',
      '/projects/prj_permit/docs',
    ]) {
      window.history.pushState({}, '', path);
      const { container } = render(<App />);
      for (const el of container.querySelectorAll<HTMLElement>('[data-count]')) {
        const key = el.dataset['count']!;
        if (!seen.has(key)) seen.set(key, new Set());
        seen.get(key)!.add(el.textContent!.trim());
      }
      cleanup();
    }
    // Each meaning has exactly one value everywhere it is shown
    for (const [key, values] of seen) {
      expect([key, [...values]]).toEqual([key, [[...values][0]]]);
    }
    const n = (key: string) => Number([...(seen.get(key) ?? new Set(['0']))][0]);
    const openDecisions = INITIAL_WORKSPACE.decisions.filter((d) => d.status === 'open').length;
    const forOwner = ownerComments(INITIAL_WORKSPACE).length;
    // The Inbox count means decisions to answer and comments addressed to the owner, on every
    // screen; report requests are not counted (the sample still holds open ones)
    expect(INITIAL_WORKSPACE.requests.some((r) => r.status === 'open')).toBe(true);
    expect(n('waiting')).toBe(openDecisions + forOwner);
    expect(n('decisions')).toBe(openDecisions);
    expect(seen.has('requests')).toBe(false);
    expect(n('comments')).toBe(forOwner);
    expect(n('waiting:prj_permit')).toBe(
      INITIAL_WORKSPACE.decisions.filter((d) => d.projectId === 'prj_permit' && d.status === 'open').length +
        ownerComments(INITIAL_WORKSPACE, 'prj_permit').length,
    );
    // The sidebar, the project header and the Portfolio all show each project's waiting total
    expect(seen.has('waiting:prj_permit')).toBe(true);
    // No request count anywhere
    expect(seen.has('requests:prj_permit')).toBe(false);
  });

  it("lists a project's open tasks grouped by phase in the map's List view and filters Open / Stuck / Done / All through one dropdown, and by changed-since", () => {
    const viewedEndOfDec6 = new Date(2026, 11, 6, 23, 59, 59, 999).toISOString();
    const taskWorkspace: WorkspaceData = {
      ...INITIAL_WORKSPACE,
      projects: INITIAL_WORKSPACE.projects.map((p) =>
        p.id === 'prj_permit' ? { ...p, lastViewedAt: viewedEndOfDec6 } : p,
      ),
      items: INITIAL_WORKSPACE.items.map((item) =>
        item.id === 'itm_prm_4'
          ? {
              ...item,
              claimedBy: 'Claude',
              claimedAt: '2026-12-07T14:00:00.000Z',
              comments: [
                {
                  id: 'cmt_t1',
                  itemId: 'itm_prm_4',
                  author: 'Claude',
                  body: '20 of 22 exhibits indexed.',
                  createdAt: '2026-12-07T14:05:00.000Z',
                },
              ],
            }
          : item,
      ),
    };

    const { container } = render(
      <WorkspaceProvider initialData={taskWorkspace}>
        <MemoryRouter initialEntries={['/projects/prj_permit?view=list']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<PortfolioPage />} />
              <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    const rows = () => container.querySelectorAll('[data-task-row]');
    const show = (label: string) => {
      fireEvent.click(screen.getByRole('combobox', { name: /^Show tasks/ }));
      fireEvent.click(screen.getByRole('option', { name: label }));
    };

    const permitItems = taskWorkspace.items.filter((i) => i.projectId === 'prj_permit');
    const openTotal = permitItems.filter((i) => i.status !== 'done').length;

    // The list replaces the map in the same box; grouped by phase, this project's open tasks only
    expect(screen.queryByRole('region', { name: 'Project map' })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Show tasks Open' })).toBeTruthy();
    expect(container.querySelector('[data-phase-group="stg_prm_3"]')).toBeTruthy();
    expect(rows()).toHaveLength(openTotal);
    expect(screen.getByText('Deposit #3 Escrow Receipt')).toBeTruthy();
    expect(screen.getByText('Structural Sign-Off')).toBeTruthy();
    expect(screen.queryByText('Renewal Cutoff Notice')).toBeNull();
    expect(screen.queryByText('Studio Build-Out Plan')).toBeNull();

    // Row shows held-by mark, due date, and comment count; it opens the one task panel
    const permitLockRow = container.querySelector<HTMLElement>('[data-task-row="itm_prm_4"]')!;
    expect(within(permitLockRow).getByText('Claude')).toBeTruthy();
    expect(within(permitLockRow).getByTitle('1 comment')).toBeTruthy();
    expect(within(permitLockRow).getByText('Dec 21')).toBeTruthy();
    fireEvent.click(permitLockRow);
    const panel = screen.getByLabelText('Selection details');
    expect(within(panel).getByRole('heading', { name: 'Permit Packet Lock' })).toBeTruthy();
    expect(permitLockRow.getAttribute('aria-current')).toBe('true');
    fireEvent.click(within(panel).getByRole('button', { name: 'Close details' }));

    // Stuck: blocked or has an unfinished dependency
    show('Stuck');
    expect(screen.getByText('Deposit #3 Escrow Receipt')).toBeTruthy(); // blocked
    expect(screen.getByText('Permit Packet Lock')).toBeTruthy(); // depends on unfinished items
    expect(screen.queryByText('Structural Sign-Off')).toBeNull(); // dep is done, not stuck

    // Done
    show('Done');
    const doneTotal = permitItems.filter((i) => i.status === 'done').length;
    expect(rows()).toHaveLength(doneTotal);
    expect(screen.getByText('Studio Build-Out Plan')).toBeTruthy();
    expect(screen.queryByText('Deposit #3 Escrow Receipt')).toBeNull();

    // All
    show('All');
    expect(rows()).toHaveLength(permitItems.length);

    // Changed since I last looked: an icon toggle in the map bar (viewed at end of Dec 6 ->
    // Dec 7 items changed, the Dec 6 item not)
    show('Open');
    const toggle = screen.getByRole('button', { name: 'Changed since I last looked' });
    expect(toggle.textContent).toBe('');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Deposit #3 Escrow Receipt')).toBeTruthy();
    expect(screen.getByText('Permit Packet Lock')).toBeTruthy();
    expect(screen.queryByText('Structural Sign-Off')).toBeNull(); // updatedAt 2026-12-06

    // The same toggle on the map dims the cards that did not change, and moves nothing
    chooseView('Plan');
    enterPhaseOnMap('stg_prm_3');
    const map = screen.getByRole('region', { name: 'Project map' });
    const card = (title: string) =>
      within(map).getByText(title).closest('[data-map-card]') as HTMLElement;
    expect(screen.getByRole('button', { name: 'Changed since I last looked' }).getAttribute('aria-pressed')).toBe('true');
    expect(card('Structural Sign-Off').style.opacity).toBe('0.28');
    expect(card('Permit Packet Lock').style.opacity).toBe('1');
    expect(card('Deposit #3 Escrow Receipt').style.opacity).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: 'Changed since I last looked' }));
    expect(card('Structural Sign-Off').style.opacity).toBe('1');
  });

  it('sends /projects/:id/tasks to the List view, and the project header has no Tasks tab', () => {
    window.history.pushState({}, '', '/projects/prj_ops/tasks');
    const { container } = render(<App />);
    expect(window.location.pathname).toBe('/projects/prj_ops');
    expect(window.location.search).toBe('?view=list');
    expect(screen.getByRole('button', { name: 'View: List' })).toBeTruthy();

    const header = container.querySelector('header')!;
    expect(within(header).queryByRole('link', { name: /Tasks/ })).toBeNull();
    expect(header.querySelector('[data-count^="open-tasks"]')).toBeNull();

    // Only Company Operations open tasks appear
    const opsOpen = INITIAL_WORKSPACE.items.filter(
      (i) => i.projectId === 'prj_ops' && i.status !== 'done',
    );
    expect(container.querySelectorAll('[data-task-row]')).toHaveLength(opsOpen.length);
    expect(screen.getByText('Renewal Cutoff Notice')).toBeTruthy();
    expect(screen.getByText('Workspace Migration')).toBeTruthy();
    expect(screen.getByText('CPA W-9 Handoff')).toBeTruthy();
    expect(screen.queryByText('Deposit #3 Escrow Receipt')).toBeNull();
    expect(screen.queryByText('Batch 03 Table Tags')).toBeNull();
  });

  it('renders custom project icons and category defaults in sidebar, Portfolio, and header picker', async () => {
    const customWorkspace: WorkspaceData = {
      ...INITIAL_WORKSPACE,
      projects: INITIAL_WORKSPACE.projects.map((p) =>
        p.id === 'prj_permit'
          ? { ...p, icon: 'Plane' }
          : p.id === 'prj_prod'
            ? { ...p, icon: '🚀' }
            : p,
      ),
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/projects/prj_permit/appearance' && init?.method === 'PATCH') {
        return new Response(
          JSON.stringify({
            project: {
              ...customWorkspace.projects[0],
              ...JSON.parse(String(init.body)),
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/workspace') {
        return new Response(JSON.stringify(customWorkspace), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(
      <WorkspaceProvider initialData={customWorkspace} initialConnectionMode="server">
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<PortfolioPage />} />
              <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    const sidebar = container.querySelector('aside nav')!;
    const main = container.querySelector('main')!;

    // Custom lucide icon and emoji icon appear in both sidebar and Portfolio
    expect(sidebar.querySelector('[data-project-icon="Plane"]')).toBeTruthy();
    expect(main.querySelector('[data-project-icon="Plane"]')).toBeTruthy();
    expect(sidebar.querySelector('[data-project-icon="🚀"]')).toBeTruthy();
    expect(main.querySelector('[data-project-icon="🚀"]')).toBeTruthy();

    // Projects without a custom icon receive their category defaults
    expect(sidebar.querySelector('[data-project-icon="FileCheck"]')).toBeTruthy(); // Compliance
    expect(sidebar.querySelector('[data-project-icon="Briefcase"]')).toBeTruthy(); // Operations
    expect(sidebar.querySelector('[data-project-icon="Rocket"]')).toBeTruthy(); // Strategy
    expect(main.querySelector('[data-project-icon="FileCheck"]')).toBeTruthy();
    expect(main.querySelector('[data-project-icon="Briefcase"]')).toBeTruthy();
    expect(main.querySelector('[data-project-icon="Rocket"]')).toBeTruthy();

    // Navigate to project header and change the icon through the picker -> calls PATCH endpoint.
    // Projects have no colour of their own any more, so the picker offers no colour choice.
    fireEvent.click(
      within(main as HTMLElement).getByRole('link', { name: 'Studio Permit & Launch' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change project icon' }));
    const picker = screen.getByRole('dialog', { name: 'Project icon' });
    expect(within(picker).queryByRole('button', { name: /^Color:/ })).toBeNull();
    fireEvent.click(within(picker).getByRole('button', { name: 'Icon: Building2' }));
    fireEvent.click(within(picker).getByRole('button', { name: 'Emoji: 🚀' }));

    await waitFor(() => {
      const patchCalls = fetchMock.mock.calls.filter(
        ([u, opts]) => u === '/api/projects/prj_permit/appearance' && opts?.method === 'PATCH',
      );
      expect(patchCalls.length).toBeGreaterThanOrEqual(2);
      expect(patchCalls.map(([, opts]) => JSON.parse(String(opts?.body)))).toEqual(
        expect.arrayContaining([{ icon: 'Building2' }, { icon: '🚀' }]),
      );
    });
  });

  it('ignores a term click message from a report: no request box opens, nothing is saved', () => {
    window.history.pushState({}, '', '/projects/prj_permit/docs/doc_prm_escrow');
    render(<App />);
    const iframe = screen.getByTitle('Escrow & Permit Readiness') as HTMLIFrameElement;
    const frameWindow = iframe.contentWindow ?? ({} as Window);
    if (!iframe.contentWindow) {
      Object.defineProperty(iframe, 'contentWindow', { value: frameWindow, configurable: true });
    }
    try {
      // The owner really clicked in the report, so nothing but the rule keeps the box closed
      Object.defineProperty(document, 'activeElement', { value: iframe, configurable: true });
      fireEvent(window, new Event('blur'));
      const termEvent = new MessageEvent('message', {
        data: { type: 'pharos:explain-term', term: 'Escrow waterfall', fromClick: true },
      });
      Object.defineProperty(termEvent, 'source', { value: frameWindow });
      fireEvent(window, termEvent);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByRole('button', { name: /Request Report/i })).toBeNull();
    } finally {
      Object.defineProperty(document, 'activeElement', { value: document.body, configurable: true });
    }
  });
});

describe('Project map: one bar, one task panel, plain phase cards', () => {
  it('shows "No tasks" and no bar on a phase with no tasks, and a bar that matches the count otherwise', () => {
    // Intake Audit and Final Sign-Off lose their tasks, like the Accessibility Audit fixture project
    const ws = INITIAL_WORKSPACE;
    const project = ws.projects.find((p) => p.id === 'prj_rem')!;
    const stages = ws.stages.filter((s) => s.projectId === project.id);
    const items = ws.items.filter(
      (i) => i.projectId === project.id && i.stageId !== 'stg_rem_1' && i.stageId !== 'stg_rem_4',
    );
    render(
      <MemoryRouter>
        <WorkspaceProvider initialData={ws}>
          <SensecapeRoadmap
            project={project}
            stages={stages}
            items={items}
            documents={ws.documents.filter((d) => d.projectId === project.id)}
            decisions={ws.decisions.filter((d) => d.projectId === project.id)}
            files={ws.files.filter((f) => f.projectId === project.id)}
          />
        </WorkspaceProvider>
      </MemoryRouter>,
    );
    expect(screen.getAllByText('No tasks')).toHaveLength(2);
    expect(screen.getAllByRole('img', { name: /of \d+ tasks done/ })).toHaveLength(2);
    const bars = screen.getAllByRole('img', { name: /of \d+ tasks done/ });
    for (const bar of bars) {
      const [, done, total] = bar.getAttribute('aria-label')!.match(/(\d+) of (\d+)/)!;
      const fill = bar.firstElementChild as HTMLElement;
      expect(fill.style.width).toBe(`${Math.round((Number(done) / Number(total)) * 100)}%`);
    }
    expect(screen.queryByRole('img', { name: /0 of 0 tasks/ })).toBeNull();
  });

  it('opens one task panel with comments, the comment box and the decision as a link to its panel', () => {
    window.history.pushState({}, '', '/projects/prj_permit');
    render(<App />);
    enterPhaseOnMap('stg_prm_3');
    fireEvent.click(screen.getByText('Permit Packet Lock'));
    const panel = screen.getByLabelText('Selection details');
    expect(within(panel).getByLabelText('Add a comment')).toBeTruthy();
    expect(within(panel).getByText(/Comments/)).toBeTruthy();
    const decision = within(panel).getByRole('link', { name: /Deposit #3 Filing Timing/ });
    // The decision row opens the decision details panel on this page, keeping the task open
    expect(decision.getAttribute('href')).toBe(
      '/projects/prj_permit?task=itm_prm_4&decision=dec_prm_1',
    );
    fireEvent.click(decision);
    // The decision shows in the same panel beside the map: no window over the page
    const details = within(screen.getByLabelText('Selection details')).getByRole('region', {
      name: 'Decision details: Deposit #3 Filing Timing',
    });
    expect(details).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    // Closing the decision goes back to the task
    fireEvent.click(within(details).getAllByRole('button', { name: 'Close details' })[0]!);
    expect(
      within(screen.getByLabelText('Selection details')).getByRole('heading', {
        name: 'Permit Packet Lock',
      }),
    ).toBeTruthy();
    // No second panel behind a speech-bubble button
    expect(screen.queryByRole('button', { name: 'Open task details and comments' })).toBeNull();
  });

  it('keeps one bar: layers and zoom on the map, the task filters in the list, the help in a tooltip', () => {
    window.history.pushState({}, '', '/projects/prj_permit');
    render(<App />);
    const count = (name: string) => screen.queryAllByRole('button', { name }).length;
    for (const name of ['View: Plan', 'Up one layer', 'All phases', 'View options', 'Changed since I last looked']) {
      expect([name, count(name)]).toEqual([name, 1]);
    }
    // No Map and List pair of buttons: List is a view in the dropdown
    for (const name of ['Map', 'List']) expect([name, count(name)]).toEqual([name, 0]);
    // A click is the way down: no Down button
    expect(count('Down one layer')).toBe(0);
    // No button per layer
    for (const name of ['Phases', 'Tasks', 'Details']) {
      expect([name, count(name)]).toEqual([name, 0]);
    }
    fireEvent.click(screen.getByRole('button', { name: 'What the map shows' }));
    expect(screen.getByRole('dialog', { name: 'What the map shows' }).textContent).toMatch(
      /Drag the map/,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    chooseView('List');
    for (const name of ['View: List', 'Changed since I last looked', 'Assigned to: Anyone', 'Reviewer: Any reviewer', 'Priority: Any priority', 'What the task marks mean']) {
      expect([name, count(name)]).toEqual([name, 1]);
    }
    for (const name of ['Up one layer', 'View options', 'Zoom in']) {
      expect([name, count(name)]).toEqual([name, 0]);
    }
    expect(screen.getAllByRole('combobox', { name: /^Show tasks/ })).toHaveLength(1);
    expect(screen.queryByText(/L1 Stages|L2 Tasks|L3 Connected|Hierarchy|Canvas/)).toBeNull();
  });

  it("reaches a task's reports from its panel in the List view", () => {
    window.history.pushState({}, '', '/projects/prj_permit?view=list');
    render(<App />);
    fireEvent.click(document.querySelector<HTMLElement>('[data-task-row="itm_prm_3"]')!);
    const panel = screen.getByLabelText('Selection details');
    expect(within(panel).getByRole('link', { name: /Escrow & Permit Readiness/ })).toBeTruthy();
  });
});

describe('Map size', () => {
  const mapBoxHeight = () =>
    screen.getByRole('region', { name: 'Project map' }).style.height;

  /** The map starts 270 px down the page (header, title block and map bar above it). */
  const mapStartsAt = (top: number) =>
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () => ({ x: 0, y: top, top, left: 0, right: 1100, bottom: top + 400, width: 1100, height: 400, toJSON: () => ({}) }) as DOMRect,
    );
  const setWindowHeight = (h: number) => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: h });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
  };
  let heightBefore = 0;
  beforeEach(() => {
    heightBefore = window.innerHeight;
  });
  afterEach(() => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: heightBefore });
  });

  it('reaches the bottom of the window less the page padding, the same at every level', () => {
    mapStartsAt(270);
    setWindowHeight(900);
    window.history.pushState({}, '', '/projects/prj_permit');
    render(<App />);
    // 900 - 270 - 24 px bottom padding - 1 px border: the page itself does not scroll
    expect(mapBoxHeight()).toBe('605px');
    enterPhaseOnMap('stg_prm_3');
    expect(mapBoxHeight()).toBe('605px');
    enterTaskOnMap('itm_prm_4');
    expect(mapBoxHeight()).toBe('605px');
  });

  it('follows the window height as it changes, never shorter than 440 px', () => {
    mapStartsAt(270);
    setWindowHeight(1200);
    window.history.pushState({}, '', '/projects/prj_permit');
    render(<App />);
    expect(mapBoxHeight()).toBe('905px');
    setWindowHeight(1000);
    expect(mapBoxHeight()).toBe('705px');
    // A short window keeps the 440 px box (the page scrolls a little instead)
    setWindowHeight(600);
    expect(mapBoxHeight()).toBe('440px');
  });

  it('opens the map full screen from the icon, leaves on Escape, and does not remember it', () => {
    window.history.pushState({}, '', '/projects/prj_permit');
    const first = render(<App />);
    const full = screen.getByRole('button', { name: 'Full screen' });
    expect(full.getAttribute('aria-pressed')).toBe('false');
    expect(first.container.querySelector('[data-map-full-screen]')).toBeNull();
    fireEvent.click(full);
    const overlay = first.container.querySelector<HTMLElement>('[data-map-full-screen]')!;
    expect(overlay).toBeTruthy();
    expect(overlay.className).toContain('fixed');
    expect(overlay.className).toContain('inset-0');
    expect(within(overlay).getByRole('region', { name: 'Project map' })).toBeTruthy();
    expect(document.body.style.overflow).toBe('hidden');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(first.container.querySelector('[data-map-full-screen]')).toBeNull();
    expect(document.body.style.overflow).toBe('');

    // The icon leaves too
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Leave full screen' }));
    expect(first.container.querySelector('[data-map-full-screen]')).toBeNull();

    // A new visit starts at the usual size, and nothing is saved
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
    first.unmount();
    const second = render(<App />);
    expect(second.container.querySelector('[data-map-full-screen]')).toBeNull();
    expect(Object.keys(window.localStorage).filter((k) => k.includes('map-size'))).toEqual([]);
  });
});

describe('Changed since you last looked', () => {
  const OLD = '2026-11-01';
  function changedWorkspace(): WorkspaceData {
    return {
      ...INITIAL_WORKSPACE,
      projects: INITIAL_WORKSPACE.projects.map((p) =>
        p.id === 'prj_permit'
          ? { ...p, lastViewedAt: '2026-12-07T16:00:00.000Z' }
          : { ...p, lastViewedAt: undefined },
      ),
      items: INITIAL_WORKSPACE.items.map((i) => ({
        ...i,
        updatedAt: i.id === 'itm_prm_4' ? '2026-12-08T15:00:00.000Z' : OLD,
      })),
      documents: INITIAL_WORKSPACE.documents.map((d) => ({
        ...d,
        lastViewedAt: undefined,
        updatedAt: d.id === 'doc_prm_escrow' ? '2026-12-08T16:00:00.000Z' : OLD,
      })),
      decisions: INITIAL_WORKSPACE.decisions.map((d) => ({ ...d, updatedAt: OLD })),
    };
  }

  function renderAt(path: string, data: WorkspaceData) {
    return render(
      <WorkspaceProvider initialData={data}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<PortfolioPage />} />
              <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
              <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
  }

  it('marks a project on the Portfolio and in the sidebar with what changed, never on a first visit', () => {
    const { container } = renderAt('/', changedWorkspace());
    const marks = screen.getAllByRole('img', { name: /changed since/ });
    // One on the Portfolio row and one in the sidebar, both for Studio Permit & Launch only
    expect(marks).toHaveLength(2);
    for (const mark of marks) {
      expect(mark.getAttribute('title')).toMatch(
        /^1 task and 1 report changed since Dec \d+, \d+:\d\d (am|pm)$/,
      );
    }
    expect(container.querySelector('nav')!.querySelectorAll('[data-changed-mark]')).toHaveLength(1);
  });

  it('marks changed task cards and reports on the project page until the owner leaves it', () => {
    const view = renderAt('/projects/prj_permit', changedWorkspace());
    const changedName = /^Changed since you last looked/;
    // Permit Packet Lock card on the map, inside its phase
    enterPhaseOnMap('stg_prm_3');
    expect(screen.getAllByRole('img', { name: changedName })).toHaveLength(1);
    const map = () => screen.getByRole('region', { name: 'Project map' });
    const card = () => within(map()).getByText('Permit Packet Lock').closest('button')!;
    expect(within(card()).getByRole('img', { name: changedName })).toBeTruthy();
    // Still marked after another render during the same visit; inside the task its report card too
    enterTaskOnMap('itm_prm_4');
    expect(within(card()).getByRole('img', { name: changedName })).toBeTruthy();
    const reportCard = map().querySelector<HTMLElement>('[data-map-report="doc_prm_escrow"]')!;
    expect(within(reportCard).getByRole('img', { name: changedName })).toBeTruthy();
    expect(within(map()).getAllByRole('img', { name: changedName })).toHaveLength(2);

    // Leaving the page records the visit: no marks for this project afterwards
    fireEvent.click(
      within(view.container.querySelector('nav')!).getByRole('link', { name: /Portfolio/ }),
    );
    expect(screen.queryAllByRole('img', { name: /changed since/i })).toHaveLength(0);
  });

  it('marks Library cards for reports changed since they were last opened', () => {
    const data = changedWorkspace();
    data.documents = data.documents.map((d) =>
      d.projectId === 'prj_rem'
        ? { ...d, lastViewedAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-05T10:00:00.000Z' }
        : d,
    );
    renderAt('/projects/prj_rem/docs', data);
    // Opened Dec 1, changed Dec 5: marked even though the project itself was never opened
    const remDoc = data.documents.find((d) => d.projectId === 'prj_rem')!;
    const card = screen.getByText(remDoc.title).closest<HTMLElement>('[data-library-item]')!;
    expect(
      within(card).getByRole('img', { name: /^Changed since you last looked/ }),
    ).toBeTruthy();
  });

  it('keeps the project page marks when the visit is saved early (strict mode runs effects twice)', () => {
    render(
      <StrictMode>
        <WorkspaceProvider initialData={changedWorkspace()}>
          <MemoryRouter initialEntries={['/projects/prj_permit']}>
            <Routes>
              <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            </Routes>
          </MemoryRouter>
        </WorkspaceProvider>
      </StrictMode>,
    );
    enterPhaseOnMap('stg_prm_3');
    expect(screen.getAllByRole('img', { name: /^Changed since you last looked/ }).length).toBe(1);
    enterTaskOnMap('itm_prm_4');
    const map = screen.getByRole('region', { name: 'Project map' });
    expect(within(map).getAllByRole('img', { name: /^Changed since you last looked/ }).length).toBe(2);
  });

  it('has no single legend for every mark in the sidebar', () => {
    render(<App />);
    expect(screen.queryByRole('button', { name: 'What the colours and marks mean' })).toBeNull();
  });

  it('marks nothing on a first ever visit', () => {
    const data = changedWorkspace();
    data.projects = data.projects.map((p) => ({ ...p, lastViewedAt: undefined }));
    renderAt('/projects/prj_permit', data);
    expect(screen.queryAllByRole('img', { name: /changed since/i })).toHaveLength(0);
    expect(document.querySelector('[data-changes-bar]')).toBeNull();
  });

});

describe('Sidebar project list with many projects', () => {
  const LONG_NAME = 'Regional Warehouse Consolidation and Lease Renegotiation Program';

  function manyProjects(count: number): WorkspaceData {
    const base = INITIAL_WORKSPACE.projects[0]!;
    const extra = Array.from({ length: count }, (_, n) => ({
      ...base,
      id: `prj_gen_${n + 1}`,
      slug: `generated-${n + 1}`,
      name: n === 4 ? LONG_NAME : `Generated Project ${String(n + 1).padStart(2, '0')}`,
      category: n % 2 === 0 ? 'Operations' : 'Finance',
      currentStageId: null,
      lastViewedAt: undefined,
      icon: undefined,
    }));
    const decisionTemplate = INITIAL_WORKSPACE.decisions.find((d) => d.status === 'open')!;
    return {
      ...INITIAL_WORKSPACE,
      projects: [
        ...extra,
        ...INITIAL_WORKSPACE.projects.map((p) => ({ ...p, lastViewedAt: undefined })),
      ],
      // One generated project late in the list has a decision waiting
      decisions: [
        ...INITIAL_WORKSPACE.decisions,
        { ...decisionTemplate, id: 'dec_gen_17', projectId: 'prj_gen_17', documentId: undefined },
      ],
    };
  }

  function sidebarOrder(container: HTMLElement): string[] {
    return [...container.querySelectorAll('[data-sidebar-project]')].map((el) =>
      el.getAttribute('data-sidebar-project')!,
    );
  }

  it('lists every project in its section with 24 projects, with no search box, and cuts long names with a tooltip', () => {
    const data = manyProjects(19);
    expect(data.projects).toHaveLength(24);
    const { container } = render(
      <WorkspaceProvider initialData={data}>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<div />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    const order = sidebarOrder(container);
    // Every generated project has its row, the late one with a decision waiting too
    for (let n = 1; n <= 19; n++) expect(order).toContain(`prj_gen_${n}`);
    expect(order).toContain('prj_gen_17');
    // Grouped by section, each with its header and guide line
    for (const name of ['Operations', 'Finance']) {
      expect(container.querySelector(`[data-section-header="${name}"]`)).toBeTruthy();
      expect(container.querySelector(`[data-group-guide="${name}"]`)).toBeTruthy();
    }
    expect(screen.queryByRole('combobox', { name: 'Find a project' })).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();

    // A long name is cut, with the whole name in the tooltip
    const longName = within(container.querySelector('[data-sidebar-project="prj_gen_5"]')!).getByText(
      LONG_NAME,
    );
    expect(longName.className).toContain('truncate');
    expect(longName.getAttribute('title')).toBe(LONG_NAME);
  });

  it('shows no search box and keeps the usual order with a few projects', () => {
    const { container } = render(<App />);
    expect(screen.queryByRole('combobox', { name: 'Find a project' })).toBeNull();
    expect(sidebarOrder(container)).toEqual(INITIAL_WORKSPACE.projects.map((p) => p.id));
  });
});

describe('First screen for a new workspace', () => {
  function renderPortfolio(data: WorkspaceData) {
    return render(
      <WorkspaceProvider initialData={data}>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/" element={<PortfolioPage />} />
              <Route path="/projects/:projectId" element={<div />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
  }
  const empty: WorkspaceData = {
    projects: [],
    stages: [],
    items: [],
    documents: [],
    requests: [],
    decisions: [],
    files: [],
  };
  const onlySamples = (): WorkspaceData => {
    const keep = new Set(INITIAL_WORKSPACE.projects.filter((p) => p.isSample).map((p) => p.id));
    const own = <T extends { projectId: string }>(rows: T[]) =>
      rows.filter((r) => keep.has(r.projectId));
    return {
      projects: INITIAL_WORKSPACE.projects.filter((p) => keep.has(p.id)),
      stages: own(INITIAL_WORKSPACE.stages),
      items: own(INITIAL_WORKSPACE.items),
      documents: own(INITIAL_WORKSPACE.documents),
      requests: own(INITIAL_WORKSPACE.requests),
      decisions: own(INITIAL_WORKSPACE.decisions),
      files: own(INITIAL_WORKSPACE.files),
    };
  };

  it('opens on the first step, with no diagram and no project list, on an empty workspace', () => {
    renderPortfolio(empty);
    const panel = screen.getByRole('region', { name: 'Start with Pharos' });
    expect(within(panel).queryByText('Pharos (program, no AI)')).toBeNull();
    const steps = within(panel).getAllByRole('listitem');
    expect(steps).toHaveLength(2);
    expect(steps[0]!.getAttribute('aria-current')).toBe('step');
    expect(within(steps[0]!).getByText('Connect an agent')).toBeTruthy();
    expect(within(panel).getByText('Ask it to set up your first project')).toBeTruthy();
    // No samples: no example switch and no project table
    expect(screen.queryByRole('button', { name: /example projects/ })).toBeNull();
    expect(screen.queryByText('Current phase · next cutoff')).toBeNull();
  });

  it('hides the sample projects until asked, and the sidebar switch hides them again', () => {
    const data = onlySamples();
    const name = data.projects[0]!.name;
    renderPortfolio(data);
    expect(screen.getByRole('region', { name: 'Start with Pharos' })).toBeTruthy();
    expect(screen.queryAllByText(name)).toHaveLength(0);
    expect(window.localStorage.getItem('pharos-v2-hide-samples')).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: 'Look at an example' }));
    expect(screen.getAllByText(name).length).toBeGreaterThan(0);
    expect(window.localStorage.getItem('pharos-v2-hide-samples')).toBe('0');
    fireEvent.click(screen.getByRole('button', { name: 'Hide example projects' }));
    expect(screen.queryAllByText(name)).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Show example projects' }));
    expect(screen.getAllByText(name).length).toBeGreaterThan(0);
  });

  it('does not show the first screen when the workspace has a real project', () => {
    const data = onlySamples();
    data.projects = [
      ...data.projects,
      { ...data.projects[0]!, id: 'prj_real', slug: 'real', name: 'Real Project', isSample: false },
    ];
    renderPortfolio(data);
    expect(screen.queryByRole('region', { name: 'Start with Pharos' })).toBeNull();
    expect(screen.queryByText('Connect an agent')).toBeNull();
  });
});

describe('Decision panel: picture, background, answer (the full card is gone)', () => {
  /** The panel by itself on /inbox. */
  function PanelOnly() {
    const { data } = useWorkspace();
    const { openId, close } = useDecisionParam();
    const selected = data.decisions.find((d) => d.id === openId);
    return (
      <>{selected && <DecisionDetailsPanel decision={selected} onClose={close} />}</>
    );
  }
  function panelAt(data: WorkspaceData, decisionId?: string) {
    const entry = decisionId ? `/inbox?decision=${decisionId}` : '/inbox';
    return render(
      <WorkspaceProvider initialData={data}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/inbox" element={<PanelOnly />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
  }

  it('shows the project, the report picture or preview, the whole background, a date chip and every option', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const dec = data.decisions.find((d) => d.status === 'open' && d.documentId)!;
    dec.dueDate = '2000-01-01';
    dec.context = 'First sentence costs $6,420/yr. Second sentence stays in the panel.';
    panelAt(data, dec.id);
    const panel = screen.getByRole('region', { name: `Decision details: ${dec.title}` });
    const project = data.projects.find((p) => p.id === dec.projectId)!;
    expect(within(panel).getByText(project.name)).toBeTruthy();
    expect(panel.querySelector('[data-details-picture]')).toBeTruthy();
    expect(panel.querySelector('[data-details-context]')?.textContent).toContain('Second sentence');
    expect(panel.querySelector('[data-date-chip="past"]')).toBeTruthy();
    const reportLink = within(panel).getAllByRole('link', { name: /^Open report:/ })[0]!;
    expect(reportLink.getAttribute('href')).toBe(`/projects/${dec.projectId}/docs/${dec.documentId}`);
    for (const opt of dec.options) {
      expect(within(panel).getByRole('button', { name: `Choose ${opt.label}` })).toBeTruthy();
    }
    if (dec.options.some((o) => o.recommended)) {
      expect(within(panel).getAllByLabelText('Recommended by the agent').length).toBeGreaterThan(0);
    }
  });

  it('a row click only marks an option; Choose answers it', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const dec = data.decisions.find((d) => d.status === 'open')!;
    dec.options = [
      { id: 'opt_merge', label: 'Merge', summary: 'As it is.' },
      { id: 'opt_merge_changes', label: 'Merge with changes', summary: 'After changes.' },
    ];
    panelAt(data, dec.id);
    const panel = screen.getByRole('region', { name: `Decision details: ${dec.title}` });
    expect(within(panel).queryByRole('textbox', { name: 'Reason' })).toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: 'Choose Merge' }));
    expect(panel.querySelector('[data-details-answer]')).toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: 'Choose' }));
    expect(panel.querySelector('[data-details-answer]')?.textContent).toContain('Merge');
    expect(within(panel).getByLabelText('Decided by you')).toBeTruthy();
  });

  it('opens a report picture full size only after a click in the frame, steps with the arrows and closes with Escape', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-08T12:00:00.000Z'));
    try {
      window.history.pushState({}, '', '/projects/prj_permit/docs/doc_prm_escrow');
      render(<App />);
      const iframe = screen.getByTitle('Escrow & Permit Readiness') as HTMLIFrameElement;
      const frameWindow = iframe.contentWindow ?? ({} as Window);
      if (!iframe.contentWindow) {
        Object.defineProperty(iframe, 'contentWindow', { value: frameWindow, configurable: true });
      }
      const send = (data: Record<string, unknown>, source: unknown = frameWindow) => {
        const event = new MessageEvent('message', { data });
        Object.defineProperty(event, 'source', { value: source });
        fireEvent(window, event);
      };
      const clickInFrame = () => {
        Object.defineProperty(document, 'activeElement', { value: iframe, configurable: true });
        fireEvent(window, new Event('blur'));
      };
      const leaveFrame = () =>
        Object.defineProperty(document, 'activeElement', {
          value: document.body,
          configurable: true,
        });
      const a = 'data:image/png;base64,AAAA';
      const b = 'data:image/png;base64,BBBB';
      const c = 'data:image/jpeg;base64,CCCC';
      const msg = {
        type: 'pharos:open-image',
        src: b,
        alt: 'Second',
        index: 1,
        images: [
          { src: a, alt: 'First' },
          { src: b, alt: 'Second' },
          { src: 'javascript:alert(1)', alt: 'Bad' },
          { src: c, alt: 'Third' },
        ],
      };
      const viewer = () => document.querySelector('[data-image-viewer]');

      // Without a click in the frame: ignored
      leaveFrame();
      send(msg);
      expect(viewer()).toBeNull();

      // From another window: ignored even right after a click in the frame
      clickInFrame();
      send(msg, window);
      expect(viewer()).toBeNull();

      // javascript: and web addresses: ignored
      send({ ...msg, src: 'javascript:alert(1)', images: undefined });
      send({ ...msg, src: 'http://example.com/a.png', images: undefined });
      expect(viewer()).toBeNull();

      // A real click in the frame opens the viewer at the clicked picture; bad entries are dropped
      send(msg);
      const dialog = screen.getByRole('dialog', { name: 'Picture: Second' });
      expect(dialog.querySelector('[data-viewer-count]')?.textContent).toBe('2 / 3');
      fireEvent.keyDown(window, { key: 'ArrowRight' });
      expect(screen.getByRole('dialog', { name: 'Picture: Third' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Next picture' }));
      expect(screen.getByRole('dialog', { name: 'Picture: First' })).toBeTruthy();
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(viewer()).toBeNull();

      // Older message after the 1.5 s window with focus gone: ignored
      leaveFrame();
      vi.advanceTimersByTime(1600);
      send(msg);
      expect(viewer()).toBeNull();
    } finally {
      Object.defineProperty(document, 'activeElement', { value: document.body, configurable: true });
      vi.useRealTimers();
    }
  });

  it('answered and deferred decisions show the answer, who gave it, and a way to change it', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const open = data.decisions.filter((d) => d.status === 'open');
    const [a, b] = [open[0]!, open[1]!];
    a.status = 'decided';
    a.chosenOptionId = a.options[0]!.id;
    a.decidedBy = 'owner';
    a.ownerNote = 'Fine by me';
    b.status = 'deferred';
    b.decidedBy = 'owner';
    const first = panelAt(data, a.id);
    let panel = screen.getByRole('region', { name: `Decision details: ${a.title}` });
    const answer = panel.querySelector('[data-details-answer]')!;
    expect(answer.textContent).toContain(a.options[0]!.label);
    expect(answer.textContent).toContain('Fine by me');
    expect(within(panel).getByLabelText('Decided by you')).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Change decision' })).toBeTruthy();
    // No choice buttons on a settled decision
    expect(within(panel).queryByRole('button', { name: /^Choose / })).toBeNull();
    first.unmount();
    panelAt(data, b.id);
    panel = screen.getByRole('region', { name: `Decision details: ${b.title}` });
    expect(within(panel).getByLabelText('Deferred by you')).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Reopen decision' })).toBeTruthy();
  });

  it('fits a very wide chart whole into the decision picture', () => {
    const wide =
      '<html><body><svg viewBox="0 0 1200 180"><rect x="0" y="0" width="30" height="100"/><rect x="1150" y="0" width="30" height="100"/></svg></body></html>';
    const doc = reportPictureDoc(wide, 'light')!;
    expect(doc).toContain('preserveAspectRatio="xMidYMid meet"');
    expect(doc).not.toContain('slice');
    const noBox = reportPictureDoc(
      '<html><body><svg width="900" height="120"><rect x="0" y="0" width="30" height="100"/></svg></body></html>',
      'light',
    )!;
    expect(noBox).toContain('viewBox="0 0 900 120"');
  });

  it('gives every icon button in the panel a label and the same bordered box', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const dec = data.decisions.find((d) => d.status === 'open')!;
    const { container } = panelAt(data, dec.id);
    const scopes = container.querySelectorAll('[data-decision-details]');
    // Buttons and links only (the picture's corner mark is decoration)
    const iconButtons = [...scopes].flatMap((el) => [
      ...el.querySelectorAll('button.ph-icon-btn, a.ph-icon-btn'),
    ]);
    expect(iconButtons.length).toBeGreaterThan(0);
    for (const btn of iconButtons) {
      expect(btn.classList.contains('ghost')).toBe(false);
      expect(btn.getAttribute('aria-label')).toBeTruthy();
    }
  });
});

describe('First screen: connect an agent, then the first project', () => {
  const empty: WorkspaceData = {
    projects: [],
    stages: [],
    items: [],
    documents: [],
    requests: [],
    decisions: [],
    files: [],
  };
  function renderFirst(data: WorkspaceData, mode?: 'server') {
    return render(
      <WorkspaceProvider initialData={data} initialConnectionMode={mode} agentPollMs={20}>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/" element={<PortfolioPage />} />
              <Route path="/inbox" element={<NeedsYouPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
  }

  it('shows the connect line for each agent and checks step 1 when an agent connects', async () => {
    let connectedAt: string | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const body = url.includes('/api/health')
          ? { ok: true, mcpEndpoint: '/mcp' }
          : url.includes('/api/agent-connection')
            ? { lastConnectedAt: connectedAt, client: connectedAt ? 'claude-code' : null }
            : {};
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    renderFirst(empty, 'server');
    const origin = window.location.origin;
    await screen.findByText(`pnpm pharos setup --url ${origin}/mcp`);
    // The agent list is one dropdown showing auto-detect by default and all supported clients
    const agentPicker = () => screen.getByRole('combobox', { name: /Agent/ });
    expect(agentPicker().textContent).toContain('Auto-detect all agents');
    fireEvent.click(agentPicker());
    fireEvent.click(screen.getByRole('option', { name: 'Antigravity' }));
    expect(agentPicker().textContent).toContain('Antigravity');
    expect(
      screen.getByText(`pnpm pharos setup --agent antigravity --url ${origin}/mcp`),
    ).toBeTruthy();
    expect(
      screen.getByText(`{ "mcpServers": { "pharos": { "url": "${origin}/mcp" } } }`),
    ).toBeTruthy();
    fireEvent.click(agentPicker());
    fireEvent.click(screen.getByRole('option', { name: 'Claude Code' }));
    expect(screen.getByText(`claude mcp add --scope user --transport http pharos ${origin}/mcp`)).toBeTruthy();
    fireEvent.click(agentPicker());
    fireEvent.click(screen.getByRole('option', { name: 'Codex' }));
    expect(agentPicker().textContent).toContain('Codex');
    expect(screen.getByText(`codex mcp add pharos --url ${origin}/mcp`)).toBeTruthy();
    fireEvent.click(agentPicker());
    fireEvent.click(screen.getByRole('option', { name: 'Cursor' }));
    expect(screen.getByText(`pnpm pharos setup --agent cursor --url ${origin}/mcp`)).toBeTruthy();
    fireEvent.click(agentPicker());
    fireEvent.click(screen.getByRole('option', { name: 'Claude Desktop (.mcpb) & Desktop App' }));
    expect(screen.getByText('pnpm build && pnpm build:mcpb')).toBeTruthy();

    const step1 = () => document.querySelector('[data-step="1"]') as HTMLElement;
    expect(step1().getAttribute('data-step-state')).toBe('current');
    expect(
      within(step1()).getByRole('status', { name: 'Waiting for an agent to connect' }),
    ).toBeTruthy();

    connectedAt = '2026-12-08T19:00:00.000Z';
    await waitFor(() => expect(step1().getAttribute('data-step-state')).toBe('done'));
    expect(within(step1()).getByRole('status', { name: 'An agent is connected' })).toBeTruthy();
    const step2 = document.querySelector('[data-step="2"]') as HTMLElement;
    expect(step2.getAttribute('data-step-state')).toBe('current');
    expect(within(step2).getByText(/Use Pharos to set up a project for/)).toBeTruthy();
  });

  it('gives way to the Portfolio once the first own project is in, and points to the Inbox once', () => {
    const first = renderFirst(empty);
    expect(screen.getByRole('region', { name: 'Start with Pharos' })).toBeTruthy();
    first.unmount();

    const own = INITIAL_WORKSPACE.projects.find((p) => !p.isSample)!;
    const withProject: WorkspaceData = { ...empty, projects: [own] };
    const second = renderFirst(withProject);
    expect(screen.queryByRole('region', { name: 'Start with Pharos' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Portfolio' })).toBeTruthy();
    const done = screen.getByRole('region', { name: 'Your first project is in' });
    expect(within(done).getByText('What waits on you shows up in the Inbox')).toBeTruthy();
    expect(within(done).getByRole('link', { name: /Inbox/ }).getAttribute('href')).toBe('/inbox');
    second.unmount();

    renderFirst(withProject);
    expect(screen.queryByRole('region', { name: 'Your first project is in' })).toBeNull();
  });
});

describe('Legends where the marks are used; tooltips on marks used everywhere', () => {
  it('drops the global legend and keeps the sidebar footer to the theme and example switches', () => {
    render(<App />);
    expect(screen.queryByRole('button', { name: 'What the colours and marks mean' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'What the colours and marks mean' })).toBeNull();
    expect(screen.getByRole('button', { name: /Switch to (dark|light) mode/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hide example projects' })).toBeTruthy();
  });

  it('gives every repeated mark its own tooltip', () => {
    render(<App />);
    // Project status pills on the Portfolio
    expect(screen.getAllByTitle(/^On Track: Going as planned$/).length).toBeGreaterThan(0);
    // The waiting number (decisions, requests and comments together)
    expect(document.querySelector('[data-count^="waiting:"]')!.getAttribute('title')).toMatch(
      /waiting on you$/,
    );
    // Due date colour words on the cutoff line
    expect(
      screen.getAllByTitle(/· (Past due|Due within 5 days|Due later)/).length,
    ).toBeGreaterThan(0);
    cleanup();

    // Held-by, phase and changed marks on a project map
    const data = WorkspaceDataSchema.parse(INITIAL_WORKSPACE);
    data.items = data.items.map((i, n) =>
      // Being worked on, so it is not in the folded Done pile
      n === 0 ? { ...i, status: 'in_progress' as const, claimedBy: 'Claude', claimedAt: '2026-12-08T10:00:00Z' } : i,
    );
    render(
      <WorkspaceProvider initialData={data}>
        <MemoryRouter initialEntries={[`/projects/${data.items[0]!.projectId}`]}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    expect(screen.getAllByRole('img', { name: /^Phase \d+: (Done|In progress|Next)$/ }).length).toBeGreaterThan(0);
    enterPhaseOnMap(data.items[0]!.stageId!);
    expect(screen.getAllByTitle(/^Being worked on by Claude/).length).toBeGreaterThan(0);
    expect(screen.getAllByTitle(/^(On Track|Attention|At Risk|Complete|Paused): /).length).toBe(1);
  });

  it('lists the phase, task and line marks in the map info panel', () => {
    window.history.pushState({}, '', '/projects/prj_permit');
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'What the map shows' }));
    const panel = screen.getByRole('dialog', { name: 'What the map shows' });
    for (const word of [
      'Phases',
      'Done',
      'In progress',
      'Next',
      'Tasks',
      'Open',
      'Blocked (red edge)',
      'Deadline',
      'Lines',
      'Next phase',
      'Task waits on the one before',
      'Report linked to a task',
    ]) {
      expect(within(panel).getAllByText(word).length).toBeGreaterThan(0);
    }
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'What the map shows' })).toBeNull();
  });

  it('explains the status words from the Portfolio status column header', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'What the status words mean' }));
    const panel = screen.getByRole('dialog', { name: 'What the status words mean' });
    for (const word of ['On Track', 'Attention', 'At Risk', 'Complete', 'Paused']) {
      expect(within(panel).getByText(word)).toBeTruthy();
    }
    expect(within(panel).getByText('Likely to miss a cutoff')).toBeTruthy();
  });
});

describe('Decision details panel', () => {
  const CONTEXT =
    'The contract renews on Dec 31.\nThe new supplier quoted $4,800 less.\n- First delivery Jan 20\n- Two of three checks passed';

  function richData() {
    const data = structuredClone(INITIAL_WORKSPACE);
    const dec = data.decisions.find((d) => d.status === 'open' && d.documentId)!;
    dec.context = CONTEXT;
    return { data, dec };
  }

  function inboxAt(data: WorkspaceData, entry = '/inbox') {
    return render(
      <WorkspaceProvider initialData={data}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/inbox" element={<NeedsYouPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
  }

  function expectFullPanel(panel: HTMLElement, dec: WorkspaceData['decisions'][number]) {
    const lines = [...panel.querySelectorAll('[data-details-context] li')].map((li) =>
      li.textContent?.trim(),
    );
    expect(lines).toEqual([
      'The contract renews on Dec 31.',
      'The new supplier quoted $4,800 less.',
      'First delivery Jan 20',
      'Two of three checks passed',
    ]);
    for (const opt of dec.options) {
      const row = panel.querySelector<HTMLElement>(`[data-details-option="${opt.id}"]`)!;
      expect(row.textContent).toContain(opt.label);
      expect(row.textContent).toContain(opt.summary);
      if (opt.tradeoff) expect(row.textContent).toContain(opt.tradeoff);
    }
  }

  it('opens from the Inbox row with the full background lines and every option, and Escape closes it', () => {
    const { data, dec } = richData();
    const { container } = inboxAt(data);
    expect(container.querySelector('[data-decision-details]')).toBeNull();
    const row = container.querySelector<HTMLElement>(`[data-decision-row="${dec.id}"]`)!;
    // The row's one link names the project first, for screen readers
    fireEvent.click(
      within(row).getByRole('link', { name: (n) => n.endsWith(`: ${dec.title}`) }),
    );
    const panel = container.querySelector<HTMLElement>(`[data-decision-details="${dec.id}"]`)!;
    expect(panel).toBeTruthy();
    expectFullPanel(panel, dec);
    expect(row.getAttribute('data-selected')).toBe('true');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(container.querySelector('[data-decision-details]')).toBeNull();
    expect(row.getAttribute('data-selected')).toBeNull();
  });

  it('opens straight from a link with ?decision=<id> and lists the report sections', () => {
    const { data, dec } = richData();
    const report = data.documents.find((d) => d.id === dec.documentId)!;
    report.html = report.html.replace(
      '</body>',
      '<section data-section="1. Costs"></section><section data-section="2. Dates"></section></body>',
    );
    const { container } = inboxAt(data, `/inbox?decision=${dec.id}`);
    const panel = container.querySelector<HTMLElement>(`[data-decision-details="${dec.id}"]`)!;
    expectFullPanel(panel, dec);
    const sections = panel.querySelectorAll('[data-details-sections] a');
    expect([...sections].map((a) => a.getAttribute('href'))).toEqual([
      `/projects/${dec.projectId}/docs/${dec.documentId}?section=1.%20Costs`,
      `/projects/${dec.projectId}/docs/${dec.documentId}?section=2.%20Dates`,
    ]);
    // An unknown id opens nothing
    cleanup();
    const other = inboxAt(data, '/inbox?decision=nope');
    expect(other.container.querySelector('[data-decision-details]')).toBeNull();
  });

  it('records a choice made in the panel, with a reason only for an option that asks for changes', () => {
    const { data, dec } = richData();
    const opt = dec.options[dec.options.length - 1]!;
    opt.label = `${opt.label}, with changes`;
    const { container } = inboxAt(data, `/inbox?decision=${dec.id}`);
    const panel = container.querySelector<HTMLElement>(`[data-decision-details="${dec.id}"]`)!;
    expect(within(panel).queryByRole('textbox', { name: 'Reason' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Add a reason' })).toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: `Choose ${opt.label}` }));
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Reason' }), {
      target: { value: 'From the panel' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: `Send: ${opt.label}` }));
    const answer = panel.querySelector('[data-details-answer]')!;
    expect(answer.textContent).toContain(opt.label);
    expect(
      within(panel.querySelector<HTMLElement>('[data-comment-thread]')!).getByText(
        `${opt.label}: From the panel`,
      ),
    ).toBeTruthy();
    // The Inbox row shows the answer as its state
    const row = container.querySelector<HTMLElement>(`[data-decision-row="${dec.id}"]`)!;
    expect(row.getAttribute('data-decision-status')).toBe('decided');
    expect(within(row).getByLabelText(`Decided: ${opt.label}`)).toBeTruthy();
  });

  it('shows the comment thread in the panel; a comment sent there appears in it', async () => {
    const { data, dec } = richData();
    // With a report: the thread is the report's comments
    const { container } = inboxAt(data, `/inbox?decision=${dec.id}`);
    let panel = container.querySelector<HTMLElement>(`[data-decision-details="${dec.id}"]`)!;
    expect(panel.querySelector('[data-comment-thread="document"]')).toBeTruthy();
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Add a comment' }), {
      target: { value: 'Is the receipt stamped?' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Send comment' }));
    await waitFor(() =>
      expect(within(panel).getByText('Is the receipt stamped?')).toBeTruthy(),
    );
    cleanup();

    // Without a report: the decision keeps its own comments
    const own = structuredClone(data);
    const ownDec = own.decisions.find((d) => d.id === dec.id)!;
    ownDec.documentId = undefined;
    const second = inboxAt(own, `/inbox?decision=${dec.id}`);
    panel = second.container.querySelector<HTMLElement>(`[data-decision-details="${dec.id}"]`)!;
    expect(panel.querySelector('[data-comment-thread="decision"]')).toBeTruthy();
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Add a comment' }), {
      target: { value: 'Waiting for the drawing' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Send comment' }));
    await waitFor(() =>
      expect(panel.querySelectorAll('[data-comment]')).toHaveLength(1),
    );
    expect(within(panel).getByText('Waiting for the drawing')).toBeTruthy();
  });

  it('opens the same panel from the project map (beside it) and from the report page row', () => {
    const { data, dec } = richData();
    render(
      <WorkspaceProvider initialData={data}>
        <MemoryRouter initialEntries={[`/projects/${dec.projectId}`]}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    // Inside a task linked to the decision, its box is on the map
    enterTaskOnMap(data.items.find((i) => (i.relatedDocumentIds ?? []).includes(dec.documentId!))!.id, data);
    fireEvent.click(document.querySelector(`[data-map-decision="${dec.id}"]`)!);
    const region = screen.getByRole('region', { name: `Decision details: ${dec.title}` });
    expect(screen.getByLabelText('Selection details').contains(region)).toBe(true);
    expectFullPanel(region, dec);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: `Decision details: ${dec.title}` })).toBeNull();
    cleanup();

    window.history.pushState({}, '', `/projects/${dec.projectId}/docs/${dec.documentId}`);
    render(<App />);
    fireEvent.click(document.querySelector<HTMLElement>(`[data-decision-row="${dec.id}"] a`)!);
    expectFullPanel(screen.getByRole('dialog', { name: `Decision details: ${dec.title}` }), dec);
  });
});

describe('Tasks live on each project, with sub-projects and more task fields', () => {
  it('has no cross-project Tasks screen: /tasks goes to the Portfolio and the sidebar has no Tasks entry', () => {
    window.history.pushState({}, '', '/tasks');
    const { container } = render(<App />);
    expect(window.location.pathname).toBe('/');
    expect(screen.getByRole('heading', { name: 'Portfolio' })).toBeTruthy();
    const nav = container.querySelector('nav')!;
    expect(within(nav).queryByRole('link', { name: /^Tasks/ })).toBeNull();
    expect(container.querySelector('nav [data-count="open-tasks"]')).toBeNull();
  });
});

describe('Task fields: who, priority and when', () => {
  function withFields(): WorkspaceData {
    const data = WorkspaceDataSchema.parse(INITIAL_WORKSPACE);
    const open = data.items.filter((i) => i.projectId === 'prj_permit' && i.status !== 'done');
    const firstId = open[0]!.id;
    const secondId = open[1]!.id;
    data.items = data.items.map((i) => {
      const { assignee: _a, reviewers: _r, priority: _p, ...rest } = i;
      void _a;
      void _r;
      void _p;
      if (i.id === firstId) {
        return {
          ...rest,
          assignee: 'Claude',
          reviewers: ['owner', 'Gemini'],
          priority: 'high' as const,
          createdBy: 'owner',
          createdAt: '2026-12-01T15:00:00.000Z',
          startedAt: '2026-12-03T15:00:00.000Z',
        };
      }
      if (i.id === secondId) return { ...rest, assignee: 'Codex', priority: 'low' as const };
      return rest;
    });
    return data;
  }

  function renderTasks(data: WorkspaceData) {
    return render(
      <WorkspaceProvider initialData={data}>
        <MemoryRouter initialEntries={['/projects/prj_permit?view=list']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
  }

  it('shows assignee and high priority on task rows, filters by assignee and priority, and lists the task fields in the panel', () => {
    const data = withFields();
    const open = data.items.filter((i) => i.projectId === 'prj_permit' && i.status !== 'done');
    const firstId = open[0]!.id;
    const secondId = open[1]!.id;
    const { container } = renderTasks(data);
    const rows = () =>
      [...container.querySelectorAll<HTMLElement>('[data-task-row]')].map(
        (r) => r.dataset['taskRow'],
      );
    const first = container.querySelector<HTMLElement>(`[data-task-row="${firstId}"]`)!;
    expect(within(first).getByRole('img', { name: 'Assigned to Claude' })).toBeTruthy();
    expect(within(first).getByRole('img', { name: 'High priority' })).toBeTruthy();
    const second = container.querySelector<HTMLElement>(`[data-task-row="${secondId}"]`)!;
    expect(within(second).getByRole('img', { name: 'Assigned to Codex' })).toBeTruthy();
    // Only high priority is marked in the list
    expect(within(second).queryByRole('img', { name: /priority/ })).toBeNull();

    const allOpen = rows().length;
    fireEvent.click(screen.getByRole('button', { name: 'Assigned to: Anyone' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Codex/ }));
    expect(rows()).toEqual([secondId]);
    fireEvent.click(screen.getByRole('button', { name: 'Assigned to: Codex' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Not assigned' }));
    expect(rows()).toHaveLength(allOpen - 2);
    fireEvent.click(screen.getByRole('button', { name: 'Assigned to: Not assigned' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Anyone' }));
    expect(rows()).toHaveLength(allOpen);

    // A task without a priority counts as normal
    fireEvent.click(screen.getByRole('button', { name: 'Priority: Any priority' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /High/ }));
    expect(rows()).toEqual([firstId]);
    fireEvent.click(screen.getByRole('button', { name: 'Priority: High' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Low/ }));
    expect(rows()).toEqual([secondId]);
    fireEvent.click(screen.getByRole('button', { name: 'Priority: Low' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Normal' }));
    expect(rows()).toHaveLength(allOpen - 2);
    fireEvent.click(screen.getByRole('button', { name: 'Priority: Normal' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Any priority' }));

    // Reviewer filter: any name in the list matches
    fireEvent.click(screen.getByRole('button', { name: 'Reviewer: Any reviewer' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Gemini' }));
    expect(rows()).toEqual([firstId]);
    fireEvent.click(screen.getByRole('button', { name: 'Reviewer: Gemini' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'No reviewer' }));
    expect(rows()).toHaveLength(allOpen - 1);
    fireEvent.click(screen.getByRole('button', { name: 'Reviewer: No reviewer' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Any reviewer' }));
    expect(rows()).toHaveLength(allOpen);

    // The panel (beside the project map) always lists Assignee and Reviewers; the rest only when set
    fireEvent.click(container.querySelector<HTMLElement>(`[data-task-row="${firstId}"]`)!);
    expect(screen.getByLabelText('Selection details')).toBeTruthy();
    const fields = container.ownerDocument.querySelector<HTMLElement>('[data-task-fields]')!;
    const keys = [...fields.querySelectorAll<HTMLElement>('[data-task-field]')].map(
      (el) => el.dataset['taskField'],
    );
    expect(keys).toEqual(['assignee', 'reviewers', 'priority', 'createdBy', 'createdAt', 'startedAt']);
    expect(within(fields).getByText('Claude')).toBeTruthy();
    expect(within(fields).getAllByText('You')).toHaveLength(2);
    const chips = [...fields.querySelectorAll<HTMLElement>('[data-reviewer-chip]')].map(
      (el) => el.textContent,
    );
    expect(chips).toEqual(['You', 'Gemini']);
    // Every person shows the same way: assignee and creator are chips like the reviewers
    const people = [...fields.querySelectorAll<HTMLElement>('[data-person-chip]')].map((el) => [
      el.closest<HTMLElement>('[data-task-field]')!.dataset['taskField'],
      el.textContent,
    ]);
    expect(people).toEqual([
      ['assignee', 'Claude'],
      ['reviewers', 'You'],
      ['reviewers', 'Gemini'],
      ['createdBy', 'You'],
    ]);
    const started = fields.querySelector('[data-task-field="startedAt"] dd')!;
    expect(started.getAttribute('title')).toMatch(/Dec 3, 2026/);

    // A task with no reviewers still shows both rows, the empty one as "Not set"
    cleanup();
    const again = renderTasks(data).container;
    fireEvent.click(again.querySelector<HTMLElement>(`[data-task-row="${secondId}"]`)!);
    const second2 = again.ownerDocument.querySelector<HTMLElement>('[data-task-fields]')!;
    const assigneeRow = second2.querySelector('[data-task-field="assignee"] dd')!;
    expect(assigneeRow.textContent).toBe('Codex');
    const reviewersRow = second2.querySelector('[data-task-field="reviewers"] dd')!;
    expect(reviewersRow.textContent).toBe('Not set');
    expect(second2.querySelector('[data-task-field="reviewers"][data-empty]')).toBeTruthy();
  });

  it('explains the task marks from an info icon in the List view bar', () => {
    renderTasks(withFields());
    fireEvent.click(screen.getByRole('button', { name: 'What the task marks mean' }));
    const panel = screen.getByRole('dialog', { name: 'What the task marks mean' });
    for (const word of [
      'Task status',
      'Not started',
      'In progress',
      'Blocked',
      'Done',
      'Waiting on another task',
      'Who and priority',
      "Who is assigned: their picture, a person icon or the agent's own icon",
      'High priority',
    ]) {
      expect(within(panel).getAllByText(word).length).toBeGreaterThan(0);
    }
  });
});
