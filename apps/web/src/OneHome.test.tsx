import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { TasksRedirect } from './App';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { PortfolioPage } from './pages/PortfolioPage';
import { ownerComments, waitingCounts } from './lib/counts';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const REPORT = '/projects/prj_permit/docs/doc_prm_escrow';
const DECISION_ID = 'dec_prm_1';
const DECISION_TITLE = 'Deposit #3 Filing Timing';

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

function renderAt(entry: string, data: WorkspaceData = structuredClone(INITIAL_WORKSPACE), mode?: 'server') {
  return render(
    <WorkspaceProvider initialData={data} initialConnectionMode={mode}>
      <MemoryRouter initialEntries={[entry]}>
        <LocationProbe />
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            <Route path="/projects/:projectId/tasks" element={<TasksRedirect />} />
            <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
            <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
            <Route path="/inbox" element={<NeedsYouPage />} />
            <Route path="/" element={<PortfolioPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

/** Into phase 3, then into a task (layer 3 shows its reports, decisions and files). */
function enterPhase(c: HTMLElement, id = 'stg_prm_3') {
  fireEvent.click(c.querySelector<HTMLElement>(`[data-map-phase="${id}"]`)!);
}
function enterTask(c: HTMLElement, id = 'itm_prm_4') {
  if (!c.querySelector(`[data-map-task="${id}"]`)) enterPhase(c);
  fireEvent.click(c.querySelector<HTMLElement>(`[data-map-task="${id}"]`)!);
}

function decisionDialog() {
  return screen.getByRole('dialog', { name: `Decision details: ${DECISION_TITLE}` });
}

/** On the project page the decision shows in the one panel beside the map, not over the page. */
function decisionInPanel() {
  const panel = screen.getByLabelText('Selection details');
  return within(panel).getByRole('region', { name: `Decision details: ${DECISION_TITLE}` });
}

describe('One decision form: the report shows the decision as one row', () => {
  it('shows one row with an icon, the title and "Answer"; a click opens the details panel with the options', () => {
    const { container } = renderAt(REPORT);
    const section = container.querySelector<HTMLElement>('#report-decision')!;
    // No full card under the report any more
    expect(section.querySelector('[data-decision-card]')).toBeNull();
    const row = section.querySelector<HTMLElement>(`[data-decision-row="${DECISION_ID}"]`)!;
    expect(row).toBeTruthy();
    expect(row.textContent).toContain(DECISION_TITLE);
    expect(within(row).getByLabelText('Waiting for your answer')).toBeTruthy();
    // On a project's own page: no project icon in the row
    expect(row.querySelector('[data-project-icon]')).toBeNull();
    expect(row.querySelector('[data-decision-row-outcome]')?.textContent).toBe('Answer');
    // No option buttons on the report page itself
    expect(screen.queryByRole('button', { name: 'Choose Wait for Stamped Receipt' })).toBeNull();

    fireEvent.click(within(row).getByRole('link', { name: DECISION_TITLE }));
    expect(lastLocation).toContain(`?decision=${DECISION_ID}`);
    const dialog = decisionDialog();
    for (const label of ['Wait for Stamped Receipt', 'File with Provisional Receipt']) {
      expect(within(dialog).getByRole('button', { name: `Choose ${label}` })).toBeTruthy();
    }
    expect(dialog.querySelector('[data-details-option="opt_wait"]')).toBeTruthy();
    expect(dialog.querySelector('[data-details-option="opt_provisional"]')).toBeTruthy();
  });

  it('shows the chosen option in the row once answered in the panel', () => {
    const { container } = renderAt(`${REPORT}?decision=${DECISION_ID}`);
    fireEvent.click(within(decisionDialog()).getByRole('button', { name: 'Choose Wait for Stamped Receipt' }));
    fireEvent.click(within(decisionDialog()).getByRole('button', { name: 'Choose' }));
    const row = container.querySelector<HTMLElement>(`[data-decision-row="${DECISION_ID}"]`)!;
    expect(row.querySelector('[data-decision-row-outcome]')?.textContent).toBe('Wait for Stamped Receipt');
    expect(within(row).getByLabelText('Decided: Wait for Stamped Receipt')).toBeTruthy();
  });
});

describe('One task panel', () => {
  it('opens a task from the List view (the old Tasks tab address lands there) in the same panel as the map', () => {
    const tasks = renderAt('/projects/prj_permit/tasks');
    expect(lastLocation).toBe('/projects/prj_permit?view=list');
    const row = tasks.container.querySelector<HTMLElement>('[data-task-row="itm_prm_4"]')!;
    fireEvent.click(row);
    expect(lastLocation).toBe('/projects/prj_permit?view=list&task=itm_prm_4');
    // No overlay dialog: the panel beside the map shows the task
    expect(screen.queryByRole('dialog')).toBeNull();
    const fromTasksTab = screen.getByLabelText('Selection details');
    expect(within(fromTasksTab).getByRole('heading', { name: 'Permit Packet Lock' })).toBeTruthy();
    // Same panel, ignoring generated element ids
    // Same panel, ignoring generated ids and the list's own place in links (view=list)
    const shape = (el: HTMLElement) =>
      el.innerHTML.replace(/ (id|aria-labelledby)="[^"]*"/g, '').replace(/view=list&amp;/g, '');
    const fromTasksShape = shape(fromTasksTab);
    expect(fromTasksTab.querySelector('[data-comment-thread="item"]')).toBeTruthy();
    cleanup();

    // The same panel as a click on the task in the map (inside its phase)
    const map = renderAt('/projects/prj_permit');
    enterPhase(map.container);
    fireEvent.click(screen.getByText('Permit Packet Lock'));
    const fromMap = screen.getByLabelText('Selection details');
    expect(lastLocation).toBe('/projects/prj_permit?task=itm_prm_4');
    expect(shape(fromMap)).toBe(fromTasksShape);
  });

  it('opens the task panel straight from a link to /projects/<p>?task=<id>', () => {
    renderAt('/projects/prj_permit?task=itm_prm_4');
    const panel = screen.getByLabelText('Selection details');
    expect(within(panel).getByRole('heading', { name: 'Permit Packet Lock' })).toBeTruthy();
    expect(panel.querySelector('[data-comment-thread="item"]')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('clears the task from the address when the panel closes', () => {
    renderAt('/projects/prj_permit?task=itm_prm_4');
    const panel = screen.getByLabelText('Selection details');
    fireEvent.click(within(panel).getByRole('button', { name: 'Close details' }));
    expect(screen.queryByLabelText('Selection details')).toBeNull();
    expect(lastLocation).toBe('/projects/prj_permit');
  });
});

describe('Decision links on the project page open the decision panel', () => {
  it('from the map: a decision chosen on the map links to its panel', () => {
    const { container } = renderAt('/projects/prj_permit');
    // Inside a task the map shows its decisions
    enterTask(container);
    const chip = container.querySelector<HTMLAnchorElement>(`[data-map-decision="${DECISION_ID}"]`)!;
    // The task's panel opened with its layer, so the address keeps it beside the decision
    expect(chip.getAttribute('href')).toBe(`/projects/prj_permit?task=itm_prm_4&decision=${DECISION_ID}`);
    fireEvent.click(chip);
    expect(lastLocation).toBe(`/projects/prj_permit?task=itm_prm_4&decision=${DECISION_ID}`);
    // The full decision (options and thread) in the one panel; no shorter summary, no window
    const details = decisionInPanel();
    expect(details.querySelector('[data-details-option="opt_wait"]')).toBeTruthy();
    expect(details.querySelector('[data-comment-thread]')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('See the answer')).toBeNull();
  });

  it('no map or task link to a decision goes to the Inbox any more', () => {
    const { container } = renderAt('/projects/prj_permit?task=itm_prm_4');
    // The link opens the task's layer: its decisions and reports are on the map
    expect(container.querySelector(`[data-map-decision="${DECISION_ID}"]`)).toBeTruthy();
    const toInbox = [...container.querySelectorAll('a')].filter(
      (a) => a.getAttribute('href') === '/inbox' && !a.closest('nav'),
    );
    expect(toInbox).toHaveLength(0);
  });
});

describe('An open decision gives way to the next thing chosen, in one panel', () => {
  const decisionRegion = () =>
    screen.queryByRole('region', { name: `Decision details: ${DECISION_TITLE}` });

  it('a task card clicked while a decision shows: the task replaces it', () => {
    const { container } = renderAt('/projects/prj_permit');
    enterTask(container);
    fireEvent.click(container.querySelector<HTMLElement>(`[data-map-decision="${DECISION_ID}"]`)!);
    expect(decisionRegion()).toBeTruthy();
    const map = screen.getByRole('region', { name: 'Project map' });
    fireEvent.click(within(map).getByText('Permit Packet Lock'));
    expect(decisionRegion()).toBeNull();
    expect(
      within(screen.getByLabelText('Selection details')).getByRole('heading', { name: 'Permit Packet Lock' }),
    ).toBeTruthy();
    expect(lastLocation).toBe('/projects/prj_permit?task=itm_prm_4');
  });

  it('a file clicked inside the decision panel (task also open) shows the file in the panel', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const dec = data.decisions.find((d) => d.id === DECISION_ID)!;
    const file = data.files.find((f) => f.projectId === 'prj_permit')!;
    dec.sourceFileIds = [file.id];
    renderAt(`/projects/prj_permit?task=itm_prm_4&decision=${DECISION_ID}`, data);
    const region = decisionRegion()!;
    fireEvent.click(within(region).getByRole('button', { name: new RegExp(file.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }));
    expect(decisionRegion()).toBeNull();
    const panel = screen.getByLabelText('Selection details');
    expect(panel.querySelector(`[data-file-preview="${file.id}"]`)).toBeTruthy();
    expect(lastLocation).toBe('/projects/prj_permit');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a click on the empty map closes the panel, decision and task alike', () => {
    renderAt(`/projects/prj_permit?task=itm_prm_4&decision=${DECISION_ID}`);
    expect(decisionRegion()).toBeTruthy();
    fireEvent.click(screen.getByRole('region', { name: 'Project map' }));
    expect(screen.queryByLabelText('Selection details')).toBeNull();
    expect(lastLocation).toBe('/projects/prj_permit');
  });
});

describe('The project page is header, map bar, map or list, and one panel', () => {
  function withOwnerComment() {
    const data = structuredClone(INITIAL_WORKSPACE);
    const item = data.items.find((i) => i.id === 'itm_prm_4')!;
    item.comments = [
      { id: 'c_owner_task', itemId: item.id, author: 'claude', to: 'owner', body: 'Please check exhibit 22', createdAt: '2026-12-08T10:00:00.000Z' },
      { id: 'c_agent_task', itemId: item.id, author: 'claude', to: 'codex', body: 'Not for the owner', createdAt: '2026-12-08T10:01:00.000Z' },
    ];
    return data;
  }

  it('has no pinned-reports block and no "Waiting on you" block under the map', () => {
    const { container } = renderAt('/projects/prj_permit', withOwnerComment());
    const headings = [...container.querySelectorAll('h2')].map((h) => h.textContent ?? '');
    expect(headings.some((t) => /Pinned reports|Waiting on you/i.test(t))).toBe(false);
    expect(container.querySelector('[data-waiting-decision]')).toBeNull();
    expect(container.querySelector('main [data-comment-row]')).toBeNull();
    expect(screen.queryByText('Nothing waiting')).toBeNull();
    // What is left under the top bar and title block: the map box (bar, map) only
    const page = container.querySelector('[data-page-title]')!.nextElementSibling as HTMLElement;
    expect(page.querySelectorAll(':scope > div')).toHaveLength(1);
    expect(within(page).getByRole('region', { name: 'Project map' })).toBeTruthy();
  });

  it("shows what waits on the owner as the sidebar's orange number in the top bar's actions; its list opens each thing and the Inbox", () => {
    const data = withOwnerComment();
    const { container } = renderAt('/projects/prj_permit', data);
    const header = container.querySelector('header')!;
    const total = waitingCounts(data, 'prj_permit').total;
    const openDecisions = data.decisions.filter((d) => d.projectId === 'prj_permit' && d.status === 'open');
    // Report requests are not counted (the sample still holds one in this project)
    expect(data.requests.some((r) => r.projectId === 'prj_permit' && r.status === 'open')).toBe(true);
    expect(total).toBe(openDecisions.length + 1);

    // Same sign and same number as the sidebar, in the top bar's action area on the right
    const button = header.querySelector<HTMLButtonElement>('[data-project-waiting="prj_permit"]')!;
    expect(button.tagName).toBe('BUTTON');
    expect(header.querySelector('[data-top-bar-actions]')!.contains(button)).toBe(true);
    const badge = button.querySelector<HTMLElement>('[data-waiting-count]')!;
    expect(badge.getAttribute('data-count')).toBe('waiting:prj_permit');
    expect(badge.textContent).toBe(String(total));
    const sidebarBadge = container.querySelector<HTMLElement>(
      '[data-sidebar-project="prj_permit"] [data-waiting-count]',
    )!;
    expect(sidebarBadge.textContent).toBe(badge.textContent);
    expect(sidebarBadge.className).toBe(badge.className);
    expect(sidebarBadge.getAttribute('style')).toBe(badge.getAttribute('style'));
    expect(button.getAttribute('aria-label')).toMatch(/waiting on you$/);

    // The list: one row per decision and comment, then "Open in Inbox"
    expect(header.querySelector('[data-waiting-list]')).toBeNull();
    fireEvent.click(button);
    const list = header.querySelector<HTMLElement>('[data-waiting-list="prj_permit"]')!;
    const rows = [...list.querySelectorAll<HTMLAnchorElement>('[data-waiting-row]')];
    expect(rows.map((r) => r.getAttribute('data-waiting-row'))).toEqual([
      ...openDecisions.map((d) => `decision:${d.id}`),
      'comment:c_owner_task',
      'inbox',
    ]);
    for (const row of rows) expect(row.querySelector('svg')).toBeTruthy();
    const inboxRow = rows.at(-1)!;
    expect(inboxRow.textContent).toBe('Open in Inbox');
    expect(inboxRow.getAttribute('href')).toBe('/inbox?project=prj_permit');
    // Every row opens its thing in the side panel and shows where it is on the map (?find=)
    expect(list.querySelector('[data-waiting-row="comment:c_owner_task"]')?.getAttribute('href')).toBe(
      '/projects/prj_permit?task=itm_prm_4&find=task%3Aitm_prm_4',
    );

    // A decision row opens the decision in the side panel, on this page
    fireEvent.click(list.querySelector<HTMLElement>(`[data-waiting-row="decision:${DECISION_ID}"]`)!);
    expect(lastLocation).toBe(`/projects/prj_permit?decision=${DECISION_ID}`);
    expect(decisionInPanel()).toBeTruthy();
    expect(header.querySelector('[data-waiting-list]')).toBeNull();

    // "Open in Inbox": the Inbox, filtered to the project, lists exactly the same things
    fireEvent.click(button);
    fireEvent.click(header.querySelector<HTMLElement>('[data-waiting-row="inbox"]')!);
    expect(lastLocation).toBe('/inbox?project=prj_permit');
    expect(
      container.querySelector('h1 [data-count="waiting:prj_permit"]')?.textContent,
    ).toBe(String(total));
    const decisionRows = [...container.querySelectorAll('section[aria-label="Decisions"] [data-decision-row]')];
    expect(decisionRows).toHaveLength(openDecisions.length);
    expect(container.querySelectorAll('[data-request-card]')).toHaveLength(0);
    const commentRows = [...container.querySelectorAll('[data-comment-row]')].map((r) => r.getAttribute('data-comment-row'));
    expect(commentRows).toEqual(ownerComments(data, 'prj_permit').map((c) => c.id));
    expect(commentRows).toEqual(['c_owner_task']);
    // The comment row still opens the task's one panel
    fireEvent.click(within(container.querySelector<HTMLElement>('[data-comment-row="c_owner_task"]')!).getByRole('link'));
    expect(lastLocation).toBe('/projects/prj_permit?task=itm_prm_4');
    expect(screen.getByLabelText('Selection details')).toBeTruthy();
  });

  it('closes the waiting list on Escape and on a click outside', () => {
    const { container } = renderAt('/projects/prj_permit');
    const header = container.querySelector('header')!;
    const button = header.querySelector<HTMLElement>('[data-project-waiting="prj_permit"]')!;
    fireEvent.click(button);
    expect(header.querySelector('[data-waiting-list]')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(header.querySelector('[data-waiting-list]')).toBeNull();
    fireEvent.click(button);
    fireEvent.mouseDown(document.body);
    expect(header.querySelector('[data-waiting-list]')).toBeNull();
  });

  it('from the Library, a decision row goes to the project page with the decision open', () => {
    const { container } = renderAt('/projects/prj_permit/docs');
    const header = container.querySelector('header')!;
    fireEvent.click(header.querySelector<HTMLElement>('[data-project-waiting="prj_permit"]')!);
    const row = header.querySelector<HTMLAnchorElement>(`[data-waiting-row="decision:${DECISION_ID}"]`)!;
    expect(row.getAttribute('href')).toBe(
      `/projects/prj_permit?decision=${DECISION_ID}&find=decision%3A${DECISION_ID}`,
    );
    fireEvent.click(row);
    expect(lastLocation).toBe(`/projects/prj_permit?decision=${DECISION_ID}`);
    expect(decisionInPanel()).toBeTruthy();
  });

  it('shows no orange number in the header or the sidebar when nothing waits', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    for (const d of data.decisions) if (d.projectId === 'prj_permit') d.status = 'decided';
    data.requests = data.requests.filter((r) => r.projectId !== 'prj_permit');
    expect(waitingCounts(data, 'prj_permit').total).toBe(0);
    const { container } = renderAt('/projects/prj_permit', data);
    expect(container.querySelector('header [data-project-waiting]')).toBeNull();
    expect(container.querySelector('[data-sidebar-project="prj_permit"] [data-waiting-count]')).toBeNull();
  });

  it('counts only the comments when only comments wait', () => {
    const data = withOwnerComment();
    for (const d of data.decisions) if (d.projectId === 'prj_permit') d.status = 'decided';
    data.requests = data.requests.filter((r) => r.projectId !== 'prj_permit');
    const { container } = renderAt('/projects/prj_permit', data);
    expect(
      container.querySelector('header [data-count="waiting:prj_permit"]')?.textContent,
    ).toBe('1');
  });

  it('offers no way to ask an agent for a report in the header: no project check button', () => {
    const { container } = renderAt('/projects/prj_permit');
    const header = container.querySelector('header')!;
    expect(within(header).queryByRole('button', { name: /project check/i })).toBeNull();
    expect(header.querySelector('[data-project-check]')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('names a task\'s files "Sources", the word used everywhere else', () => {
    const item = INITIAL_WORKSPACE.items.find(
      (i) => i.projectId === 'prj_permit' && (i.evidenceFileIds ?? []).length > 0,
    )!;
    renderAt(`/projects/prj_permit?task=${item.id}`);
    const panel = screen.getByLabelText('Selection details');
    expect(within(panel).getByText('Sources')).toBeTruthy();
    expect(screen.queryByText('Source files')).toBeNull();
    expect(screen.queryAllByTitle('Source files')).toHaveLength(0);
    expect(screen.getAllByTitle('Sources').length).toBeGreaterThan(0);
  });

  it("pinned reports have their home in the Library's Pinned group", () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const pinned = data.documents.filter((d) => d.projectId === 'prj_permit');
    for (const d of pinned) d.pinned = true;
    const { container } = renderAt('/projects/prj_permit', data);
    expect(container.querySelector('[data-library-group="pinned"]')).toBeNull();
    fireEvent.click(within(container.querySelector('[data-page-title]')!).getByRole('link', { name: /Library/ }));
    const group = container.querySelector<HTMLElement>('[data-library-group="pinned"]')!;
    expect(
      [...group.querySelectorAll<HTMLElement>('[data-library-item]')].map((el) => el.dataset['libraryItem']).sort(),
    ).toEqual(pinned.map((d) => d.id).sort());
  });
});

describe('One comment thread on tasks, decisions and reports', () => {
  async function postAndSee(scope: HTMLElement, kind: string, body: string) {
    const thread = scope.querySelector<HTMLElement>(`[data-comment-thread="${kind}"]`)!;
    expect(thread).toBeTruthy();
    fireEvent.change(within(thread).getByRole('textbox', { name: 'Add a comment' }), {
      target: { value: body },
    });
    fireEvent.click(within(thread).getByRole('button', { name: 'Send comment' }));
    await waitFor(() => expect(within(thread).getByText(body)).toBeTruthy());
    return thread;
  }

  it('task panel: the thread shows and a posted comment appears in it', async () => {
    renderAt('/projects/prj_permit?task=itm_prm_4');
    const panel = screen.getByLabelText('Selection details');
    await postAndSee(panel, 'item', 'Exhibit 22 first');
  });

  it('decision panel: the thread shows and a posted comment appears in it', async () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    data.decisions.find((d) => d.id === DECISION_ID)!.documentId = undefined;
    renderAt(`/projects/prj_permit?decision=${DECISION_ID}`, data);
    await postAndSee(decisionInPanel(), 'decision', 'Waiting for the drawing');
  });

  it('report page: the thread shows under the report and a posted comment appears in it', async () => {
    let { container } = renderAt(REPORT);
    // #comments on the report's address lands on the thread
    expect(container.querySelector('#comments [data-comment-thread="document"]')).toBeTruthy();
    cleanup();
    const original = Element.prototype.scrollIntoView;
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    try {
      renderAt(`${REPORT}#comments`);
      expect(scrolled.mock.contexts).toContain(document.getElementById('comments'));
    } finally {
      Element.prototype.scrollIntoView = original;
    }
    cleanup();
    ({ container } = renderAt(REPORT));
    const main = container.querySelector<HTMLElement>('main') ?? container;
    await postAndSee(main, 'document', 'Is the receipt stamped?');
  });

  it('report page: the thread under the report hides while its decision panel shows the same thread', () => {
    const { container } = renderAt(REPORT);
    expect(container.querySelector('#comments [data-comment-thread="document"]')).toBeTruthy();
    fireEvent.click(container.querySelector(`[data-decision-row="${DECISION_ID}"] a`)!);
    expect(container.querySelector('#comments')).toBeNull();
    const threads = document.querySelectorAll('[data-comment-thread="document"]');
    expect(threads).toHaveLength(1);
    expect(decisionDialog().contains(threads[0]!)).toBe(true);
    fireEvent.click(within(decisionDialog()).getAllByRole('button', { name: 'Close details' })[0]!);
    expect(container.querySelector('#comments [data-comment-thread="document"]')).toBeTruthy();
  });

  it('sends a comment to all agents unless the owner picks one, with the existing "to" field', async () => {
    const posts: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (init?.method === 'POST' && url.endsWith('/comments')) {
          const body = JSON.parse(String(init.body)) as { body: string; to?: string };
          posts.push({ url, body });
          return new Response(
            JSON.stringify({
              comment: {
                id: `cmt_${posts.length}`,
                author: 'owner',
                ...(body.to ? { to: body.to } : {}),
                body: body.body,
                createdAt: new Date().toISOString(),
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 404 });
      }),
    );
    const { container } = renderAt(REPORT, structuredClone(INITIAL_WORKSPACE), 'server');
    const thread = container.querySelector<HTMLElement>('[data-comment-thread="document"]')!;
    const send = async (body: string, choice?: string) => {
      if (choice) {
        fireEvent.click(within(thread).getByRole('combobox', { name: /Who the comment is for/ }));
        fireEvent.click(within(thread).getByRole('option', { name: choice }));
      }
      fireEvent.change(within(thread).getByRole('textbox', { name: 'Add a comment' }), {
        target: { value: body },
      });
      fireEvent.click(within(thread).getByRole('button', { name: 'Send comment' }));
      await waitFor(() => expect(within(thread).getByText(body)).toBeTruthy());
    };
    // A small mark button: who it goes to is in its tooltip, and all agents unless changed
    const field = within(thread).getByRole('combobox', { name: /Who the comment is for/ });
    expect(field.getAttribute('title')).toBe('Who the comment is for: All agents');
    expect(field.querySelector('[data-person-mark="agent"]')).toBeTruthy();
    expect(field.textContent).toBe('');
    // The choices: all agents, then each agent; the owner writes here, so not "For the owner"
    fireEvent.click(field);
    expect(within(thread).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'All agents',
      'Claude',
      'Gemini',
      'Codex',
    ]);
    expect(within(thread).queryByRole('option', { name: /owner|anyone/i })).toBeNull();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(within(thread).queryByRole('listbox')).toBeNull();
    await send('Plain note');
    await send('Please redo the table', 'Codex');
    // The choice stays for the next comment in the same thread
    expect(within(thread).getByRole('combobox', { name: /Who the comment is for/ }).getAttribute('title')).toBe(
      'Who the comment is for: Codex',
    );
    await send('Please check the drawing', 'Gemini');
    await send('Please fix', 'All agents');
    expect(posts).toEqual([
      { url: '/api/documents/doc_prm_escrow/comments', body: { body: 'Plain note', to: 'all' } },
      {
        url: '/api/documents/doc_prm_escrow/comments',
        body: { body: 'Please redo the table', to: 'codex' },
      },
      {
        url: '/api/documents/doc_prm_escrow/comments',
        body: { body: 'Please check the drawing', to: 'gemini' },
      },
      { url: '/api/documents/doc_prm_escrow/comments', body: { body: 'Please fix', to: 'all' } },
    ]);
    expect(within(thread).getAllByRole('img', { name: 'For all agents' })).toHaveLength(2);
    expect(within(thread).getByRole('img', { name: 'For Codex' })).toBeTruthy();
    expect(within(thread).getByRole('img', { name: 'For Gemini' })).toBeTruthy();
  });

  it('a task comment left alone goes to all agents; an old comment with no recipient shows no mark', async () => {
    const posts: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (init?.method === 'POST' && url.endsWith('/comments')) {
          const body = JSON.parse(String(init.body)) as { body: string; to?: string };
          posts.push({ url, body });
          return new Response(
            JSON.stringify({
              comment: {
                id: `cmt_t${posts.length}`,
                itemId: 'itm_prm_4',
                author: 'owner',
                ...(body.to ? { to: body.to } : {}),
                body: body.body,
                createdAt: new Date().toISOString(),
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 404 });
      }),
    );
    const data = structuredClone(INITIAL_WORKSPACE);
    const item = data.items.find((i) => i.id === 'itm_prm_4')!;
    item.comments = [
      { id: 'c_old_blank', itemId: item.id, author: 'owner', body: 'Old note, no recipient', createdAt: '2026-12-01T10:00:00.000Z' },
    ];
    renderAt('/projects/prj_permit?task=itm_prm_4', data, 'server');
    const thread = screen.getByLabelText('Selection details').querySelector<HTMLElement>('[data-comment-thread="item"]')!;
    const old = thread.querySelector<HTMLElement>('[data-comment="c_old_blank"]')!;
    expect(old.querySelector('[data-comment-to]')).toBeNull();
    fireEvent.change(within(thread).getByRole('textbox', { name: 'Add a comment' }), {
      target: { value: 'Check exhibit 22' },
    });
    fireEvent.click(within(thread).getByRole('button', { name: 'Send comment' }));
    await waitFor(() => expect(within(thread).getByText('Check exhibit 22')).toBeTruthy());
    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toMatch(/\/items\/itm_prm_4\/comments$/);
    expect(posts[0]!.body).toEqual({ body: 'Check exhibit 22', to: 'all' });
  });
});

describe('A reason goes with a "change" answer as a comment', () => {
  function changeData(withReport: boolean) {
    const data = structuredClone(INITIAL_WORKSPACE);
    const dec = data.decisions.find((d) => d.id === DECISION_ID)!;
    dec.options[1]!.label = 'File, with changes';
    if (!withReport) dec.documentId = undefined;
    return data;
  }

  it('opens one "Reason" box only for the change option and saves the reason in the thread', () => {
    renderAt(`/projects/prj_permit?decision=${DECISION_ID}`, changeData(false));
    const dialog = decisionInPanel();
    // No separate "Add a reason" control any more
    expect(within(dialog).queryByRole('button', { name: 'Add a reason' })).toBeNull();
    expect(within(dialog).queryByRole('textbox', { name: 'Reason' })).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Choose File, with changes' }));
    const reason = within(dialog).getByRole('textbox', { name: 'Reason' }) as HTMLInputElement;
    expect(reason.placeholder).toBe('Reason');
    fireEvent.change(reason, { target: { value: 'Attach the courier slip' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send: File, with changes' }));

    expect(dialog.querySelector('[data-details-answer]')?.textContent).toContain('File, with changes');
    const thread = dialog.querySelector<HTMLElement>('[data-comment-thread="decision"]')!;
    const comment = within(thread).getByText('File, with changes: Attach the courier slip');
    expect(comment).toBeTruthy();
    expect(within(thread).getByRole('img', { name: 'For all agents' })).toBeTruthy();
    // Shown once: the thread holds the reason, the answer line does not repeat it
    expect(within(dialog).getAllByText(/Attach the courier slip/)).toHaveLength(1);
  });

  it('sends the answer and the reason comment to the server together', async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
          calls.push({ url, body });
          if (url.endsWith('/comments')) {
            return new Response(
              JSON.stringify({
                comment: { id: 'cmt_r', author: 'owner', ...body, createdAt: new Date().toISOString() },
              }),
              { status: 201, headers: { 'Content-Type': 'application/json' } },
            );
          }
        }
        return new Response('{}', { status: 404 });
      }),
    );
    renderAt(`/projects/prj_permit?decision=${DECISION_ID}`, changeData(true), 'server');
    const dialog = decisionInPanel();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Choose File, with changes' }));
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Reason' }), {
      target: { value: 'Attach the courier slip' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send: File, with changes' }));
    await waitFor(() =>
      expect(calls.some((c) => c.url === '/api/documents/doc_prm_escrow/comments')).toBe(true),
    );
    // With a report, the decision's thread is the report's thread
    expect(calls.find((c) => c.url.endsWith('/comments'))?.body).toEqual({
      body: 'File, with changes: Attach the courier slip',
      to: 'all',
    });
    const answer = calls.find((c) => c.url.includes(`/api/decisions/${DECISION_ID}`) && !c.url.endsWith('/comments'));
    expect(answer?.body).toMatchObject({ chosenOptionId: 'opt_provisional', ownerNote: 'Attach the courier slip' });
  });
});

describe('On the map a report opens its page; files keep the one side panel', () => {
  const noWindowOverPage = () => {
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('[aria-modal="true"]')).toBeNull();
  };
  const escapeRe = (s: string) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

  it('a report clicked on the map opens its page in the Library at once, with no side panel; Back returns to the map', () => {
    const { container } = renderAt('/projects/prj_permit');
    enterTask(container);
    // A task still opens in the panel
    expect(screen.getByLabelText('Selection details').getAttribute('data-panel-kind')).toBe('item');
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-report="doc_prm_escrow"]')!);

    expect(lastLocation).toBe(REPORT);
    expect(screen.queryByRole('region', { name: 'Project map' })).toBeNull();
    expect(screen.queryByLabelText('Selection details')).toBeNull();
    noWindowOverPage();

    // Back: the map again, in the same view, with the task that was open (kept in the address);
    // the report does not come back as a panel
    act(() => goBack());
    expect(lastLocation).toBe('/projects/prj_permit?task=itm_prm_4');
    expect(screen.getByRole('region', { name: 'Project map' })).toBeTruthy();
    expect(container.querySelector('[data-map-view]')!.getAttribute('data-map-view')).toBe('plan');
    expect(screen.getByLabelText('Selection details').getAttribute('data-panel-kind')).toBe('item');
    expect(container.querySelector('[data-panel-kind="doc"]')).toBeNull();
  });

  it('on the Plan, a report opens its page from every layer: a row on the plan, a chip inside a phase', () => {
    const { container } = renderAt('/projects/prj_permit');
    // Layer 1: a report row on the plan of all phases
    const row = container.querySelector<HTMLElement>('[data-plan-row^="doc:"]')!;
    expect(row).toBeTruthy();
    const docId = row.getAttribute('data-plan-row')!.slice(4);
    fireEvent.click(row);
    expect(lastLocation).toBe(`/projects/prj_permit/docs/${docId}`);
    expect(screen.queryByLabelText('Selection details')).toBeNull();
    act(() => goBack());
    expect(lastLocation).toBe('/projects/prj_permit');
    // Layer 2: the report's chip beside its task inside the phase
    enterPhase(container);
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-report="doc_prm_escrow"]')!);
    expect(lastLocation).toBe(REPORT);
    expect(screen.queryByLabelText('Selection details')).toBeNull();
    // Back: the Plan again; the layer inside the phase is not kept, so the map opens on all phases
    act(() => goBack());
    expect(container.querySelector('[data-map-view]')!.getAttribute('data-map-view')).toBe('plan');
    expect(container.querySelector('.map-plane')!.getAttribute('data-map-layer')).toBe('1');
  });

  it('Back from a report opened in another view lands on that view again, with no panel', () => {
    const { container } = renderAt('/projects/prj_permit?view=evidence');
    expect(container.querySelector('[data-map-view]')!.getAttribute('data-map-view')).toBe('evidence');
    const row = container.querySelector<HTMLElement>('[data-evidence-report="doc_prm_escrow"]')!;
    fireEvent.click(row);
    expect(lastLocation).toBe(REPORT);
    expect(screen.queryByLabelText('Selection details')).toBeNull();

    act(() => goBack());
    expect(lastLocation).toBe('/projects/prj_permit?view=evidence');
    expect(container.querySelector('[data-map-view]')!.getAttribute('data-map-view')).toBe('evidence');
    expect(screen.queryByLabelText('Selection details')).toBeNull();
  });

  it("a phase's report rows are links to the report's page", () => {
    const { container } = renderAt('/projects/prj_permit');
    const doc = INITIAL_WORKSPACE.documents.find((d) => d.id === 'doc_prm_escrow')!;
    // Inside the phase the report sits under, the phase in the row on top opens its panel
    enterPhase(container);
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-phase="stg_prm_3"]')!);
    const panel = screen.getByLabelText('Selection details');
    expect(panel.getAttribute('data-panel-kind')).toBe('stage');
    const link = within(panel).getByRole('link', { name: escapeRe(doc.title) });
    expect(link.getAttribute('href')).toBe(REPORT);
    fireEvent.click(link);
    expect(lastLocation).toBe(REPORT);
    expect(screen.queryByLabelText('Selection details')).toBeNull();
    noWindowOverPage();
  });

  it('a file clicked on the map, or in the task panel, shows its preview in the same panel, never a drawer', () => {
    const { container } = renderAt('/projects/prj_permit');
    enterTask(container);
    const fileCard = container.querySelector<HTMLElement>('[data-map-file]')!;
    const fileId = fileCard.getAttribute('data-map-file')!;
    const file = INITIAL_WORKSPACE.files.find((f) => f.id === fileId)!;
    fireEvent.click(fileCard);
    let panel = screen.getByLabelText('Selection details');
    expect(panel.getAttribute('data-panel-kind')).toBe('file');
    expect(within(panel).getByRole('heading', { name: file.name })).toBeTruthy();
    const preview = panel.querySelector<HTMLElement>(`[data-file-preview="${fileId}"]`)!;
    expect(preview.textContent).toContain(file.summary);
    for (const section of file.previewSections) expect(preview.textContent).toContain(section.heading);
    noWindowOverPage();
    fireEvent.click(within(panel).getByRole('button', { name: 'Close details' }));
    expect(screen.queryByLabelText('Selection details')).toBeNull();
    cleanup();

    // From a task's source files
    const item = INITIAL_WORKSPACE.items.find(
      (i) => i.projectId === 'prj_permit' && (i.evidenceFileIds ?? []).length > 0,
    )!;
    const evidence = INITIAL_WORKSPACE.files.find((f) => f.id === item.evidenceFileIds[0])!;
    renderAt(`/projects/prj_permit?task=${item.id}`);
    panel = screen.getByLabelText('Selection details');
    fireEvent.click(within(panel).getByRole('button', { name: escapeRe(evidence.name) }));
    panel = screen.getByLabelText('Selection details');
    expect(panel.querySelector(`[data-file-preview="${evidence.id}"]`)).toBeTruthy();
    noWindowOverPage();
  });
});

describe('A decision waiting on the owner shows on the map at every level', () => {
  const decisionRegion = () =>
    screen.queryByRole('region', { name: `Decision details: ${DECISION_TITLE}` });

  /** Only the decision waits: no report requests in the permit project. */
  function decisionsOnly() {
    const data = structuredClone(INITIAL_WORKSPACE);
    data.requests = data.requests.filter((r) => r.projectId !== 'prj_permit');
    return data;
  }

  it('inside its phase: one orange mark, on its chip beside the first task linked to it; a click opens the decision panel', () => {
    const { container } = renderAt('/projects/prj_permit', decisionsOnly());
    enterPhase(container);
    // One mark per waiting thing (not one per linked task), so the marks add up to the header number
    const marks = [...container.querySelectorAll<HTMLElement>('[data-map-waiting]')];
    expect(marks.map((m) => m.getAttribute('data-map-waiting'))).toEqual([`decision:${DECISION_ID}`]);
    // The decision sits beside the first task of the phase linked to it
    expect(container.querySelector(`[data-map-decision="${DECISION_ID}"]`)!.getAttribute('data-map-chip')).toBe('itm_prm_3');
    const mark = container.querySelector<HTMLElement>(`[data-map-waiting="decision:${DECISION_ID}"]`)!;
    expect(mark.getAttribute('title')).toBe(`Decision waiting on you: ${DECISION_TITLE}`);
    expect(mark.getAttribute('aria-label')).toBe(`Decision waiting on you: ${DECISION_TITLE}`);
    // The same orange number as the sidebar
    const badge = mark.querySelector<HTMLElement>('[data-waiting-count]')!;
    expect(badge.textContent).toBe('1');
    const sidebarBadge = container.querySelector<HTMLElement>(
      '[data-sidebar-project="prj_permit"] [data-waiting-count]',
    )!;
    expect(badge.className).toBe(sidebarBadge.className);
    expect(badge.getAttribute('style')).toBe(sidebarBadge.getAttribute('style'));
    // Not a count shown on other screens: no data-count on map marks
    expect(badge.hasAttribute('data-count')).toBe(false);

    fireEvent.click(mark);
    expect(lastLocation).toBe(`/projects/prj_permit?decision=${DECISION_ID}`);
    expect(decisionRegion()).toBeTruthy();
    expect(decisionInPanel()).toBeTruthy();
  });

  it('on the phases (the opening view): the phase carries the mark', () => {
    const { container } = renderAt('/projects/prj_permit', decisionsOnly());
    const marks = [...container.querySelectorAll<HTMLElement>('[data-map-waiting]')];
    expect(marks.map((m) => m.getAttribute('data-map-waiting'))).toEqual(['stage:stg_prm_3']);
    expect(marks[0]!.getAttribute('title')).toBe(`Decision waiting on you: ${DECISION_TITLE}`);
    fireEvent.click(marks[0]!);
    expect(lastLocation).toBe(`/projects/prj_permit?decision=${DECISION_ID}`);
    expect(decisionRegion()).toBeTruthy();
  });

  it('the orange number stays a 28 px button on screen at every zoom', () => {
    const { container } = renderAt('/projects/prj_permit', decisionsOnly());
    const zoomPercent = () =>
      Number(container.querySelector('[data-zoom-percent]')!.textContent!.replace('%', '')) / 100;
    const markScale = () => {
      const mark = container.querySelector<HTMLElement>('[data-map-waiting]')!;
      expect(mark.className).toContain('h-ctl-sm');
      const m = /scale\(([\d.]+)\)/.exec(mark.style.transform);
      return m ? Number(m[1]) : 1;
    };
    const zoomOut = () => fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    const zoomIn = () => fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    // The map draws at its zoom; the mark undoes it, so zoom × mark scale = 1 (28 px on screen)
    for (const step of [() => undefined, () => enterPhase(container), () => enterTask(container, 'itm_prm_3')]) {
      step();
      expect(zoomPercent() * markScale()).toBeCloseTo(1, 1);
      zoomOut();
      zoomOut();
      expect(zoomPercent()).toBeLessThan(1);
      expect(markScale()).toBeGreaterThan(1);
      expect(zoomPercent() * markScale()).toBeCloseTo(1, 1);
      zoomIn();
      zoomIn();
      zoomIn();
      expect(zoomPercent() * markScale()).toBeCloseTo(1, 1);
    }
  });

  it('inside a task the mark sits on the decision box itself', () => {
    const { container } = renderAt('/projects/prj_permit', decisionsOnly());
    enterTask(container, 'itm_prm_3');
    expect(container.querySelector(`[data-map-waiting="decision:${DECISION_ID}"]`)).toBeTruthy();
    expect(container.querySelector(`[data-map-decision="${DECISION_ID}"]`)).toBeTruthy();
  });

  it('a waiting decision linked to no task: on its phase card, and inside the phase on its own box', () => {
    const data = decisionsOnly();
    const dec = data.decisions.find((d) => d.id === DECISION_ID)!;
    delete dec.documentId;
    const { container } = renderAt('/projects/prj_permit', data);
    const keys = () => [...container.querySelectorAll<HTMLElement>('[data-map-waiting]')].map((m) => m.getAttribute('data-map-waiting'));
    expect(keys()).toEqual(['stage:stg_prm_3']);
    enterPhase(container);
    expect(keys()).toEqual([`decision:${DECISION_ID}`]);
    fireEvent.click(container.querySelector<HTMLElement>('[data-map-waiting]')!);
    expect(decisionRegion()).toBeTruthy();
  });

  it('an answered decision leaves no mark', () => {
    const data = decisionsOnly();
    for (const d of data.decisions) d.status = 'decided';
    const { container } = renderAt('/projects/prj_permit', data);
    expect(container.querySelector('[data-map-waiting]')).toBeNull();
    enterPhase(container);
    expect(container.querySelector('[data-map-waiting]')).toBeNull();
    enterTask(container, 'itm_prm_3');
    expect(container.querySelector('[data-map-waiting]')).toBeNull();
  });
});

describe("The sidebar's orange number", () => {
  it('counts decisions and comments for the owner (never report requests), and names them in its tooltip', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const item = data.items.find((i) => i.id === 'itm_prm_4')!;
    item.comments = [
      { id: 'c_owner_1', itemId: item.id, author: 'claude', to: 'owner', body: 'Please check', createdAt: '2026-12-08T10:00:00.000Z' },
    ];
    // An open request stays in the data but is not counted
    expect(data.requests.some((r) => r.projectId === 'prj_permit' && r.status === 'open')).toBe(true);
    expect(waitingCounts(data, 'prj_permit').total).toBe(2);
    const { container } = renderAt('/projects/prj_permit', data);
    const badge = container.querySelector<HTMLElement>('[data-sidebar-project="prj_permit"] [data-waiting-count]')!;
    expect(badge.textContent).toBe(String(waitingCounts(data, 'prj_permit').total));
    expect(badge.getAttribute('title')).toBe('1 decision, 1 comment waiting on you');
    expect(badge.getAttribute('aria-label')).toBe('1 decision, 1 comment waiting on you');
  });
});

