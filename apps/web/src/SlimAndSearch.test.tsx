import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import { hashReportHtml, type WorkspaceData } from '@pharos/schema';
import { DecisionDetailsBody } from './components/DecisionDetails';
import { FilePreviewDrawer } from './components/FilePreviewDrawer';
import { FindBox } from './components/FindBox';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { WorkspaceProvider, useWorkspace } from './state/workspace';

afterEach(() => {
  cleanup();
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
});
