import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Link, MemoryRouter, Route, Routes } from 'react-router';
import type { PharosDocument, WorkspaceData } from '@pharos/schema';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { hashHtml } from './lib/reportFields';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const VIEWS = [
  ['Compact list', 'list'],
  ['Cards', 'grid'],
  ['Cards with pictures', 'media'],
  ['List with pictures', 'rows'],
] as const;

/**
 * Accessibility Audit with three reports that differ in every mark:
 * - "unread": never opened, pinned, with a report-check note (never shown) and a fill-in count;
 * - "changed": opened Dec 1, changed Dec 5;
 * - "read": opened after its last change.
 */
function markedWorkspace(): {
  data: WorkspaceData;
  unread: PharosDocument;
  changed: PharosDocument;
  read: PharosDocument;
} {
  const batch = INITIAL_WORKSPACE.documents.find((d) => d.id === 'doc_rem_batch')!;
  const signoff = INITIAL_WORKSPACE.documents.find((d) => d.id === 'doc_rem_signoff')!;
  const unread: PharosDocument = {
    ...batch,
    lastViewedAt: undefined,
    pinned: true,
    qualityWarnings: ['A chart has no caption.'],
  };
  const changed: PharosDocument = {
    ...signoff,
    pinned: false,
    lastViewedAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-05T10:00:00.000Z',
    qualityWarnings: [],
  };
  const read: PharosDocument = {
    ...signoff,
    id: 'doc_rem_read',
    title: 'Vendor Letters Index',
    pinned: false,
    lastViewedAt: '2026-12-06T10:00:00.000Z',
    updatedAt: '2026-12-05T10:00:00.000Z',
    qualityWarnings: [],
  };
  const data: WorkspaceData = {
    ...INITIAL_WORKSPACE,
    documents: [
      ...INITIAL_WORKSPACE.documents.filter((d) => d.projectId !== 'prj_rem'),
      unread,
      changed,
      read,
    ],
    // "unread" keeps the sample's open decision; "changed" gets an answered one; "read" none
    decisions: [
      ...INITIAL_WORKSPACE.decisions,
      {
        ...INITIAL_WORKSPACE.decisions.find((d) => d.id === 'dec_rem_1')!,
        id: 'dec_rem_answered',
        documentId: changed.id,
        status: 'decided',
        chosenOptionId: 'opt_ocr_now',
      },
    ],
  };
  // The fill-in ring shows for a report whose fields were counted in this browser
  window.localStorage.setItem(
    `pharos-v2-report-fields-counted:${unread.id}`,
    JSON.stringify({ h: hashHtml(unread.html), keys: ['a', 'b', 'c'] }),
  );
  return { data, unread, changed, read };
}

