import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { PortfolioPage } from './pages/PortfolioPage';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function renderAt(entry: string) {
  return render(
    <WorkspaceProvider initialData={structuredClone(INITIAL_WORKSPACE)}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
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

const project = INITIAL_WORKSPACE.projects.find((p) => p.id === 'prj_permit')!;
const report = INITIAL_WORKSPACE.documents.find((d) => d.id === 'doc_prm_escrow')!;

const PAGES = [
  { name: 'Project page', path: '/projects/prj_permit', crumbs: ['Portfolio', project.name] },
  {
    name: 'Report page',
    path: '/projects/prj_permit/docs/doc_prm_escrow',
    crumbs: ['Portfolio', project.name, 'Library', report.title],
  },
  {
    name: 'Library',
    path: '/projects/prj_permit/docs',
    crumbs: ['Portfolio', project.name, 'Library'],
  },
  { name: 'Inbox', path: '/inbox', crumbs: ['Portfolio', 'Inbox'] },
  { name: 'Portfolio', path: '/', crumbs: ['Portfolio'] },
];

describe('One top bar on every page', () => {
  for (const page of PAGES) {
    it(`${page.name} draws the shared bar: path on the left, actions on the right, no back arrow`, () => {
      const { container } = renderAt(page.path);
      const bars = container.querySelectorAll('[data-top-bar]');
      expect(bars).toHaveLength(1);
      const bar = bars[0]!;
      const row = bar.querySelector('[data-top-bar-row]')!;
      // Same height, padding and column on every page
      expect(row.className).toContain('h-[52px]');
      expect(row.className).toContain('max-w-[1220px]');
      expect(row.className).toContain('px-8');
      expect(bar.className).toContain('border-b');
      // One path style: the same steps, one separator between each
      const crumbs = [...bar.querySelectorAll('[data-top-bar-crumbs] li')].map((li) =>
        li.querySelector('a, [aria-current="page"]')?.textContent?.trim(),
      );
      expect(crumbs).toEqual(page.crumbs);
      expect(bar.querySelectorAll('[data-crumb-separator]')).toHaveLength(page.crumbs.length - 1);
      expect(bar.querySelector('[aria-current="page"]')?.textContent).toBe(page.crumbs.at(-1));
      // One action area, always there, at the right
      expect(bar.querySelectorAll('[data-top-bar-actions]')).toHaveLength(1);
      // No back arrow on any page: the path is the way back
      expect(container.querySelector('[aria-label^="Back to"]')).toBeNull();
    });
  }

  it('the project page keeps its title block; the report page has none, its chips sit in the bar after its name', () => {
    const chipClasses = (c: HTMLElement) =>
      [...c.querySelectorAll('[data-title-chip]')].map((el) => el.className);

    const projectView = renderAt('/projects/prj_permit');
    const projectTitle = projectView.container.querySelector('[data-page-title]')!;
    expect(projectTitle.querySelector('h1')?.textContent).toBe(project.name);
    expect(
      [...projectTitle.querySelectorAll('[data-title-chip]')].map((el) =>
        el.getAttribute('data-title-chip'),
      ),
    ).toEqual(['kind', 'state']);
    const projectChips = chipClasses(projectView.container);
    // The waiting number and progress sit in the bar's action area
    const actions = projectView.container.querySelector('[data-top-bar-actions]')!;
    expect(actions.querySelector('[data-project-progress]')).not.toBeNull();
    cleanup();

    const reportView = renderAt('/projects/prj_permit/docs/doc_prm_escrow');
    const c = reportView.container;
    // No title block: the report's own heading is the only title on the page
    expect(c.querySelector('[data-page-title]')).toBeNull();
    // The last step is the report's name, with its full text on hover but no title attribute
    const last = c.querySelector('[data-top-bar] [aria-current="page"]')!;
    expect(last.textContent).toBe(report.title);
    expect(last.getAttribute('data-full-text')).toBe(report.title);
    expect(last.hasAttribute('title')).toBe(false);
    expect(reportView.getAllByTitle(report.title)).toHaveLength(1);
    // Status, then date, right after the last step, in the bar
    const chips = c.querySelector('[data-top-bar] li:last-child [data-top-bar-chips]')!;
    expect(last.nextElementSibling).toBe(chips);
    expect(
      [...chips.querySelectorAll('[data-title-chip]')].map((el) =>
        el.getAttribute('data-title-chip'),
      ),
    ).toEqual(['kind', 'state', 'date']);
    // Every label on both pages shares one base style and has no tinted fill; a state on the
    // project page adds its small square mark, the report's certainty is a plain word
    const base = 'tabular inline-flex shrink-0 items-center gap-1 text-small';
    for (const cls of [...projectChips, ...chipClasses(c)]) expect(cls.startsWith(base)).toBe(true);
    for (const el of c.querySelectorAll<HTMLElement>('[data-title-chip]')) {
      expect(el.style.background).toBe('');
    }
    expect(projectChips.filter((cls) => cls.includes('ph-status'))).toHaveLength(1);
    expect(chipClasses(c).some((cls) => cls.includes('ph-status'))).toBe(false);
  });
});
