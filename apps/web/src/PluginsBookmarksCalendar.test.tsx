import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { AttachedFile, WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import {
  getPluginPrefs,
  PLUGIN_KEY_PREFIX,
  resetPluginMemoryFallback,
  setPluginEnabled,
} from './lib/plugins';
import { AgentsPage } from './pages/AgentsPage';
import { BookmarksPage } from './pages/BookmarksPage';
import { CalendarPage } from './pages/CalendarPage';
import { GuidesPage } from './pages/GuidesPage';
import { PortfolioPage } from './pages/PortfolioPage';
import { SettingsPage } from './pages/SettingsPage';
import { WorkspaceProvider } from './state/workspace';

beforeEach(() => {
  window.localStorage.clear();
  resetPluginMemoryFallback();
  setPluginEnabled('bookmarks', true);
  setPluginEnabled('calendar', false);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  resetPluginMemoryFallback();
});

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location">{`${loc.pathname}${loc.search}`}</div>;
}

function renderPluginsApp(
  path = '/settings',
  { data = INITIAL_WORKSPACE, server = false }: { data?: WorkspaceData; server?: boolean } = {},
) {
  return render(
    <WorkspaceProvider initialData={data} {...(server ? { initialConnectionMode: 'server' } : {})}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<PortfolioPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/guides" element={<GuidesPage />} />
            <Route path="/bookmarks" element={<BookmarksPage />} />
            <Route path="/calendar" element={<CalendarPage />} />
            <Route path="/agents" element={<AgentsPage />} />
          </Route>
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

describe('Optional Plugins in Settings & SidebarMore', () => {
  it('toggles Bookmarks and Calendar plugins in Settings and updates the More menu dynamically', () => {
    renderPluginsApp('/settings');

    const bookmarksToggle = document.querySelector<HTMLButtonElement>('[data-plugin-toggle="bookmarks"]')!;
    const calendarToggle = document.querySelector<HTMLButtonElement>('[data-plugin-toggle="calendar"]')!;
    expect(bookmarksToggle.getAttribute('aria-pressed')).toBe('true');
    expect(calendarToggle.getAttribute('aria-pressed')).toBe('false');

    // Enable Calendar plugin
    fireEvent.click(calendarToggle);
    expect(calendarToggle.getAttribute('aria-pressed')).toBe('true');
    expect(window.localStorage.getItem(`${PLUGIN_KEY_PREFIX}calendar`)).toBe('1');

    // Sidebar More menu now includes Calendar
    const more = screen.getByRole('button', { name: 'More' });
    fireEvent.click(more);
    const menu = screen.getByRole('menu', { name: 'More' });
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Settings',
      'Guides',
      'Bookmarks',
      'Calendar',
      'Connected agents',
    ]);
    fireEvent.keyDown(window, { key: 'Escape' });

    // Disable Bookmarks plugin
    fireEvent.click(bookmarksToggle);
    expect(bookmarksToggle.getAttribute('aria-pressed')).toBe('false');
    expect(window.localStorage.getItem(`${PLUGIN_KEY_PREFIX}bookmarks`)).toBe('0');

    fireEvent.click(more);
    const menuAfter = screen.getByRole('menu', { name: 'More' });
    expect(within(menuAfter).getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Settings',
      'Guides',
      'Calendar',
      'Connected agents',
    ]);
  });

  it('keeps independent storage keys across cross-tab updates and falls back to session memory if storage throws', () => {
    const setItemSpy = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    const res = setPluginEnabled('calendar', true);
    expect(res.persisted).toBe(false);
    expect(getPluginPrefs().calendar).toBe(true);
    setItemSpy.mockRestore();

    // Cross-tab update for bookmarks does not clobber calendar
    window.localStorage.setItem(`${PLUGIN_KEY_PREFIX}calendar`, '1');
    window.localStorage.setItem(`${PLUGIN_KEY_PREFIX}bookmarks`, '0');
    window.dispatchEvent(new StorageEvent('storage', { key: `${PLUGIN_KEY_PREFIX}bookmarks` }));
    expect(getPluginPrefs()).toEqual({ bookmarks: false, calendar: true });
  });
});

