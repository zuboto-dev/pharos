import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { LIBRARY_VIEW_KEY, type LibraryView } from './components/LibraryViews';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function renderApp(path: string, data: WorkspaceData = structuredClone(INITIAL_WORKSPACE)) {
  return render(
    <WorkspaceProvider initialData={data}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<div />} />
            <Route path="/projects/:projectId" element={<div />} />
            <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

/** Classes that change a layout on hover or focus (padding, width, display, margin), which would move the numbers. */
const SHIFTS_ON_HOVER =
  /\b(group-hover|group-focus-within|hover|focus-within):(p[xylr]?|m[xylr]?|w|hidden|flex|block|inline)-/;

/** The classes of an element and every ancestor up to the row: what decides where a number sits. */
const classChain = (el: Element, row: Element) => {
  const out: string[] = [];
  for (let e: Element | null = el; e && e !== row.parentElement; e = e.parentElement)
    out.push(e.getAttribute('class') ?? '');
  return out.join(' | ');
};

describe('Nothing moves when the … appears', () => {
  it('sidebar rows: the … has its own slot, always there; numbers and marks keep their place when it shows or opens', () => {
    renderApp('/');
    const rows = [...document.querySelectorAll('aside nav [data-sidebar-row]')];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const slot = row.querySelector(':scope > [data-menu-slot]')!;
      expect(slot.className).toContain('w-ctl-sm');
      expect(slot.className).toContain('shrink-0');
      expect(slot.querySelector('[data-project-menu]')).toBeTruthy();
      const link = row.querySelector('[data-sidebar-project]')!;
      expect(classChain(link, row)).not.toMatch(SHIFTS_ON_HOVER);
    }
    // Opening the menu changes nothing around the number
    const row = rows.find((r) => r.querySelector('[data-waiting-count]'))!;
    const count = row.querySelector('[data-waiting-count]')!;
    const before = classChain(count, row);
    fireEvent.mouseEnter(row);
    fireEvent.click(row.querySelector('[data-project-menu]')!);
    expect(document.querySelector('[role="menu"]')).toBeTruthy();
    expect(classChain(count, row)).toBe(before);
  });

  it.each(['list', 'grid', 'media', 'rows'] as LibraryView[])(
    'Library %s view: every report keeps a fixed slot for the … ',
    (view) => {
      window.localStorage.setItem(LIBRARY_VIEW_KEY, view);
      renderApp('/projects/prj_permit/docs');
      const items = [...document.querySelectorAll('[data-library-item]')];
      expect(items.length).toBeGreaterThan(0);
      for (const item of items) {
        const slot = item.querySelector('[data-slot="more"]')!;
        expect(slot.className).toContain('w-ctl-sm');
        expect(slot.className).toContain('shrink-0');
        // Hidden by opacity only, so it keeps its width while hidden
        expect(slot.querySelector('[data-owner-menu]')).toBeTruthy();
        expect(slot.firstElementChild!.className).toContain('opacity-0');
        for (const el of item.querySelectorAll('[data-slot]'))
          expect(classChain(el, item)).not.toMatch(SHIFTS_ON_HOVER);
      }
    },
  );

  it('Library topics: the count stays visible and in place; the … has room of its own', () => {
    renderApp('/projects/prj_permit/docs');
    const topics = [...document.querySelectorAll('[data-library-topic]')];
    expect(topics.length).toBeGreaterThan(0);
    for (const topic of topics) {
      const button = topic.querySelector(':scope > button')!;
      expect(button.className).toContain('pr-9');
      const count = topic.querySelector('[data-topic-count]')!;
      expect(count.className).not.toMatch(/opacity-0/);
      expect(classChain(count, topic)).not.toMatch(SHIFTS_ON_HOVER);
      expect(topic.querySelector('[data-topic-menu]')).toBeTruthy();
    }
  });
});

describe('Portfolio count in the sidebar', () => {
  it('counts only projects that are not archived', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const count = () => Number(document.querySelector('[data-portfolio-count]')!.textContent);
    const { unmount } = renderApp('/', data);
    const before = count();
    expect(before).toBe(data.projects.length);
    unmount();

    data.projects[0]!.archivedAt = '2026-12-09T10:00:00.000Z';
    renderApp('/', data);
    expect(count()).toBe(before - 1);
  });
});
