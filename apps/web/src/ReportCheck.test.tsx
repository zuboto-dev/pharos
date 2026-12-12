import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { ProjectAppearancePicker } from './components/ProjectIcon';
import { ProjectHeader } from './components/ProjectHeader';
import { scrollBehavior } from './lib/motion';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.history.pushState({}, '', '/');
});

const WARNINGS = ['A chart has no caption.', 'Lead with a picture or chart.'];

/** Accessibility Audit with one report carrying two check notes and the rest none. */
function warnedWorkspace(): WorkspaceData {
  return {
    ...INITIAL_WORKSPACE,
    documents: INITIAL_WORKSPACE.documents.map((d) =>
      d.id === 'doc_rem_batch'
        ? { ...d, qualityWarnings: WARNINGS }
        : { ...d, qualityWarnings: [] },
    ),
  };
}

function renderAt(path: string, data: WorkspaceData = warnedWorkspace()) {
  return render(
    <WorkspaceProvider initialData={data} initialConnectionMode="offline">
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
          <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

describe('Report check notes stay off the screen', () => {
  // The notes are still saved and still returned to the agent that publishes (server tests);
  // the owner does not see them anywhere.
  it('the report page top bar shows no check icon or count for a report with notes', () => {
    const { container } = renderAt('/projects/prj_rem/docs/doc_rem_batch');
    expect(container.querySelector('[data-top-bar-actions]')).toBeTruthy();
    expect(container.querySelector('[data-report-check]')).toBeNull();
    expect(screen.queryByRole('button', { name: /Report check/ })).toBeNull();
    expect(container.textContent).not.toContain(WARNINGS[0]!);
  });

  it('the Library shows no check mark in any view', () => {
    const { container } = renderAt('/projects/prj_rem/docs');
    for (const view of ['Cards', 'Compact list', 'Cards with pictures', 'List with pictures']) {
      fireEvent.click(screen.getByRole('button', { name: view }));
      expect(container.querySelector('[data-library-item="doc_rem_batch"]'), view).toBeTruthy();
      expect(container.querySelectorAll('[data-report-check-mark]'), view).toHaveLength(0);
      expect(container.querySelectorAll('[data-slot="check"]'), view).toHaveLength(0);
      expect(screen.queryByRole('img', { name: /Report check/ }), view).toBeNull();
    }
  });
});

describe('Contrast and motion leftovers', () => {
  it('the icon picker draws in ink, with no colour choice and no tinted fill', () => {
    const project = INITIAL_WORKSPACE.projects[0]!;
    const { container } = render(
      <ProjectAppearancePicker project={project} onChange={() => {}} onClose={() => {}} />,
    );
    expect(container.querySelector('[aria-label^="Color:"]')).toBeNull();
    const active = container.querySelector<HTMLElement>('[aria-pressed="true"]');
    const buttons = [...container.querySelectorAll<HTMLElement>('[aria-label^="Icon:"]')];
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) {
      expect(b.getAttribute('class') ?? '').not.toContain('text-white');
      expect(b.style.background).toBe('');
      expect(b.style.color).toBe('var(--ink)');
    }
    if (active) expect(active.style.borderColor).toBe('var(--ink)');
  });

  it('the Library tab count keeps the tab colour, with no opacity', () => {
    const project = INITIAL_WORKSPACE.projects.find((p) => p.id === 'prj_rem')!;
    const { container } = render(
      <WorkspaceProvider initialData={INITIAL_WORKSPACE} initialConnectionMode="offline">
        <MemoryRouter initialEntries={['/projects/prj_rem']}>
          <ProjectHeader project={project} />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    const count = container.querySelector<HTMLElement>('[data-tab-count]')!;
    expect(count).toBeTruthy();
    expect(count.className).not.toMatch(/opacity/);
    expect(count.style.opacity).toBe('');
    expect(count.style.color).toBe('');
  });

  it('jumping to a section does not glide when reduced motion is set', () => {
    expect(scrollBehavior()).toBe('smooth');
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: query === '(prefers-reduced-motion: reduce)',
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      })),
    );
    expect(scrollBehavior()).toBe('auto');

    // On the report page, the section list's jump uses the same rule
    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    renderAt('/projects/prj_permit/docs/doc_prm_escrow', INITIAL_WORKSPACE);
    const iframe = screen.getByTitle('Escrow & Permit Readiness') as HTMLIFrameElement;
    const frameWindow = iframe.contentWindow ?? ({} as Window);
    if (!iframe.contentWindow) {
      Object.defineProperty(iframe, 'contentWindow', { value: frameWindow, configurable: true });
    }
    const event = new MessageEvent('message', {
      data: {
        type: 'pharos:sections',
        sections: [
          { title: 'One', top: 200 },
          { title: 'Two', top: 640 },
        ],
      },
    });
    Object.defineProperty(event, 'source', { value: frameWindow });
    fireEvent(window, event);
    const toc = screen.getByRole('navigation', { name: 'Sections' });
    fireEvent.click(within(toc).getAllByRole('button')[1]!);
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy.mock.calls[0]![0]).toMatchObject({ behavior: 'auto' });
  });
});
