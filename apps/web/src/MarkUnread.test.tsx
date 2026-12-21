import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type NavigateFunction } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { isReportUnread, libraryReportMark } from './lib/changes';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { useWorkspace, WorkspaceProvider } from './state/workspace';

/**
 * Mark unread: a report the owner opened can be set back to "not opened yet". The blue unread mark
 * returns in the Library and the Inbox's New reports at once, the server is told with
 * DELETE /api/documents/:id/seen, and leaving the reader does not mark it read again.
 */

type FrameSettings = { disableIframePageLoading?: boolean };
const frameSettings = () => (window as { happyDOM?: { settings?: FrameSettings } }).happyDOM?.settings;

/**
 * Report pages render in an iframe. happy-dom would fetch it and fail at teardown
 * ("AsyncTaskManager has been destroyed"); skip loading it. happy-dom still notes each skipped
 * frame on the console ("Iframe page loading is disabled"); that note is expected.
 */
function quietFrames() {
  const settings = frameSettings();
  if (settings) settings.disableIframePageLoading = true;
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  FakeEventSource.instances = [];
  const settings = frameSettings();
  if (settings) settings.disableIframePageLoading = false;
});

type Listener = (ev: { data?: string }) => void;
class FakeEventSource {
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];
  readyState = 1;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, Listener[]>();
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, fn: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  removeEventListener() {}
  close() {}
  emit(type: string, data?: unknown) {
    for (const fn of this.listeners.get(type) ?? [])
      fn({ data: data === undefined ? undefined : JSON.stringify(data) });
  }
}

/** Resolves later, from the test: a request the server is slow to answer. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

type Call = { method: string; url: string };
function stubServer(): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === '/api/workspace') return new Response('{}', { status: 500 });
      if (method !== 'GET') calls.push({ method, url });
      return Response.json({});
    }),
  );
  vi.stubGlobal('EventSource', undefined);
  return calls;
}

const DOC = 'doc_prm_escrow';
const OTHER = 'doc_prm_sched';

/** The sample workspace with the escrow report already opened (read). */
function readData(): WorkspaceData {
  const data = structuredClone(INITIAL_WORKSPACE);
  const doc = data.documents.find((d) => d.id === DOC)!;
  doc.lastViewedAt = '2099-01-01T00:00:00.000Z';
  doc.lastViewedRevision = doc.revisionNumber ?? 1;
  return data;
}

let where = '';
let goTo: NavigateFunction | null = null;
function Where() {
  where = useLocation().pathname;
  goTo = useNavigate();
  return null;
}

/** Shows the escrow report's read state from the live workspace, as Map and Inbox read it. */
function ReadState() {
  const { data } = useWorkspace();
  const doc = data.documents.find((d) => d.id === DOC)!;
  return <div data-read-state={isReportUnread(doc) ? 'unread' : 'read'} />;
}

let api: ReturnType<typeof useWorkspace> | null = null;
function Api() {
  api = useWorkspace();
  return null;
}