describe("The Portfolio's orange number", () => {
  it('is the same sign, total and tooltip as the sidebar and the project header', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const item = data.items.find((i) => i.id === 'itm_prm_4')!;
    item.comments = [
      { id: 'c_owner_1', itemId: item.id, author: 'claude', to: 'owner', body: 'Please check', createdAt: '2026-12-08T10:00:00.000Z' },
    ];
    const total = waitingCounts(data, 'prj_permit').total;
    const { container } = renderAt('/', data);
    const card = container.querySelector<HTMLElement>('[data-portfolio-project="prj_permit"]')!;
    const badge = card.querySelector<HTMLElement>('[data-waiting-count]')!;
    const sidebarBadge = container.querySelector<HTMLElement>(
      '[data-sidebar-project="prj_permit"] [data-waiting-count]',
    )!;
    expect(badge.getAttribute('data-count')).toBe('waiting:prj_permit');
    expect(badge.textContent).toBe(String(total));
    expect(badge.textContent).toBe(sidebarBadge.textContent);
    expect(badge.getAttribute('title')).toBe(sidebarBadge.getAttribute('title'));
    expect(badge.getAttribute('title')).toMatch(/^1 decision, .*1 comment waiting on you$/);
    expect(badge.className).toBe(sidebarBadge.className);
    expect(badge.getAttribute('style')).toBe(sidebarBadge.getAttribute('style'));
    // No decisions-only orange chip left on the card
    expect(card.querySelector('[data-count^="decisions:"]')).toBeNull();
    // Each thing counted once: no separate request chip beside the total
    expect(card.querySelector('[data-count^="requests:"]')).toBeNull();
    expect(card.querySelectorAll('[data-waiting-count]')).toHaveLength(1);
    cleanup();

    // The project header shows the same number
    const page = renderAt('/projects/prj_permit', data);
    expect(
      page.container.querySelector('header [data-waiting-count]')?.textContent,
    ).toBe(String(total));
  });
});
