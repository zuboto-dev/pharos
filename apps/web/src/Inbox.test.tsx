import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { isForOwner, ownerComments, waitingCounts } from './lib/counts';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.history.pushState({}, '', '/');
});

function Where() {
  const loc = useLocation();
  return <div data-where={`${loc.pathname}${loc.search}${loc.hash}`} />;
}

function inbox(data: WorkspaceData, entry = '/inbox') {
  return render(
    <WorkspaceProvider initialData={data}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/inbox" element={<NeedsYouPage />} />
            <Route path="/projects/:projectId" element={<Where />} />
            <Route path="/projects/:projectId/docs/:docId" element={<Where />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

const at = '2026-12-08T10:00:00.000Z';

/** Sample data with one comment of every kind: three wait on the owner, four do not. */
function withComments() {
  const data = structuredClone(INITIAL_WORKSPACE);
  const item = data.items.find((i) => i.projectId === 'prj_permit')!;
  const doc = data.documents.find((d) => d.projectId === 'prj_permit')!;
  const dec = data.decisions.find((d) => d.status === 'open')!;
  item.comments = [
    { id: 'c_task_owner', itemId: item.id, author: 'gemini', to: 'owner', body: 'Task is ready for you\nsecond line', requiresAck: true, createdAt: at },
    { id: 'c_task_done', itemId: item.id, author: 'gemini', to: 'owner', body: 'Old note', resolvedAt: at, resolvedBy: 'owner', createdAt: at },
    { id: 'c_task_agent', itemId: item.id, author: 'gemini', to: 'claude', body: 'For Claude only', createdAt: at },
    { id: 'c_task_none', itemId: item.id, author: 'gemini', body: 'A log line', createdAt: at },
  ];
  doc.comments = [
    { id: 'c_doc_owner', documentId: doc.id, author: 'claude', to: 'Owner', body: 'Section 2 changed', requiresAck: true, createdAt: '2026-12-08T11:00:00.000Z' },
  ];
  dec.comments = [
    { id: 'c_dec_all', decisionId: dec.id, author: 'codex', to: 'all', body: 'Numbers updated', createdAt: '2026-12-08T09:00:00.000Z' },
    { id: 'c_dec_own_all', decisionId: dec.id, author: 'owner', to: 'all', body: 'My own note', createdAt: at },
  ];
  return { data, item, doc, dec };
}

describe('Inbox: one list of what waits on the owner', () => {
  it('shows each decision as one row; a click opens the details panel where it is answered', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const open = data.decisions.filter((d) => d.status === 'open');
    const dec = open[0]!;
    const { container } = inbox(data);

    // Rows, not full cards: no picture, no options, no card in the list
    expect(container.querySelector('[data-decision-card]')).toBeNull();
    expect(container.querySelectorAll('[data-decision-row]')).toHaveLength(
      data.decisions.length,
    );
    const row = container.querySelector<HTMLElement>(`[data-decision-row="${dec.id}"]`)!;
    const project = data.projects.find((p) => p.id === dec.projectId)!;
    expect(within(row).getByText(dec.title)).toBeTruthy();
    expect(row.querySelector(`[title="${project.name}"]`)).toBeTruthy();
    expect(row.querySelector('[data-date-chip]')).toBeTruthy();
    expect(row.querySelector('[data-decision-state="open"]')).toBeTruthy();
    // The Inbox mixes projects, so its rows show the project icon
    expect(row.querySelector('[data-project-icon]')).toBeTruthy();
    expect(within(row).queryByRole('button', { name: /^Choose / })).toBeNull();
    expect(container.querySelector('[data-decision-details]')).toBeNull();

    // The row's one link names the project first, for screen readers
    fireEvent.click(
      within(row).getByRole('link', { name: (n) => n.endsWith(`: ${dec.title}`) }),
    );
    const panel = container.querySelector<HTMLElement>(`[data-decision-details="${dec.id}"]`)!;
    expect(panel).toBeTruthy();
    expect(row.getAttribute('data-selected')).toBe('true');

    const opt = dec.options[0]!;
    fireEvent.click(within(panel).getByRole('button', { name: `Choose ${opt.label}` }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Choose' }));
    const answered = container.querySelector<HTMLElement>(`[data-decision-row="${dec.id}"]`)!;
    expect(answered.getAttribute('data-decision-status')).toBe('decided');
    expect(within(answered).getByLabelText(`Decided: ${opt.label}`)).toBeTruthy();
    // The same row as on the report page: the outcome shows in it
    expect(answered.querySelector('[data-decision-row-outcome]')?.textContent).toBe(opt.label);
    expect(container.querySelector('[data-count="decisions"]')!.textContent).toBe(
      String(open.length - 1),
    );
  });

  it('lists unresolved comments addressed to the owner and no others, with who, which thing and the first line', () => {
    const { data, item, doc, dec } = withComments();
    const { container } = inbox(data);
    const rows = [...container.querySelectorAll<HTMLElement>('[data-comment-row]')];
    // Newest first
    expect(rows.map((r) => r.dataset['commentRow'])).toEqual([
      'c_doc_owner',
      'c_task_owner',
      'c_dec_all',
    ]);
    const task = rows[1]!;
    expect(task.dataset['commentOn']).toBe('task');
    expect(within(task).getByText('gemini')).toBeTruthy();
    expect(within(task).getByText(item.title)).toBeTruthy();
    expect(within(task).getByText('Task is ready for you')).toBeTruthy();
    expect(within(task).queryByText(/second line/)).toBeNull();
    expect(within(rows[0]!).getByText(doc.title)).toBeTruthy();
    expect(within(rows[2]!).getByText(dec.title)).toBeTruthy();
    for (const hidden of ['Old note', 'For Claude only', 'A log line', 'My own note']) {
      expect(screen.queryByText(hidden)).toBeNull();
    }
    expect(container.querySelector('[data-count="comments"]')!.textContent).toBe('3');
  });

  it('opens each comment at its thing: the decision panel, the task panel, the report comments', () => {
    const { data, item, doc, dec } = withComments();
    const first = inbox(data);
    const row = (id: string) =>
      first.container.querySelector<HTMLElement>(`[data-comment-row="${id}"]`)!;

    // On a decision: the decision panel opens beside the list
    fireEvent.click(within(row('c_dec_all')).getByRole('link'));
    expect(first.container.querySelector(`[data-decision-details="${dec.id}"]`)).toBeTruthy();

    // On a report: the report page at its comments
    expect(within(row('c_doc_owner')).getByRole('link').getAttribute('href')).toBe(
      `/projects/${doc.projectId}/docs/${doc.id}#comments`,
    );

    // On a task: the project page with that task's panel open
    const taskLink = within(row('c_task_owner')).getByRole('link');
    // ...and the map there shows where the task is (?find=, tested in OneHome.test.tsx)
    expect(taskLink.getAttribute('href')).toBe(
      `/projects/${item.projectId}?task=${item.id}&find=task%3A${item.id}`,
    );
    fireEvent.click(taskLink);
    expect(document.querySelector('[data-where]')!.getAttribute('data-where')).toBe(
      `/projects/${item.projectId}?task=${item.id}&find=task%3A${item.id}`,
    );
    // The project page opens that task's panel from ?task= (tested in OneHome.test.tsx)
    cleanup();

    const second = inbox(data);
    fireEvent.click(
      within(
        second.container.querySelector<HTMLElement>('[data-comment-row="c_doc_owner"]')!,
      ).getByRole('link'),
    );
    expect(document.querySelector('[data-where]')!.getAttribute('data-where')).toBe(
      `/projects/${doc.projectId}/docs/${doc.id}#comments`,
    );
  });

  it('counts the comments in the Inbox count; resolving one removes it and lowers the count', () => {
    const { data } = withComments();
    const { container } = inbox(data);
    const decisions = data.decisions.filter((d) => d.status === 'open').length;
    // Report requests are not counted: Pharos does not ask agents for reports
    expect(data.requests.some((r) => r.status === 'open')).toBe(true);
    const heading = () => Number(container.querySelector('h1 [data-count="waiting"]')!.textContent);
    const sidebar = () => Number(container.querySelector('nav [data-count="waiting"]')!.textContent);
    expect(heading()).toBe(decisions + 3);
    expect(sidebar()).toBe(heading());
    expect(container.querySelector('h1')!.getAttribute('title')).toContain('3 comments to read');

    const row = container.querySelector<HTMLElement>('[data-comment-row="c_task_owner"]')!;
    const resolve = within(row).getByRole('button', { name: 'Mark resolved' });
    expect(resolve.className).toContain('ph-icon-btn');
    // Normal comments without requiresAck show a blue unread dot instead of a redundant checkout button
    const passiveRow = container.querySelector<HTMLElement>('[data-comment-row="c_dec_all"]')!;
    expect(within(passiveRow).queryByRole('button', { name: 'Mark resolved' })).toBeNull();
    expect(passiveRow.querySelector('[data-unread-mark]')).toBeTruthy();
    fireEvent.click(resolve);
    expect(container.querySelector('[data-comment-row="c_task_owner"]')).toBeNull();
    expect(heading()).toBe(decisions + 2);
    expect(sidebar()).toBe(decisions + 2);
    expect(container.querySelector('[data-count="comments"]')!.textContent).toBe('2');
  });

  it('sends the resolve to the server when connected', async () => {
    const { data } = withComments();
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('EventSource', undefined);
    try {
      render(
        <WorkspaceProvider initialData={data} initialConnectionMode="server">
          <MemoryRouter initialEntries={['/inbox']}>
            <Routes>
              <Route path="/inbox" element={<NeedsYouPage />} />
            </Routes>
          </MemoryRouter>
        </WorkspaceProvider>,
      );
      const row = document.querySelector<HTMLElement>('[data-comment-row="c_doc_owner"]')!;
      fireEvent.click(within(row).getByRole('button', { name: 'Mark resolved' }));
      expect(
        fetchMock.mock.calls.some(
          (call) =>
            String((call as unknown[])[0]) === '/api/comments/c_doc_owner/resolve' &&
            ((call as unknown[])[1] as RequestInit | undefined)?.method === 'POST',
        ),
      ).toBe(true);
      // The page reads the workspace again once the server has the change
      await waitFor(() =>
        expect(fetchMock.mock.calls.some((c) => String((c as unknown[])[0]) === '/api/workspace')).toBe(
          true,
        ),
      );
      cleanup();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('filters by kind with one dropdown, not a row of word buttons', () => {
    const { data } = withComments();
    const { container } = inbox(data);
    const picker = screen.getByRole('combobox', { name: /Show/ });
    fireEvent.click(picker);
    expect(
      within(screen.getByRole('listbox', { name: 'Show' }))
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['All', 'Decisions', 'Comments', 'New reports']);
    fireEvent.click(screen.getByRole('option', { name: 'Comments' }));
    expect(container.querySelectorAll('[data-comment-row]')).toHaveLength(3);
    expect(container.querySelector('[data-decision-row]')).toBeNull();
    expect(container.querySelector('[data-request-card]')).toBeNull();

  });

  it('uses the same rule as the server for who a comment waits on', () => {
    expect(isForOwner({ author: 'gemini', to: 'owner' })).toBe(true);
    expect(isForOwner({ author: 'gemini', to: ' OWNER ' })).toBe(true);
    expect(isForOwner({ author: 'gemini', to: 'all' })).toBe(true);
    expect(isForOwner({ author: 'owner', to: 'all' })).toBe(false);
    expect(isForOwner({ author: 'gemini', to: 'claude' })).toBe(false);
    expect(isForOwner({ author: 'gemini' })).toBe(false);
    expect(isForOwner({ author: 'gemini', to: 'owner', resolvedAt: at })).toBe(false);
    const { data } = withComments();
    expect(ownerComments(data, 'prj_permit').length).toBe(
      ownerComments(data).filter((c) => c.projectId === 'prj_permit').length,
    );
    expect(waitingCounts(data).comments).toBe(3);
  });
});

describe('The Inbox filtered to one project (?project=<id>)', () => {
  /** What waits on the owner in one project: the rows the project page's old block listed. */
  function expected(data: WorkspaceData, projectId: string) {
    return {
      decisions: data.decisions
        .filter((d) => d.projectId === projectId && d.status === 'open')
        .map((d) => d.id)
        .sort(),
      comments: ownerComments(data, projectId)
        .map((c) => c.id)
        .sort(),
    };
  }
  function shown(container: HTMLElement) {
    const ids = (sel: string, attr: string) =>
      [...container.querySelectorAll<HTMLElement>(sel)].map((el) => el.getAttribute(attr)!).sort();
    const waitingSection = container.querySelector<HTMLElement>('section[aria-label="Decisions"]');
    return {
      decisions: waitingSection
        ? ids('section[aria-label="Decisions"] [data-decision-row]', 'data-decision-row')
        : [],
      comments: ids('[data-comment-row]', 'data-comment-row'),
    };
  }

  it("shows exactly that project's decisions and comments, with its count, and no report requests", () => {
    const { data, item } = withComments();
    const projectId = item.projectId;
    const want = expected(data, projectId);
    // The sample has something of every kind in this project
    expect(want.decisions.length).toBeGreaterThan(0);
    expect(data.requests.some((r) => r.projectId === projectId && r.status === 'open')).toBe(true);
    expect(want.comments.length).toBeGreaterThan(0);

    const { container } = inbox(data, `/inbox?project=${projectId}`);
    expect(shown(container)).toEqual(want);
    expect(container.querySelector('[data-request-card]')).toBeNull();
    expect(screen.queryByText(/Report requests/)).toBeNull();
    // Answered decisions of other projects stay out too
    for (const row of container.querySelectorAll<HTMLElement>('[data-decision-row]')) {
      const dec = data.decisions.find((d) => d.id === row.getAttribute('data-decision-row'))!;
      expect(dec.projectId).toBe(projectId);
    }
    const total = want.decisions.length + want.comments.length;
    expect(container.querySelector(`h1 [data-count="waiting:${projectId}"]`)?.textContent).toBe(
      String(total),
    );
    expect(waitingCounts(data, projectId).total).toBe(total);
    // The project dropdown sits next to the kind dropdown and names the project
    const project = data.projects.find((p) => p.id === projectId)!;
    expect(screen.getByRole('combobox', { name: `Project ${project.name}` })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: /^Show/ })).toBeTruthy();
  });

  it('the project dropdown changes the address and goes back to all projects', () => {
    const { data, item } = withComments();
    const { container } = inbox(data, `/inbox?project=${item.projectId}`);
    fireEvent.click(screen.getByRole('combobox', { name: /^Project / }));
    fireEvent.click(screen.getByRole('option', { name: 'All projects' }));
    expect(container.querySelector('h1 [data-count="waiting"]')?.textContent).toBe(
      String(waitingCounts(data).total),
    );
    expect(container.querySelectorAll('[data-comment-row]')).toHaveLength(ownerComments(data).length);
  });
});

describe('Inbox new-report arrival separation (F3 & F4)', () => {
  it('lists unread reports in New reports without inflating waiting-on-you counts', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const unreadDoc = data.documents.find((d) => d.projectId === 'prj_permit')!;
    unreadDoc.lastViewedAt = undefined;
    for (const d of data.documents) {
      if (d.id !== unreadDoc.id) d.lastViewedAt = '2026-12-10T00:00:00.000Z';
    }
    const { container } = inbox(data);
    // Waiting count stays decisions + comments only
    expect(Number(container.querySelector('h1 [data-count="waiting"]')!.textContent)).toBe(
      waitingCounts(data).total,
    );
    // New reports appear separately with blue unread cue
    expect(container.querySelector('[data-count="new-reports"]')?.textContent).toBe('1');
    expect(container.querySelector(`[data-new-report-row="${unreadDoc.id}"]`)).toBeTruthy();

    // Filtering Show -> New reports isolates them
    fireEvent.click(screen.getByRole('combobox', { name: /Show/ }));
    fireEvent.click(screen.getByRole('option', { name: 'New reports' }));
    expect(container.querySelector(`[data-new-report-row="${unreadDoc.id}"]`)).toBeTruthy();
    expect(container.querySelector('[data-decision-row]')).toBeNull();
  });

  it('excludes unread reports in archived projects from the all-projects count (matching Portfolio) and syncs ?show= two-way', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const archivedProject = data.projects.find((p) => p.id !== 'prj_permit')!;
    archivedProject.archivedAt = '2026-12-09T00:00:00.000Z';
    const liveDoc = data.documents.find((d) => d.projectId === 'prj_permit')!;
    const archivedDoc = data.documents.find((d) => d.projectId === archivedProject.id)!;
    for (const d of data.documents) {
      d.lastViewedAt = d.id === liveDoc.id || d.id === archivedDoc.id ? undefined : '2026-12-10T00:00:00.000Z';
    }

    const { container } = inbox(data, '/inbox?show=reports');
    // Only the active project's unread report appears; the archived project's report stays excluded
    expect(container.querySelector('[data-count="new-reports"]')?.textContent).toBe('1');
    expect(container.querySelector(`[data-new-report-row="${liveDoc.id}"]`)).toBeTruthy();
    expect(container.querySelector(`[data-new-report-row="${archivedDoc.id}"]`)).toBeNull();
    expect(container.querySelector('[data-decision-row]')).toBeNull();

    // Switching Show back to All updates URL and reveals decisions
    fireEvent.click(screen.getByRole('combobox', { name: /Show/ }));
    fireEvent.click(screen.getByRole('option', { name: 'All' }));
    expect(container.querySelector('[data-decision-row]')).toBeTruthy();
  });
});