function renderApp(entries: string[], data: WorkspaceData, live = false) {
  quietFrames();
  return render(
    <WorkspaceProvider initialData={data} initialConnectionMode="server" enableLiveSync={live}>
      <Api />
      <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
        <Where />
        <ReadState />
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/inbox" element={<NeedsYouPage />} />
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
            <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

const readState = () => document.querySelector('[data-read-state]')!.getAttribute('data-read-state');
const libRow = (id: string) => document.querySelector(`[data-library-item="${id}"]`);
const seenCalls = (calls: Call[], id: string) => calls.filter((c) => c.url === `/api/documents/${id}/seen`);

describe('Mark unread', () => {
  it('libraryReportMark treats a report with both read fields cleared as unread', () => {
    const doc = readData().documents.find((d) => d.id === DOC)!;
    expect(libraryReportMark(doc)).toBeNull();
    const { lastViewedAt: _a, lastViewedRevision: _r, ...cleared } = doc;
    expect(libraryReportMark(cleared)).toBe('unread');
  });

  it('the reader header button marks the report unread, opens the Library, and leaving never re-marks it read', async () => {
    const calls = stubServer();
    renderApp(['/projects/prj_permit/docs', `/projects/prj_permit/docs/${DOC}`], readData());
    expect(readState()).toBe('read');

    const button = document.querySelector<HTMLButtonElement>(`[data-mark-unread="${DOC}"]`)!;
    expect(button).toBeTruthy();
    expect(button.getAttribute('aria-label')).toBe('Mark unread');
    expect(button.getAttribute('title')).toBe('Mark unread');
    // An icon button: the words are in the tooltip, never on the button
    expect(button.textContent).toBe('');
    expect(button.querySelector('svg')).toBeTruthy();
    fireEvent.click(button);

    // On the project Library, with the blue unread mark on the row
    await waitFor(() => expect(where).toBe('/projects/prj_permit/docs'));
    await waitFor(() => expect(libRow(DOC)?.hasAttribute('data-library-unread')).toBe(true));
    expect(readState()).toBe('unread');

    // Told the server once with DELETE; leaving the reader sent no POST /seen for it
    expect(seenCalls(calls, DOC)).toEqual([{ method: 'DELETE', url: `/api/documents/${DOC}/seen` }]);
  });

  it('opened straight from a link (no page to go back to), it lands on the project Library', async () => {
    stubServer();
    renderApp([`/projects/prj_permit/docs/${DOC}`], readData());
    fireEvent.click(document.querySelector(`[data-mark-unread="${DOC}"]`)!);
    await waitFor(() => expect(where).toBe('/projects/prj_permit/docs'));
    expect(readState()).toBe('unread');
  });

  it('after opening a decision panel inside the reader, it still leaves the report (not just the panel)', async () => {
    stubServer();
    const data = readData();
    const dec = data.decisions.find((d) => d.projectId === 'prj_permit')!;
    renderApp([`/projects/prj_permit/docs/${DOC}`], data);
    // The reader adds its own history entry when a decision opens in its panel
    act(() => goTo!(`/projects/prj_permit/docs/${DOC}?decision=${dec.id}`));
    expect(where).toBe(`/projects/prj_permit/docs/${DOC}`);
    fireEvent.click(document.querySelector(`[data-mark-unread="${DOC}"]`)!);
    await waitFor(() => expect(where).toBe('/projects/prj_permit/docs'));
    await waitFor(() => expect(libRow(DOC)?.hasAttribute('data-library-unread')).toBe(true));
    expect(readState()).toBe('unread');
  });

  it('a read report offers Mark unread first in its Library row menu; an unread one does not', async () => {
    const calls = stubServer();
    renderApp(['/projects/prj_permit/docs'], readData());
    expect(libRow(DOC)?.hasAttribute('data-library-unread')).toBe(false);

    fireEvent.click(document.querySelector(`[data-owner-menu="report:${OTHER}"]`)!);
    const unreadNames = within(screen.getByRole('menu'))
      .getAllByRole('menuitem')
      .map((i) => i.textContent);
    expect(unreadNames).not.toContain('Mark unread');
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    fireEvent.click(document.querySelector(`[data-owner-menu="report:${DOC}"]`)!);
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(items[0]!.textContent).toBe('Mark unread');
    fireEvent.click(items[0]!);

    await waitFor(() => expect(libRow(DOC)?.hasAttribute('data-library-unread')).toBe(true));
    expect(readState()).toBe('unread');
    expect(seenCalls(calls, DOC)).toEqual([{ method: 'DELETE', url: `/api/documents/${DOC}/seen` }]);
  });

  it('the report comes back under New reports in the Inbox', async () => {
    stubServer();
    renderApp(['/inbox', `/projects/prj_permit/docs/${DOC}`], readData());
    expect(readState()).toBe('read');
    fireEvent.click(document.querySelector(`[data-mark-unread="${DOC}"]`)!);
    await waitFor(() => expect(where).toBe('/projects/prj_permit/docs'));
    // The Inbox lists it as a new report again
    act(() => goTo!('/inbox'));
    await waitFor(() =>
      expect(document.querySelector(`[data-new-report-row="${DOC}"]`)).toBeTruthy(),
    );
  });

  it('the Map shows the blue unread mark on the report again', async () => {
    stubServer();
    renderApp([`/projects/prj_permit/docs/${DOC}`], readData());
    const mapMark = () =>
      document.querySelector(`[data-plan-row="doc:${DOC}"] [data-unread-mark], [data-plan-thing="doc:${DOC}"] [data-unread-mark]`);
    // Read: the Map shows the report without the mark
    act(() => goTo!('/projects/prj_permit'));
    expect(document.querySelector(`[data-plan-row="doc:${DOC}"], [data-plan-thing="doc:${DOC}"]`)).toBeTruthy();
    expect(mapMark()).toBeNull();
    act(() => goTo!(`/projects/prj_permit/docs/${DOC}`));
    fireEvent.click(document.querySelector(`[data-mark-unread="${DOC}"]`)!);
    await waitFor(() => expect(where).toBe('/projects/prj_permit/docs'));
    act(() => goTo!('/projects/prj_permit'));
    await waitFor(() => expect(mapMark()).toBeTruthy());
  });

  it('in sample (local) mode it changes the screen only and sends nothing', async () => {
    const calls = stubServer();
    quietFrames();
    render(
      <WorkspaceProvider initialData={readData()}>
        <MemoryRouter initialEntries={[`/projects/prj_permit/docs/${DOC}`]}>
          <ReadState />
          <Routes>
            <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
            <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    fireEvent.click(document.querySelector(`[data-mark-unread="${DOC}"]`)!);
    await waitFor(() => expect(readState()).toBe('unread'));
    expect(seenCalls(calls, DOC)).toEqual([]);
  });

  it('leaving the reader normally marks the report read (the baseline the cases below suppress)', async () => {
    const calls = stubServer();
    const data = readData();
    delete data.documents.find((d) => d.id === DOC)!.lastViewedAt;
    delete data.documents.find((d) => d.id === DOC)!.lastViewedRevision;
    renderApp([`/projects/prj_permit/docs/${DOC}`], data);
    act(() => goTo!('/projects/prj_permit/docs'));
    await waitFor(() =>
      expect(seenCalls(calls, DOC)).toEqual([{ method: 'POST', url: `/api/documents/${DOC}/seen` }]),
    );
  });
});

describe('Mark unread: request order and failures', () => {
  /** A server that records when each read-state request arrives and when it is answered. */
  function stubOrderedServer(answer: (method: string) => Promise<Response> | Response) {
    const log: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url === '/api/workspace') return new Response('{}', { status: 500 });
        if (url !== `/api/documents/${DOC}/seen`) return Response.json({});
        if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
        log.push(`${method} sent`);
        const res = await answer(method);
        log.push(`${method} answered`);
        return res;
      }),
    );
    vi.stubGlobal('EventSource', undefined);
    return log;
  }

  it('a slow "opened" request is answered before Mark unread is sent, so it cannot overwrite it', async () => {
    const slowPost = deferred<Response>();
    const log = stubOrderedServer((method) =>
      method === 'POST' ? slowPost.promise : Response.json({}),
    );
    renderApp(['/projects/prj_permit/docs'], readData());

    act(() => api!.markDocumentViewed(DOC));
    await waitFor(() => expect(log).toEqual(['POST sent']));
    act(() => api!.markDocumentUnread(DOC));
    expect(readState()).toBe('unread');
    // DELETE waits while the slow POST is still on its way
    await new Promise((r) => setTimeout(r, 20));
    expect(log).toEqual(['POST sent']);

    slowPost.resolve(Response.json({}));
    await waitFor(() =>
      expect(log).toEqual(['POST sent', 'POST answered', 'DELETE sent', 'DELETE answered']),
    );
    // The late POST answer did not bring the read state back on screen
    expect(readState()).toBe('unread');
  });

  it('an "opened" request still waiting its turn is cancelled by a newer Mark unread', async () => {
    const firstDelete = deferred<Response>();
    let deletes = 0;
    const log = stubOrderedServer((method) =>
      method === 'DELETE' && ++deletes === 1 ? firstDelete.promise : Response.json({}),
    );
    renderApp(['/projects/prj_permit/docs'], readData());

    act(() => api!.markDocumentUnread(DOC));
    await waitFor(() => expect(log).toEqual(['DELETE sent']));
    act(() => {
      api!.markDocumentViewed(DOC); // queued behind the first DELETE
      api!.markDocumentUnread(DOC); // supersedes it before it is sent
    });
    firstDelete.resolve(Response.json({}));
    await waitFor(() =>
      expect(log).toEqual(['DELETE sent', 'DELETE answered', 'DELETE sent', 'DELETE answered']),
    );
    expect(log).not.toContain('POST sent');
    expect(readState()).toBe('unread');
  });

  it('an "opened" request leaves at once, even while an earlier one is still on its way', async () => {
    const slowPost = deferred<Response>();
    let posts = 0;
    const log = stubOrderedServer((method) =>
      method === 'POST' && ++posts === 1 ? slowPost.promise : Response.json({}),
    );
    renderApp(['/projects/prj_permit/docs'], readData());
    act(() => api!.markDocumentViewed(DOC));
    act(() => api!.markDocumentViewed(DOC));
    // Both sent in the same call that made them (as on a closing tab), not queued
    expect(log).toEqual(['POST sent', 'POST sent']);
    slowPost.resolve(Response.json({}));
  });

  it.each([500, 501])('a %i answer to Mark unread puts the report back as read and says so', async (status) => {
    stubOrderedServer((method) =>
      method === 'DELETE' ? new Response('{}', { status }) : Response.json({}),
    );
    const data = readData();
    const before = data.documents.find((d) => d.id === DOC)!;
    renderApp(['/projects/prj_permit/docs'], data);

    act(() => api!.markDocumentUnread(DOC));
    expect(readState()).toBe('unread');
    await waitFor(() => expect(readState()).toBe('read'));
    const after = api!.data.documents.find((d) => d.id === DOC)!;
    expect(after.lastViewedAt).toBe(before.lastViewedAt);
    expect(after.lastViewedRevision).toBe(before.lastViewedRevision);
    await waitFor(() =>
      expect(document.body.textContent).toContain('Could not mark unread'),
    );
  });

  it('a network failure on Mark unread puts the report back as read', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/workspace') return new Response('{}', { status: 500 });
        if (init?.method === 'DELETE') throw new TypeError('Failed to fetch');
        return Response.json({});
      }),
    );
    vi.stubGlobal('EventSource', undefined);
    renderApp(['/projects/prj_permit/docs'], readData());
    act(() => api!.markDocumentUnread(DOC));
    expect(readState()).toBe('unread');
    await waitFor(() => expect(readState()).toBe('read'));
  });

  it('a failure on an older Mark unread does not undo a newer read-state change', async () => {
    const firstDelete = deferred<Response>();
    let deletes = 0;
    stubOrderedServer((method) =>
      method === 'DELETE' && ++deletes === 1 ? firstDelete.promise : Response.json({}),
    );
    renderApp(['/projects/prj_permit/docs'], readData());
    act(() => api!.markDocumentUnread(DOC));
    act(() => api!.markDocumentUnread(DOC));
    firstDelete.resolve(new Response('{}', { status: 500 }));
    await new Promise((r) => setTimeout(r, 30));
    expect(readState()).toBe('unread');
  });

  it('two consecutive failed Mark unread calls still restore the original read state', async () => {
    const firstDelete = deferred<Response>();
    const secondDelete = deferred<Response>();
    let deletes = 0;
    stubOrderedServer((method) => {
      if (method !== 'DELETE') return Response.json({});
      deletes += 1;
      return deletes === 1 ? firstDelete.promise : secondDelete.promise;
    });
    const data = readData();
    const before = data.documents.find((d) => d.id === DOC)!;
    renderApp(['/projects/prj_permit/docs'], data);
    act(() => api!.markDocumentUnread(DOC));
    act(() => api!.markDocumentUnread(DOC));
    expect(readState()).toBe('unread');
    firstDelete.resolve(new Response('{}', { status: 500 }));
    await new Promise((r) => setTimeout(r, 20));
    expect(readState()).toBe('unread');
    secondDelete.resolve(new Response('{}', { status: 500 }));
    await waitFor(() => expect(readState()).toBe('read'));
    const after = api!.data.documents.find((d) => d.id === DOC)!;
    expect(after.lastViewedAt).toBe(before.lastViewedAt);
    expect(after.lastViewedRevision).toBe(before.lastViewedRevision);
  });

  it('a succeeded DELETE clears rollback state so a subsequent failed DELETE never restores read', async () => {
    const firstDelete = deferred<Response>();
    const secondDelete = deferred<Response>();
    let deletes = 0;
    stubOrderedServer((method) => {
      if (method !== 'DELETE') return Response.json({});
      deletes += 1;
      return deletes === 1 ? firstDelete.promise : secondDelete.promise;
    });
    renderApp(['/projects/prj_permit/docs'], readData());
    act(() => api!.markDocumentUnread(DOC));
    act(() => api!.markDocumentUnread(DOC));
    firstDelete.resolve(Response.json({}));
    await new Promise((r) => setTimeout(r, 20));
    secondDelete.resolve(new Response('{}', { status: 500 }));
    await new Promise((r) => setTimeout(r, 20));
    expect(readState()).toBe('unread');
  });

  it('a failed local Mark unread never rolls back over a newer remote SSE unread notification', async () => {
    const failedDelete = deferred<Response>();
    let serverData = readData();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url === '/api/workspace') return Response.json(serverData);
        if (method === 'DELETE') return failedDelete.promise;
        return Response.json({});
      }),
    );
    vi.stubGlobal('EventSource', FakeEventSource);
    renderApp(['/projects/prj_permit/docs'], readData(), true);
    await waitFor(() => expect(FakeEventSource.instances.length).toBeGreaterThan(0));

    act(() => api!.markDocumentUnread(DOC));
    expect(readState()).toBe('unread');

    // Another tab marks the same report unread on the server and broadcasts SSE before our DELETE fails
    serverData = structuredClone(serverData);
    const remoteDoc = serverData.documents.find((d) => d.id === DOC)!;
    delete remoteDoc.lastViewedAt;
    delete remoteDoc.lastViewedRevision;
    act(() => {
      for (const es of FakeEventSource.instances)
        es.emit('workspace_updated', {
          reason: 'document_read_state_updated',
          projectId: 'prj_permit',
          entityId: DOC,
        });
    });

    failedDelete.resolve(new Response('{}', { status: 500 }));
    await new Promise((r) => setTimeout(r, 30));
    expect(readState()).toBe('unread');
  });
});