function renderLibrary(data: WorkspaceData) {
  return render(
    <WorkspaceProvider initialData={data} initialConnectionMode="offline">
      <MemoryRouter initialEntries={['/projects/prj_rem/docs']}>
        <Link to="/projects/prj_rem/docs">Back to the Library</Link>
        <Routes>
          <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
          <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

const startsWith = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
const items = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>('[data-library-item]')];
const item = (root: ParentNode, id: string) =>
  root.querySelector<HTMLElement>(`[data-library-item="${id}"]`)!;
const slotNames = (el: HTMLElement) =>
  [...el.querySelectorAll<HTMLElement>('[data-slot]')].map((s) => s.dataset['slot']);

describe('Library rows and cards line up', () => {
  it('every row and card has the same slots in the same order, filled or empty, in all four views', () => {
    const { data, unread, changed, read } = markedWorkspace();
    const { container } = renderLibrary(data);
    for (const [label, layout] of VIEWS) {
      fireEvent.click(screen.getByRole('button', { name: label }));
      expect(container.querySelector(`[data-library-layout="${layout}"]`)).toBeTruthy();
      const all = items(container);
      expect(all).toHaveLength(3);
      const first = slotNames(all[0]!);
      // A slot for every mark that reads without a legend, even on the report that has none
      for (const name of ['unread', 'title', 'changed', 'date', 'fill', 'pin', 'topic', 'decision']) {
        expect(first, `${layout}: ${name}`).toContain(name);
      }
      // No certainty or report-check slot: those marks needed a legend
      for (const gone of ['certainty', 'check', 'icon']) {
        expect(first, `${layout}: ${gone}`).not.toContain(gone);
      }
      for (const el of all) expect(slotNames(el), layout).toEqual(first);

      // The marks are where they belong: filled on one report, empty on the others
      const slot = (id: string, name: string) =>
        item(container, id).querySelector<HTMLElement>(`[data-slot="${name}"]`)!;
      expect(slot(unread.id, 'fill').querySelector('[data-library-fill]')).toBeTruthy();
      // The fill-in count is plain numbers, with no ring
      expect(slot(unread.id, 'fill').querySelector('[data-fill-mark]')).toBeNull();
      expect(slot(unread.id, 'fill').textContent).toMatch(/^\d+ \/ \d+$/);
      expect(slot(changed.id, 'fill').childElementCount).toBe(0);
      expect(slot(unread.id, 'unread').querySelector('[data-unread-mark]')).toBeTruthy();
      expect(slot(read.id, 'unread').childElementCount).toBe(0);
      expect(slot(changed.id, 'changed').querySelector('[data-changed-mark]')).toBeTruthy();
      expect(slot(read.id, 'changed').childElementCount).toBe(0);
      expect(slot(unread.id, 'decision').querySelector('[data-waiting-count]')).toBeTruthy();
      // An answered decision needs nothing from the owner: its slot stays empty
      expect(slot(changed.id, 'decision').childElementCount).toBe(0);
      expect(slot(read.id, 'decision').childElementCount).toBe(0);
      expect(container.querySelector('[data-decision-answered]')).toBeNull();
      expect(container.querySelector('[data-certainty-mark]')).toBeNull();
      expect(container.querySelector('[data-report-check-mark]')).toBeNull();
      // The decision slot sits just before the pin in every view
      const names = slotNames(all[0]!);
      expect(names.indexOf('pin') - names.indexOf('decision'), layout).toBe(1);
      // Each slot keeps a fixed width class, so an empty one holds its place
      for (const name of ['unread', 'changed', 'pin', 'decision']) {
        expect(slot(read.id, name).className, `${layout}: ${name}`).toMatch(/\bw-/);
      }
      if (layout === 'list' || layout === 'rows') {
        for (const name of ['fill', 'date']) {
          expect(slot(read.id, name).className, `${layout}: ${name}`).toMatch(/\bw-/);
        }
      }
    }
  });

  it('cards reserve two lines for the title and three for the summary, so a row of cards lines up', () => {
    const { data } = markedWorkspace();
    const { container } = renderLibrary(data);
    fireEvent.click(screen.getByRole('button', { name: 'Cards' }));
    for (const card of items(container)) {
      expect(card.querySelector('h3')!.className).toContain('h-[2lh]');
      expect(card.querySelector('[data-slot="summary"]')!.className).toContain('h-[3lh]');
    }
    fireEvent.click(screen.getByRole('button', { name: 'Cards with pictures' }));
    for (const card of items(container)) {
      expect(card.querySelector('h3')!.className).toContain('h-[2lh]');
      expect(card.querySelector('[data-library-media]')!.className).toContain('aspect-[16/9]');
    }
  });
});

describe('Reports not opened yet', () => {
  it('shows a dot and a heavier title on a never-opened report in all four views and in the Pinned group, and counts them on the Library tab', () => {
    const { data, unread, changed, read } = markedWorkspace();
    const { container } = renderLibrary(data);
    for (const [label] of VIEWS) {
      fireEvent.click(screen.getByRole('button', { name: label }));
      // The never-opened report is pinned: it shows unread inside the Pinned group
      const pinned = container.querySelector<HTMLElement>('[data-library-group="pinned"]')!;
      const row = within(pinned).getByRole('img', { name: 'Not opened yet' });
      expect(row.closest('[data-library-item]')!.getAttribute('data-library-item')).toBe(unread.id);
      expect(row.getAttribute('title')).toBe('Not opened yet');
      expect(container.querySelectorAll('[data-library-item] [data-unread-mark]')).toHaveLength(1);
      // Heavier title for unread, lighter for the others
      const titleLink = (id: string) =>
        item(container, id).querySelector<HTMLElement>('[data-slot="title"]')!;
      const titleWeightEl = (id: string) =>
        titleLink(id).matches('.font-bold, .font-normal')
          ? titleLink(id)
          : titleLink(id).querySelector<HTMLElement>('h3')!;
      expect(titleWeightEl(unread.id).className).toContain('font-bold');
      expect(titleWeightEl(changed.id).className).toContain('font-normal');
      expect(titleWeightEl(read.id).className).toContain('font-normal');
      // The link's name is still just the title
      // The link's name starts with the title: the dot is not part of it
      expect(screen.getByRole('link', { name: startsWith(unread.title) })).toBeTruthy();
    }
    // The Library tab counts the reports not opened yet
    const tab = container.querySelector<HTMLElement>('[data-tab-unread]');
    // The Library page's own header is the project header with the tabs
    expect(tab?.textContent).toBe('1');
    expect(tab?.getAttribute('title')).toBe('1 report not opened yet');
  });

  it('a topic filter keeps the unread dot on the reports it shows', () => {
    const { data, unread } = markedWorkspace();
    const { container } = renderLibrary(data);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(unread.folder) }));
    expect(item(container, unread.id).querySelector('[data-unread-mark]')).toBeTruthy();
  });

  it('is clearly different from "changed since you last looked" and never shows together with it', () => {
    const { data, unread, changed, read } = markedWorkspace();
    const { container } = renderLibrary(data);
    for (const [label] of VIEWS) {
      fireEvent.click(screen.getByRole('button', { name: label }));
      const u = item(container, unread.id);
      const c = item(container, changed.id);
      const r = item(container, read.id);
      expect(u.querySelector('[data-unread-mark]')).toBeTruthy();
      expect(u.querySelector('[data-changed-mark]')).toBeNull();
      expect(c.querySelector('[data-changed-mark]')).toBeTruthy();
      expect(c.querySelector('[data-unread-mark]')).toBeNull();
      expect(within(c).getByRole('img', { name: /^Changed since you last looked/ })).toBeTruthy();
      expect(r.querySelector('[data-unread-mark], [data-changed-mark]')).toBeNull();
      // Different places: unread sits before the title, changed sits beside the date
      expect(
        u.querySelector('[data-unread-mark]')!.closest('[data-slot]')!.getAttribute('data-slot'),
      ).toBe('unread');
      expect(
        c.querySelector('[data-changed-mark]')!.closest('[data-slot]')!.getAttribute('data-slot'),
      ).toBe('changed');
    }
  });

  it('opening the report clears it, and the Library tab count goes down', () => {
    const { data, unread } = markedWorkspace();
    const { container } = renderLibrary(data);
    fireEvent.click(screen.getByRole('button', { name: 'Compact list' }));
    expect(item(container, unread.id).querySelector('[data-unread-mark]')).toBeTruthy();
    expect(container.querySelector('[data-tab-unread]')?.textContent).toBe('1');

    fireEvent.click(screen.getByRole('link', { name: unread.title }));
    expect(container.querySelector('[data-library-item]')).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'Back to the Library' }));

    expect(item(container, unread.id)).toBeTruthy();
    expect(item(container, unread.id).querySelector('[data-unread-mark]')).toBeNull();
    expect(container.querySelector('[data-library-item] [data-unread-mark]')).toBeNull();
    expect(container.querySelector('[data-tab-unread]')).toBeNull();
    // Opened just now: not changed since either
    expect(item(container, unread.id).querySelector('[data-changed-mark]')).toBeNull();
    const titleLink = item(container, unread.id).querySelector('[data-slot="title"]')!;
    expect(titleLink.className).toContain('font-normal');
  });

  it('shows no unread mark and no tab count when the owner opened every report', () => {
    const { data } = markedWorkspace();
    data.documents = data.documents.map((d) =>
      d.projectId === 'prj_rem' ? { ...d, lastViewedAt: '2026-12-07T10:00:00.000Z' } : d,
    );
    const { container } = renderLibrary(data);
    for (const [label] of VIEWS) {
      fireEvent.click(screen.getByRole('button', { name: label }));
      expect(items(container)).toHaveLength(3);
      expect(container.querySelector('[data-unread-mark]')).toBeNull();
      expect(screen.queryByRole('img', { name: 'Not opened yet' })).toBeNull();
    }
    expect(container.querySelector('[data-tab-unread]')).toBeNull();
  });

  it('marks a never-opened report even on a first ever visit to the project', () => {
    const { data, unread } = markedWorkspace();
    data.projects = data.projects.map((p) =>
      p.id === 'prj_rem' ? { ...p, lastViewedAt: undefined } : p,
    );
    const { container } = renderLibrary(data);
    expect(item(container, unread.id).querySelector('[data-unread-mark]')).toBeTruthy();
  });
});