describe('Bookmarks plugin page', () => {
  it('shows opt-in banner when disabled and can be enabled in one click', () => {
    setPluginEnabled('bookmarks', false);
    renderPluginsApp('/bookmarks');
    expect(document.querySelector('[data-plugin-disabled="bookmarks"]')).toBeTruthy();
    fireEvent.click(document.querySelector('[data-plugin-enable="bookmarks"]')!);
    expect(document.querySelector('[data-plugin-disabled="bookmarks"]')).toBeNull();
    expect(document.querySelector('[data-bookmarks-toolbar]')).toBeTruthy();
  });

  it('validates URL length <= 2000 (including post-normalization) and keeps quick-add destination synced with active projects', async () => {
    const activeProject = {
      ...INITIAL_WORKSPACE.projects[0]!,
      id: 'prj_active_bm',
      name: 'Active Owner Project',
      isSample: false,
    };
    const archivedProject = {
      ...activeProject,
      id: 'prj_archived_bm',
      name: 'Archived Only Filter',
      archivedAt: '2026-11-01T00:00:00.000Z',
    };
    const data: WorkspaceData = {
      ...INITIAL_WORKSPACE,
      projects: [activeProject, archivedProject],
    };
    renderPluginsApp('/bookmarks', { data });

    // Filter to the archived project first, then open Quick-Add
    fireEvent.change(document.querySelector('[data-bookmarks-filter-project]')!, {
      target: { value: archivedProject.id },
    });
    fireEvent.click(document.querySelector('[data-bookmark-add-toggle]')!);
    const projectSelect = document.querySelector<HTMLSelectElement>('[data-bookmark-add-project]')!;
    // Must point to active project, never the hidden archived project
    expect(projectSelect.value).toBe(activeProject.id);

    // Overlong URL (> 2000 chars) is rejected before mutating offline workspace
    const overlong = `https://example.com/${'a'.repeat(1990)}`;
    fireEvent.change(document.querySelector('[data-bookmark-add-url]')!, {
      target: { value: overlong },
    });
    fireEvent.submit(document.querySelector('[data-bookmark-add-form]')!);
    expect(screen.getByRole('alert').textContent).toContain('2000');

    // Valid URL saves into the active project
    fireEvent.change(document.querySelector('[data-bookmark-add-url]')!, {
      target: { value: 'https://docs.example.com/active-save' },
    });
    fireEvent.change(document.querySelector('[data-bookmark-add-name]')!, {
      target: { value: 'Active Target Link' },
    });
    fireEvent.submit(document.querySelector('[data-bookmark-add-form]')!);

    // Clear filter and confirm it landed in the active project, not the archived project
    fireEvent.click(document.querySelector('[data-bookmarks-clear-filters]')!);
    await waitFor(() => expect(screen.getByText('Active Target Link')).toBeTruthy());
  });

  it('uses DeleteThingConfirm with explicit stored-copy & reference warning when deleting linked source bookmarks', async () => {
    const project = INITIAL_WORKSPACE.projects[0]!;
    const linkedItem = INITIAL_WORKSPACE.items.find((i) => i.projectId === project.id)!;
    const storedBookmark: AttachedFile = {
      id: 'file_stored_cloud_copy',
      projectId: project.id,
      name: 'Signed Agreement Cloud Link',
      folder: 'Legal',
      topic: 'Legal',
      fileType: 'pdf',
      sizeLabel: '240 KB',
      hasContent: true,
      locationType: 'cloud',
      location: 'https://drive.google.com/file/d/signed123/view',
      certainty: 'confirmed',
      updatedAt: '2026-12-05T10:00:00.000Z',
      summary: 'Signed agreement with frozen local copy',
      previewSections: [],
    };
    const data: WorkspaceData = {
      ...INITIAL_WORKSPACE,
      files: [storedBookmark, ...INITIAL_WORKSPACE.files],
      items: INITIAL_WORKSPACE.items.map((i) =>
        i.id === linkedItem.id ? { ...i, evidenceFileIds: [...i.evidenceFileIds, storedBookmark.id] } : i,
      ),
    };

    renderPluginsApp('/bookmarks', { data });
    fireEvent.click(screen.getByRole('button', { name: 'Delete Signed Agreement Cloud Link' }));

    const dialog = screen.getByRole('alertdialog', { name: 'Delete Signed Agreement Cloud Link' });
    expect(dialog.textContent).toContain('stored local source copy');
    expect(dialog.textContent).toContain('linked as a source in 1');
    // Safe Cancel button has focus
    const cancelBtn = within(dialog).getByRole('button', { name: 'Cancel' });
    expect(document.activeElement).toBe(cancelBtn);

    // Cancel preserves bookmark
    fireEvent.click(cancelBtn);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByText('Signed Agreement Cloud Link')).toBeTruthy();

    // Confirm removes bookmark
    fireEvent.click(screen.getByRole('button', { name: 'Delete Signed Agreement Cloud Link' }));
    const dialog2 = screen.getByRole('alertdialog');
    fireEvent.click(dialog2.querySelector('[data-delete-go]')!);
    await waitFor(() => expect(screen.queryByText('Signed Agreement Cloud Link')).toBeNull());
  });

  it('reconciles server IDs on delayed POST, sends dirty-field-only PATCH, and rolls back when write + refresh both fail', async () => {
    const project = INITIAL_WORKSPACE.projects[0]!;
    const existing: AttachedFile = {
      id: 'file_srv_existing',
      projectId: project.id,
      name: 'Initial Title',
      folder: 'Docs',
      topic: 'Docs',
      fileType: 'note',
      sizeLabel: 'Web link',
      hasContent: false,
      locationType: 'web',
      location: 'https://example.com/initial',
      certainty: 'sourced',
      updatedAt: '2026-12-10T10:00:00.000Z',
      summary: 'Initial note',
      previewSections: [],
    };
    const serverWorkspace: WorkspaceData = {
      ...INITIAL_WORKSPACE,
      files: [existing],
    };

    let resolvePost!: (res: Response) => void;
    const patchBodies: Array<Record<string, unknown>> = [];
    let failWrites = false;

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url.includes('/api/workspace')) {
        if (failWrites) return Promise.resolve(new Response('', { status: 500 }));
        return Promise.resolve(new Response(JSON.stringify(serverWorkspace), { status: 200 }));
      }
      if (url.includes('/api/files') && method === 'POST') {
        return new Promise<Response>((resolve) => {
          resolvePost = resolve;
        });
      }
      if (url.includes('/api/files/file_srv_existing') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        patchBodies.push(body);
        if (failWrites) return Promise.resolve(new Response('', { status: 500 }));
        const updated = { ...existing, ...body, updatedAt: '2026-12-10T11:00:00.000Z' };
        serverWorkspace.files = serverWorkspace.files.map((f) =>
          f.id === existing.id ? updated : f,
        );
        return Promise.resolve(new Response(JSON.stringify({ file: updated }), { status: 200 }));
      }
      if (url.includes('/api/files/file_srv_existing') && method === 'DELETE') {
        if (failWrites) return Promise.resolve(new Response('', { status: 500 }));
        serverWorkspace.files = serverWorkspace.files.filter((f) => f.id !== existing.id);
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPluginsApp('/bookmarks', { data: serverWorkspace, server: true });

    // 1. Delayed POST marks optimistic row pending (disabling edit/delete/preview), then reconciles to real server ID
    fireEvent.click(document.querySelector('[data-bookmark-add-toggle]')!);
    fireEvent.change(document.querySelector('[data-bookmark-add-url]')!, {
      target: { value: 'https://docs.example.com/reconcile' },
    });
    fireEvent.change(document.querySelector('[data-bookmark-add-name]')!, {
      target: { value: 'Reconciled Link' },
    });
    fireEvent.submit(document.querySelector('[data-bookmark-add-form]')!);

    await waitFor(() => expect(document.querySelector('[data-bookmark-pending="1"]')).toBeTruthy());
    const pendingRow = document.querySelector('[data-bookmark-pending="1"]') as HTMLElement;
    expect(within(pendingRow).getByRole('button', { name: 'Edit Reconciled Link' }).hasAttribute('disabled')).toBe(true);

    const serverCreated: AttachedFile = {
      ...existing,
      id: 'file_srv_real_99',
      name: 'Reconciled Link',
      location: 'https://docs.example.com/reconcile',
    };
    serverWorkspace.files = [serverCreated, ...serverWorkspace.files];
    await act(async () => {
      resolvePost(new Response(JSON.stringify({ file: serverCreated }), { status: 201 }));
    });
    await waitFor(() => expect(document.querySelector('[data-bookmark="file_srv_real_99"]')).toBeTruthy());
    expect(document.querySelector('[data-bookmark-pending="1"]')).toBeNull();

    // 2. Title-only edit sends ONLY { name } (never overwrites concurrent URL/topic/summary)
    fireEvent.click(screen.getByRole('button', { name: 'Edit Initial Title' }));
    const nameInput = document.querySelector<HTMLInputElement>('[data-bookmark-edit-name]')!;
    expect(document.activeElement).toBe(nameInput);
    fireEvent.change(nameInput, { target: { value: 'Updated Title Only' } });
    fireEvent.click(document.querySelector('[data-bookmark-edit-save]')!);

    await waitFor(() => expect(patchBodies).toHaveLength(1));
    expect(patchBodies[0]).toEqual({ name: 'Updated Title Only' });

    // 3. Explicit rollback when BOTH DELETE and refresh fail
    failWrites = true;
    fireEvent.click(screen.getByRole('button', { name: 'Delete Updated Title Only' }));
    fireEvent.click(screen.getByRole('alertdialog').querySelector('[data-delete-go]')!);
    await waitFor(() => expect(screen.getByText('Updated Title Only')).toBeTruthy());
  });
});