describe('Mark unread from elsewhere while the reader is open', () => {
  it('a live update marking the report unread stops this page from marking it read when left or closed', async () => {
    let serverData = readData();
    const calls: Call[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url === '/api/workspace') return Response.json(serverData);
        if (method !== 'GET') calls.push({ method, url });
        return Response.json({});
      }),
    );
    vi.stubGlobal('EventSource', FakeEventSource);
    renderApp([`/projects/prj_permit/docs/${DOC}`], readData(), true);
    expect(readState()).toBe('read');
    await waitFor(() => expect(FakeEventSource.instances.length).toBeGreaterThan(0));

    // Another tab chose Mark unread: the server holds it unread and tells every open page
    serverData = structuredClone(serverData);
    const doc = serverData.documents.find((d) => d.id === DOC)!;
    delete doc.lastViewedAt;
    delete doc.lastViewedRevision;
    act(() => {
      for (const es of FakeEventSource.instances)
        es.emit('workspace_updated', {
          reason: 'document_read_state_updated',
          projectId: 'prj_permit',
          entityId: DOC,
        });
    });
    await waitFor(() => expect(readState()).toBe('unread'));

    // Closing the tab (pagehide) and leaving the page send nothing that marks it read
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    act(() => goTo!('/projects/prj_permit/docs'));
    await new Promise((r) => setTimeout(r, 30));
    expect(seenCalls(calls, DOC).filter((c) => c.method === 'POST')).toEqual([]);
    expect(readState()).toBe('unread');
  });

  it('suppresses pagehide POST even when the report was initially unread and pagehide fires before refresh resolves', async () => {
    const unreadInitial = readData();
    const initDoc = unreadInitial.documents.find((d) => d.id === DOC)!;
    delete initDoc.lastViewedAt;
    delete initDoc.lastViewedRevision;

    let refreshCount = 0;
    const delayedRefresh = deferred<Response>();
    const calls: Call[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url === '/api/workspace') {
          refreshCount += 1;
          return refreshCount === 1 ? Response.json(unreadInitial) : delayedRefresh.promise;
        }
        if (method !== 'GET') calls.push({ method, url });
        return Response.json({});
      }),
    );
    vi.stubGlobal('EventSource', FakeEventSource);
    renderApp([`/projects/prj_permit/docs/${DOC}`], unreadInitial, true);
    await waitFor(() => expect(FakeEventSource.instances.length).toBeGreaterThan(0));

    // Remote SSE arrives, and pagehide fires immediately before /api/workspace refresh completes
    act(() => {
      for (const es of FakeEventSource.instances)
        es.emit('workspace_updated', {
          reason: 'document_read_state_updated',
          projectId: 'prj_permit',
          entityId: DOC,
        });
      window.dispatchEvent(new Event('pagehide'));
    });
    act(() => goTo!('/projects/prj_permit/docs'));
    delayedRefresh.resolve(Response.json(unreadInitial));
    await new Promise((r) => setTimeout(r, 30));
    expect(seenCalls(calls, DOC).filter((c) => c.method === 'POST')).toEqual([]);
    expect(readState()).toBe('unread');
  });
});
