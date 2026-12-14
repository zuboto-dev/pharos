import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import { hashReportHtml, type WorkspaceData } from '@pharos/schema';
import { DecisionDetailsBody } from './components/DecisionDetails';
import { FilePreviewDrawer } from './components/FilePreviewDrawer';
import { FindBox } from './components/FindBox';
import { HtmlReportFrame } from './components/HtmlReportFrame';
import { LibraryReports } from './components/LibraryViews';
import { isBoardReport, listBoards, parseBoardFromDocument } from './components/map/views/board/board';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { WorkspaceProvider, useWorkspace } from './state/workspace';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

function makeSlimWorkspace(): WorkspaceData {
  const base = structuredClone(INITIAL_WORKSPACE);
  const fullHtml =
    '<main class="page pharos-editorial"><h1>Audit</h1><section data-section="Hidden Signal"><svg viewBox="0 0 120 40"><rect width="120" height="40"/></svg><p>Special quasar calibration token inside report prose.</p></section></main>';
  base.documents = base.documents.map((doc, idx) =>
    idx === 0
      ? {
          ...doc,
          html: '',
          htmlOmitted: true,
          htmlHash: hashReportHtml(fullHtml),
          sectionTitles: ['Hidden Signal', 'Budget Comparison'],
        }
      : doc,
  );
  return base;
}