describe('Calendar plugin page', () => {
  it('shows opt-in banner when disabled, renders Agenda & Month views, updates selected day across months, and exports .ics with cleanup', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-12-31T15:00:00.000Z'));

    renderPluginsApp('/calendar');
    expect(document.querySelector('[data-plugin-disabled="calendar"]')).toBeTruthy();

    fireEvent.click(document.querySelector('[data-plugin-enable="calendar"]')!);
    expect(document.querySelector('[data-calendar-agenda]')).toBeTruthy();
    expect(document.querySelector('[data-calendar-tz]')!.textContent).toBeTruthy();

    const agendaEvents = document.querySelectorAll('[data-calendar-event]');
    expect(agendaEvents.length).toBeGreaterThan(0);

    // Filter to stages only
    fireEvent.change(document.querySelector('[data-calendar-filter-kind]')!, {
      target: { value: 'stage' },
    });
    const stageEvents = [...document.querySelectorAll('[data-calendar-event]')];
    expect(stageEvents.length).toBeGreaterThan(0);
    expect(stageEvents.every((el) => el.getAttribute('data-calendar-event')?.startsWith('stage:'))).toBe(true);

    // Switch to Month view & check accessible full-date label + aria-current="date"
    fireEvent.change(document.querySelector('[data-calendar-filter-kind]')!, {
      target: { value: 'all' },
    });
    fireEvent.click(document.querySelector('[data-calendar-view="month"]')!);
    expect(document.querySelector('[data-calendar-month-label]')!.textContent).toBe('December 2026');

    const dec31 = document.querySelector<HTMLButtonElement>('[data-calendar-day="2026-12-31"]')!;
    expect(dec31.getAttribute('aria-current')).toBe('date');
    expect(dec31.getAttribute('aria-label')).toContain('Dec 31, 2026');

    // Moving to Jan 2027 keeps day 31; moving to Feb 2027 clamps to Feb 28 cleanly
    fireEvent.click(document.querySelector('[data-calendar-next-month]')!);
    expect(document.querySelector('[data-calendar-month-label]')!.textContent).toBe('January 2027');
    expect(document.querySelector('[data-calendar-day="2027-01-31"]')?.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(document.querySelector('[data-calendar-next-month]')!);
    expect(document.querySelector('[data-calendar-month-label]')!.textContent).toBe('February 2027');
    expect(document.querySelector('[data-calendar-day="2027-02-28"]')?.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(document.querySelector('[data-calendar-today]')!);
    expect(document.querySelector('[data-calendar-month-label]')!.textContent).toBe('December 2026');

    // Export .ics generates a Blob download AND revokes the exact Blob URL after timeout
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:pharos-test-ics');
    const revokeUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    fireEvent.click(document.querySelector('[data-calendar-export-ics]')!);
    expect(createUrlSpy).toHaveBeenCalledTimes(1);
    expect(createUrlSpy.mock.calls[0]?.[0]).toBeInstanceOf(Blob);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(revokeUrlSpy).toHaveBeenCalledWith('blob:pharos-test-ics');
  });

  it('copies /api/calendar.ics feed URL with includeSamples=0 when samples are hidden in server mode', async () => {
    setPluginEnabled('calendar', true);
    window.localStorage.setItem('pharos-v2-hide-samples', '1');
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });

    renderPluginsApp('/calendar', { server: true });
    const copyBtn = document.querySelector<HTMLButtonElement>('[data-calendar-copy-feed]')!;
    expect(copyBtn).toBeTruthy();
    fireEvent.click(copyBtn);
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]?.[0]).toContain('/api/calendar.ics?');
    expect(writeText.mock.calls[0]?.[0]).toContain('includeSamples=0');
  });
});
