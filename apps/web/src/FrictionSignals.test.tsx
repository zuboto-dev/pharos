import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useNavigate, type NavigateFunction } from 'react-router';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { classifyRouteKind, QUICK_BACK_MS } from './lib/frictionSignals';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { PortfolioPage } from './pages/PortfolioPage';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { WorkspaceProvider } from './state/workspace';

let goTo: NavigateFunction | null = null;
function NavProbe() {
  goTo = useNavigate();
  return null;
}

afterEach(() => {
  cleanup();
  goTo = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

function renderShell(entry: string, mode: 'server' | 'offline' = 'server') {
  return render(
    <WorkspaceProvider initialData={structuredClone(INITIAL_WORKSPACE)} initialConnectionMode={mode}>
      <MemoryRouter initialEntries={[entry]}>
        <NavProbe />
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/" element={<PortfolioPage />} />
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

function frictionPayloads(fetchMock: ReturnType<typeof vi.fn>): Array<Record<string, unknown>> {
  return fetchMock.mock.calls
    .filter((call) => String(call[0]) === '/api/friction')
    .map((call) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>);
}

describe('Zero-PII passive UI friction signals', () => {
  it('classifyRouteKind strips all IDs, slugs, and query strings down to coarse route kinds', () => {
    expect(classifyRouteKind('/')).toBe('portfolio');
    expect(classifyRouteKind('/inbox?project=prj_secret')).toBe('inbox');
    expect(classifyRouteKind('/projects/prj_secret_e2')).toBe('project');
    expect(classifyRouteKind('/projects/prj_secret_e2/docs')).toBe('library');
    expect(classifyRouteKind('/projects/prj_secret_e2/docs/doc_private_tax#sec')).toBe('report');
    expect(classifyRouteKind('/guides')).toBe('guides');
    expect(classifyRouteKind('/settings')).toBe('settings');
    expect(classifyRouteKind('/unknown/secret')).toBe('other');
  });

  it('records quick_back (<3s) and report_bounce (<3s) with zero IDs or prose, and stays silent offline', () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => new Response('{}', { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('EventSource', undefined);

    renderShell('/projects/prj_permit', 'server');
    vi.advanceTimersByTime(1100);
    act(() => {
      goTo!('/projects/prj_permit/docs/doc_prm_escrow');
    });
    vi.advanceTimersByTime(900);
    act(() => {
      goTo!('/projects/prj_permit/docs');
    });
    // Stay longer than 3s on library -> leaving should NOT trigger quick_back
    vi.advanceTimersByTime(QUICK_BACK_MS + 1000);
    act(() => {
      goTo!('/');
    });

    const events = frictionPayloads(fetchMock);
    expect(events.map((e) => e['kind'])).toEqual(['quick_back', 'report_bounce']);
    expect(events[0]).toMatchObject({
      kind: 'quick_back',
      fromRouteKind: 'project',
      routeKind: 'report',
    });
    expect(events[1]).toMatchObject({
      kind: 'report_bounce',
      fromRouteKind: 'report',
      routeKind: 'library',
    });
    // Verify strictly zero IDs or private strings ever appear in payloads
    expect(JSON.stringify(events)).not.toContain('prj_permit');
    expect(JSON.stringify(events)).not.toContain('doc_prm_escrow');

    cleanup();
    fetchMock.mockClear();

    // Offline / sample mode sends zero requests
    renderShell('/projects/prj_permit', 'offline');
    vi.advanceTimersByTime(500);
    act(() => {
      goTo!('/');
    });
    expect(frictionPayloads(fetchMock)).toHaveLength(0);
  });

  it('records FindBox bad abandonment without recording typed search text', () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('EventSource', undefined);

    renderShell('/inbox', 'server');
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const input = screen.getByRole('combobox', { name: /Find a project/i });
    fireEvent.change(input, { target: { value: 'confidential client passport number' } });
    fireEvent.keyDown(window, { key: 'Escape' });

    const events = frictionPayloads(fetchMock);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'findbox_abandon', routeKind: 'inbox' });
    expect(JSON.stringify(events[0])).not.toContain('confidential');
    expect(JSON.stringify(events[0])).not.toContain('passport');
  });
});