describe('Slim workspace hydration, FindBox /api/search integration & file delete confirmation', () => {
  it('wires FindBox (Cmd+K) to GET /api/search for full-text report prose and comments with highlighted snippets', async () => {
    const data = makeSlimWorkspace();
    const targetDoc = data.documents[0]!;
    const targetTask = data.items[0]!;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/search')) {
        return new Response(
          JSON.stringify({
            query: 'quasar',
            total: 2,
            limit: 40,
            results: [
              {
                kind: 'document',
                id: targetDoc.id,
                projectId: targetDoc.projectId,
                projectName: data.projects.find((p) => p.id === targetDoc.projectId)?.name ?? 'Project',
                title: targetDoc.title,
                snippet: '…Special quasar calibration token inside report prose…',
                score: 52,
                archived: false,
                updatedAt: targetDoc.updatedAt,
                routeHint: `/projects/${targetDoc.projectId}/docs/${targetDoc.id}`,
              },
              {
                kind: 'item',
                id: targetTask.id,
                projectId: targetTask.projectId,
                projectName: data.projects.find((p) => p.id === targetTask.projectId)?.name ?? 'Project',
                title: targetTask.title,
                snippet: 'Comment: verify quasar reading before sign-off',
                score: 40,
                archived: false,
                updatedAt: targetTask.updatedAt,
                routeHint: `/projects/${targetTask.projectId}`,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter>
        <WorkspaceProvider initialData={data} initialConnectionMode="server">
          <FindBox context={{}} onClose={() => undefined} onCopied={() => undefined} />
        </WorkspaceProvider>
      </MemoryRouter>,
    );

    // Report sections remain immediately searchable even when doc.html is omitted in slim mode
    const searchInput = screen.getByRole('combobox');
    fireEvent.change(searchInput, { target: { value: 'Hidden Signal' } });
    expect(document.querySelector(`[data-finder-row="section:${targetDoc.id}#Hidden Signal"]`)).not.toBeNull();

    // Full-text report body & comment query hits GET /api/search and renders highlighted snippets
    fireEvent.change(searchInput, { target: { value: 'quasar' } });

    await waitFor(
      () => {
        expect(fetchMock).toHaveBeenCalledWith(
          expect.stringMatching(/^\/api\/search\?.*q=quasar/),
          expect.anything(),
        );
        expect(document.querySelector(`[data-finder-row="report:${targetDoc.id}"]`)).not.toBeNull();
        expect(document.querySelector(`[data-finder-row="task:${targetTask.id}"]`)).not.toBeNull();
      },
      { timeout: 1500 },
    );

    const snippets = [...document.querySelectorAll('[data-finder-snippet]')].map(
      (el) => el.textContent ?? '',
    );
    expect(snippets.some((s) => s.includes('quasar calibration token'))).toBe(true);
    expect(snippets.some((s) => s.includes('verify quasar reading'))).toBe(true);
    // Highlight mark applied to matched query term inside snippet
    const hitMarks = [...document.querySelectorAll('[data-finder-snippet] mark[data-hit]')].map((el) =>
      (el.textContent ?? '').toLowerCase(),
    );
    expect(hitMarks).toContain('quasar');
  });

  it('hydrates slim linked report HTML on demand via GET /api/documents/:id when DecisionDetails opens', async () => {
    const data = makeSlimWorkspace();
    const doc = data.documents[0]!;
    const decision = {
      ...(data.decisions.find((d) => d.documentId === doc.id) ?? data.decisions[0]!),
      documentId: doc.id,
      projectId: doc.projectId,
      sourceFileIds: [],
    };
    data.decisions = [decision];

    const fullHtml =
      '<main class="page pharos-editorial"><h1>Hydrated</h1><svg viewBox="0 0 360 180"><rect width="360" height="180"/></svg></main>';
    doc.htmlHash = hashReportHtml(fullHtml);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `/api/documents/${encodeURIComponent(doc.id)}`) {
        return new Response(
          JSON.stringify({
            document: {
              ...doc,
              html: fullHtml,
              htmlOmitted: undefined,
              htmlHash: hashReportHtml(fullHtml),
              sectionTitles: ['Hidden Signal'],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter>
        <WorkspaceProvider initialData={data} initialConnectionMode="server">
          <DecisionDetailsBody decision={decision} onClose={() => undefined} />
        </WorkspaceProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/documents/${encodeURIComponent(doc.id)}`,
        expect.anything(),
      );
      expect(document.querySelector('[data-details-picture="report"]')).not.toBeNull();
    });
  });

  it('confirms before sending DELETE /api/files/:id?confirm=1 from FilePreviewDrawer', async () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const targetFile = data.files[0]!;
    const calls: Array<{ method: string; url: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ method, url });
      if (method === 'DELETE' && url === `/api/files/${encodeURIComponent(targetFile.id)}?confirm=1`) {
        return new Response(
          JSON.stringify({ deletedFileId: targetFile.id, projectId: targetFile.projectId }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/workspace') {
        return new Response(
          JSON.stringify({ ...data, files: data.files.filter((f) => f.id !== targetFile.id) }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    function Harness() {
      const { openFilePreview, data: ws } = useWorkspace();
      return (
        <>
          <button type="button" onClick={() => openFilePreview(targetFile.id)}>
            Open preview
          </button>
          <span data-file-count="">{ws.files.length}</span>
          <FilePreviewDrawer />
        </>
      );
    }

    render(
      <MemoryRouter>
        <Routes>
          <Route
            path="*"
            element={
              <WorkspaceProvider initialData={data} initialConnectionMode="server">
                <Harness />
              </WorkspaceProvider>
            }
          />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByText('Open preview'));
    const delBtn = document.querySelector(`[data-file-delete="${targetFile.id}"]`) as HTMLButtonElement;
    expect(delBtn).not.toBeNull();
    fireEvent.click(delBtn);

    // Confirmation dialog opens; no DELETE sent yet
    const confirmGo = document.querySelector('[data-delete-go]') as HTMLButtonElement;
    expect(confirmGo).not.toBeNull();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);

    await act(async () => {
      fireEvent.click(confirmGo);
    });

    await waitFor(() => {
      expect(calls).toContainEqual({
        method: 'DELETE',
        url: `/api/files/${encodeURIComponent(targetFile.id)}?confirm=1`,
      });
    });
  });

  it('keeps server-mode HtmlReportFrame visible when doc.html hydrates after iframe load', async () => {
    const data = makeSlimWorkspace();
    const doc = data.documents[0]!;
    const fullHtml = '<main class="page pharos-editorial"><h1>Loaded Report</h1></main>';
    const stableHash = hashReportHtml(fullHtml);
    doc.htmlHash = stableHash;

    const { rerender } = render(
      <MemoryRouter>
        <WorkspaceProvider initialData={data} initialConnectionMode="server">
          <HtmlReportFrame
            html=""
            htmlHash={stableHash}
            title={doc.title}
            projectId={doc.projectId}
            documentId={doc.id}
          />
        </WorkspaceProvider>
      </MemoryRouter>,
    );

    const iframe = document.querySelector('iframe') as HTMLIFrameElement;
    expect(iframe).not.toBeNull();
    fireEvent.load(iframe);
    expect(iframe.style.opacity).toBe('1');

    // Hydrating doc.html while htmlHash (iframe src) stays identical must NOT reset opacity to 0
    rerender(
      <MemoryRouter>
        <WorkspaceProvider initialData={data} initialConnectionMode="server">
          <HtmlReportFrame
            html={fullHtml}
            htmlHash={stableHash}
            title={doc.title}
            projectId={doc.projectId}
            documentId={doc.id}
          />
        </WorkspaceProvider>
      </MemoryRouter>,
    );

    expect(iframe.style.opacity).toBe('1');
  });

  it('rejects stale loadDocumentHtml responses when a newer SSE revision arrived in flight', async () => {
    const data = makeSlimWorkspace();
    const doc = data.documents[0]!;
    const oldHtml = '<main><h1>Version 1</h1></main>';
    const newHtml = '<main><h1>Version 2</h1></main>';
    const oldHash = hashReportHtml(oldHtml);
    const newHash = hashReportHtml(newHtml);
    doc.html = '';
    doc.htmlOmitted = true;
    doc.htmlHash = oldHash;
    doc.updatedAt = '2026-12-14T10:00:00.000Z';

    let resolveStaleDoc!: (res: Response) => void;
    const staleDocPromise = new Promise<Response>((resolve) => {
      resolveStaleDoc = resolve;
    });

    let docFetchCount = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `/api/documents/${encodeURIComponent(doc.id)}`) {
        docFetchCount += 1;
        if (docFetchCount === 1) return staleDocPromise;
        // Second fetch (automatic stale retry) returns the fresh v2 HTML
        return Promise.resolve(
          new Response(
            JSON.stringify({
              document: {
                ...doc,
                html: newHtml,
                htmlOmitted: undefined,
                htmlHash: newHash,
                updatedAt: '2026-12-14T10:05:00.000Z',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url === '/api/workspace') {
        const newer = structuredClone(data);
        newer.documents[0] = {
          ...doc,
          html: '',
          htmlOmitted: true,
          htmlHash: newHash,
          updatedAt: '2026-12-14T10:05:00.000Z',
        };
        return Promise.resolve(
          new Response(JSON.stringify(newer), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(new Response('{}', { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    let api!: ReturnType<typeof useWorkspace>;
    function Probe() {
      api = useWorkspace();
      const cur = api.getDocument(doc.id);
      return <span data-probe-html={cur?.html ?? ''} data-probe-hash={cur?.htmlHash ?? ''} />;
    }

    render(
      <MemoryRouter>
        <WorkspaceProvider initialData={data} initialConnectionMode="server">
          <Probe />
        </WorkspaceProvider>
      </MemoryRouter>,
    );

    // Start hydration for v1, then let a newer v2 SSE refresh land before v1 resolves
    const loadPromise = api.loadDocumentHtml(doc.id);
    await act(async () => {
      await api.refreshWorkspace();
    });
    await act(async () => {
      resolveStaleDoc(
        new Response(
          JSON.stringify({
            document: {
              ...doc,
              html: oldHtml,
              htmlOmitted: undefined,
              htmlHash: oldHash,
              updatedAt: '2026-12-14T10:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      await loadPromise;
    });

    const probe = document.querySelector('[data-probe-hash]')!;
    expect(probe.getAttribute('data-probe-hash')).toBe(newHash);
    // Automatic retry hydrated v2 HTML instead of overwriting with stale v1 or leaving preview blank
    expect(probe.getAttribute('data-probe-html')).toBe(newHtml);
    expect(docFetchCount).toBe(2);
  });

  it('bounds hydrated document HTML in both cache and React state at <= 24 entries even across concurrent loads', async () => {
    const base = structuredClone(INITIAL_WORKSPACE);
    const template = base.documents[0]!;
    base.documents = Array.from({ length: 30 }, (_, idx) => {
      const html = `<main><h1>Doc ${idx}</h1></main>`;
      return {
        ...template,
        id: `doc_cap_${idx}`,
        title: `Doc ${idx}`,
        html: '',
        htmlOmitted: true,
        htmlHash: hashReportHtml(html),
        updatedAt: '2026-12-14T10:00:00.000Z',
      };
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const m = /^\/api\/documents\/(doc_cap_\d+)$/.exec(url);
      if (m) {
        const id = m[1]!;
        const idx = id.replace('doc_cap_', '');
        const html = `<main><h1>Doc ${idx}</h1></main>`;
        return new Response(
          JSON.stringify({
            document: {
              ...base.documents.find((d) => d.id === id)!,
              html,
              htmlOmitted: undefined,
              htmlHash: hashReportHtml(html),
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    let api!: ReturnType<typeof useWorkspace>;
    function Probe() {
      api = useWorkspace();
      const loadedCount = api.data.documents.filter((d) => !d.htmlOmitted && d.html.length > 0).length;
      return <span data-loaded-count={String(loadedCount)} />;
    }

    render(
      <MemoryRouter>
        <WorkspaceProvider initialData={base} initialConnectionMode="server">
          <Probe />
        </WorkspaceProvider>
      </MemoryRouter>,
    );

    // Load 5 concurrently first, then the remaining 25 in batches
    await act(async () => {
      await Promise.all([0, 1, 2, 3, 4].map((i) => api.loadDocumentHtml(`doc_cap_${i}`)));
    });
    expect(document.querySelector('[data-loaded-count]')?.getAttribute('data-loaded-count')).toBe('5');

    await act(async () => {
      for (let i = 5; i < 30; i++) {
        await api.loadDocumentHtml(`doc_cap_${i}`);
      }
    });
    expect(Number(document.querySelector('[data-loaded-count]')?.getAttribute('data-loaded-count'))).toBeLessThanOrEqual(24);
  });

  it('discovers and parses slim boards via hasBoard + boardJson even when full HTML is omitted', () => {
    const data = makeSlimWorkspace();
    const base = data.documents[0]!;
    const slimBoardDoc = {
      ...base,
      id: 'doc_slim_board',
      kind: 'report' as const,
      title: 'Slim Embedded Board',
      html: '',
      htmlOmitted: true,
      hasBoard: true,
      boardJson: JSON.stringify({
        title: 'Embedded Goal Board',
        by: 'Codex',
        nodes: [{ id: 'g', label: 'Launch', kind: 'goal' }],
        edges: [],
      }),
    };
    expect(isBoardReport(slimBoardDoc)).toBe(true);
    const parsed = parseBoardFromDocument(slimBoardDoc);
    expect(parsed?.ok).toBe(true);
    if (parsed?.ok) {
      expect(parsed.board.by).toBe('Codex');
      expect(parsed.board.nodes).toHaveLength(1);
    }
    const boards = listBoards({ documents: [slimBoardDoc] });
    expect(boards).toHaveLength(1);
    expect(boards[0]?.by).toBe('Codex');
  });

  it('retries stale hydration and preserves <= 24 React cap when refresh and stale response land in the same act() batch', async () => {
    const base = structuredClone(INITIAL_WORKSPACE);
    const template = base.documents[0]!;
    const v1Html = '<main><h1>Target V1</h1></main>';
    const v2Html = '<main><h1>Target V2</h1></main>';
    const v1Hash = hashReportHtml(v1Html);
    const v2Hash = hashReportHtml(v2Html);

    // 24 pre-hydrated docs + 1 slim target doc (index 24)
    base.documents = Array.from({ length: 25 }, (_, idx) => {
      if (idx < 24) {
        const html = `<main><h1>Cached ${idx}</h1></main>`;
        return {
          ...template,
          id: `doc_batch_${idx}`,
          title: `Cached ${idx}`,
          html,
          htmlOmitted: undefined,
          htmlHash: hashReportHtml(html),
          updatedAt: '2026-12-14T10:00:00.000Z',
        };
      }
      return {
        ...template,
        id: 'doc_batch_target',
        title: 'Target Doc',
        html: '',
        htmlOmitted: true,
        htmlHash: v1Hash,
        updatedAt: '2026-12-14T10:00:00.000Z',
      };
    });

    let resolveStale!: (res: Response) => void;
    const stalePromise = new Promise<Response>((resolve) => {
      resolveStale = resolve;
    });
    let targetFetches = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/workspace') {
          const newer = structuredClone(base);
          newer.documents = newer.documents.map((d) =>
            d.id === 'doc_batch_target'
              ? { ...d, html: '', htmlOmitted: true, htmlHash: v2Hash, updatedAt: '2026-12-14T10:05:00.000Z' }
              : { ...d, html: '', htmlOmitted: true },
          );
          return Promise.resolve(
            new Response(JSON.stringify(newer), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        if (url === '/api/documents/doc_batch_target') {
          targetFetches += 1;
          if (targetFetches === 1) return stalePromise;
          return Promise.resolve(
            new Response(
              JSON.stringify({
                document: {
                  ...base.documents[24]!,
                  html: v2Html,
                  htmlOmitted: undefined,
                  htmlHash: v2Hash,
                  updatedAt: '2026-12-14T10:05:00.000Z',
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        return Promise.resolve(new Response('{}', { status: 200 }));
      }),
    );

    let api!: ReturnType<typeof useWorkspace>;
    function Probe() {
      api = useWorkspace();
      const target = api.getDocument('doc_batch_target');
      const loadedCount = api.data.documents.filter((d) => !d.htmlOmitted && d.html.length > 0).length;
      return (
        <span
          data-batch-target-html={target?.html ?? ''}
          data-batch-loaded-count={String(loadedCount)}
        />
      );
    }

    render(
      <MemoryRouter>
        <WorkspaceProvider initialData={base} initialConnectionMode="server">
          <Probe />
        </WorkspaceProvider>
      </MemoryRouter>,
    );

    // Run BOTH refreshWorkspace() AND stale response resolution inside ONE single act() batch
    let returnedHtml: string | null = null;
    await act(async () => {
      const loadP = api.loadDocumentHtml('doc_batch_target');
      await api.refreshWorkspace();
      resolveStale(
        new Response(
          JSON.stringify({
            document: {
              ...base.documents[24]!,
              html: v1Html,
              htmlOmitted: undefined,
              htmlHash: v1Hash,
              updatedAt: '2026-12-14T10:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      returnedHtml = await loadP;
    });

    expect(targetFetches).toBe(2);
    expect(returnedHtml).toBe(v2Html);
    const probe = document.querySelector('[data-batch-target-html]')!;
    expect(probe.getAttribute('data-batch-target-html')).toBe(v2Html);
    expect(Number(probe.getAttribute('data-batch-loaded-count'))).toBeLessThanOrEqual(24);
  });

  it('does not loop refetches when > 24 ReportMedia previews are visible simultaneously', async () => {
    const base = structuredClone(INITIAL_WORKSPACE);
    const project = base.projects[0]!;
    const template = base.documents[0]!;
    base.documents = Array.from({ length: 26 }, (_, idx) => {
      const html = `<main><svg viewBox="0 0 80 40"><rect width="80" height="40"/></svg><p>Preview ${idx}</p></main>`;
      return {
        ...template,
        id: `doc_vis_${idx}`,
        projectId: project.id,
        title: `Visible Report ${idx}`,
        html: '',
        htmlOmitted: true,
        htmlHash: hashReportHtml(html),
        updatedAt: '2026-12-14T10:00:00.000Z',
      };
    });

    // Simulate all 26 previews intersecting the viewport simultaneously
    class ImmediateIntersectionObserver {
      private cb: IntersectionObserverCallback;
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb;
      }
      observe(target: Element) {
        this.cb(
          [{ isIntersecting: true, target } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver,
        );
      }
      disconnect() {}
      unobserve() {}
      takeRecords() {
        return [];
      }
      root = null;
      rootMargin = '';
      thresholds = [0];
    }
    vi.stubGlobal('IntersectionObserver', ImmediateIntersectionObserver);

    let fetchCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const m = /^\/api\/documents\/(doc_vis_\d+)$/.exec(url);
        if (m) {
          fetchCount += 1;
          const id = m[1]!;
          const idx = id.replace('doc_vis_', '');
          const html = `<main><svg viewBox="0 0 80 40"><rect width="80" height="40"/></svg><p>Preview ${idx}</p></main>`;
          return new Response(
            JSON.stringify({
              document: {
                ...base.documents.find((d) => d.id === id)!,
                html,
                htmlOmitted: undefined,
                htmlHash: hashReportHtml(html),
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 200 });
      }),
    );

    let loadedCount = 0;
    function GalleryHarness() {
      const { data } = useWorkspace();
      loadedCount = data.documents.filter((d) => !d.htmlOmitted && d.html.length > 0).length;
      return <LibraryReports view="media" docs={data.documents} project={project} />;
    }

    render(
      <MemoryRouter>
        <WorkspaceProvider initialData={base} initialConnectionMode="server">
          <GalleryHarness />
        </WorkspaceProvider>
      </MemoryRouter>,
    );

    // Wait for all 26 initial hydrations to settle, then allow extra ticks to ensure no eviction loop
    await waitFor(() => {
      expect(fetchCount).toBe(26);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(fetchCount).toBe(26);
    expect(loadedCount).toBeLessThanOrEqual(24);
  });

  it('preserves newer hydrated v2 HTML when an older in-flight /api/workspace v1 snapshot resolves afterwards', async () => {
    const base = makeSlimWorkspace();
    const doc = base.documents[0]!;
    const v1Html = '<main><h1>Old V1</h1></main>';
    const v2Html = '<main><h1>Fresh V2</h1></main>';
    const v1Hash = hashReportHtml(v1Html);
    const v2Hash = hashReportHtml(v2Html);
    doc.html = '';
    doc.htmlOmitted = true;
    doc.htmlHash = v1Hash;
    doc.updatedAt = '2026-12-14T10:00:00.000Z';
    doc.hasBoard = true;
    doc.boardJson = JSON.stringify({ title: 'Stale Board', nodes: [], edges: [] });

    let resolveOldWorkspace!: (res: Response) => void;
    const oldWorkspacePromise = new Promise<Response>((resolve) => {
      resolveOldWorkspace = resolve;
    });

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/workspace') return oldWorkspacePromise;
        if (url === `/api/documents/${encodeURIComponent(doc.id)}`) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                document: {
                  ...doc,
                  html: v2Html,
                  htmlOmitted: undefined,
                  htmlHash: v2Hash,
                  updatedAt: '2026-12-14T10:05:00.000Z',
                  hasBoard: undefined,
                  boardJson: undefined,
                  sectionTitles: ['Fresh Section'],
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        return Promise.resolve(new Response('{}', { status: 200 }));
      }),
    );

    let api!: ReturnType<typeof useWorkspace>;
    function Probe() {
      api = useWorkspace();
      const cur = api.getDocument(doc.id);
      return (
        <span
          data-rev-html={cur?.html ?? ''}
          data-rev-hash={cur?.htmlHash ?? ''}
          data-rev-updated={cur?.updatedAt ?? ''}
          data-rev-has-board={String(Boolean(cur?.hasBoard))}
          data-rev-board-json={cur?.boardJson ?? ''}
        />
      );
    }

    render(
      <MemoryRouter>
        <WorkspaceProvider initialData={base} initialConnectionMode="server">
          <Probe />
        </WorkspaceProvider>
      </MemoryRouter>,
    );

    await act(async () => {
      // 1. Start older workspace refresh (v1 with stale board metadata)
      const refreshP = api.refreshWorkspace();
      // 2. Newer hydration (v2 with board removed) completes first
      const hydrated = await api.loadDocumentHtml(doc.id);
      expect(hydrated).toBe(v2Html);
      // 3. Earlier stale workspace snapshot (v1 slim) resolves afterwards
      resolveOldWorkspace(
        new Response(JSON.stringify(base), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await refreshP;
    });

    const probe = document.querySelector('[data-rev-html]')!;
    expect(probe.getAttribute('data-rev-html')).toBe(v2Html);
    expect(probe.getAttribute('data-rev-hash')).toBe(v2Hash);
    expect(probe.getAttribute('data-rev-updated')).toBe('2026-12-14T10:05:00.000Z');
    expect(probe.getAttribute('data-rev-has-board')).toBe('false');
    expect(probe.getAttribute('data-rev-board-json')).toBe('');

    // Also verify all 4 optional metadata fields (htmlHash, sectionTitles, hasBoard, boardJson)
    // clear cleanly when omitted on a newer hydration + subsequent stale workspace snapshot.
    const base2 = makeSlimWorkspace();
    const doc2 = base2.documents[0]!;
    doc2.html = '';
    doc2.htmlOmitted = true;
    doc2.htmlHash = v1Hash;
    doc2.sectionTitles = ['Stale Section'];
    doc2.hasBoard = true;
    doc2.boardJson = JSON.stringify({ title: 'Stale Board', nodes: [], edges: [] });
    doc2.updatedAt = '2026-12-14T10:00:00.000Z';

    let resolveStale2!: (res: Response) => void;
    const stale2Promise = new Promise<Response>((resolve) => {
      resolveStale2 = resolve;
    });

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/workspace') return stale2Promise;
        if (url === `/api/documents/${encodeURIComponent(doc2.id)}`) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                document: {
                  ...doc2,
                  html: v2Html,
                  htmlOmitted: undefined,
                  htmlHash: undefined,
                  sectionTitles: undefined,
                  hasBoard: undefined,
                  boardJson: undefined,
                  updatedAt: '2026-12-14T10:06:00.000Z',
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        return Promise.resolve(new Response('{}', { status: 200 }));
      }),
    );

    cleanup();
    let api2!: ReturnType<typeof useWorkspace>;
    function ProbeAllOmitted() {
      api2 = useWorkspace();
      const cur = api2.getDocument(doc2.id);
      return (
        <span
          data-omit-hash={cur?.htmlHash === undefined ? 'UNDEF' : cur.htmlHash}
          data-omit-sections={cur?.sectionTitles === undefined ? 'UNDEF' : JSON.stringify(cur.sectionTitles)}
          data-omit-has-board={cur?.hasBoard === undefined ? 'UNDEF' : String(cur.hasBoard)}
          data-omit-board-json={cur?.boardJson === undefined ? 'UNDEF' : cur.boardJson}
        />
      );
    }

    render(
      <MemoryRouter>
        <WorkspaceProvider initialData={base2} initialConnectionMode="server">
          <ProbeAllOmitted />
        </WorkspaceProvider>
      </MemoryRouter>,
    );

    await act(async () => {
      const refreshP = api2.refreshWorkspace();
      await api2.loadDocumentHtml(doc2.id);
      resolveStale2(
        new Response(JSON.stringify(base2), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await refreshP;
    });

    const omitProbe = document.querySelector('[data-omit-hash]')!;
    expect(omitProbe.getAttribute('data-omit-hash')).toBe('UNDEF');
    expect(omitProbe.getAttribute('data-omit-sections')).toBe('UNDEF');
    expect(omitProbe.getAttribute('data-omit-has-board')).toBe('UNDEF');
    expect(omitProbe.getAttribute('data-omit-board-json')).toBe('UNDEF');
  });
});
