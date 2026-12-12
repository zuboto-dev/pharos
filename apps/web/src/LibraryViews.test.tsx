import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { App } from './App';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.history.pushState({}, '', '/');
});

/** Accessibility Audit with one report not pinned first, then two pinned ones. */
function pinnedWorkspace(): WorkspaceData {
  const batch = INITIAL_WORKSPACE.documents.find((d) => d.id === 'doc_rem_batch')!;
  const signoff = INITIAL_WORKSPACE.documents.find((d) => d.id === 'doc_rem_signoff')!;
  const extra = { ...batch, id: 'doc_rem_extra', title: 'Vendor Letters Index', pinned: true };
  return {
    ...INITIAL_WORKSPACE,
    documents: [
      ...INITIAL_WORKSPACE.documents.filter((d) => d.projectId !== 'prj_rem'),
      { ...signoff, pinned: false },
      { ...batch, pinned: true },
      extra,
    ],
  };
}

function renderLibrary(data: WorkspaceData, mode: 'server' | 'offline' = 'offline') {
  return render(
    <WorkspaceProvider initialData={data} initialConnectionMode={mode}>
      <MemoryRouter initialEntries={['/projects/prj_rem/docs']}>
        <Routes>
          <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

const groupIds = (root: HTMLElement, group: 'pinned' | 'other') =>
  [
    ...root.querySelectorAll<HTMLElement>(`[data-library-group="${group}"] [data-library-item]`),
  ].map((el) => el.dataset['libraryItem']);

describe('Library Pinned group', () => {
  it('shows the pinned reports first, in their order, as a Pinned group in every view', () => {
    const { container } = renderLibrary(pinnedWorkspace());

    // Cards (the first view): group label, then the pinned cards, then the rest
    const group = container.querySelector<HTMLElement>('[data-library-group="pinned"]')!;
    expect(group).toBeTruthy();
    expect(within(group).getByText('Pinned')).toBeTruthy();
    expect(group.querySelector('[data-library-layout="grid"]')).toBeTruthy();
    expect(groupIds(container, 'pinned')).toEqual(['doc_rem_batch', 'doc_rem_extra']);
    expect(groupIds(container, 'other')).toEqual(['doc_rem_signoff']);
    const allItems = [...container.querySelectorAll<HTMLElement>('[data-library-item]')].map(
      (el) => el.dataset['libraryItem'],
    );
    expect(allItems).toEqual(['doc_rem_batch', 'doc_rem_extra', 'doc_rem_signoff']);
    // Each pinned card has its pin button pressed
    for (const card of group.querySelectorAll('[data-library-item]')) {
      const pin = within(card as HTMLElement).getByRole('button', { name: /^Unpin/ });
      expect(pin.getAttribute('aria-pressed')).toBe('true');
    }

    // Compact list: the same group at the top, one row per report
    fireEvent.click(screen.getByRole('button', { name: 'Compact list' }));
    const listGroup = container.querySelector<HTMLElement>('[data-library-group="pinned"]')!;
    expect(listGroup.querySelector('[data-library-layout="list"]')).toBeTruthy();
    expect(groupIds(container, 'pinned')).toEqual(['doc_rem_batch', 'doc_rem_extra']);
    expect(groupIds(container, 'other')).toEqual(['doc_rem_signoff']);
    expect(
      container.querySelector('[data-library-group]')!.getAttribute('data-library-group'),
    ).toBe('pinned');

    // All four views show the group at the top with the same reports
    const views = [
      ['Compact list', 'list'],
      ['Cards', 'grid'],
      ['Cards with pictures', 'media'],
      ['List with pictures', 'rows'],
    ] as const;
    for (const [label, layout] of views) {
      fireEvent.click(screen.getByRole('button', { name: label }));
      const first = container.querySelector<HTMLElement>('[data-library-group]')!;
      expect(first.dataset['libraryGroup']).toBe('pinned');
      expect(first.querySelector(`[data-library-layout="${layout}"]`)).toBeTruthy();
      expect(groupIds(container, 'pinned')).toEqual(['doc_rem_batch', 'doc_rem_extra']);
      expect(groupIds(container, 'other')).toEqual(['doc_rem_signoff']);
    }

    // The search narrows the group too; the sidebar's Pinned list shows no second label
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search reports' }), {
      target: { value: 'Vendor Letters' },
    });
    expect(groupIds(container, 'pinned')).toEqual(['doc_rem_extra']);
    expect(container.querySelector('[data-library-group="other"]')).toBeNull();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search reports' }), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Pinned/ }));
    expect(container.querySelector('[data-library-group]')).toBeNull();
    expect(
      [...container.querySelectorAll<HTMLElement>('[data-library-item]')].map(
        (el) => el.dataset['libraryItem'],
      ),
    ).toEqual(['doc_rem_batch', 'doc_rem_extra']);
  });

  it('shows no Pinned group when nothing in the project is pinned', () => {
    const data = pinnedWorkspace();
    data.documents = data.documents.map((d) => ({ ...d, pinned: false }));
    const { container } = renderLibrary(data);
    expect(container.querySelector('[data-library-group]')).toBeNull();
    expect(container.querySelectorAll('[data-library-item]')).toHaveLength(3);
  });

  it('pins and unpins from the Library: the group changes and the server is called', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const pin = url.match(/^\/api\/documents\/([^/]+)\/pin$/);
      if (pin && init?.method === 'POST') {
        return new Response(JSON.stringify({ document: { id: pin[1] } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      // Keep what the page shows: no fresh workspace comes back
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    window.localStorage.setItem('pharos-v2-library-view', 'list');
    const { container } = renderLibrary(pinnedWorkspace(), 'server');
    const pinCalls = () =>
      fetchMock.mock.calls
        .filter(([, opts]) => opts?.method === 'POST')
        .map(([u]) => String(u));
    const row = (id: string) =>
      container.querySelector<HTMLElement>(`[data-library-item="${id}"]`)!;

    // Pin the report that was not pinned: it joins the group, after the others
    const pinButton = within(row('doc_rem_signoff')).getByRole('button', { name: /^Pin/ });
    expect(pinButton.getAttribute('title')).toMatch(/^Pin/);
    fireEvent.click(pinButton);
    expect(groupIds(container, 'pinned')).toEqual([
      'doc_rem_signoff',
      'doc_rem_batch',
      'doc_rem_extra',
    ]);
    expect(container.querySelector('[data-library-group="other"]')).toBeNull();
    expect(pinCalls()).toEqual(['/api/documents/doc_rem_signoff/pin']);
    await waitFor(() =>
      expect(
        within(row('doc_rem_signoff'))
          .getByRole('button', { name: /^Unpin/ })
          .hasAttribute('disabled'),
      ).toBe(false),
    );

    // Unpin one: it leaves the group
    const unpin = within(row('doc_rem_batch')).getByRole('button', { name: /^Unpin/ });
    expect(unpin.getAttribute('title')).toMatch(/^Unpin/);
    fireEvent.click(unpin);
    expect(groupIds(container, 'pinned')).toEqual(['doc_rem_signoff', 'doc_rem_extra']);
    expect(groupIds(container, 'other')).toEqual(['doc_rem_batch']);
    expect(pinCalls()).toEqual([
      '/api/documents/doc_rem_signoff/pin',
      '/api/documents/doc_rem_batch/pin',
    ]);
    await waitFor(() =>
      expect(
        within(row('doc_rem_batch')).getByRole('button', { name: /^Pin/ }).hasAttribute('disabled'),
      ).toBe(false),
    );
  });
});

const layout = (root: HTMLElement) =>
  root.querySelector<HTMLElement>('[data-library-layout]')?.dataset['libraryLayout'];

describe('Library views', () => {
  it('switches between compact list, cards and cards with pictures, with the same reports, and remembers the choice', () => {
    window.history.pushState({}, '', '/projects/prj_rem/docs');
    const first = render(<App />);
    const root = first.container;
    // Cards are the first view
    expect(layout(root)).toBe('grid');
    const cardCount = root.querySelectorAll('[data-library-layout="grid"] > *').length;
    expect(cardCount).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Compact list' }));
    expect(layout(root)).toBe('list');
    expect(root.querySelectorAll('[data-library-item]')).toHaveLength(cardCount);
    expect(window.localStorage.getItem('pharos-v2-library-view')).toBe('list');
    // No certainty mark in the list: it needed a legend (certainty stays on the report page)
    expect(root.querySelectorAll('[data-library-item] [data-certainty-mark]')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Cards with pictures' }));
    expect(layout(root)).toBe('media');
    const media = [...root.querySelectorAll<HTMLElement>('[data-library-media]')];
    expect(media).toHaveLength(cardCount);
    for (const el of media) {
      expect(['picture', 'file', 'none']).toContain(el.dataset['libraryMedia']);
    }
    expect(window.localStorage.getItem('pharos-v2-library-view')).toBe('media');

    // The search narrows this view like the others
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search reports' }), {
      target: { value: 'no report has this text' },
    });
    expect(root.querySelectorAll('[data-library-item]')).toHaveLength(0);
    first.unmount();

    // A new visit opens in the view chosen last
    window.history.pushState({}, '', '/projects/prj_rem/docs');
    const second = render(<App />);
    expect(layout(second.container)).toBe('media');
    expect(
      screen.getByRole('button', { name: 'Cards with pictures' }).getAttribute('aria-pressed'),
    ).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Cards' }));
    expect(layout(second.container)).toBe('grid');
    expect(window.localStorage.getItem('pharos-v2-library-view')).toBe('grid');
  });

  it('uses the report chart as the card picture, and a plain mark when there is none', () => {
    window.history.pushState({}, '', '/projects/prj_permit/docs');
    window.localStorage.setItem('pharos-v2-library-view', 'media');
    const { container } = render(<App />);
    const kinds = [...container.querySelectorAll<HTMLElement>('[data-library-media]')].map(
      (el) => el.dataset['libraryMedia'],
    );
    expect(kinds.length).toBeGreaterThan(0);
    expect(kinds).toContain('picture');
    const picture = container.querySelector('[data-library-media="picture"] iframe');
    expect(picture?.getAttribute('sandbox')).toBe('');
  });

  it('shows a list with pictures: one row per report with a small picture, title, folder, project and date', () => {
    window.history.pushState({}, '', '/projects/prj_permit/docs');
    const first = render(<App />);
    const root = first.container;
    const cardCount = root.querySelectorAll('[data-library-layout="grid"] > *').length;
    expect(cardCount).toBeGreaterThan(0);

    const button = screen.getByRole('button', { name: 'List with pictures' });
    expect(button.getAttribute('title')).toBe('List with pictures');
    fireEvent.click(button);
    expect(layout(root)).toBe('rows');
    expect(window.localStorage.getItem('pharos-v2-library-view')).toBe('rows');
    const rows = [...root.querySelectorAll<HTMLElement>('[data-library-layout="rows"] [data-library-item]')];
    expect(rows).toHaveLength(cardCount);
    for (const row of rows) {
      const media = row.querySelector<HTMLElement>('[data-library-media]')!;
      expect(['picture', 'file', 'none']).toContain(media.dataset['libraryMedia']);
      // Fixed small picture on the left
      expect(media.className).toContain('w-[120px]');
      expect(media.className).toContain('h-20');
      expect(row.firstElementChild!.firstElementChild).toBe(media);
      expect(row.textContent).toContain('Studio Permit & Launch');
      expect(row.querySelector('[data-certainty-mark]')).toBeNull();
      expect(row.querySelector('[data-library-date]')).toBeTruthy();
      expect(row.querySelector('a[href^="/projects/prj_permit/docs/"]')).toBeTruthy();
    }
    expect(rows.some((r) => r.querySelector('[data-library-media="picture"]'))).toBe(true);

    // The search narrows this view like the others
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search reports' }), {
      target: { value: 'no report has this text' },
    });
    expect(root.querySelectorAll('[data-library-item]')).toHaveLength(0);
    first.unmount();

    // Remembered on the next visit
    window.history.pushState({}, '', '/projects/prj_permit/docs');
    const second = render(<App />);
    expect(layout(second.container)).toBe('rows');
  });
});
