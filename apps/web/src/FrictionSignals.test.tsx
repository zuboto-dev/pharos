import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useNavigate, type NavigateFunction } from 'react-router';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import {
  classifyRapidTransition,
  classifyRouteKind,
  MIN_CHECKIN_MS,
  QUICK_BACK_MS,
} from './lib/frictionSignals';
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

  it('ignores fast forward drill-down and only flags backward/lateral quick backs and report bounces', () => {
    // Efficient forward drill-down must NOT count as friction
    expect(classifyRapidTransition('inbox', 'project', 900)).toBeNull();
    expect(classifyRapidTransition('inbox', 'report', 800)).toBeNull();
    expect(classifyRapidTransition('project', 'library', 700)).toBeNull();
    expect(classifyRapidTransition('project', 'report', 1100)).toBeNull();
    expect(classifyRapidTransition('library', 'report', 600)).toBeNull();
    expect(classifyRapidTransition('report', 'report', 800)).toBeNull();

    // True quick backs & report bounces
    expect(classifyRapidTransition('project', 'portfolio', 1100)).toBe('quick_back');
    expect(classifyRapidTransition('library', 'project', 1200)).toBe('quick_back');
    expect(classifyRapidTransition('inbox', 'portfolio', 900)).toBe('quick_back');
    expect(classifyRapidTransition('report', 'library', 900)).toBe('report_bounce');
    expect(classifyRapidTransition('report', 'project', 800)).toBe('report_bounce');
    expect(classifyRapidTransition('report', 'portfolio', 900)).toBe('report_bounce');
  });

  it('records quick_back (<3s) and report_bounce (<3s) without flagging forward drill-down, and stays silent offline', () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => new Response('{}', { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('EventSource', undefined);

    // Fast forward drill-down: inbox -> project -> report (zero friction events!)
    renderShell('/inbox', 'server');
    vi.advanceTimersByTime(800);
    act(() => {
      goTo!('/projects/prj_permit');
    });
    vi.advanceTimersByTime(900);
    act(() => {
      goTo!('/projects/prj_permit/docs/doc_prm_escrow');
    });
    expect(frictionPayloads(fetchMock)).toHaveLength(0);

    // Rapid bounce back out of report -> library (report_bounce), then library -> portfolio (quick_back)
    vi.advanceTimersByTime(900);
    act(() => {
      goTo!('/projects/prj_permit/docs');
    });
    vi.advanceTimersByTime(1100);
    act(() => {
      goTo!('/');
    });

    // Normal stay >3s on project -> portfolio should NOT fire quick_back
    act(() => {
      goTo!('/projects/prj_permit');
    });
    vi.advanceTimersByTime(QUICK_BACK_MS + 1000);
    act(() => {
      goTo!('/');
    });

    const events = frictionPayloads(fetchMock);
    expect(events.map((e) => e['kind'])).toEqual(['report_bounce', 'quick_back']);
    expect(events[0]).toMatchObject({
      kind: 'report_bounce',
      fromRouteKind: 'report',
      routeKind: 'library',
    });
    expect(events[1]).toMatchObject({
      kind: 'quick_back',
      fromRouteKind: 'library',
      routeKind: 'portfolio',
    });
    // Verify strictly zero IDs or private strings ever appear in payloads
    expect(JSON.stringify(events)).not.toContain('prj_permit');
    expect(JSON.stringify(events)).not.toContain('doc_prm_escrow');

    // Verify visibility hide followed by immediate unmount does NOT double-emit checkin_complete
    fetchMock.mockClear();
    vi.advanceTimersByTime(MIN_CHECKIN_MS + 1000);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    cleanup();
    const checkins = frictionPayloads(fetchMock).filter((e) => e['kind'] === 'checkin_complete');
    expect(checkins).toHaveLength(1);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });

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
