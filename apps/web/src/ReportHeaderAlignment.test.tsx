/*
 * The report page's header lines up: the sidebar head and the top bar share one 52 px row and
 * bottom line, the path gives way on narrow screens instead of running under the buttons, every
 * icon button in the bar is one 28 px square, and the strip labels centre on their first row.
 *
 * jsdom has no layout, so these check the classes that produce the alignment; the pixel numbers
 * were measured in a real browser.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import { AppShell } from './components/AppShell';
import { ReportChangesBar } from './components/ReportChangesBar';
import { PAGE_COLUMN, crumbLayout } from './components/TopBar';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { WorkspaceProvider } from './state/workspace';

const fsSpecifier = 'node:fs';
const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
  existsSync: (path: string) => boolean;
  readFileSync: (path: string, encoding: 'utf8') => string;
};

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function renderReport(path = '/projects/prj_permit/docs/doc_prm_escrow') {
  return render(
    <WorkspaceProvider initialData={structuredClone(INITIAL_WORKSPACE)}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

const classes = (el: Element | null | undefined) => (el?.getAttribute('class') ?? '').split(/\s+/);

describe('The path in the top bar gives way on narrow screens', () => {
  it('the page column keeps one edge for bar, strip and report, with less side room on a phone', () => {
    expect(PAGE_COLUMN.split(' ')).toEqual(
      expect.arrayContaining(['max-w-[1220px]', 'px-4', 'sm:px-8']),
    );
  });

  it('with four steps: the name always shows, Portfolio from 1280 px, middle steps capped', () => {
    const [portfolio, projectStep, library, name] = [0, 1, 2, 3].map((i) => crumbLayout(i, 4));
    // The page's own name always shows and can shrink; nothing pushes it to zero
    expect(name!.item.split(' ')).toEqual(expect.arrayContaining(['flex', 'min-w-0']));
    expect(name!.item).not.toContain('hidden');
    // Portfolio is also in the sidebar: it shows from 1280 px
    expect(portfolio!.item.split(' ')).toEqual(
      expect.arrayContaining(['hidden', 'shrink-0', 'xl:flex']),
    );
    // Middle steps hide on a phone and stop at a cap until 1280 px; the project's name shrinks,
    // a short step after it (Library) keeps its width instead of being cut to a letter
    for (const step of [projectStep!, library!]) {
      expect(step.item.split(' ')).toEqual(
        expect.arrayContaining(['hidden', 'sm:flex', 'max-w-28', 'lg:max-w-40', 'xl:max-w-none']),
      );
    }
    expect(projectStep!.item.split(' ')).toContain('min-w-0');
    expect(projectStep!.item.split(' ')).not.toContain('shrink-0');
    expect(library!.item.split(' ')).toContain('shrink-0');
    // A separator shows only when the step before it shows
    expect(projectStep!.separator).toBe('hidden xl:block');
    expect(library!.separator).toBe('block');
    expect(name!.separator).toBe('hidden sm:block');
  });

  it('with two steps: Portfolio shows from 640 px, so the path is never a lone separator', () => {
    expect(crumbLayout(0, 2).item.split(' ')).toEqual(expect.arrayContaining(['hidden', 'sm:flex']));
    expect(crumbLayout(1, 2).separator).toBe('hidden sm:block');
    // A single step is just the page's name
    expect(crumbLayout(0, 1).item).toBe('flex min-w-0 items-center gap-1.5');
  });

  it('the report bar renders those classes, and the chips sit after a hairline from 1280 px', () => {
    const { container } = renderReport();
    const bar = container.querySelector('[data-top-bar]')!;
    const items = [...bar.querySelectorAll('[data-top-bar-crumbs] li')];
    expect(items).toHaveLength(4);
    items.forEach((li, idx) => expect(li.getAttribute('class')).toBe(crumbLayout(idx, 4).item));
    const separators = [...bar.querySelectorAll('[data-crumb-separator]')];
    separators.forEach((sep, i) =>
      expect(classes(sep)).toEqual(
        expect.arrayContaining(crumbLayout(i + 1, 4).separator.split(' ')),
      ),
    );
    const nav = bar.querySelector('[data-top-bar-crumbs]')!;
    expect(classes(nav)).toEqual(expect.arrayContaining(['min-w-0', 'flex-1']));

    const chips = bar.querySelector<HTMLElement>('[data-top-bar-chips]')!;
    expect(classes(chips)).toEqual(
      expect.arrayContaining(['hidden', 'xl:inline-flex', 'shrink-0', 'border-l', 'pl-3']),
    );
    expect(chips.style.borderColor).toBe('var(--line)');
  });
});

describe('Every button in the report bar is one 28 px square on one line', () => {
  it('pin and the actions menu are 28 x 28; none sets size inline; no duplicate sources button', () => {
    const { container } = renderReport();
    const actions = container.querySelector('[data-top-bar-actions]')!;

    const pin = screen.getByRole('button', { name: /^(Pin|Unpin) report$/ });
    expect(classes(pin)).toEqual(expect.arrayContaining(['ph-icon-btn', 'w-ctl-sm', 'px-0']));

    expect(screen.queryByRole('button', { name: /^Sources \(\d+\)$/ })).toBeNull();

    const menu = actions.querySelector('[aria-haspopup="menu"]:not([aria-label^="Jump"])');
    expect(menu).not.toBeNull();
    expect(classes(menu)).toEqual(expect.arrayContaining(['ph-icon-btn', 'w-ctl-sm', 'px-0']));

    // Nothing in the bar overrides the shared button with an inline display or padding
    for (const el of actions.querySelectorAll<HTMLElement>('.ph-icon-btn')) {
      expect(el.style.display).toBe('');
      expect(el.style.padding).toBe('');
    }
    // The waiting count, when there is one, keeps a 28 px minimum and room for two digits
    const waiting = actions.querySelector('a[href="#report-decision"]');
    if (waiting) expect(classes(waiting)).toEqual(expect.arrayContaining(['ph-icon-btn', 'px-1']));
  });

  it('the shared button style sits in the components layer, so size utilities win over it', () => {
    const cssPath = fs.existsSync('src/index.css') ? 'src/index.css' : 'apps/web/src/index.css';
    const css = fs.readFileSync(cssPath, 'utf8');
    const layerStart = css.indexOf('@layer components {');
    expect(layerStart).toBeGreaterThan(-1);
    const rule = css.indexOf('.ph-icon-btn {');
    expect(rule).toBeGreaterThan(layerStart);
    // Every .ph-icon-btn rule is inside that block: none before it, the block closes after them
    expect(css.slice(0, layerStart)).not.toContain('.ph-icon-btn');
    const lastRule = css.lastIndexOf('.ph-icon-btn');
    let depth = 0;
    for (let i = layerStart; i < lastRule; i++) {
      if (css[i] === '{') depth++;
      if (css[i] === '}') depth--;
    }
    expect(depth).toBeGreaterThan(0);
  });
});

describe('The sidebar head meets the top bar on one line', () => {
  it('both are a 52 px row over a 1 px bottom line', () => {
    const { container } = renderReport();
    const head = container.querySelector('[data-sidebar-head]');
    expect(head).not.toBeNull();
    expect(classes(head)).toContain('border-b');
    expect(classes(head!.firstElementChild)).toEqual(
      expect.arrayContaining(['flex', 'h-13', 'items-center']),
    );
    expect(classes(head!.firstElementChild)).not.toEqual(expect.arrayContaining(['py-3.5']));
    const bar = container.querySelector('[data-top-bar]')!;
    expect(classes(bar)).toContain('border-b');
    // h-13 is 13 x 4 px = 52 px, the bar row's height
    expect(classes(bar.querySelector('[data-top-bar-row]'))).toContain('h-[52px]');
  });
});

describe('The connected strip lines up and owns report sources alone', () => {
  it('each strip label is one row tall and as wide as the widest label, centred on its first row', () => {
    const { container } = renderReport();
    const strip = container.querySelector('[data-connected-strip="report"]');
    expect(strip).not.toBeNull();
    const groups = [...strip!.querySelectorAll('[data-connected-group]')];
    expect(groups.length).toBeGreaterThan(0);
    for (const group of groups) {
      expect(classes(group)).toContain('items-start');
      expect(classes(group)).not.toContain('items-baseline');
      const label = group.querySelector('[data-connected-label]');
      expect(classes(label)).toEqual(
        expect.arrayContaining(['inline-flex', 'min-h-6', 'min-w-14', 'items-center', 'shrink-0']),
      );
      for (const row of group.querySelectorAll('a, button')) {
        expect(classes(row)).toEqual(expect.arrayContaining(['min-h-6', 'items-center']));
      }
    }
  });

  it('renders each connected category as its own single-line row and unfolds only when +N more is clicked', () => {
    const { container } = renderReport();
    expect(screen.queryByRole('button', { name: /^Sources \(\d+\)$/ })).toBeNull();
    expect(container.querySelector('[data-sources-row]')).toBeNull();

    const strip = container.querySelector('[data-connected-strip="report"]')!;
    expect(classes(strip)).toEqual(expect.arrayContaining(['flex', 'flex-col']));
    expect(classes(strip)).not.toContain('flex-wrap');

    const topRow = container.querySelector('[data-top-bar-row]')!;
    expect(classes(topRow)).toContain('flex-nowrap');

    const groups = [...strip.querySelectorAll('[data-connected-group]')];
    expect(groups.length).toBeGreaterThan(0);
    for (const group of groups) {
      expect(classes(group)).toEqual(expect.arrayContaining(['flex', 'w-full', 'min-w-0']));
      const items = group.querySelector('[data-connected-items]');
      expect(items).not.toBeNull();
      expect(classes(items)).toEqual(
        expect.arrayContaining(['flex', 'min-w-0', 'flex-1', 'flex-nowrap', 'items-center', 'overflow-hidden']),
      );
      for (const el of items!.querySelectorAll('a, button')) {
        expect(classes(el)).toContain('whitespace-nowrap');
      }
    }

    const filesGroup = container.querySelector(
      '[data-connected-strip="report"] [data-connected-group="files"]',
    )!;
    expect(filesGroup).not.toBeNull();
    expect(filesGroup.querySelectorAll('[data-connected-file]').length).toBeGreaterThan(0);

    // Expanding a folded group (tasks has 6 items on doc_prm_escrow) switches that row to flex-wrap
    const tasksToggle = strip.querySelector<HTMLButtonElement>('[data-connected-toggle="tasks"]');
    expect(tasksToggle).not.toBeNull();
    expect(classes(tasksToggle)).toEqual(expect.arrayContaining(['shrink-0', 'whitespace-nowrap']));
    const tasksItems = strip.querySelector('[data-connected-items="tasks"]')!;
    expect(classes(tasksItems)).toContain('flex-nowrap');
    fireEvent.click(tasksToggle!);
    expect(classes(tasksItems)).toContain('flex-wrap');
    expect(classes(tasksItems)).not.toContain('flex-nowrap');
    fireEvent.click(tasksToggle!);
    expect(classes(tasksItems)).toContain('flex-nowrap');
  });

  it('keeps ReportChangesBar single-line in both diff and snapshot modes', () => {
    const { container, rerender } = render(
      <ReportChangesBar
        currentRevision={3}
        initialLastViewedRevision={1}
        selectedCompareFrom={1}
        revisions={[
          { revisionNumber: 3, title: 'Brief', summary: 'S', takeaway: 'T', htmlHash: 'h3', createdAt: '2026-12-14T10:00:00Z' },
          { revisionNumber: 2, title: 'Brief', summary: 'S', takeaway: 'T', htmlHash: 'h2', createdAt: '2026-12-13T10:00:00Z' },
          { revisionNumber: 1, title: 'Brief', summary: 'S', takeaway: 'T', htmlHash: 'h1', createdAt: '2026-12-12T10:00:00Z' },
        ]}
        diff={{
          fromRevision: 1,
          toRevision: 3,
          hasChanges: true,
          titleChanged: false,
          takeawayChanged: false,
          introChanged: false,
          introChangedBlockCount: 0,
          introRemovedBlockCount: 0,
          introChangedBlockFingerprints: [],
          introChangedFigureIndices: [],
          introChangedSvgIndices: [],
          boardChanged: false,
          addedSections: 1,
          modifiedSections: 2,
          removedSections: [],
          sections: [],
        }}
        loadingDiff={false}
        isUnseenUpdate={true}
        highlightsEnabled={true}
        viewingRevision={null}
        jumpCount={3}
        activeJumpIndex={0}
        activeJumpLabel="Overview"
        onToggleHighlights={() => {}}
        onJumpToNextChange={() => {}}
        onSelectCompareFrom={() => {}}
        onSelectViewRevision={() => {}}
        onDismiss={() => {}}
      />,
    );
    const diffBox = container.querySelector<HTMLElement>('[data-report-changes-bar="diff"]')!;
    expect(classes(diffBox)).not.toContain('border-l-2');
    expect(diffBox.style.borderLeftColor).toBe('');
    const diffRow = container.querySelector('[data-changes-bar-row]')!;
    expect(classes(diffRow)).toEqual(expect.arrayContaining(['flex', 'flex-nowrap', 'items-center']));
    expect(classes(diffRow)).not.toContain('flex-wrap');

    rerender(
      <ReportChangesBar
        currentRevision={3}
        initialLastViewedRevision={1}
        selectedCompareFrom={1}
        revisions={[
          { revisionNumber: 3, title: 'Brief', summary: 'S', takeaway: 'T', htmlHash: 'h3', createdAt: '2026-12-14T10:00:00Z' },
          { revisionNumber: 1, title: 'Brief', summary: 'S', takeaway: 'T', htmlHash: 'h1', createdAt: '2026-12-12T10:00:00Z' },
        ]}
        diff={null}
        loadingDiff={false}
        isUnseenUpdate={false}
        highlightsEnabled={false}
        viewingRevision={1}
        jumpCount={0}
        activeJumpIndex={-1}
        onToggleHighlights={() => {}}
        onJumpToNextChange={() => {}}
        onSelectCompareFrom={() => {}}
        onSelectViewRevision={() => {}}
        onDismiss={() => {}}
      />,
    );
    const snapRow = container.querySelector('[data-changes-bar-row]')!;
    expect(classes(snapRow)).toEqual(expect.arrayContaining(['flex', 'flex-nowrap', 'items-center']));
    expect(classes(snapRow)).not.toContain('flex-wrap');
  });
});
