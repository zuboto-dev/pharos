import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import {
  DEFAULT_UI_PREFERENCES,
  mergeUiPreferences,
  type UiPreferences,
  type UpdateUiPreferencesInput,
  type WorkspaceData,
} from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import {
  ALERT_PREFS_KEY,
  applyServerAlertPrefs,
  getAlertPrefs,
  resetAlertPrefsCache,
  setAlertPosition,
  setBrowserNotificationsEnabled,
  useAlertPrefs,
} from './lib/liveAlerts';
import {
  applyServerPluginPrefs,
  getPluginPrefs,
  resetPluginMemoryFallback,
  setPluginEnabled,
  usePluginPrefs,
} from './lib/plugins';
import {
  applyServerSidebarPinned,
  getSidebarPinned,
  resetSidebarPinnedCache,
  SIDEBAR_PINNED_KEY,
  useSidebarPinned,
} from './lib/sidebar';
import { BookmarksPage } from './pages/BookmarksPage';
import { CalendarPage } from './pages/CalendarPage';
import { SettingsPage } from './pages/SettingsPage';
import { useWorkspace, WorkspaceProvider } from './state/workspace';

class MockEventSource {
  static instances: MockEventSource[] = [];
  private listeners = new Map<string, Array<(ev: MessageEvent) => void>>();
  onerror: ((ev: Event) => void) | null = null;
  closed = false;

  constructor(public url: string) {
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, fn: (ev: MessageEvent) => void) {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
    const arr = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      arr.filter((x) => x !== fn),
    );
  }

  emit(type: string, data: unknown) {
    const ev = { data: JSON.stringify(data) } as MessageEvent;
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
  }

  triggerError() {
    this.onerror?.(new Event('error'));
  }

  close() {
    this.closed = true;
  }
}

function makeWorkspaceOnlySamples(): WorkspaceData {
  const data = structuredClone(INITIAL_WORKSPACE);
  data.projects = data.projects.map((p) => ({ ...p, isSample: true }));
  return data;
}

function makeWorkspaceWithOwnProject(): WorkspaceData {
  const data = structuredClone(INITIAL_WORKSPACE);
  data.projects = data.projects.map((p, idx) => ({ ...p, isSample: idx !== 0 }));
  return data;
}

beforeEach(() => {
  MockEventSource.instances = [];
  window.localStorage.clear();
  window.sessionStorage.clear();
  resetPluginMemoryFallback();
  resetAlertPrefsCache();
  resetSidebarPinnedCache();
  document.documentElement.classList.remove('dark');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  MockEventSource.instances = [];
  window.localStorage.clear();
  window.sessionStorage.clear();
  resetPluginMemoryFallback();
  resetAlertPrefsCache();
  resetSidebarPinnedCache();
  document.documentElement.classList.remove('dark');
});

describe('Persistent UI Settings sync & workspace agent Mention group toggles', () => {
  it('sends partial PUT /api/settings/preferences for Theme, Alerts, Plugins, and Sidebar pin and normalizes workspace agent Mention group toggles', async () => {
    const data = makeWorkspaceWithOwnProject();
    const task = data.items[0]!;
    task.claimedBy = 'otopus:claude#7';
    task.claimedAt = '2026-12-18T12:00:00.000Z';
    task.comments = [
      ...(task.comments ?? []),
      {
        id: 'cmt_muno_settings',
        itemId: task.id,
        author: 'build-bot',
        to: 'owner',
        body: 'Ready.',
        createdAt: '2026-12-18T12:05:00.000Z',
      },
    ];

    window.localStorage.setItem(
      'pharos-v2-mention-groups',
      JSON.stringify([{ handle: 'infra', label: 'Infra', members: ['build-bot', 'claude'] }]),
    );

    let serverPrefs: UiPreferences = mergeUiPreferences(DEFAULT_UI_PREFERENCES, {});
    let revision = 0;
    const putCalls: Array<{ body: UpdateUiPreferencesInput; uiHeader: string | null }> = [];
    const savedGroups: unknown[] = [];

    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/settings/preferences' && init?.method === 'PUT') {
          const patch = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
          const headers = new Headers(init.headers);
          putCalls.push({ body: patch, uiHeader: headers.get('X-Pharos-UI') });
          serverPrefs = mergeUiPreferences(serverPrefs, patch);
          revision += 1;
          return new Response(
            JSON.stringify({ preferences: serverPrefs, persisted: true, revision, changed: true }),
            { status: 200 },
          );
        }
        if (url === '/api/settings/mention-groups' && init?.method === 'PUT') {
          const parsed = JSON.parse(String(init.body)) as { groups: unknown[] };
          savedGroups.push(parsed.groups);
          return new Response(JSON.stringify({ groups: parsed.groups }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true, toolCount: 7 }), { status: 200 });
      }),
    );

    const { container } = render(
      <WorkspaceProvider
        initialData={data}
        initialConnectionMode="server"
        initialMentionGroupsLoaded={true}
      >
        <MemoryRouter initialEntries={['/settings']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/settings" element={<SettingsPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    await act(async () => {
      fireEvent.click(container.querySelector('[data-theme-choice="dark"]')!);
    });
    await act(async () => {
      fireEvent.click(container.querySelector('[data-plugin-toggle="calendar"]')!);
    });
    await act(async () => {
      fireEvent.change(container.querySelector('[data-alert-position-select]')!, {
        target: { value: 'top-right' },
      });
    });
    await act(async () => {
      fireEvent.click(container.querySelector('[data-sidebar-pin="unpin"]')!);
    });

    await waitFor(() => expect(putCalls).toHaveLength(4));
    expect(putCalls.map((c) => c.body)).toEqual([
      { theme: 'dark' },
      { plugins: { calendar: true } },
      { alertPosition: 'top-right' },
      { sidebarPinned: false },
    ]);
    expect(putCalls.every((c) => c.uiHeader === '1')).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(getPluginPrefs().calendar).toBe(true);
    expect(getAlertPrefs().position).toBe('top-right');
    expect(window.localStorage.getItem(SIDEBAR_PINNED_KEY)).toBe('0');

    // Editing a group containing `build-bot` selects the matching chip (not extras) and never duplicates equivalent spellings
    fireEvent.click(container.querySelector('[data-mention-group-edit="infra"]')!);
    const buildBotChip = container.querySelector('[data-mention-member-toggle="build-bot"]');
    expect(buildBotChip?.getAttribute('aria-pressed')).toBe('true');
    const extrasInput = container.querySelector('[data-mention-group-extras]') as HTMLInputElement;
    expect(extrasInput.value).toBe('');
    fireEvent.change(extrasInput, { target: { value: 'Build Bot, otopus' } });
    await act(async () => {
      fireEvent.click(container.querySelector('[data-mention-group-save]')!);
    });
    await waitFor(() => expect(savedGroups).toHaveLength(1));
    expect(savedGroups[0]).toEqual([
      { handle: 'infra', label: 'Infra', members: ['build-bot', 'claude', 'otopus'] },
    ]);
  });

  it('persists CalendarPage and BookmarksPage inline Enable buttons to /api/settings/preferences', async () => {
    const data = makeWorkspaceWithOwnProject();
    setPluginEnabled('calendar', false);
    setPluginEnabled('bookmarks', false);
    const patches: UpdateUiPreferencesInput[] = [];
    let serverPrefs = mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
      plugins: { bookmarks: false, calendar: false },
    });
    let rev = 1;

    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/settings/preferences' && init?.method === 'PUT') {
          const patch = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
          patches.push(patch);
          serverPrefs = mergeUiPreferences(serverPrefs, patch);
          rev += 1;
          return new Response(
            JSON.stringify({ preferences: serverPrefs, persisted: true, revision: rev, changed: true }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    const calView = render(
      <WorkspaceProvider initialData={data} initialConnectionMode="server">
        <MemoryRouter initialEntries={['/calendar']}>
          <Routes>
            <Route path="/calendar" element={<CalendarPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await act(async () => {
      fireEvent.click(calView.container.querySelector('[data-plugin-enable="calendar"]')!);
    });
    calView.unmount();

    const bmView = render(
      <WorkspaceProvider initialData={data} initialConnectionMode="server">
        <MemoryRouter initialEntries={['/bookmarks']}>
          <Routes>
            <Route path="/bookmarks" element={<BookmarksPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await act(async () => {
      fireEvent.click(bmView.container.querySelector('[data-plugin-enable="bookmarks"]')!);
    });

    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches).toEqual([{ plugins: { calendar: true } }, { plugins: { bookmarks: true } }]);
  });

  it('fresh browser hydrates server settings without sending unsolicited migration PUTs, while legacy browser migrates atomically via ?ifAbsent=1', async () => {
    const data = makeWorkspaceWithOwnProject();
    // Case A: Fresh browser (empty localStorage) + unpersisted server -> ZERO PUT calls!
    const freshPutUrls: string[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) {
          return new Response(JSON.stringify(data), { status: 200 });
        }
        if (url === '/api/settings/mention-groups') {
          return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        }
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            freshPutUrls.push(url);
            return new Response(
              JSON.stringify({ preferences: DEFAULT_UI_PREFERENCES, persisted: true, revision: 1, changed: true }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({ preferences: DEFAULT_UI_PREFERENCES, persisted: false, revision: 0 }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    const freshView = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter initialEntries={['/settings']}>
          <SettingsPage />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    expect(freshPutUrls).toEqual([]);
    expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBeNull();
    freshView.unmount();

    // Case B: Legacy browser (pre-mount localStorage theme=dark) -> sends atomic PUT ?ifAbsent=1
    window.localStorage.clear();
    window.localStorage.setItem('pharos-v2-m1-theme', 'dark');
    MockEventSource.instances = [];
    const migrationCalls: Array<{ url: string; body: UpdateUiPreferencesInput }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) {
          return new Response(JSON.stringify(data), { status: 200 });
        }
        if (url === '/api/settings/mention-groups') {
          return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        }
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            migrationCalls.push({ url, body });
            // Simulate another browser having won the race atomically with light + calendar=true
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                  theme: 'light',
                  plugins: { calendar: true },
                }),
                persisted: true,
                revision: 1,
                changed: false,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({ preferences: DEFAULT_UI_PREFERENCES, persisted: false, revision: 0 }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter initialEntries={['/settings']}>
          <SettingsPage />
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    await waitFor(() => expect(migrationCalls).toHaveLength(1));
    expect(migrationCalls[0]).toEqual({
      url: '/api/settings/preferences?ifAbsent=1',
      body: { theme: 'dark' },
    });
    // Server's winning row (light + calendar=true) is applied cleanly
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(false));
    expect(getPluginPrefs().calendar).toBe(true);
  });

  it('never clobbers server hideSamples on failed GET (503), serializes rapid saves without flicker, reconciles via SSE, rolls back on 500, and isolates demo exit', async () => {
    const sampleOnly = makeWorkspaceOnlySamples();
    let prefsGetStatus = 503;
    let prefsPutStatus = 200;
    let serverRev = 2;
    let serverPrefs: UiPreferences = mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
      theme: 'light',
      hideSamples: false,
      plugins: { calendar: false },
    });
    const putHistory: UpdateUiPreferencesInput[] = [];
    let releaseFirstPut: (() => void) | null = null;
    let holdNextPut = false;

    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) {
          return new Response(JSON.stringify(sampleOnly), { status: 200 });
        }
        if (url === '/api/settings/mention-groups') {
          return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        }
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const patch = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            putHistory.push(patch);
            if (holdNextPut) {
              holdNextPut = false;
              await new Promise<void>((r) => {
                releaseFirstPut = r;
              });
            }
            if (prefsPutStatus !== 200) {
              return new Response(JSON.stringify({ error: 'fail' }), { status: prefsPutStatus });
            }
            serverPrefs = mergeUiPreferences(serverPrefs, patch);
            serverRev += 1;
            return new Response(
              JSON.stringify({
                preferences: serverPrefs,
                persisted: true,
                revision: serverRev,
                changed: true,
              }),
              { status: 200 },
            );
          }
          if (prefsGetStatus !== 200) {
            return new Response(JSON.stringify({ error: 'unavailable' }), { status: prefsGetStatus });
          }
          return new Response(
            JSON.stringify({ preferences: serverPrefs, persisted: true, revision: serverRev }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    let wsApi: ReturnType<typeof useWorkspace> | null = null;
    function Harness() {
      wsApi = useWorkspace();
      return (
        <div
          data-theme={wsApi.theme}
          data-samples-hidden={String(wsApi.samplesHidden)}
          data-toasts={wsApi.toasts.map((t) => t.text).join('|')}
        />
      );
    }

    const { container } = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness />
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    // 1. Initial GET returned 503 on blank workspace: ZERO PUTs sent, server hideSamples: false untouched!
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    expect(putHistory).toEqual([]);

    // 2. Server recovers; initial SSE `connected` event reconciles and loads hideSamples: false
    prefsGetStatus = 200;
    const es = MockEventSource.instances[0]!;
    await act(async () => {
      es.emit('connected', { ok: true });
    });
    await waitFor(() =>
      expect(container.querySelector('[data-samples-hidden]')?.getAttribute('data-samples-hidden')).toBe('false'),
    );

    // 3. Rapid Dark -> Light saves serialize FIFO so Light always wins with no out-of-order regression
    holdNextPut = true;
    act(() => {
      wsApi!.setTheme('dark');
      wsApi!.setTheme('light');
    });
    expect(container.querySelector('[data-theme]')?.getAttribute('data-theme')).toBe('light');
    await waitFor(() => expect(releaseFirstPut).not.toBeNull());
    await act(async () => {
      releaseFirstPut!();
    });
    await waitFor(() => expect(putHistory).toEqual([{ theme: 'dark' }, { theme: 'light' }]));
    expect(serverPrefs.theme).toBe('light');
    expect(container.querySelector('[data-theme]')?.getAttribute('data-theme')).toBe('light');

    // 4. Live SSE `preferences_updated` from another browser updates UI automatically
    serverPrefs = mergeUiPreferences(serverPrefs, { theme: 'dark', plugins: { calendar: true } });
    serverRev += 1;
    await act(async () => {
      es.emit('workspace_updated', { reason: 'preferences_updated', seq: 10 });
    });
    await waitFor(() => expect(container.querySelector('[data-theme]')?.getAttribute('data-theme')).toBe('dark'));
    expect(getPluginPrefs().calendar).toBe(true);

    // 5. Failed PUT (500) surfaces calm toast and rolls back to authoritative server theme ('dark')
    prefsPutStatus = 500;
    await act(async () => {
      await wsApi!.updateUiPreferences({ theme: 'light' });
    });
    await waitFor(() => expect(container.querySelector('[data-theme]')?.getAttribute('data-theme')).toBe('dark'));
    expect(container.querySelector('[data-toasts]')?.getAttribute('data-toasts')).toContain(
      'Could not save setting',
    );
    prefsPutStatus = 200;

    // 6. Demo sandbox isolates preferences while active & rehydrates live server state on exit without clobbering hideSamples: false
    act(() => {
      wsApi!.setDemoSandbox(true);
    });
    serverPrefs = mergeUiPreferences(serverPrefs, { theme: 'light', hideSamples: false });
    serverRev += 1;
    await act(async () => {
      es.emit('workspace_updated', { reason: 'preferences_updated', seq: 11 });
    });
    // Still dark inside demo sandbox!
    expect(container.querySelector('[data-theme]')?.getAttribute('data-theme')).toBe('dark');

    const putsBeforeExit = putHistory.length;
    await act(async () => {
      wsApi!.setDemoSandbox(false);
    });
    // Rehydrated to live server theme ('light') & hideSamples: false, with ZERO unsolicited PUTs!
    await waitFor(() => expect(container.querySelector('[data-theme]')?.getAttribute('data-theme')).toBe('light'));
    expect(container.querySelector('[data-samples-hidden]')?.getAttribute('data-samples-hidden')).toBe('false');
    expect(putHistory.length).toBe(putsBeforeExit);

    // 7. 501 adapter silently stays in browser-local fallback mode with no rollback and no error toast
    prefsPutStatus = 501;
    await act(async () => {
      const ok = await wsApi!.updateUiPreferences({ theme: 'dark' });
      expect(ok).toBe(true);
    });
    expect(container.querySelector('[data-theme]')?.getAttribute('data-theme')).toBe('dark');
  });

  it('applies authoritative server alert & plugin preferences without clobbering browser-local browserEnabled permission', () => {
    setBrowserNotificationsEnabled(true);
    applyServerAlertPrefs({ screenEnabled: false, position: 'bottom-right' });
    expect(getAlertPrefs()).toEqual({
      screenEnabled: false,
      browserEnabled: true,
      position: 'bottom-right',
    });

    applyServerPluginPrefs({ bookmarks: false, calendar: true });
    expect(getPluginPrefs()).toEqual({ bookmarks: false, calendar: true });
  });

  it('serializes legacy ?ifAbsent=1 migration ahead of an early user click so sibling legacy settings are never lost', async () => {
    const data = makeWorkspaceWithOwnProject();
    window.localStorage.setItem('pharos-v2-m1-theme', 'dark');
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');

    let serverPrefs = mergeUiPreferences(DEFAULT_UI_PREFERENCES, {});
    let persisted = false;
    let rev = 0;
    const putSequence: Array<{ url: string; body: UpdateUiPreferencesInput }> = [];
    let releaseGet: (() => void) | null = null;

    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') {
          return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        }
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            putSequence.push({ url, body });
            const isIfAbsent = url.includes('ifAbsent=1');
            if (isIfAbsent && persisted) {
              return new Response(
                JSON.stringify({
                  preferences: serverPrefs,
                  persisted: true,
                  revision: rev,
                  epoch: 'ep-a',
                  changed: false,
                }),
                { status: 200 },
              );
            }
            serverPrefs = mergeUiPreferences(serverPrefs, body);
            persisted = true;
            rev += 1;
            return new Response(
              JSON.stringify({
                preferences: serverPrefs,
                persisted: true,
                revision: rev,
                epoch: 'ep-a',
                changed: true,
              }),
              { status: 200 },
            );
          }
          // Delay initial GET until after user clicks unpin sidebar
          await new Promise<void>((r) => {
            releaseGet = r;
          });
          return new Response(
            JSON.stringify({
              preferences: serverPrefs,
              persisted,
              revision: rev,
              epoch: 'ep-a',
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    let wsApi: ReturnType<typeof useWorkspace> | null = null;
    function Harness() {
      wsApi = useWorkspace();
      return <div data-theme={wsApi.theme} />;
    }

    render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness />
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    // Wait until initial GET is in flight, then user unpins sidebar BEFORE GET finishes
    await waitFor(() => expect(releaseGet).not.toBeNull());
    await act(async () => {
      await wsApi!.updateUiPreferences({ sidebarPinned: false });
    });
    releaseGet!();

    // Migration ?ifAbsent=1 MUST have executed FIRST, followed by sidebarPinned: false!
    expect(putSequence).toEqual([
      {
        url: '/api/settings/preferences?ifAbsent=1',
        body: { theme: 'dark', plugins: { calendar: true } },
      },
      {
        url: '/api/settings/preferences',
        body: { sidebarPinned: false },
      },
    ]);
    expect(serverPrefs.theme).toBe('dark');
    expect(serverPrefs.plugins.calendar).toBe(true);
    expect(serverPrefs.sidebarPinned).toBe(false);
  });

  it('never migrates blank-workspace automatic sample hiding on subsequent reloads', async () => {
    const sampleOnly = makeWorkspaceOnlySamples();
    const putUrls: string[] = [];

    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) {
          return new Response(JSON.stringify(sampleOnly), { status: 200 });
        }
        if (url === '/api/settings/mention-groups') {
          return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        }
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') putUrls.push(url);
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-blank',
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    // First mount: auto-hides locally (sets HIDE_SAMPLES_KEY='1' + auto marker)
    const first = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <SettingsPage />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-hide-samples')).toBe('1'));
    expect(putUrls).toEqual([]);
    first.unmount();

    // Second mount (reload): MUST still send ZERO migration PUTs!
    MockEventSource.instances = [];
    const second = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <SettingsPage />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    expect(putUrls).toEqual([]);
    second.unmount();
  });

  it('rolls back pre-hydration failed plugin/sidebar saves, surfaces queued failures, resets revision on epoch change, and isolates demo/cross-tab storage', async () => {
    const data = makeWorkspaceWithOwnProject();
    let getStatus = 503;
    let epoch = 'ep-1';
    let serverRev = 20;
    let serverPrefs = mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
      theme: 'light',
      plugins: { calendar: false },
      sidebarPinned: true,
    });
    let nextPutFailures: number[] = [500, 500];
    let holdPut = false;
    let releasePut: (() => void) | null = null;

    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') {
          return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        }
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            if (holdPut) {
              holdPut = false;
              await new Promise<void>((r) => {
                releasePut = r;
              });
            }
            const failCode = nextPutFailures.shift();
            if (failCode) {
              return new Response(JSON.stringify({ error: 'boom' }), { status: failCode });
            }
            const patch = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            serverPrefs = mergeUiPreferences(serverPrefs, patch);
            serverRev += 1;
            return new Response(
              JSON.stringify({
                preferences: serverPrefs,
                persisted: true,
                revision: serverRev,
                epoch,
                changed: true,
              }),
              { status: 200 },
            );
          }
          if (getStatus !== 200) {
            return new Response(JSON.stringify({ error: 'down' }), { status: getStatus });
          }
          return new Response(
            JSON.stringify({ preferences: serverPrefs, persisted: true, revision: serverRev, epoch }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    let wsApi: ReturnType<typeof useWorkspace> | null = null;
    function Harness() {
      wsApi = useWorkspace();
      return (
        <div
          data-theme={wsApi.theme}
          data-toasts={wsApi.toasts.map((t) => t.text).join('|')}
        />
      );
    }

    const { container } = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter initialEntries={['/settings']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route
                path="/settings"
                element={
                  <>
                    <SettingsPage />
                    <Harness />
                  </>
                }
              />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    // 1. Pre-hydration Calendar toggle fails (500) -> rolls back to true pre-mutation state (false)
    await act(async () => {
      fireEvent.click(container.querySelector('[data-plugin-toggle="calendar"]')!);
    });
    await waitFor(() => expect(getPluginPrefs().calendar).toBe(false));
    expect(container.querySelector('[data-toasts]')?.getAttribute('data-toasts')).toContain(
      'Could not save setting',
    );

    // 2. Server recovers at rev 20; then DB restores at rev 5 with a NEW epoch ('ep-restored')
    getStatus = 200;
    const es = MockEventSource.instances[0]!;
    await act(async () => {
      es.emit('connected', { ok: true });
    });
    // Now simulate restart/restore: rev drops 20 -> 5 with new epoch and theme='dark'
    epoch = 'ep-restored';
    serverRev = 5;
    serverPrefs = mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark', plugins: { calendar: false } });
    await act(async () => {
      es.emit('workspace_updated', { reason: 'preferences_updated', seq: 20 });
    });
    await waitFor(() => expect(container.querySelector('[data-theme]')?.getAttribute('data-theme')).toBe('dark'));

    // 3. Failed PUT (theme -> light) while a DIFFERENT field (calendar -> true) is queued:
    //    Theme MUST roll back to 'dark' and toast, while Calendar still commits as true!
    nextPutFailures = [500];
    holdPut = true;
    act(() => {
      wsApi!.setTheme('light');
      void wsApi!.updateUiPreferences({ plugins: { calendar: true } });
    });
    await waitFor(() => expect(releasePut).not.toBeNull());
    await act(async () => {
      releasePut!();
    });
    await waitFor(() => expect(getPluginPrefs().calendar).toBe(true));
    expect(container.querySelector('[data-theme]')?.getAttribute('data-theme')).toBe('dark');

    // 4. Demo mode changes NEVER write shared localStorage keys!
    window.localStorage.removeItem('pharos-v2-plugin:calendar');
    window.localStorage.removeItem('pharos-v2-sidebar-pinned');
    act(() => {
      wsApi!.setDemoSandbox(true);
    });
    await act(async () => {
      await wsApi!.updateUiPreferences({ plugins: { calendar: false }, sidebarPinned: false });
    });
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBeNull();
    expect(window.localStorage.getItem('pharos-v2-sidebar-pinned')).toBeNull();
    act(() => {
      wsApi!.setDemoSandbox(false);
    });
  });

  it('keeps blank-workspace auto-hidden examples hidden after own project creation + theme save + reload, and preserves exact raw storage keys on unpersisted rollback', async () => {
    const sampleOnly = makeWorkspaceOnlySamples();
    let currentWorkspace = sampleOnly;
    let persisted = false;
    let rev = 0;
    let serverPrefs = mergeUiPreferences(DEFAULT_UI_PREFERENCES, {});
    let failNextPut = false;
    const putUrls: string[] = [];

    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) {
          return new Response(JSON.stringify(currentWorkspace), { status: 200 });
        }
        if (url === '/api/settings/mention-groups') {
          return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        }
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            putUrls.push(url);
            if (failNextPut) {
              failNextPut = false;
              return new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
            }
            const patch = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            serverPrefs = mergeUiPreferences(serverPrefs, patch);
            persisted = true;
            rev += 1;
            return new Response(
              JSON.stringify({
                preferences: serverPrefs,
                persisted: true,
                revision: rev,
                epoch: 'ep-samples',
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: serverPrefs,
              persisted,
              revision: rev,
              epoch: 'ep-samples',
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    let wsApi: ReturnType<typeof useWorkspace> | null = null;
    function Harness() {
      wsApi = useWorkspace();
      return (
        <div
          data-samples-hidden={String(wsApi.samplesHidden)}
          data-own-count={String(wsApi.ownProjectCount)}
        />
      );
    }

    const first = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    // 1. Blank workspace auto-hides examples with auto marker
    await waitFor(() =>
      expect(window.localStorage.getItem('pharos-v2-hide-samples-auto')).toBe('1'),
    );

    // 2. Failed "Show examples" PUT rolls back AND keeps auto marker intact (and absent calendar stays absent!)
    failNextPut = true;
    await act(async () => {
      await wsApi!.updateUiPreferences({ hideSamples: false });
    });
    expect(window.localStorage.getItem('pharos-v2-hide-samples')).toBe('1');
    expect(window.localStorage.getItem('pharos-v2-hide-samples-auto')).toBe('1');
    failNextPut = true;
    await act(async () => {
      await wsApi!.updateUiPreferences({ plugins: { calendar: true } });
    });
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBeNull();
    // Sibling untouched bookmarks key MUST also remain absent (no false migration key!)
    expect(window.localStorage.getItem('pharos-v2-plugin:bookmarks')).toBeNull();

    // 2b. Failed alert position PUT on fresh empty storage leaves ALERT_PREFS_KEY absent (no sibling screenEnabled leak!)
    failNextPut = true;
    await act(async () => {
      await wsApi!.updateUiPreferences({ alertPosition: 'top-right' });
    });
    expect(window.localStorage.getItem('pharos-v2-alert-prefs')).toBeNull();

    // 2c. Alert position rollback preserves live browserEnabled toggled mid-flight
    let releaseAlertPut: (() => void) | null = null;
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith('/api/settings/preferences') && init?.method === 'PUT') {
        await new Promise<void>((r) => {
          releaseAlertPut = r;
        });
        return new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
      }
      return origFetch(input, init);
    }) as typeof fetch;
    const alertPut = wsApi!.updateUiPreferences({ alertPosition: 'top-right' });
    await waitFor(() => expect(releaseAlertPut).not.toBeNull());
    setBrowserNotificationsEnabled(true);
    await act(async () => {
      releaseAlertPut!();
      await alertPut;
    });
    expect(getAlertPrefs().browserEnabled).toBe(true);
    expect(getAlertPrefs().position).toBe('bottom-left');
    // Raw storage holds ONLY browserEnabled (no unchosen screenEnabled or position)
    expect(JSON.parse(window.localStorage.getItem('pharos-v2-alert-prefs')!)).toEqual({
      browserEnabled: true,
    });
    globalThis.fetch = origFetch;

    // 3. First own project arrives, then overlapping Theme PUT (succeeds) + queued Show Examples PUT (fails):
    //    automatic hiding MUST survive even across overlapping saves!
    currentWorkspace = makeWorkspaceWithOwnProject();
    await act(async () => {
      await wsApi!.refreshWorkspace();
    });
    await waitFor(() =>
      expect(first.container.querySelector('[data-own-count]')?.getAttribute('data-own-count')).toBe('1'),
    );
    let releaseThemePut: (() => void) | null = null;
    let putNum = 0;
    const prevFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith('/api/settings/preferences') && init?.method === 'PUT') {
        putNum += 1;
        if (putNum === 1) {
          await new Promise<void>((r) => {
            releaseThemePut = r;
          });
          return prevFetch(input, init);
        }
        return new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
      }
      return prevFetch(input, init);
    }) as typeof fetch;
    const pTheme = wsApi!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(releaseThemePut).not.toBeNull());
    const pShow = wsApi!.updateUiPreferences({ hideSamples: false });
    await act(async () => {
      releaseThemePut!();
      await Promise.all([pTheme, pShow]);
    });
    globalThis.fetch = prevFetch;
    expect(serverPrefs.hideSamples).toBeNull();
    expect(first.container.querySelector('[data-samples-hidden]')?.getAttribute('data-samples-hidden')).toBe('true');
    expect(window.localStorage.getItem('pharos-v2-hide-samples-auto')).toBe('1');
    first.unmount();

    // 4. Reload after own project + saved theme: examples STILL stay hidden!
    MockEventSource.instances = [];
    const second = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    await waitFor(() =>
      expect(second.container.querySelector('[data-own-count]')?.getAttribute('data-own-count')).toBe('1'),
    );
    expect(second.container.querySelector('[data-samples-hidden]')?.getAttribute('data-samples-hidden')).toBe('true');
    second.unmount();
  });

  it('rejects delayed responses from superseded epochs, protects pending plugin toggle across tabs, isolates demo from storage events, flushes pre-demo queue, and preserves session memory on demo exit', async () => {
    const data = makeWorkspaceWithOwnProject();
    let resolveSlowEpochA: (() => void) | null = null;
    let resolvePendingPut: (() => void) | null = null;
    let getCount = 0;
    let holdFirstPut = false;
    let putStatus = 200;
    const committedPatches: UpdateUiPreferencesInput[] = [];
    let serverPrefs = mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'light' });
    let serverRev = 2;

    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') {
          return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        }
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            if (holdFirstPut) {
              holdFirstPut = false;
              await new Promise<void>((r) => {
                resolvePendingPut = r;
              });
            }
            if (putStatus !== 200) {
              return new Response(JSON.stringify({ error: 'unsupported' }), { status: putStatus });
            }
            const patch = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            committedPatches.push(patch);
            serverPrefs = mergeUiPreferences(serverPrefs, patch);
            serverRev += 1;
            return new Response(
              JSON.stringify({
                preferences: serverPrefs,
                persisted: true,
                revision: serverRev,
                epoch: 'epoch-B',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getCount += 1;
          if (getCount === 1) {
            // Delayed response from obsolete epoch-A rev 19
            await new Promise<void>((r) => {
              resolveSlowEpochA = r;
            });
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
                persisted: true,
                revision: 19,
                epoch: 'epoch-A',
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: serverPrefs,
              persisted: true,
              revision: serverRev,
              epoch: 'epoch-B',
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    let wsApi: ReturnType<typeof useWorkspace> | null = null;
    function Harness() {
      wsApi = useWorkspace();
      return <div data-theme={wsApi.theme} />;
    }

    const { container } = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter initialEntries={['/settings']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route
                path="/settings"
                element={
                  <>
                    <SettingsPage />
                    <Harness />
                  </>
                }
              />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    // 1. Slow GET #1 (epoch-A rev 19) is pending; SSE connected triggers GET #2 (epoch-B rev 2, light)
    await waitFor(() => expect(resolveSlowEpochA).not.toBeNull());
    const es = MockEventSource.instances[0]!;
    await act(async () => {
      es.emit('connected', { ok: true });
    });
    await waitFor(() => expect(getCount).toBeGreaterThanOrEqual(2));
    // Now delayed epoch-A rev 19 finishes — MUST be rejected so theme stays light!
    await act(async () => {
      resolveSlowEpochA!();
    });
    expect(container.querySelector('[data-theme]')?.getAttribute('data-theme')).toBe('light');

    // 2. Cross-tab storage event during pending Calendar PUT MUST NOT flip Calendar back to Off!
    holdFirstPut = true;
    fireEvent.click(container.querySelector('[data-plugin-toggle="calendar"]')!);
    expect(getPluginPrefs().calendar).toBe(true);
    await waitFor(() => expect(resolvePendingPut).not.toBeNull());
    await act(async () => {
      window.localStorage.setItem('pharos-v2-plugin:calendar', '0');
      window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-plugin:calendar' }));
    });
    // Still true despite cross-tab storage listener firing on AppShell & SettingsPage!
    expect(getPluginPrefs().calendar).toBe(true);
    expect(container.querySelector('[data-plugin-toggle="calendar"]')?.getAttribute('aria-pressed')).toBe('true');

    // 3. Queue sidebar unpin behind the in-flight Calendar PUT, THEN enter demo mode:
    //    Pre-demo queued sidebar unpin MUST still flush to the server, while demo stays isolated from storage events!
    const sidebarPromise = wsApi!.updateUiPreferences({ sidebarPinned: false });
    act(() => {
      wsApi!.setDemoSandbox(true);
    });
    await act(async () => {
      await wsApi!.updateUiPreferences({ plugins: { calendar: false }, alertPosition: 'top-right' });
    });
    // Another tab writes localStorage during demo -> demo overrides MUST stay untouched!
    await act(async () => {
      window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
      window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-plugin:calendar' }));
    });
    expect(getPluginPrefs().calendar).toBe(false);
    expect(getAlertPrefs().position).toBe('top-right');

    // Release the in-flight pre-demo PUT -> BOTH Calendar AND queued sidebarPinned=false commit!
    await act(async () => {
      resolvePendingPut!();
      await sidebarPromise;
    });
    expect(committedPatches).toEqual([{ plugins: { calendar: true } }, { sidebarPinned: false }]);
    expect(serverPrefs.sidebarPinned).toBe(false);

    // Exit demo -> live server state restored!
    await act(async () => {
      wsApi!.setDemoSandbox(false);
    });
    await waitFor(() => expect(getPluginPrefs().calendar).toBe(true));
  });

  it('keeps a selected Mention group chip visible and removable if its agent disappears mid-edit', async () => {
    const data = makeWorkspaceWithOwnProject();
    data.items[0]!.claimedBy = 'otopus:claude#7';
    data.items[0]!.claimedAt = '2026-12-18T12:00:00.000Z';

    let wsApi: ReturnType<typeof useWorkspace> | null = null;
    function Harness() {
      wsApi = useWorkspace();
      return null;
    }

    const { container } = render(
      <WorkspaceProvider
        initialData={data}
        initialConnectionMode="server"
        initialMentionGroupsLoaded={true}
      >
        <MemoryRouter initialEntries={['/settings']}>
          <SettingsPage />
          <Harness />
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    fireEvent.click(container.querySelector('[data-mention-group-add]')!);
    fireEvent.click(container.querySelector('[data-mention-member-toggle="otopus"]')!);
    expect(
      container.querySelector('[data-mention-member-toggle="otopus"]')?.getAttribute('aria-pressed'),
    ).toBe('true');

    // Agent's claim disappears mid-edit -> chip MUST remain visible & removable (no ghost recipient)
    act(() => {
      wsApi!.editWorkspace((prev) => ({
        ...prev,
        items: prev.items.map((it, idx) => (idx === 0 ? { ...it, claimedBy: undefined } : it)),
      }));
    });
    const lingeringChip = container.querySelector('[data-mention-member-toggle="otopus"]');
    expect(lingeringChip).toBeTruthy();
    expect(lingeringChip?.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(lingeringChip!);
    expect(container.querySelector('[data-mention-member-toggle="otopus"]')).toBeNull();
  });

  it('handles 501 local-only persistence with blocked storage across demo exit, ignores delayed 404 after newer 200, rolls back failed pre-demo saves, and never leaks demo overrides after unmount', async () => {
    const data = makeWorkspaceWithOwnProject();

    // Part A: Delayed 404 from an obsolete GET arriving AFTER a newer 200 never disables persistence
    let releaseOld404: (() => void) | null = null;
    let getIdx = 0;
    const putBodies: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const patch = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            putBodies.push(patch);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, patch),
                persisted: true,
                revision: putBodies.length + 1,
                epoch: 'ep-new',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx += 1;
          if (getIdx === 1) {
            await new Promise<void>((r) => {
              releaseOld404 = r;
            });
            return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: true,
              revision: 1,
              epoch: 'ep-new',
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    let wsA: ReturnType<typeof useWorkspace> | null = null;
    function HarnessA() {
      wsA = useWorkspace();
      return null;
    }
    const viewA = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <HarnessA />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseOld404).not.toBeNull());
    const esA = MockEventSource.instances[0]!;
    await act(async () => {
      esA.emit('connected', { ok: true });
    });
    await waitFor(() => expect(getIdx).toBeGreaterThanOrEqual(2));
    // Now obsolete GET #1 returns 404 -> MUST be ignored; subsequent PUT still fires!
    await act(async () => {
      releaseOld404!();
    });
    await act(async () => {
      await wsA!.updateUiPreferences({ theme: 'dark' });
    });
    expect(putBodies).toEqual([{ theme: 'dark' }]);
    viewA.unmount();

    // Part B: 501 PUT adapter + blocked localStorage preserves session-only Calendar across demo enter/exit & SSE
    window.localStorage.clear();
    resetPluginMemoryFallback();
    resetAlertPrefsCache();
    resetSidebarPinnedCache();
    MockEventSource.instances = [];
    const setItemSpy = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') return new Response(JSON.stringify({ error: '501' }), { status: 501 });
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { plugins: { calendar: false } }),
              persisted: true,
              revision: 1,
              epoch: 'ep-501',
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    let wsB: ReturnType<typeof useWorkspace> | null = null;
    function HarnessB() {
      wsB = useWorkspace();
      return null;
    }
    const viewB = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <HarnessB />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    await act(async () => {
      await wsB!.updateUiPreferences({ plugins: { calendar: true } });
    });
    expect(getPluginPrefs().calendar).toBe(true);
    // Enter demo, disable Calendar in demo, exit demo -> session-only Calendar=true MUST survive!
    act(() => {
      wsB!.setDemoSandbox(true);
    });
    await act(async () => {
      await wsB!.updateUiPreferences({ plugins: { calendar: false } });
    });
    expect(getPluginPrefs().calendar).toBe(false);
    await act(async () => {
      wsB!.setDemoSandbox(false);
    });
    expect(getPluginPrefs().calendar).toBe(true);
    // SSE refresh under 501 local-only mode MUST NOT overwrite session-only Calendar=true!
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 99 });
    });
    expect(getPluginPrefs().calendar).toBe(true);
    viewB.unmount();
    setItemSpy.mockRestore();

    // Part C: Unmount immediately drains queued writes/storage before a replacement provider mounts,
    // and a late failed PUT from the unmounted provider never overwrites the replacement's saved prefs
    window.localStorage.clear();
    resetPluginMemoryFallback();
    resetAlertPrefsCache();
    resetSidebarPinnedCache();
    let releaseUnmountPut: (() => void) | null = null;
    let putCountC = 0;
    const migrationBodiesC: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/settings/preferences') && init?.method === 'PUT') {
          const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
          if (url.includes('ifAbsent=1')) {
            migrationBodiesC.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: 'ep-unmount',
                changed: true,
              }),
              { status: 200 },
            );
          }
          putCountC += 1;
          if (putCountC === 1) {
            await new Promise<void>((r) => {
              releaseUnmountPut = r;
            });
            // Old provider's PUT fails AFTER replacement provider has mounted & saved Calendar=true
            return new Response(JSON.stringify({ error: '500' }), { status: 500 });
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
              persisted: true,
              revision: putCountC + 1,
              epoch: 'ep-unmount',
              changed: true,
            }),
            { status: 200 },
          );
        }
        if (url.startsWith('/api/settings/preferences')) {
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-unmount',
              writable: true,
            }),
            { status: 200 },
          );
        }
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let wsC: ReturnType<typeof useWorkspace> | null = null;
    function HarnessC() {
      wsC = useWorkspace();
      return null;
    }
    const viewC1 = render(
      <WorkspaceProvider initialData={data} initialConnectionMode="server">
        <MemoryRouter>
          <HarnessC />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    // Start PUT #1 (plugins.calendar=true) in flight, then genuinely queue PUT #2 (sidebarPinned=false) BEFORE unmount!
    const pendingPutC = wsC!.updateUiPreferences({ plugins: { calendar: true } });
    await waitFor(() => expect(releaseUnmountPut).not.toBeNull());
    const queuedBeforeUnmount = wsC!.updateUiPreferences({ sidebarPinned: false });
    expect(getSidebarPinned()).toBe(false);
    // Unconfirmed writable-server edits never taint localStorage before server confirmation!
    expect(window.localStorage.getItem('pharos-v2-sidebar-pinned')).toBeNull();
    viewC1.unmount();
    // Queued waiter resolves false & overrides clear SYNCHRONOUSLY on unmount!
    expect(await queuedBeforeUnmount).toBe(false);
    expect(getSidebarPinned()).toBe(true);
    expect(window.localStorage.getItem('pharos-v2-sidebar-pinned')).toBeNull();
    // Stale callback invoked after unmount is a safe no-op returning false
    expect(await wsC!.updateUiPreferences({ theme: 'dark' })).toBe(false);
    expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBeNull();
    // Mount replacement provider BEFORE old PUT #1 settles -> replacement must NOT migrate abandoned sidebarPinned!
    let wsC2: ReturnType<typeof useWorkspace> | null = null;
    function HarnessC2() {
      wsC2 = useWorkspace();
      return null;
    }
    const viewC2 = render(
      <WorkspaceProvider initialData={data} initialConnectionMode="server">
        <MemoryRouter>
          <HarnessC2 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    // Replacement provider saves Calendar=true successfully
    await act(async () => {
      const ok = await wsC2!.updateUiPreferences({ plugins: { calendar: true } });
      expect(ok).toBe(true);
    });
    expect(getPluginPrefs().calendar).toBe(true);
    // Now resolve Provider 1's late failed PUT #1 -> MUST NOT overwrite Provider 2's saved Calendar=true!
    let firstPutOk = true;
    await act(async () => {
      releaseUnmountPut!();
      firstPutOk = await pendingPutC;
    });
    expect(firstPutOk).toBe(false);
    expect(getPluginPrefs().calendar).toBe(true);
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    expect(migrationBodiesC.every((m) => m.sidebarPinned === undefined)).toBe(true);
    viewC2.unmount();

    // Part D: Concurrent 200 GET does NOT defeat a legitimate 501 PUT, and reload keeps local prefs under same read-only epoch
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    resetAlertPrefsCache();
    resetSidebarPinnedCache();
    MockEventSource.instances = [];
    let release501Put: (() => void) | null = null;
    let getSettledCountD = 0;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            await new Promise<void>((r) => {
              release501Put = r;
            });
            return new Response(JSON.stringify({ error: '501' }), { status: 501 });
          }
          getSettledCountD += 1;
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { plugins: { calendar: false } }),
              persisted: true,
              revision: 1,
              epoch: 'ep-ro',
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let wsD: ReturnType<typeof useWorkspace> | null = null;
    function HarnessD() {
      wsD = useWorkspace();
      return null;
    }
    const viewD1 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <HarnessD />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getSettledCountD).toBeGreaterThanOrEqual(1));
    const put501 = wsD!.updateUiPreferences({ plugins: { calendar: true } });
    await waitFor(() => expect(release501Put).not.toBeNull());
    // SSE GET 200 finishes BEFORE the 501 PUT resolves -> 501 PUT MUST still succeed as local-only!
    const beforeSseGet = getSettledCountD;
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 5 });
    });
    await waitFor(() => expect(getSettledCountD).toBeGreaterThan(beforeSseGet));
    let put501Ok = false;
    await act(async () => {
      release501Put!();
      put501Ok = await put501;
    });
    expect(put501Ok).toBe(true);
    expect(getPluginPrefs().calendar).toBe(true);
    viewD1.unmount();

    // Reload under same read-only epoch -> wait for GET to fully settle & verify local calendar=true is preserved!
    MockEventSource.instances = [];
    const beforeReloadGet = getSettledCountD;
    const viewD2 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <HarnessD />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getSettledCountD).toBeGreaterThan(beforeReloadGet));
    await act(async () => {
      await Promise.resolve();
    });
    expect(getPluginPrefs().calendar).toBe(true);
    viewD2.unmount();
  });

  it('guards blocked-storage browserEnabled & damaged alert JSON, rejects stale read-only responses, recovers on writable reconnect, binds early-501 epochs, rolls back 401 saves, and preserves auto-hide across dual pre-hydration failures', async () => {
    const data = makeWorkspaceWithOwnProject();

    // 1. Blocked-storage browserEnabled toggle + failed alertPosition rollback & damaged JSON self-repair
    window.localStorage.clear();
    resetAlertPrefsCache();
    window.localStorage.setItem(ALERT_PREFS_KEY, '{corrupt-json');
    setBrowserNotificationsEnabled(true);
    expect(getAlertPrefs().browserEnabled).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(ALERT_PREFS_KEY) || '{}')).toEqual({
      browserEnabled: true,
    });
    window.localStorage.setItem(ALERT_PREFS_KEY, '{corrupt-again');
    applyServerAlertPrefs({ position: 'top-left' });
    expect(JSON.parse(window.localStorage.getItem(ALERT_PREFS_KEY) || '{}')).toEqual({
      position: 'top-left',
    });
    window.localStorage.setItem(ALERT_PREFS_KEY, JSON.stringify({ browserEnabled: true }));
    resetAlertPrefsCache();
    // Now block localStorage.setItem while stored browserEnabled is true; disable it and trigger a failed alertPosition save
    const blockSetItem = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    setBrowserNotificationsEnabled(false);
    expect(getAlertPrefs().browserEnabled).toBe(false);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: '500' }), { status: 500 })),
    );
    let ws1: ReturnType<typeof useWorkspace> | null = null;
    function Harness1() {
      ws1 = useWorkspace();
      return null;
    }
    const view1 = render(
      <WorkspaceProvider initialData={data} initialConnectionMode="server">
        <MemoryRouter>
          <Harness1 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await act(async () => {
      const ok = await ws1!.updateUiPreferences({ alertPosition: 'top-right' });
      expect(ok).toBe(false);
    });
    expect(getAlertPrefs().position).toBe('bottom-left');
    // Live browserEnabled=false MUST survive rollback despite stale stored browserEnabled=true!
    expect(getAlertPrefs().browserEnabled).toBe(false);
    view1.unmount();
    blockSetItem.mockRestore();

    // 2. Stale writable:false GET from epoch A & stale 501 PUT from epoch A NEVER disable newer writable epoch B
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    resetAlertPrefsCache();
    resetSidebarPinnedCache();
    MockEventSource.instances = [];
    let releaseStaleRoGet: (() => void) | null = null;
    let releaseStale501Put: (() => void) | null = null;
    let getIdx2 = 0;
    let putIdx2 = 0;
    const putBodies2: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            putIdx2 += 1;
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (putIdx2 === 1) {
              await new Promise<void>((r) => {
                releaseStale501Put = r;
              });
              return new Response(JSON.stringify({ error: '501' }), { status: 501 });
            }
            putBodies2.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: putIdx2 + 1,
                epoch: 'ep-B',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx2 += 1;
          if (getIdx2 === 1) {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 1,
                epoch: 'ep-A',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (getIdx2 === 2) {
            await new Promise<void>((r) => {
              releaseStaleRoGet = r;
            });
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 2,
                epoch: 'ep-A',
                writable: false,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
              persisted: true,
              revision: 1,
              epoch: 'ep-B',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws2: ReturnType<typeof useWorkspace> | null = null;
    function Harness2() {
      ws2 = useWorkspace();
      return null;
    }
    const view2 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness2 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx2).toBeGreaterThanOrEqual(1));
    // Start PUT on epoch A, then start delayed writable:false GET on epoch A
    const stale501Promise = ws2!.updateUiPreferences({ sidebarPinned: false });
    await waitFor(() => expect(releaseStale501Put).not.toBeNull());
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(releaseStaleRoGet).not.toBeNull());
    // Now reconnect adopts newer writable epoch B!
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(ws2!.theme).toBe('dark'));
    // Resolve stale epoch-A writable:false GET and stale epoch-A 501 PUT
    await act(async () => {
      releaseStaleRoGet!();
      releaseStale501Put!();
      await stale501Promise;
    });
    expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBeNull();
    // Subsequent PUT MUST still hit epoch B!
    await act(async () => {
      const ok = await ws2!.updateUiPreferences({ plugins: { calendar: true } });
      expect(ok).toBe(true);
    });
    expect(putBodies2).toEqual([{ plugins: { calendar: true } }]);
    view2.unmount();

    // 3. Read-only mode recovers on reconnect to a writable epoch AND when a newer 200 GET beats an older 501 GET
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let releaseOld501Get: (() => void) | null = null;
    let releaseNew200Get: (() => void) | null = null;
    let getIdx3 = 0;
    let serverMode3: 'ro-A' | 'writable-B' = 'ro-A';
    const putBodies3: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            putBodies3.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: putBodies3.length + 1,
                epoch: 'ep-upgrade',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx3 += 1;
          if (getIdx3 === 1) {
            await new Promise<void>((r) => {
              releaseOld501Get = r;
            });
            return new Response(JSON.stringify({ error: '501' }), { status: 501 });
          }
          if (getIdx3 === 2) {
            await new Promise<void>((r) => {
              releaseNew200Get = r;
            });
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
                persisted: true,
                revision: 1,
                epoch: 'ep-ro-explicit',
                writable: false,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                theme: serverMode3 === 'writable-B' ? 'dark' : 'light',
              }),
              persisted: true,
              revision: 2,
              epoch: serverMode3 === 'writable-B' ? 'ep-upgrade' : 'ep-ro-explicit',
              writable: serverMode3 === 'writable-B',
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws3: ReturnType<typeof useWorkspace> | null = null;
    function Harness3() {
      ws3 = useWorkspace();
      return null;
    }
    const view3 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness3 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseOld501Get).not.toBeNull());
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(releaseNew200Get).not.toBeNull());
    // Older 501 GET finishes first, then newer explicit writable:false GET pins ep-ro-explicit
    await act(async () => {
      releaseOld501Get!();
      await Promise.resolve();
      releaseNew200Get!();
    });
    // Under writable:false, edits stay local (0 PUTs) and are NOT overwritten by GET
    await act(async () => {
      await ws3!.updateUiPreferences({ plugins: { calendar: true } });
    });
    expect(putBodies3).toHaveLength(0);
    expect(getPluginPrefs().calendar).toBe(true);
    // Server upgrades to writable epoch -> SSE reconnect recovers automatically & PUTs resume!
    serverMode3 = 'writable-B';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(ws3!.theme).toBe('dark'));
    await act(async () => {
      await ws3!.updateUiPreferences({ sidebarPinned: false });
    });
    expect(putBodies3).toEqual([{ sidebarPinned: false }]);
    view3.unmount();

    // 4. Early 501 PUT before initial GET binds real epoch on GET so reload preserves local prefs
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let releaseEarlyGet: (() => void) | null = null;
    let getIdx4 = 0;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') return new Response(JSON.stringify({ error: '501' }), { status: 501 });
          getIdx4 += 1;
          if (getIdx4 === 1) {
            await new Promise<void>((r) => {
              releaseEarlyGet = r;
            });
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { plugins: { calendar: false } }),
              persisted: true,
              revision: 1,
              epoch: 'ep-early-ro',
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws4: ReturnType<typeof useWorkspace> | null = null;
    function Harness4() {
      ws4 = useWorkspace();
      return null;
    }
    const view4a = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness4 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseEarlyGet).not.toBeNull());
    // Trigger 501 PUT BEFORE initial GET resolves!
    await act(async () => {
      const ok = await ws4!.updateUiPreferences({ plugins: { calendar: true } });
      expect(ok).toBe(true);
    });
    expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBe('__default__');
    // Now initial GET resolves -> MUST upgrade marker from '__default__' to 'ep-early-ro' & keep calendar=true
    await act(async () => {
      releaseEarlyGet!();
    });
    await waitFor(() =>
      expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBe('ep-early-ro'),
    );
    expect(getPluginPrefs().calendar).toBe(true);
    view4a.unmount();
    // Reload against same legacy adapter without `writable` -> calendar=true MUST survive!
    MockEventSource.instances = [];
    const beforeReload4 = getIdx4;
    const view4b = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness4 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx4).toBeGreaterThan(beforeReload4));
    await act(async () => {
      await Promise.resolve();
    });
    expect(getPluginPrefs().calendar).toBe(true);
    view4b.unmount();

    // 5. 401 response rolls back BOTH in-flight and queued optimistic changes so reload never migrates them
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    resetSidebarPinnedCache();
    let release401Put: (() => void) | null = null;
    const migratedAfter401: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/settings/preferences') && init?.method === 'PUT') {
          if (url.includes('ifAbsent=1')) {
            migratedAfter401.push(JSON.parse(String(init.body)) as UpdateUiPreferencesInput);
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 1,
                epoch: 'ep-401',
                changed: true,
              }),
              { status: 200 },
            );
          }
          await new Promise<void>((r) => {
            release401Put = r;
          });
          return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
        }
        if (url.startsWith('/api/settings/preferences')) {
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-401',
              writable: true,
            }),
            { status: 200 },
          );
        }
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws5: ReturnType<typeof useWorkspace> | null = null;
    function Harness5() {
      ws5 = useWorkspace();
      return null;
    }
    const view5 = render(
      <WorkspaceProvider initialData={data} initialConnectionMode="server">
        <MemoryRouter>
          <Harness5 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    const p401a = ws5!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(release401Put).not.toBeNull());
    const p401b = ws5!.updateUiPreferences({ plugins: { calendar: true } });
    await act(async () => {
      release401Put!();
      expect(await Promise.all([p401a, p401b])).toEqual([false, false]);
    });
    expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBeNull();
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBeNull();
    expect(ws5!.theme).toBe('light');
    expect(getPluginPrefs().calendar).toBe(false);
    view5.unmount();
    // Remount after re-auth -> zero rejected changes migrate via ?ifAbsent=1!
    MockEventSource.instances = [];
    const view5Reload = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness5 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    expect(migratedAfter401).toHaveLength(0);
    view5Reload.unmount();

    // 6. Pre-hydration theme PUT + blank-workspace auto-hide + own project + Show Examples dual failure preserves auto-hide!
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    const blankData: WorkspaceData = {
      ...data,
      projects: [{ ...data.projects[0]!, id: 'prj_sample_x', isSample: true }],
      stages: [],
      items: [],
      documents: [],
      requests: [],
      decisions: [],
      files: [],
    };
    let releaseBlankGet: (() => void) | null = null;
    let releaseThemeFail: (() => void) | null = null;
    let putCount6 = 0;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(blankData), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            putCount6 += 1;
            if (putCount6 === 1) {
              await new Promise<void>((r) => {
                releaseThemeFail = r;
              });
            }
            return new Response(JSON.stringify({ error: '500' }), { status: 500 });
          }
          if (!releaseBlankGet) {
            await new Promise<void>((r) => {
              releaseBlankGet = r;
            });
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-blank',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws6: ReturnType<typeof useWorkspace> | null = null;
    function Harness6() {
      ws6 = useWorkspace();
      return null;
    }
    const view6 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness6 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseBlankGet).not.toBeNull());
    // Start theme PUT BEFORE preference hydration finishes
    const themeFailPromise = ws6!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(releaseThemeFail).not.toBeNull());
    // Let preference hydration settle -> blank-workspace auto-hide runs!
    await act(async () => {
      releaseBlankGet!();
    });
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-hide-samples-auto')).toBe('1'));
    // Own project arrives while auto-hide is active
    act(() => {
      ws6!.editWorkspace((prev) => ({
        ...prev,
        projects: [...prev.projects, { ...data.projects[0]!, id: 'prj_own_live', isSample: false }],
      }));
    });
    expect(ws6!.samplesHidden).toBe(true);
    // Queue Show Examples while theme PUT is still in flight; then BOTH PUTs fail!
    const showExamplesFail = ws6!.updateUiPreferences({ hideSamples: false });
    await act(async () => {
      releaseThemeFail!();
      expect(await Promise.all([themeFailPromise, showExamplesFail])).toEqual([false, false]);
    });
    expect(ws6!.theme).toBe('light');
    expect(ws6!.samplesHidden).toBe(true);
    expect(window.localStorage.getItem('pharos-v2-hide-samples')).toBe('1');
    expect(window.localStorage.getItem('pharos-v2-hide-samples-auto')).toBe('1');
    view6.unmount();
  });

  it('guards unwritable-storage alert toggles, same-epoch read-only races, cross-epoch read-only edits, early-501 reload, writable recovery migration/rollback, keyed provider replacement, unmount during migration, and session marker ownership', async () => {
    const data = makeWorkspaceWithOwnProject();

    // P2-1: Readable-but-unwritable storage preserves server-applied screenEnabled/position across browserEnabled toggle
    window.localStorage.clear();
    resetAlertPrefsCache();
    window.localStorage.setItem(
      ALERT_PREFS_KEY,
      JSON.stringify({ screenEnabled: true, position: 'bottom-left', browserEnabled: false }),
    );
    const blockWrite1 = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    applyServerAlertPrefs({ screenEnabled: false, position: 'top-right' });
    setBrowserNotificationsEnabled(true);
    expect(getAlertPrefs()).toEqual({
      screenEnabled: false,
      position: 'top-right',
      browserEnabled: true,
    });
    blockWrite1.mockRestore();

    // P2-2: Delayed same-epoch writable:false GET and delayed same-epoch 501 PUT never override newer explicit writable GET
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let releaseSameRoGet: (() => void) | null = null;
    let releaseSame501Put: (() => void) | null = null;
    let getIdx2 = 0;
    let putIdx2 = 0;
    const putBodies2: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            putIdx2 += 1;
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (putIdx2 === 1) {
              await new Promise<void>((r) => {
                releaseSame501Put = r;
              });
              return new Response(JSON.stringify({ error: '501' }), { status: 501 });
            }
            putBodies2.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: putIdx2 + 2,
                epoch: 'ep-same',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx2 += 1;
          if (getIdx2 === 1) {
            await new Promise<void>((r) => {
              releaseSameRoGet = r;
            });
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 1,
                epoch: 'ep-same',
                writable: false,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: true,
              revision: 2,
              epoch: 'ep-same',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws2: ReturnType<typeof useWorkspace> | null = null;
    function Harness2() {
      ws2 = useWorkspace();
      return null;
    }
    const view2 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness2 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseSameRoGet).not.toBeNull());
    // Start PUT #1 (will return 501), then SSE connected triggers newer GET #2 (same epoch, writable:true)
    const put501Same = ws2!.updateUiPreferences({ sidebarPinned: false });
    await waitFor(() => expect(releaseSame501Put).not.toBeNull());
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(getIdx2).toBeGreaterThanOrEqual(2));
    // Now resolve BOTH delayed same-epoch writable:false GET and delayed same-epoch 501 PUT
    await act(async () => {
      releaseSameRoGet!();
      releaseSame501Put!();
      await put501Same;
    });
    // Subsequent PUT MUST still fire against ep-same!
    await act(async () => {
      const ok = await ws2!.updateUiPreferences({ theme: 'dark' });
      expect(ok).toBe(true);
    });
    expect(putBodies2).toEqual([{ theme: 'dark' }]);
    view2.unmount();

    // P2-3: Delayed successful PUT from old epoch A never overwrites newer local edits on read-only epoch B
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetSidebarPinnedCache();
    MockEventSource.instances = [];
    let releaseOldSuccessPut: (() => void) | null = null;
    let getIdx3 = 0;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            await new Promise<void>((r) => {
              releaseOldSuccessPut = r;
            });
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
                persisted: true,
                revision: 2,
                epoch: 'ep-old-A',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx3 += 1;
          if (getIdx3 === 1) {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 1,
                epoch: 'ep-old-A',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-ro-B',
              writable: false,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws3: ReturnType<typeof useWorkspace> | null = null;
    function Harness3() {
      ws3 = useWorkspace();
      return null;
    }
    const view3 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness3 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx3).toBeGreaterThanOrEqual(1));
    const saveOldA = ws3!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(releaseOldSuccessPut).not.toBeNull());
    // Switch to read-only epoch B via reconnect
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() =>
      expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBe('ep-ro-B'),
    );
    // Make local edit on read-only epoch B
    await act(async () => {
      await ws3!.updateUiPreferences({ sidebarPinned: false });
    });
    // Resolve delayed epoch-A PUT -> MUST NOT revert epoch-B's theme or sidebarPinned!
    await act(async () => {
      releaseOldSuccessPut!();
      await saveOldA;
    });
    expect(ws3!.theme).toBe('dark');
    expect(window.localStorage.getItem(SIDEBAR_PINNED_KEY)).toBe('0');
    view3.unmount();

    // P2-4: Reload after early 501 BEFORE initial GET resolves still binds __default__ -> real epoch & preserves local prefs
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let getIdx4 = 0;
    let holdFirstGet4 = true;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') return new Response(JSON.stringify({ error: '501' }), { status: 501 });
          getIdx4 += 1;
          if (holdFirstGet4 && getIdx4 === 1) {
            return new Promise<Response>(() => undefined);
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { plugins: { calendar: false } }),
              persisted: true,
              revision: 1,
              epoch: 'ep-early-reload',
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws4: ReturnType<typeof useWorkspace> | null = null;
    function Harness4() {
      ws4 = useWorkspace();
      return null;
    }
    const view4a = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness4 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx4).toBe(1));
    await act(async () => {
      await ws4!.updateUiPreferences({ plugins: { calendar: true } });
    });
    expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBe('__default__');
    // Unmount (reload) BEFORE Provider 1's initial GET ever resolves!
    view4a.unmount();
    holdFirstGet4 = false;
    MockEventSource.instances = [];
    const view4b = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness4 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx4).toBeGreaterThanOrEqual(2));
    await waitFor(() =>
      expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBe(
        'ep-early-reload',
      ),
    );
    expect(getPluginPrefs().calendar).toBe(true);
    view4b.unmount();

    // P2-5: Read-only edits update migration payload & clear rollback snapshots so writable recovery preserves accepted choice
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem('pharos-v2-m1-theme', 'light');
    MockEventSource.instances = [];
    let writablePhase5 = false;
    let failMigrationAndSaves5 = false;
    const migratedBodies5: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            if (!writablePhase5) return new Response(JSON.stringify({ error: '501' }), { status: 501 });
            if (failMigrationAndSaves5) return new Response(JSON.stringify({ error: '500' }), { status: 500 });
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (url.includes('ifAbsent=1')) migratedBodies5.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: 'ep-rec-B',
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: writablePhase5 ? 'ep-rec-B' : 'ep-ro-A',
              writable: writablePhase5,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws5: ReturnType<typeof useWorkspace> | null = null;
    function Harness5() {
      ws5 = useWorkspace();
      return null;
    }
    const view5 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness5 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() =>
      expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBe('ep-ro-A'),
    );
    // Change theme to dark in read-only mode
    await act(async () => {
      await ws5!.updateUiPreferences({ theme: 'dark' });
    });
    expect(ws5!.theme).toBe('dark');
    // Recover onto writable epoch B (persisted:false) with migration failing first -> then a failed light toggle must roll back to dark (not pre-RO light)!
    writablePhase5 = true;
    failMigrationAndSaves5 = true;
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() =>
      expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBeNull(),
    );
    await act(async () => {
      const ok = await ws5!.updateUiPreferences({ theme: 'light' });
      expect(ok).toBe(false);
    });
    expect(ws5!.theme).toBe('dark');
    // Now allow migration -> MUST migrate accepted 'dark' (NOT initial 'light')!
    failMigrationAndSaves5 = false;
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migratedBodies5.length).toBeGreaterThanOrEqual(1));
    expect(migratedBodies5[0]?.theme).toBe('dark');
    expect(ws5!.theme).toBe('dark');
    view5.unmount();

    // P2-6: Same-commit keyed React replacement rolls back queued storage BEFORE replacement captures legacy prefs
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetSidebarPinnedCache();
    MockEventSource.instances = [];
    let releasePut6: (() => void) | null = null;
    const migratedKeyed6: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (url.includes('ifAbsent=1')) {
              migratedKeyed6.push(body);
              return new Response(
                JSON.stringify({
                  preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                  persisted: true,
                  revision: 1,
                  epoch: 'ep-keyed',
                  changed: true,
                }),
                { status: 200 },
              );
            }
            await new Promise<void>((r) => {
              releasePut6 = r;
            });
            return new Response(JSON.stringify({ error: '500' }), { status: 500 });
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-keyed',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws6: ReturnType<typeof useWorkspace> | null = null;
    function Harness6() {
      ws6 = useWorkspace();
      return null;
    }
    const view6 = render(
      <WorkspaceProvider key="p1" enableLiveSync={true}>
        <MemoryRouter>
          <Harness6 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    const inFlight6 = ws6!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(releasePut6).not.toBeNull());
    const queued6 = ws6!.updateUiPreferences({ sidebarPinned: false });
    expect(getSidebarPinned()).toBe(false);
    expect(window.localStorage.getItem(SIDEBAR_PINNED_KEY)).toBeNull();
    // Same-commit keyed replacement!
    view6.rerender(
      <WorkspaceProvider key="p2" enableLiveSync={true}>
        <MemoryRouter>
          <Harness6 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    expect(await queued6).toBe(false);
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThanOrEqual(2));
    // Replacement provider MUST NOT have migrated abandoned sidebarPinned:false!
    expect(migratedKeyed6.every((m) => m.sidebarPinned === undefined)).toBe(true);
    await act(async () => {
      releasePut6!();
      await inFlight6;
    });
    view6.unmount();

    // P2-7 & P2-8: Unmount during migration never dispatches pending PUT; late 200 from unmounted provider never clears replacement's read-only marker
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    window.localStorage.setItem('pharos-v2-m1-theme', 'dark');
    MockEventSource.instances = [];
    let releaseMig7: (() => void) | null = null;
    const directPuts7: UpdateUiPreferencesInput[] = [];
    let serverReadonly7 = false;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (url.includes('ifAbsent=1')) {
              await new Promise<void>((r) => {
                releaseMig7 = r;
              });
              return new Response(
                JSON.stringify({
                  preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                  persisted: true,
                  revision: 1,
                  epoch: 'ep-mig-old',
                  changed: true,
                }),
                { status: 200 },
              );
            }
            directPuts7.push(body);
            return new Response(JSON.stringify({ error: '501' }), { status: 501 });
          }
          if (serverReadonly7) {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                  plugins: { calendar: false },
                }),
                persisted: true,
                revision: 1,
                epoch: 'ep-ro-replacement',
                writable: false,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-mig-old',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws7: ReturnType<typeof useWorkspace> | null = null;
    function Harness7() {
      ws7 = useWorkspace();
      return null;
    }
    const view7a = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness7 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseMig7).not.toBeNull());
    // Queue a direct PUT while migration is still in flight, then unmount!
    const pendingDirect7 = ws7!.updateUiPreferences({ sidebarPinned: false });
    view7a.unmount();
    // Mount replacement provider on read-only epoch -> sets read-only marker & saves Calendar=true locally
    serverReadonly7 = true;
    MockEventSource.instances = [];
    const view7b = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness7 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() =>
      expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBe(
        'ep-ro-replacement',
      ),
    );
    await act(async () => {
      await ws7!.updateUiPreferences({ plugins: { calendar: true } });
    });
    // Now resolve Provider 1's late 200 migration -> MUST NOT dispatch pending direct PUT AND MUST NOT clear Provider 2's read-only marker!
    await act(async () => {
      releaseMig7!();
      expect(await pendingDirect7).toBe(false);
    });
    expect(directPuts7).toHaveLength(0);
    expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBe(
      'ep-ro-replacement',
    );
    expect(getPluginPrefs().calendar).toBe(true);
    view7b.unmount();
  });

  it('guards alert storage write recovery, post-server-save recovery migration, empty-epoch rollback, stale epoch PUT overlay, stale migration over read-only GET, read-only transition order, blocked-storage recovery rollback, cross-tab unmount safety, and 501-migration recovery', async () => {
    const data = makeWorkspaceWithOwnProject();

    // R8-1 (Claude #3 + Codex #1): Alert storage write recovery preserves dirty server fields across browserEnabled toggles & partial server patches
    window.localStorage.clear();
    resetAlertPrefsCache();
    window.localStorage.setItem(
      ALERT_PREFS_KEY,
      JSON.stringify({ screenEnabled: true, position: 'bottom-left', browserEnabled: false }),
    );
    const blockSpy1 = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    applyServerAlertPrefs({ screenEnabled: false, position: 'top-right' });
    // Storage becomes writable again!
    blockSpy1.mockRestore();
    setBrowserNotificationsEnabled(true);
    setBrowserNotificationsEnabled(false);
    expect(getAlertPrefs()).toEqual({
      screenEnabled: false,
      position: 'top-right',
      browserEnabled: false,
    });
    expect(JSON.parse(window.localStorage.getItem(ALERT_PREFS_KEY) || '{}')).toEqual({
      screenEnabled: false,
      position: 'top-right',
      browserEnabled: false,
    });
    // Also verify partial applyServerAlertPrefs after storage write recovery preserves sibling dirty field
    const blockSpy1b = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    applyServerAlertPrefs({ screenEnabled: true });
    blockSpy1b.mockRestore();
    applyServerAlertPrefs({ position: 'top-left' });
    expect(getAlertPrefs()).toEqual({
      screenEnabled: true,
      position: 'top-left',
      browserEnabled: false,
    });

    // R8-2 (Claude #1): Saving dark on server A clears stale mount-time light legacyPrefs so read-only sidebar edit -> empty writable C migrates dark + sidebarPinned:false
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetSidebarPinnedCache();
    window.localStorage.setItem('pharos-v2-m1-theme', 'light');
    MockEventSource.instances = [];
    let stage2: 'A' | 'B-ro' | 'C-empty' = 'A';
    const migrated2: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (url.includes('ifAbsent=1')) migrated2.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 2,
                epoch: stage2 === 'C-empty' ? 'ep-C' : 'ep-A',
                changed: true,
              }),
              { status: 200 },
            );
          }
          if (stage2 === 'A') {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 1,
                epoch: 'ep-A',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (stage2 === 'B-ro') {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: false,
                revision: 0,
                epoch: 'ep-B',
                writable: false,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-C',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws2: ReturnType<typeof useWorkspace> | null = null;
    function Harness2() {
      ws2 = useWorkspace();
      return null;
    }
    const view2 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness2 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    await act(async () => {
      await ws2!.updateUiPreferences({ theme: 'dark' });
    });
    expect(ws2!.theme).toBe('dark');
    stage2 = 'B-ro';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() =>
      expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBe('ep-B'),
    );
    await act(async () => {
      await ws2!.updateUiPreferences({ sidebarPinned: false });
    });
    stage2 = 'C-empty';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migrated2.length).toBeGreaterThanOrEqual(1));
    expect(migrated2[0]?.theme).toBe('dark');
    expect(migrated2[0]?.sidebarPinned).toBe(false);
    expect(ws2!.theme).toBe('dark');
    view2.unmount();

    // R8-3 (Claude #2): Failed PUT rolls back UI cleanly when epoch switches from persisted A to empty writable B mid-request
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let releaseFail3: (() => void) | null = null;
    let epoch3: 'A' | 'B' = 'A';
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            await new Promise<void>((r) => {
              releaseFail3 = r;
            });
            return new Response(JSON.stringify({ error: '500' }), { status: 500 });
          }
          if (epoch3 === 'A') {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 1,
                epoch: 'ep-3A',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-3B',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws3: ReturnType<typeof useWorkspace> | null = null;
    function Harness3() {
      ws3 = useWorkspace();
      return null;
    }
    const view3 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness3 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    const saveFail3 = ws3!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(releaseFail3).not.toBeNull());
    expect(ws3!.theme).toBe('dark');
    // Switch to empty writable B mid-request
    epoch3 = 'B';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    // Now PUT fails -> MUST roll back theme to 'light' and never store 'dark'
    await act(async () => {
      releaseFail3!();
      expect(await saveFail3).toBe(false);
    });
    expect(ws3!.theme).toBe('light');
    expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBe('light');
    view3.unmount();

    // R8-4 (Codex #2): Delayed successful PUT from epoch A does NOT leave optimistic theme over hydrated writable epoch B
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let releasePut4: (() => void) | null = null;
    let epoch4: 'A' | 'B' = 'A';
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            await new Promise<void>((r) => {
              releasePut4 = r;
            });
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
                persisted: true,
                revision: 2,
                epoch: 'ep-4A',
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'light' }),
              persisted: true,
              revision: 1,
              epoch: epoch4 === 'A' ? 'ep-4A' : 'ep-4B',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws4: ReturnType<typeof useWorkspace> | null = null;
    function Harness4() {
      ws4 = useWorkspace();
      return null;
    }
    const view4 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness4 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    const saveOldA4 = ws4!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(releasePut4).not.toBeNull());
    epoch4 = 'B';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(ws4!.theme).toBe('light'));
    await act(async () => {
      releasePut4!();
      await saveOldA4;
    });
    expect(ws4!.theme).toBe('light');
    expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBe('light');
    view4.unmount();

    // R8-5 (Codex #3, #4, #5): Delayed migration 200 never overrides newer same-epoch writable:false GET;
    // waiting batch never dispatches after read-only switch; newer read-only edit beats older queued edit on recovery!
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem('pharos-v2-m1-theme', 'light');
    MockEventSource.instances = [];
    let releaseMig5: (() => void) | null = null;
    let phase5: 'init' | 'ro-same' | 'rec-B' = 'init';
    const directPuts5: UpdateUiPreferencesInput[] = [];
    const recoveredMigs5: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (url.includes('ifAbsent=1')) {
              if (phase5 === 'rec-B') {
                recoveredMigs5.push(body);
                return new Response(
                  JSON.stringify({
                    preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                    persisted: true,
                    revision: 1,
                    epoch: 'ep-5B',
                    changed: true,
                  }),
                  { status: 200 },
                );
              }
              await new Promise<void>((r) => {
                releaseMig5 = r;
              });
              return new Response(
                JSON.stringify({
                  preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'light' }),
                  persisted: true,
                  revision: 1,
                  epoch: 'ep-5A',
                  changed: true,
                }),
                { status: 200 },
              );
            }
            directPuts5.push(body);
            return new Response(JSON.stringify({ error: '501' }), { status: 501 });
          }
          if (phase5 === 'init') {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: false,
                revision: 0,
                epoch: 'ep-5A',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (phase5 === 'ro-same') {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: false,
                revision: 0,
                epoch: 'ep-5A',
                writable: false,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-5B',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws5: ReturnType<typeof useWorkspace> | null = null;
    function Harness5() {
      ws5 = useWorkspace();
      return null;
    }
    const view5 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness5 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseMig5).not.toBeNull());
    // Queue dark while migration is still in flight
    const waitingDark = ws5!.updateUiPreferences({ theme: 'dark' });
    // Newer same-epoch writable:false GET arrives -> enters read-only & persists pending dark
    phase5 = 'ro-same';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() =>
      expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBe('ep-5A'),
    );
    // User then chooses light directly in read-only mode (newer than waiting dark!)
    await act(async () => {
      await ws5!.updateUiPreferences({ theme: 'light' });
    });
    // Now delayed migration 200 settles -> MUST NOT clear read-only marker, dispatch waiting dark PUT, or overwrite light!
    await act(async () => {
      releaseMig5!();
      await waitingDark;
    });
    expect(directPuts5).toHaveLength(0);
    expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBe('ep-5A');
    expect(ws5!.theme).toBe('light');
    // Recover on empty writable ep-5B -> migrates the newest accepted choice ('light')!
    phase5 = 'rec-B';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(recoveredMigs5.length).toBeGreaterThanOrEqual(1));
    expect(recoveredMigs5[0]?.theme).toBe('light');
    view5.unmount();

    // R8-6 (Codex #6): Blocked storage + accepted read-only Calendar=true survives failed recovery disable!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    const blockSpy6 = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    let writable6 = false;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') return new Response(JSON.stringify({ error: '500' }), { status: 500 });
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: writable6 ? 'ep-6W' : 'ep-6RO',
              writable: writable6,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws6: ReturnType<typeof useWorkspace> | null = null;
    function Harness6() {
      ws6 = useWorkspace();
      return null;
    }
    const view6 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness6 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() =>
      expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBe('ep-6RO'),
    );
    await act(async () => {
      await ws6!.updateUiPreferences({ plugins: { calendar: true } });
    });
    expect(getPluginPrefs().calendar).toBe(true);
    writable6 = true;
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() =>
      expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBeNull(),
    );
    // Failed Calendar=false save under blocked storage MUST roll back to accepted Calendar=true!
    await act(async () => {
      const ok = await ws6!.updateUiPreferences({ plugins: { calendar: false } });
      expect(ok).toBe(false);
    });
    expect(getPluginPrefs().calendar).toBe(true);
    view6.unmount();
    blockSpy6.mockRestore();

    // R8-7 (Codex #9): Migration returning 501 does NOT mark migrated=true; later writable recovery still migrates legacy theme!
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem('pharos-v2-m1-theme', 'dark');
    MockEventSource.instances = [];
    let phase7: 'ro-501' | 'writable-B' = 'ro-501';
    const migrated7: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            if (phase7 === 'ro-501') return new Response(JSON.stringify({ error: '501' }), { status: 501 });
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (url.includes('ifAbsent=1')) migrated7.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: 'ep-7B',
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: phase7 === 'ro-501' ? 'ep-7A' : 'ep-7B',
              writable: phase7 === 'writable-B' ? true : undefined,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws7: ReturnType<typeof useWorkspace> | null = null;
    function Harness7() {
      ws7 = useWorkspace();
      return null;
    }
    const view7 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness7 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() =>
      expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBe('ep-7A'),
    );
    // Recover onto writable ep-7B -> MUST migrate legacy theme='dark' via ?ifAbsent=1!
    phase7 = 'writable-B';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migrated7.length).toBeGreaterThanOrEqual(1));
    expect(migrated7[0]?.theme).toBe('dark');
    expect(ws7!.theme).toBe('dark');
    view7.unmount();

    // R8-8 (Codex #7 & #8): Unmount during migration does NOT touch localStorage (preserving cross-tab writes)
    // and keyed replacement never migrates an already-dispatched unconfirmed PUT!
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let releaseDispatched8: (() => void) | null = null;
    const migrated8: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (url.includes('ifAbsent=1')) {
              migrated8.push(body);
              return new Response(
                JSON.stringify({
                  preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                  persisted: true,
                  revision: 1,
                  epoch: 'ep-8',
                  changed: true,
                }),
                { status: 200 },
              );
            }
            await new Promise<void>((r) => {
              releaseDispatched8 = r;
            });
            return new Response(JSON.stringify({ error: '500' }), { status: 500 });
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-8',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws8: ReturnType<typeof useWorkspace> | null = null;
    function Harness8() {
      ws8 = useWorkspace();
      return null;
    }
    const view8 = render(
      <WorkspaceProvider key="k1" enableLiveSync={true}>
        <MemoryRouter>
          <Harness8 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    const dispatched8 = ws8!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(releaseDispatched8).not.toBeNull());
    // Simulate a newer cross-tab storage write right before keyed replacement
    window.localStorage.setItem(SIDEBAR_PINNED_KEY, '0');
    view8.rerender(
      <WorkspaceProvider key="k2" enableLiveSync={true}>
        <MemoryRouter>
          <Harness8 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await act(async () => {
      releaseDispatched8!();
      expect(await dispatched8).toBe(false);
    });
    await waitFor(() => expect(migrated8.length).toBeGreaterThanOrEqual(1));
    // Replacement migrated ONLY the real cross-tab sidebarPinned, NEVER the unconfirmed theme:'dark'!
    expect(migrated8[0]).toEqual({ sidebarPinned: false });
    expect(window.localStorage.getItem(SIDEBAR_PINNED_KEY)).toBe('0');
    view8.unmount();
  });

  it('guards read-only override clearing, post-recovery batch dispatch, per-epoch migration promises, stale PUT over empty epoch, cross-tab alert storage events, blocked-cache recovery migration, pre-demo 501 migration tracking, and stale 401 rollback', async () => {
    const data = makeWorkspaceWithOwnProject();

    // R9-1: Entering read-only immediately drops in-flight plugin override so newer read-only edits show immediately
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let releasePut1: (() => void) | null = null;
    let roPhase1 = false;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            await new Promise<void>((r) => {
              releasePut1 = r;
            });
            return new Response(JSON.stringify({ error: '501' }), { status: 501 });
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-r9-1',
              writable: !roPhase1,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws1: ReturnType<typeof useWorkspace> | null = null;
    function Harness1() {
      ws1 = useWorkspace();
      return null;
    }
    const view1 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness1 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    const putEnable1 = ws1!.updateUiPreferences({ plugins: { calendar: true } });
    await waitFor(() => expect(releasePut1).not.toBeNull());
    // Queue disable, then switch to read-only BEFORE first PUT settles
    const queuedDisable1 = ws1!.updateUiPreferences({ plugins: { calendar: false } });
    roPhase1 = true;
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    expect(await queuedDisable1).toBe(true);
    // Calendar MUST immediately show false (not stale in-flight true) BEFORE putEnable1 settles!
    expect(getPluginPrefs().calendar).toBe(false);
    await act(async () => {
      releasePut1!();
      await putEnable1;
    });
    expect(getPluginPrefs().calendar).toBe(false);
    view1.unmount();

    // R9-2 & R9-3: Batch awaiting migration never dispatches after read-only->writable recovery,
    // AND empty writable epoch B starts its own migration instead of reusing epoch A's stale promise!
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem('pharos-v2-m1-theme', 'light');
    MockEventSource.instances = [];
    let releaseMigA2: (() => void) | null = null;
    let phase2: 'A-writable' | 'A-ro' | 'B-writable' = 'A-writable';
    const directPuts2: UpdateUiPreferencesInput[] = [];
    const migEpochs2: string[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (url.includes('ifAbsent=1')) {
              if (phase2 === 'A-writable') {
                migEpochs2.push('A');
                await new Promise<void>((r) => {
                  releaseMigA2 = r;
                });
                return new Response(
                  JSON.stringify({
                    preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                    persisted: true,
                    revision: 1,
                    epoch: 'ep-r9-2A',
                    changed: true,
                  }),
                  { status: 200 },
                );
              }
              migEpochs2.push('B');
              return new Response(
                JSON.stringify({
                  preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                  persisted: true,
                  revision: 1,
                  epoch: 'ep-r9-2B',
                  changed: true,
                }),
                { status: 200 },
              );
            }
            directPuts2.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 2,
                epoch: 'ep-r9-2B',
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: phase2 === 'B-writable' ? 'ep-r9-2B' : 'ep-r9-2A',
              writable: phase2 !== 'A-ro',
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws2: ReturnType<typeof useWorkspace> | null = null;
    function Harness2() {
      ws2 = useWorkspace();
      return null;
    }
    const view2 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness2 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseMigA2).not.toBeNull());
    // Queue dark waiting behind epoch A's migration
    const waitingDark2 = ws2!.updateUiPreferences({ theme: 'dark' });
    // Enter read-only on A, then choose light, then recover to empty writable B BEFORE migA resolves!
    phase2 = 'A-ro';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() =>
      expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBe('ep-r9-2A'),
    );
    await act(async () => {
      await ws2!.updateUiPreferences({ theme: 'light' });
    });
    phase2 = 'B-writable';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    // Epoch B MUST immediately send its own migration without waiting on A's stale migration!
    await waitFor(() => expect(migEpochs2).toEqual(['A', 'B']));
    // Now resolve A's stale migration -> waitingDark2 MUST NOT dispatch onto B!
    await act(async () => {
      releaseMigA2!();
      await waitingDark2;
    });
    expect(directPuts2).toHaveLength(0);
    expect(ws2!.theme).toBe('light');
    view2.unmount();

    // R9-4: Delayed successful PUT from epoch A does NOT leave optimistic theme on empty writable epoch B
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let releasePut4: (() => void) | null = null;
    let phase4: 'A' | 'B-empty' = 'A';
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            await new Promise<void>((r) => {
              releasePut4 = r;
            });
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
                persisted: true,
                revision: 2,
                epoch: 'ep-r9-4A',
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: phase4 === 'A',
              revision: phase4 === 'A' ? 1 : 0,
              epoch: phase4 === 'A' ? 'ep-r9-4A' : 'ep-r9-4B',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws4: ReturnType<typeof useWorkspace> | null = null;
    function Harness4() {
      ws4 = useWorkspace();
      return null;
    }
    const view4 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness4 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    const save4 = ws4!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(releasePut4).not.toBeNull());
    phase4 = 'B-empty';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await act(async () => {
      releasePut4!();
      await save4;
    });
    expect(ws4!.theme).toBe('light');
    view4.unmount();

    // R9-5: Cross-tab alert position storage event does NOT clear dirty browserEnabled=false from a blocked write
    window.localStorage.clear();
    resetAlertPrefsCache();
    function AlertListenerHarness() {
      useAlertPrefs();
      return null;
    }
    const alertSub5 = render(<AlertListenerHarness />);
    window.localStorage.setItem(
      ALERT_PREFS_KEY,
      JSON.stringify({ browserEnabled: true, position: 'bottom-left' }),
    );
    const blockSpy5 = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    setBrowserNotificationsEnabled(false);
    expect(getAlertPrefs().browserEnabled).toBe(false);
    blockSpy5.mockRestore();
    // Simulate another tab changing ONLY position while browserEnabled in storage stays stale true
    const oldVal5 = window.localStorage.getItem(ALERT_PREFS_KEY);
    const newVal5 = JSON.stringify({ browserEnabled: true, position: 'top-right' });
    window.localStorage.setItem(ALERT_PREFS_KEY, newVal5);
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: ALERT_PREFS_KEY,
        oldValue: oldVal5,
        newValue: newVal5,
      }),
    );
    expect(getAlertPrefs().position).toBe('top-right');
    expect(getAlertPrefs().browserEnabled).toBe(false);
    alertSub5.unmount();

    // R9-6: Recovery migration seeds from lastAcceptedServerPrefs when server A's prefs could not be cached to localStorage
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    resetAlertPrefsCache();
    resetSidebarPinnedCache();
    window.localStorage.setItem('pharos-v2-m1-theme', 'light');
    window.localStorage.setItem('pharos-v2-plugin:calendar', '0');
    window.localStorage.setItem(
      ALERT_PREFS_KEY,
      JSON.stringify({ screenEnabled: true, position: 'bottom-left' }),
    );
    MockEventSource.instances = [];
    let phase6: 'A' | 'B-ro' | 'C-empty' = 'A';
    const migs6: UpdateUiPreferencesInput[] = [];
    const blockSpy6 = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (url.includes('ifAbsent=1')) migs6.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: 'ep-r9-6C',
                changed: true,
              }),
              { status: 200 },
            );
          }
          if (phase6 === 'A') {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                  theme: 'dark',
                  alertPosition: 'top-right',
                  plugins: { calendar: true },
                }),
                persisted: true,
                revision: 1,
                epoch: 'ep-r9-6A',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: phase6 === 'B-ro' ? 'ep-r9-6B' : 'ep-r9-6C',
              writable: phase6 === 'C-empty',
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws6: ReturnType<typeof useWorkspace> | null = null;
    function Harness6() {
      ws6 = useWorkspace();
      return null;
    }
    const view6 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness6 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(ws6?.theme).toBe('dark'));
    blockSpy6.mockRestore();
    phase6 = 'B-ro';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() =>
      expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBe('ep-r9-6B'),
    );
    await act(async () => {
      await ws6!.updateUiPreferences({ sidebarPinned: false });
    });
    phase6 = 'C-empty';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migs6.length).toBeGreaterThanOrEqual(1));
    expect(migs6[0]?.theme).toBe('dark');
    expect(migs6[0]?.alertPosition).toBe('top-right');
    expect(migs6[0]?.plugins?.calendar).toBe(true);
    expect(migs6[0]?.sidebarPinned).toBe(false);
    view6.unmount();

    // R9-7: Pre-demo save returning 501 while inside Demo still tracks migration for empty writable recovery
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let release501Demo7: (() => void) | null = null;
    let recovered7 = false;
    const migs7: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            if (!recovered7) {
              await new Promise<void>((r) => {
                release501Demo7 = r;
              });
              return new Response(JSON.stringify({ error: '501' }), { status: 501 });
            }
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (url.includes('ifAbsent=1')) migs7.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: 'ep-r9-7B',
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: recovered7 ? 'ep-r9-7B' : 'ep-r9-7A',
              writable: recovered7 ? true : undefined,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws7: ReturnType<typeof useWorkspace> | null = null;
    function Harness7() {
      ws7 = useWorkspace();
      return null;
    }
    const view7 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness7 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    const preDemo501 = ws7!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(release501Demo7).not.toBeNull());
    act(() => {
      ws7!.setDemoSandbox(true);
    });
    await act(async () => {
      release501Demo7!();
      expect(await preDemo501).toBe(true);
    });
    act(() => {
      ws7!.setDemoSandbox(false);
    });
    recovered7 = true;
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migs7.length).toBeGreaterThanOrEqual(1));
    expect(migs7[0]?.theme).toBe('dark');
    view7.unmount();

    // R9-8: Delayed 401 from superseded epoch A rolls back A's rejected theme WITHOUT discarding queued epoch B edit!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let release401Old8: (() => void) | null = null;
    let epoch8: 'A' | 'B' = 'A';
    const puts8: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (!release401Old8) {
              await new Promise<void>((r) => {
                release401Old8 = r;
              });
              return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
            }
            puts8.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: 'ep-r9-8B',
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: epoch8 === 'A' ? 'ep-r9-8A' : 'ep-r9-8B',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws8: ReturnType<typeof useWorkspace> | null = null;
    function Harness8() {
      ws8 = useWorkspace();
      return null;
    }
    const view8 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness8 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    const old401Save = ws8!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(release401Old8).not.toBeNull());
    epoch8 = 'B';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    const queuedEpochB = ws8!.updateUiPreferences({ plugins: { calendar: true } });
    await act(async () => {
      release401Old8!();
      expect(await old401Save).toBe(false);
      expect(await queuedEpochB).toBe(true);
    });
    expect(ws8!.theme).toBe('light');
    expect(getPluginPrefs().calendar).toBe(true);
    expect(puts8).toEqual([{ plugins: { calendar: true } }]);
    view8.unmount();

    // R10-1: Same-epoch read-only -> writable round-trip (and second read-only transition) NEVER resurrects or re-absorbs an obsolete hanging PUT!
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let releaseHangingPut10: (() => void) | null = null;
    let sameEpochWritable10 = true;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            await new Promise<void>((r) => {
              releaseHangingPut10 = r;
            });
            return new Response(JSON.stringify({ error: '500' }), { status: 500 });
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: true,
              revision: 1,
              epoch: 'ep-r10-same',
              writable: sameEpochWritable10,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws10: ReturnType<typeof useWorkspace> | null = null;
    function Harness10() {
      ws10 = useWorkspace();
      return null;
    }
    const view10 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness10 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    const hangingDark10 = ws10!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(releaseHangingPut10).not.toBeNull());
    // 1st read-only transition absorbs dark; user switches locally to light
    sameEpochWritable10 = false;
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() =>
      expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBe('ep-r10-same'),
    );
    await act(async () => {
      await ws10!.updateUiPreferences({ theme: 'light' });
    });
    // Same-epoch writable recovery -> MUST NOT resurrect obsolete hanging dark!
    sameEpochWritable10 = true;
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() =>
      expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBeNull(),
    );
    expect(ws10!.theme).toBe('light');
    // 2nd read-only transition while same PUT still hangs -> MUST NOT re-absorb dark over light!
    sameEpochWritable10 = false;
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() =>
      expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBe('ep-r10-same'),
    );
    expect(ws10!.theme).toBe('light');
    expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBe('light');
    // Recover writable once more and fail the hanging PUT -> theme remains light!
    sameEpochWritable10 = true;
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await act(async () => {
      releaseHangingPut10!();
      expect(await hangingDark10).toBe(false);
    });
    expect(ws10!.theme).toBe('light');
    expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBe('light');
    view10.unmount();

    // R10-2 & R11-5 & R11-6: Queued single event, two queued events (false -> true), and repeated blocked
    // toggles (true then false) NEVER clear a newer blocked browserEnabled opt-out!
    window.localStorage.clear();
    resetAlertPrefsCache();
    const prevRaw10 = JSON.stringify({ browserEnabled: false });
    const observedRaw10 = JSON.stringify({ browserEnabled: true });
    window.localStorage.setItem(ALERT_PREFS_KEY, observedRaw10);
    const alertSub10 = render(<AlertListenerHarness />);
    expect(getAlertPrefs().browserEnabled).toBe(true);
    const blockSpy10 = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    setBrowserNotificationsEnabled(false);
    expect(getAlertPrefs().browserEnabled).toBe(false);
    blockSpy10.mockRestore();
    // Two queued events (older clear + write, and older false + newer true) arriving while current storage already holds true
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(getAlertPrefs().browserEnabled).toBe(false);
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: ALERT_PREFS_KEY,
        oldValue: null,
        newValue: prevRaw10,
      }),
    );
    expect(getAlertPrefs().browserEnabled).toBe(false);
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: ALERT_PREFS_KEY,
        oldValue: prevRaw10,
        newValue: observedRaw10,
      }),
    );
    expect(getAlertPrefs().browserEnabled).toBe(false);
    // Repeated blocked toggles: storage starts false, user toggles true (blocked), other tab writes true,
    // user toggles false (blocked) -> dirtyBase refreshes to true so queued event never re-enables!
    window.localStorage.setItem(ALERT_PREFS_KEY, prevRaw10);
    resetAlertPrefsCache();
    const blockSpy11a = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    setBrowserNotificationsEnabled(true);
    blockSpy11a.mockRestore();
    window.localStorage.setItem(ALERT_PREFS_KEY, observedRaw10);
    const blockSpy11b = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    setBrowserNotificationsEnabled(false);
    blockSpy11b.mockRestore();
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: ALERT_PREFS_KEY,
        oldValue: prevRaw10,
        newValue: observedRaw10,
      }),
    );
    expect(getAlertPrefs().browserEnabled).toBe(false);
    alertSub10.unmount();

    // R11-1 & R11-2: Hanging pre-recovery PUT NEVER blocks subsequent writable saves after recovery,
    // AND when it later returns 500 it NEVER clears a newer post-recovery save's rollback snapshot!
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let releaseHanging11: (() => void) | null = null;
    let writable11 = true;
    let failNewSaves11 = false;
    let putIdx11 = 0;
    const savedBodies11: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            putIdx11 += 1;
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (putIdx11 === 1) {
              // Ignore AbortSignal to prove even a permanently-hung fetch never blocks post-recovery saves!
              await new Promise<void>((r) => {
                releaseHanging11 = r;
              });
              return new Response(JSON.stringify({ error: '500' }), { status: 500 });
            }
            if (failNewSaves11) {
              return new Response(JSON.stringify({ error: '500' }), { status: 500 });
            }
            savedBodies11.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: putIdx11,
                epoch: 'ep-r11-rec',
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-r11-rec',
              writable: writable11,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws11: ReturnType<typeof useWorkspace> | null = null;
    function Harness11() {
      ws11 = useWorkspace();
      return null;
    }
    const view11 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness11 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    const hangSave11 = ws11!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(releaseHanging11).not.toBeNull());
    // Go read-only -> switch locally to light -> recover writable while PUT #1 is STILL hanging!
    writable11 = false;
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await act(async () => {
      await ws11!.updateUiPreferences({ theme: 'light' });
    });
    writable11 = true;
    failNewSaves11 = true;
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    // Start a NEW post-recovery save (will fail 500) -> MUST complete BEFORE hangSave11 resolves (proving non-blocking) AND roll back cleanly!
    let failedPostRecOk11 = true;
    await act(async () => {
      failedPostRecOk11 = await ws11!.updateUiPreferences({ theme: 'dark' });
    });
    expect(failedPostRecOk11).toBe(false);
    expect(ws11!.theme).toBe('light');
    // And a subsequent succeeding save runs immediately even while hangSave11 STILL hangs!
    failNewSaves11 = false;
    await act(async () => {
      expect(await ws11!.updateUiPreferences({ sidebarPinned: false })).toBe(true);
    });
    expect(savedBodies11.some((b) => b.sidebarPinned === false)).toBe(true);
    await act(async () => {
      releaseHanging11!();
      expect(await hangSave11).toBe(false);
    });
    expect(ws11!.theme).toBe('light');
    view11.unmount();

    // R11-3 & R11-4: Pending Epoch-A edit NEVER resurfaces after writable Epoch B hydrates & turns read-only,
    // AND stale Epoch-A 401 with real loginUrl NEVER redirects recovered Epoch-B session!
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let releaseStaleA11: (() => void) | null = null;
    let stage11b: 'A' | 'B-writable' | 'B-ro' = 'A';
    const origAssign = window.location.assign;
    const assignSpy11 = vi.fn();
    Object.defineProperty(window.location, 'assign', {
      configurable: true,
      value: assignSpy11,
    });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            await new Promise<void>((r) => {
              releaseStaleA11 = r;
            });
            return new Response(JSON.stringify({ error: 'unauthorized', loginUrl: '/auth/login' }), {
              status: 401,
            });
          }
          if (stage11b === 'A') {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 1,
                epoch: 'ep-11A',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: true,
              revision: 1,
              epoch: 'ep-11B',
              writable: stage11b === 'B-writable',
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws11b: ReturnType<typeof useWorkspace> | null = null;
    function Harness11b() {
      ws11b = useWorkspace();
      return null;
    }
    const view11b = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness11b />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    const stalePutA11 = ws11b!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(releaseStaleA11).not.toBeNull());
    // Writable Epoch B hydrates (light) -> retires Epoch A's in-flight dark -> THEN Epoch B turns read-only!
    stage11b = 'B-writable';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(ws11b!.theme).toBe('light'));
    stage11b = 'B-ro';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() =>
      expect(window.sessionStorage.getItem('pharos-v2-prefs-readonly-epoch')).toBe('ep-11B'),
    );
    // Epoch A's dark MUST NOT resurface on Epoch B read-only!
    expect(ws11b!.theme).toBe('light');
    expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBe('light');
    // Stale Epoch A 401 with loginUrl settles -> MUST NOT redirect recovered Epoch B!
    await act(async () => {
      releaseStaleA11!();
      await stalePutA11;
    });
    expect(assignSpy11).not.toHaveBeenCalled();
    expect(ws11b!.theme).toBe('light');
    Object.defineProperty(window.location, 'assign', {
      configurable: true,
      value: origAssign,
    });
    view11b.unmount();

    // R12-1: Same-epoch delayed 401 after a newer 200 GET neither redirects NOR drops newer queued edits!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let releaseSame401: (() => void) | null = null;
    let putCount12 = 0;
    const puts12: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            putCount12 += 1;
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (putCount12 === 1) {
              await new Promise<void>((r) => {
                releaseSame401 = r;
              });
              return new Response(JSON.stringify({ error: 'unauthorized', loginUrl: '/auth/login' }), {
                status: 401,
              });
            }
            puts12.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 3,
                epoch: 'ep-12-same',
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: true,
              revision: 2,
              epoch: 'ep-12-same',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws12: ReturnType<typeof useWorkspace> | null = null;
    function Harness12() {
      ws12 = useWorkspace();
      return null;
    }
    const view12 = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness12 />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    const oldSame401 = ws12!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(releaseSame401).not.toBeNull());
    // Newer 200 GET succeeds on SAME epoch -> proves session is alive!
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    const newerCal12 = ws12!.updateUiPreferences({ plugins: { calendar: true } });
    await act(async () => {
      releaseSame401!();
      expect(await oldSame401).toBe(false);
      expect(await newerCal12).toBe(true);
    });
    expect(ws12!.theme).toBe('light');
    expect(getPluginPrefs().calendar).toBe(true);
    expect(puts12).toEqual([{ plugins: { calendar: true } }]);
    view12.unmount();

    // R13-1: Stale migration 401 joined by an unsent user edit after a newer 200 GET retries migration & STILL sends the user's PUT!
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem('pharos-v2-m1-theme', 'dark');
    MockEventSource.instances = [];
    let releaseStaleMig13: (() => void) | null = null;
    let migCount13 = 0;
    const directPuts13: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (url.includes('ifAbsent=1')) {
              migCount13 += 1;
              if (migCount13 === 1) {
                await new Promise<void>((r) => {
                  releaseStaleMig13 = r;
                });
                return new Response(JSON.stringify({ error: 'unauthorized', loginUrl: '/auth/login' }), {
                  status: 401,
                });
              }
              return new Response(
                JSON.stringify({
                  preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                  persisted: true,
                  revision: 1,
                  epoch: 'ep-13a',
                  changed: true,
                }),
                { status: 200 },
              );
            }
            directPuts13.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark', ...body }),
                persisted: true,
                revision: 2,
                epoch: 'ep-13a',
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-13a',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws13a: ReturnType<typeof useWorkspace> | null = null;
    function Harness13a() {
      ws13a = useWorkspace();
      return null;
    }
    const view13a = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness13a />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseStaleMig13).not.toBeNull());
    // Newer 200 GET completes on same epoch -> migration #1 is now stale
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    // User clicks an edit while stale migration #1 is still in flight
    const userEdit13 = ws13a!.updateUiPreferences({ sidebarPinned: false });
    await act(async () => {
      releaseStaleMig13!();
      expect(await userEdit13).toBe(true);
    });
    expect(migCount13).toBe(2);
    expect(directPuts13).toEqual([{ sidebarPinned: false }]);
    view13a.unmount();

    // R13-2: Newer 200 GET arriving WHILE parsing a 401 response body cancels login redirect AND preserves queued edits!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let release401Body13: (() => void) | null = null;
    let putCount13b = 0;
    const puts13b: UpdateUiPreferencesInput[] = [];
    const origAssign13 = window.location.assign;
    const assignSpy13 = vi.fn();
    Object.defineProperty(window.location, 'assign', {
      configurable: true,
      value: assignSpy13,
    });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            putCount13b += 1;
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (putCount13b === 1) {
              const slow401 = {
                status: 401,
                ok: false,
                clone() {
                  return slow401;
                },
                async json() {
                  await new Promise<void>((r) => {
                    release401Body13 = r;
                  });
                  return { error: 'unauthorized', loginUrl: '/auth/login' };
                },
              } as unknown as Response;
              return slow401;
            }
            puts13b.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 3,
                epoch: 'ep-13b',
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: true,
              revision: 2,
              epoch: 'ep-13b',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws13b: ReturnType<typeof useWorkspace> | null = null;
    function Harness13b() {
      ws13b = useWorkspace();
      return null;
    }
    const view13b = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness13b />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    const slow401Put = ws13b!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(release401Body13).not.toBeNull());
    // While 401 body is STILL parsing, a newer 200 GET succeeds and user queues Calendar=true!
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    const queuedCal13 = ws13b!.updateUiPreferences({ plugins: { calendar: true } });
    await act(async () => {
      release401Body13!();
      expect(await slow401Put).toBe(false);
      expect(await queuedCal13).toBe(true);
    });
    expect(assignSpy13).not.toHaveBeenCalled();
    expect(getPluginPrefs().calendar).toBe(true);
    expect(puts13b).toEqual([{ plugins: { calendar: true } }]);
    Object.defineProperty(window.location, 'assign', {
      configurable: true,
      value: origAssign13,
    });
    view13b.unmount();

    // R13-3: Recovered applyServerAlertPrefs reconciles dirty browserEnabled against live storage so another tab's newer opt-out is NOT overwritten
    window.localStorage.clear();
    resetAlertPrefsCache();
    const blockSpy13c = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    setBrowserNotificationsEnabled(true);
    expect(getAlertPrefs().browserEnabled).toBe(true);
    blockSpy13c.mockRestore();
    // Another tab stores browserEnabled:false before storage event fires; then server alert refresh runs
    window.localStorage.setItem(ALERT_PREFS_KEY, JSON.stringify({ browserEnabled: false }));
    applyServerAlertPrefs({ position: 'top-right' });
    expect(getAlertPrefs().browserEnabled).toBe(false);
    expect(JSON.parse(window.localStorage.getItem(ALERT_PREFS_KEY) || '{}')).toEqual({
      browserEnabled: false,
      position: 'top-right',
    });

    // R13-4: Queued clear/write storage events never erase newer blocked sidebar & plugin memory fallbacks
    window.localStorage.clear();
    resetSidebarPinnedCache();
    resetPluginMemoryFallback();
    function SidebarAndPluginSub() {
      useSidebarPinned();
      usePluginPrefs();
      return null;
    }
    window.localStorage.setItem(SIDEBAR_PINNED_KEY, '1');
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    const sub13d = render(<SidebarAndPluginSub />);
    const blockSpy13d = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    applyServerSidebarPinned(false);
    setPluginEnabled('calendar', false);
    blockSpy13d.mockRestore();
    expect(getSidebarPinned()).toBe(false);
    expect(getPluginPrefs().calendar).toBe(false);
    // Queued clear + already-observed write events arrive while storage still holds '1' -> fallbacks survive!
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    window.dispatchEvent(new StorageEvent('storage', { key: SIDEBAR_PINNED_KEY, newValue: '1' }));
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'pharos-v2-plugin:calendar', newValue: '1' }),
    );
    expect(getSidebarPinned()).toBe(false);
    expect(getPluginPrefs().calendar).toBe(false);
    sub13d.unmount();

    // R14-1: If a stale migration retry ALSO returns 401 after a newer 200 GET sets persisted:true,
    // flushPendingPreferences rechecks hasPendingLegacyMigration() and STILL dispatches the user batch!
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem('pharos-v2-m1-theme', 'dark');
    MockEventSource.instances = [];
    let releaseMig14a: (() => void) | null = null;
    let releaseMig14b: (() => void) | null = null;
    let migCount14 = 0;
    let getPersisted14 = false;
    const directPuts14: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (url.includes('ifAbsent=1')) {
              migCount14 += 1;
              if (migCount14 === 1) {
                await new Promise<void>((r) => {
                  releaseMig14a = r;
                });
                return new Response(JSON.stringify({ error: 'unauthorized', loginUrl: '/auth/login' }), {
                  status: 401,
                });
              }
              if (migCount14 === 2) {
                await new Promise<void>((r) => {
                  releaseMig14b = r;
                });
                return new Response(JSON.stringify({ error: 'unauthorized', loginUrl: '/auth/login' }), {
                  status: 401,
                });
              }
            }
            directPuts14.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 3,
                epoch: 'ep-14a',
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: getPersisted14,
              revision: getPersisted14 ? 2 : 0,
              epoch: 'ep-14a',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws14a: ReturnType<typeof useWorkspace> | null = null;
    function Harness14a() {
      ws14a = useWorkspace();
      return null;
    }
    const view14a = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness14a />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseMig14a).not.toBeNull());
    // Newer 200 GET (still persisted:false) makes migration #1 stale; user submits edit -> joins #1
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    const userEdit14 = ws14a!.updateUiPreferences({ sidebarPinned: false });
    // Release migration #1 -> triggers retry migration #2
    await act(async () => {
      releaseMig14a!();
    });
    await waitFor(() => expect(releaseMig14b).not.toBeNull());
    // While retry migration #2 is in flight, another GET establishes persisted:true -> migration no longer needed!
    getPersisted14 = true;
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await act(async () => {
      releaseMig14b!();
      expect(await userEdit14).toBe(true);
    });
    expect(migCount14).toBe(2);
    expect(directPuts14).toEqual([{ sidebarPinned: false }]);
    view14a.unmount();

    // R14-2: Cross-tab A->B->A round-trip never lets a recovered server alert write resurrect a blocked
    // notification opt-in over another tab's newer opt-out, and sidebar/plugin ABA clears stale fallbacks!
    window.localStorage.clear();
    resetAlertPrefsCache();
    window.localStorage.setItem(ALERT_PREFS_KEY, JSON.stringify({ browserEnabled: false }));
    const blockSpy14b = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    setBrowserNotificationsEnabled(true);
    expect(getAlertPrefs().browserEnabled).toBe(true);
    blockSpy14b.mockRestore();
    // Case 2a (raw storage ABA without companion rev): another tab toggles true -> false directly
    window.localStorage.setItem(ALERT_PREFS_KEY, JSON.stringify({ browserEnabled: true }));
    window.localStorage.setItem(ALERT_PREFS_KEY, JSON.stringify({ browserEnabled: false }));
    applyServerAlertPrefs({ position: 'top-right' });
    // Recovered server write MUST NOT resurrect browserEnabled:true in localStorage!
    expect(JSON.parse(window.localStorage.getItem(ALERT_PREFS_KEY) || '{}')).toEqual({
      browserEnabled: false,
      position: 'top-right',
    });

    // Case 2b (companion rev ABA via store API): another tab toggles true -> false via setBrowserNotificationsEnabled
    window.localStorage.clear();
    resetAlertPrefsCache();
    setBrowserNotificationsEnabled(false);
    const blockSpy14b2 = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    setBrowserNotificationsEnabled(true);
    expect(getAlertPrefs().browserEnabled).toBe(true);
    blockSpy14b2.mockRestore();
    // Simulate another tab toggling true -> false cleanly (bumping companion rev)
    window.localStorage.setItem(ALERT_PREFS_KEY, JSON.stringify({ browserEnabled: true }));
    window.localStorage.setItem(
      'pharos-v2-alert-prefs-rev',
      JSON.stringify({ browserEnabled: 'tab2-rev-1' }),
    );
    window.localStorage.setItem(ALERT_PREFS_KEY, JSON.stringify({ browserEnabled: false }));
    window.localStorage.setItem(
      'pharos-v2-alert-prefs-rev',
      JSON.stringify({ browserEnabled: 'tab2-rev-2' }),
    );
    // R14-3: Even with UNCHANGED server alert prefs (screenEnabled:true, position:'bottom-left'),
    // reconciliation immediately drops stale cached browserEnabled:true without waiting for storage event!
    applyServerAlertPrefs({ screenEnabled: true, position: 'bottom-left' });
    expect(getAlertPrefs().browserEnabled).toBe(false);
    expect(JSON.parse(window.localStorage.getItem(ALERT_PREFS_KEY) || '{}').browserEnabled).toBe(false);

    // Case 2c: Sidebar & Plugin ABA round-trips (true -> false -> true) clear stale blocked fallbacks on storage event
    window.localStorage.clear();
    resetSidebarPinnedCache();
    resetPluginMemoryFallback();
    applyServerSidebarPinned(true);
    setPluginEnabled('calendar', true);
    const sub14c = render(<SidebarAndPluginSub />);
    const blockSpy14c = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    applyServerSidebarPinned(false);
    setPluginEnabled('calendar', false);
    blockSpy14c.mockRestore();
    expect(getSidebarPinned()).toBe(false);
    expect(getPluginPrefs().calendar).toBe(false);
    // Another tab performs false -> true round-trip (leaving value '1' same as baseline, but bumping rev)
    window.localStorage.setItem(SIDEBAR_PINNED_KEY, '1');
    window.localStorage.setItem('pharos-v2-sidebar-pinned-rev', 'tab2-sb-aba');
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    window.localStorage.setItem('pharos-v2-plugin-rev:calendar', 'tab2-cal-aba');
    window.dispatchEvent(new StorageEvent('storage', { key: SIDEBAR_PINNED_KEY, newValue: '1' }));
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'pharos-v2-plugin:calendar', newValue: '1' }),
    );
    expect(getSidebarPinned()).toBe(true);
    expect(getPluginPrefs().calendar).toBe(true);
    sub14c.unmount();

    // R14-4 (Claude P3): Missing key after another tab clears localStorage falls back to defaults (not stale cachedPrefs)
    window.localStorage.clear();
    resetAlertPrefsCache();
    window.localStorage.setItem(ALERT_PREFS_KEY, JSON.stringify({ browserEnabled: false }));
    const blockSpy14d = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    setBrowserNotificationsEnabled(true);
    expect(getAlertPrefs().browserEnabled).toBe(true);
    blockSpy14d.mockRestore();
    window.localStorage.clear();
    applyServerAlertPrefs({ screenEnabled: true, position: 'bottom-left' });
    expect(getAlertPrefs().browserEnabled).toBe(false);

    // R15-1: Read-only blocked Calendar disable -> another tab's ABA update -> recovery to empty
    // writable server reconciles legacyPrefsRef against storage revisions and migrates true (not stale false)!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    setPluginEnabled('calendar', true);
    let writable15a = false;
    let epoch15a = 'ep-15a-ro';
    const migratedPayloads15a: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            migratedPayloads15a.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: epoch15a,
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: epoch15a,
              writable: writable15a,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws15a: ReturnType<typeof useWorkspace> | null = null;
    function Harness15a() {
      ws15a = useWorkspace();
      return null;
    }
    const view15a = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness15a />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    const blockSpy15a = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    await act(async () => {
      await ws15a!.updateUiPreferences({ plugins: { calendar: false } });
    });
    blockSpy15a.mockRestore();
    expect(getPluginPrefs().calendar).toBe(false);
    // Another tab performs ABA (false -> true), leaving value '1' same as baseline but bumping rev
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    window.localStorage.setItem('pharos-v2-plugin-rev:calendar', 'tab2-cal-aba-15a');
    window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-plugin:calendar', newValue: '1' }));
    // Server recovers as empty writable -> migration MUST send calendar:true, NEVER stale false!
    writable15a = true;
    epoch15a = 'ep-15a-writable';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migratedPayloads15a.length).toBeGreaterThanOrEqual(1));
    expect(migratedPayloads15a[0]?.plugins?.calendar).toBe(true);
    expect(getPluginPrefs().calendar).toBe(true);
    view15a.unmount();

    // R15-2: Failed theme save rolls back ONLY theme UI without overwriting another tab's newer Calendar in localStorage!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            return new Response(JSON.stringify({ error: 'server error' }), { status: 500 });
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                theme: 'light',
                plugins: { calendar: false },
              }),
              persisted: true,
              revision: 2,
              epoch: 'ep-15b',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws15b: ReturnType<typeof useWorkspace> | null = null;
    function Harness15b() {
      ws15b = useWorkspace();
      return null;
    }
    const view15b = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness15b />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('0'));
    // Another tab enables Calendar while this tab misses SSE refresh
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-plugin:calendar', newValue: '1' }));
    expect(getPluginPrefs().calendar).toBe(true);
    // Theme save fails with 500 -> theme reverts to light, Calendar stays true in BOTH tabs!
    await act(async () => {
      expect(await ws15b!.updateUiPreferences({ theme: 'dark' })).toBe(false);
    });
    expect(ws15b!.theme).toBe('light');
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    expect(getPluginPrefs().calendar).toBe(true);
    view15b.unmount();

    // R15-3: Temporary storage read+write outage does not cause read recovery to undo a notification opt-out
    // (or blocked sidebar/plugin edits)!
    window.localStorage.clear();
    resetAlertPrefsCache();
    resetSidebarPinnedCache();
    resetPluginMemoryFallback();
    window.localStorage.setItem(ALERT_PREFS_KEY, JSON.stringify({ browserEnabled: true }));
    window.localStorage.setItem(SIDEBAR_PINNED_KEY, '1');
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    const sub15c = render(<SidebarAndPluginSub />);
    const getSpy15c = vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
      throw new DOMException('SecurityError');
    });
    const setSpy15c = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('SecurityError');
    });
    setBrowserNotificationsEnabled(false);
    applyServerSidebarPinned(false);
    setPluginEnabled('calendar', false);
    expect(getAlertPrefs().browserEnabled).toBe(false);
    expect(getSidebarPinned()).toBe(false);
    expect(getPluginPrefs().calendar).toBe(false);
    // Storage reads (and writes) recover while original 'true'/'1' values are still in storage
    getSpy15c.mockRestore();
    setSpy15c.mockRestore();
    applyServerAlertPrefs({ position: 'top-right' });
    window.dispatchEvent(new StorageEvent('storage', { key: SIDEBAR_PINNED_KEY, newValue: '1' }));
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'pharos-v2-plugin:calendar', newValue: '1' }),
    );
    // All 3 blocked edits MUST survive read recovery (baseline adopted, not treated as newer external edit)!
    expect(getAlertPrefs().browserEnabled).toBe(false);
    expect(getSidebarPinned()).toBe(false);
    expect(getPluginPrefs().calendar).toBe(false);
    sub15c.unmount();

    // R15-4 (Claude P3 #1): Blocked browserEnabled opt-in with absent storage key is not dropped by writePrefs
    window.localStorage.clear();
    resetAlertPrefsCache();
    const blockSpy15d = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    setBrowserNotificationsEnabled(true);
    expect(getAlertPrefs().browserEnabled).toBe(true);
    blockSpy15d.mockRestore();
    setAlertPosition('top-right');
    applyServerAlertPrefs({ screenEnabled: true });
    expect(getAlertPrefs().browserEnabled).toBe(true);

    // R16-1 (Claude P3 #2 + Codex P2 #1): Recovery migration pulls in newly added cross-tab preferences
    // that were absent from this tab's initial payload (e.g., Tab A edits theme, Tab B newly enables Calendar).
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let writable16a = false;
    let epoch16a = 'ep-16a-ro';
    const migrated16a: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            migrated16a.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: epoch16a,
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: epoch16a,
              writable: writable16a,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws16a: ReturnType<typeof useWorkspace> | null = null;
    function Harness16a() {
      ws16a = useWorkspace();
      return null;
    }
    const view16a = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness16a />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    await act(async () => {
      await ws16a!.updateUiPreferences({ theme: 'dark' });
    });
    // Tab B newly enables Calendar for the first time in shared localStorage
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    window.localStorage.setItem('pharos-v2-plugin-rev:calendar', 'tabB-new-cal');
    writable16a = true;
    epoch16a = 'ep-16a-writable';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migrated16a.length).toBeGreaterThanOrEqual(1));
    expect(migrated16a[0]?.theme).toBe('dark');
    expect(migrated16a[0]?.plugins?.calendar).toBe(true);
    view16a.unmount();

    // R16-2 (Codex P2 #2): Storage read+write outage -> blocked Calendar disable -> read recovery ->
    // Tab B ABA clears store fallback -> recovery migration adopts Tab B's true (never stale false)!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    setPluginEnabled('calendar', true);
    let writable16b = false;
    let epoch16b = 'ep-16b-ro';
    const migrated16b: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            migrated16b.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: epoch16b,
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: epoch16b,
              writable: writable16b,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws16b: ReturnType<typeof useWorkspace> | null = null;
    function Harness16b() {
      ws16b = useWorkspace();
      return null;
    }
    const view16b = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness16b />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    const getSpy16b = vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
      throw new DOMException('SecurityError');
    });
    const setSpy16b = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('SecurityError');
    });
    await act(async () => {
      await ws16b!.updateUiPreferences({ plugins: { calendar: false } });
    });
    getSpy16b.mockRestore();
    setSpy16b.mockRestore();
    // Step 1: Read recovery storage event (storage still has original '1' / initial rev)
    window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-plugin:calendar', newValue: '1' }));
    expect(getPluginPrefs().calendar).toBe(false);
    // Step 2: Tab B performs ABA (false -> true, bumping rev) -> clears store fallback AND updates migration!
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    window.localStorage.setItem('pharos-v2-plugin-rev:calendar', 'tabB-aba-16b');
    window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-plugin:calendar', newValue: '1' }));
    expect(getPluginPrefs().calendar).toBe(true);
    // Step 3: Server recovers as empty writable -> migration MUST send calendar:true!
    writable16b = true;
    epoch16b = 'ep-16b-writable';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migrated16b.length).toBeGreaterThanOrEqual(1));
    expect(migrated16b[0]?.plugins?.calendar).toBe(true);
    view16b.unmount();

    // R16-3 (Codex P2 #3): Delayed successful theme PUT whose revision was ALREADY applied via SSE GET
    // must NOT rewrite shared localStorage over another tab's newer Calendar toggle!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let releaseDelayedPut16c: (() => void) | null = null;
    let serverRev16c = 2;
    let serverPrefs16c = mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
      theme: 'light',
      plugins: { calendar: false },
    });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            serverPrefs16c = mergeUiPreferences(serverPrefs16c, body);
            serverRev16c = 3;
            const snapshot = serverPrefs16c;
            await new Promise<void>((r) => {
              releaseDelayedPut16c = r;
            });
            return new Response(
              JSON.stringify({
                preferences: snapshot,
                persisted: true,
                revision: 3,
                epoch: 'ep-16c',
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: serverPrefs16c,
              persisted: true,
              revision: serverRev16c,
              epoch: 'ep-16c',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws16c: ReturnType<typeof useWorkspace> | null = null;
    function Harness16c() {
      ws16c = useWorkspace();
      return null;
    }
    const view16c = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness16c />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('0'));
    const themePut16c = ws16c!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(releaseDelayedPut16c).not.toBeNull());
    // SSE GET already receives revision 3 (theme:'dark', calendar:false) before PUT resolves
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', {
        reason: 'preferences_updated',
        syncPreferences: true,
      });
    });
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBe('dark'));
    // Another tab enables Calendar in shared localStorage before the delayed PUT ack arrives
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-plugin:calendar', newValue: '1' }));
    expect(getPluginPrefs().calendar).toBe(true);
    // Delayed PUT response (same revision 3) resolves -> MUST NOT overwrite Calendar back to '0'!
    await act(async () => {
      releaseDelayedPut16c!();
      expect(await themePut16c).toBe(true);
    });
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    expect(getPluginPrefs().calendar).toBe(true);
    view16c.unmount();

    // R16-4 (Claude P2 + Codex P2 #4): Repeated setDemoSandbox(true) (onboarding step clicks) must NOT
    // clear serverPrefsDirtyDuringDemoRef, so exiting demo applies server plugins/alerts/sidebar!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    resetAlertPrefsCache();
    resetSidebarPinnedCache();
    MockEventSource.instances = [];
    let releaseInitialGet16d: (() => void) | null = null;
    let getCount16d = 0;
    const serverPrefs16d = mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
      theme: 'dark',
      alertPosition: 'top-right',
      sidebarPinned: false,
      plugins: { bookmarks: true, calendar: true },
    });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getCount16d += 1;
          if (getCount16d === 1) {
            await new Promise<void>((r) => {
              releaseInitialGet16d = r;
            });
          }
          return new Response(
            JSON.stringify({
              preferences: serverPrefs16d,
              persisted: true,
              revision: 4,
              epoch: 'ep-16d',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws16d: ReturnType<typeof useWorkspace> | null = null;
    function Harness16d() {
      ws16d = useWorkspace();
      return null;
    }
    const view16d = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness16d />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseInitialGet16d).not.toBeNull());
    // 1. Enter demo before initial GET resolves
    act(() => {
      ws16d!.setDemoSandbox(true);
    });
    // 2. Initial GET resolves DURING demo (marks serverPrefsDirtyDuringDemoRef=true)
    await act(async () => {
      releaseInitialGet16d!();
    });
    // 3. Clicking an onboarding demo step calls setDemoSandbox(true) AGAIN while already in demo!
    act(() => {
      ws16d!.setDemoSandbox(true);
    });
    // 4. Exit demo (follow-up GET returns same rev 4) -> ALL stores MUST reflect serverPrefs16d!
    await act(async () => {
      ws16d!.setDemoSandbox(false);
    });
    await waitFor(() => expect(getPluginPrefs().calendar).toBe(true));
    expect(ws16d!.theme).toBe('dark');
    expect(getSidebarPinned()).toBe(false);
    expect(getAlertPrefs().position).toBe('top-right');
    view16d.unmount();

    // R16-5 (Claude P3 #1 + Codex P2 #5): Same-epoch recovery from read-only mode forces a full apply
    // even when server revision is unchanged, keeping Theme and Calendar/Sidebar consistent!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let serverWritable16e = true;
    let failPut501_16e = false;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT' && failPut501_16e) {
            return new Response(JSON.stringify({ error: 'unsupported' }), { status: 501 });
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                theme: 'light',
                plugins: { calendar: false },
              }),
              persisted: true,
              revision: 2,
              epoch: 'ep-16e',
              writable: serverWritable16e,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws16e: ReturnType<typeof useWorkspace> | null = null;
    function Harness16e() {
      ws16e = useWorkspace();
      return null;
    }
    const view16e = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness16e />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('0'));
    // Enter read-only mode via stray 501 PUT and make local Calendar + Theme edits
    failPut501_16e = true;
    serverWritable16e = false;
    await act(async () => {
      await ws16e!.updateUiPreferences({ theme: 'dark', plugins: { calendar: true } });
    });
    expect(ws16e!.theme).toBe('dark');
    expect(getPluginPrefs().calendar).toBe(true);
    // Recover to writable on the SAME epoch with unchanged revision 2 -> BOTH theme & Calendar revert cleanly!
    serverWritable16e = true;
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(getPluginPrefs().calendar).toBe(false));
    expect(ws16e!.theme).toBe('light');
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('0');
    view16e.unmount();

    // R17-1 (Claude P3 + Codex P2 #1): Unreadable localStorage at mount -> reads recover with saved
    // Calendar=true -> user edits only Theme while read-only -> empty writable recovery migrates BOTH!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    let writable17a = false;
    let epoch17a = 'ep-17a-ro';
    const migrated17a: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            migrated17a.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: epoch17a,
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: epoch17a,
              writable: writable17a,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws17a: ReturnType<typeof useWorkspace> | null = null;
    function Harness17a() {
      ws17a = useWorkspace();
      return null;
    }
    const getSpy17a = vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
      throw new DOMException('SecurityError');
    });
    const view17a = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness17a />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    // Storage reads recover before user edits Theme while read-only
    getSpy17a.mockRestore();
    await act(async () => {
      await ws17a!.updateUiPreferences({ theme: 'dark' });
    });
    writable17a = true;
    epoch17a = 'ep-17a-writable';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migrated17a.length).toBeGreaterThanOrEqual(1));
    expect(migrated17a[0]?.theme).toBe('dark');
    expect(migrated17a[0]?.plugins?.calendar).toBe(true);
    view17a.unmount();

    // R17-2 (Codex P2 #2): Empty writable server sets migratedPrefsRef=true -> both tabs enter read-only ->
    // Tab B enables Calendar -> writable recovery + Tab A Theme save migrates Calendar first (never erases it)!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let writable17b = true;
    let epoch17b = 'ep-17b-1';
    let persisted17b = false;
    let serverPrefs17b = mergeUiPreferences(DEFAULT_UI_PREFERENCES, {});
    const migBodies17b: UpdateUiPreferencesInput[] = [];
    const putBodies17b: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (url.includes('ifAbsent=1')) {
              migBodies17b.push(body);
              if (!persisted17b) {
                serverPrefs17b = mergeUiPreferences(serverPrefs17b, body);
                persisted17b = true;
              }
            } else {
              putBodies17b.push(body);
              serverPrefs17b = mergeUiPreferences(serverPrefs17b, body);
              persisted17b = true;
            }
            return new Response(
              JSON.stringify({
                preferences: serverPrefs17b,
                persisted: true,
                revision: migBodies17b.length + putBodies17b.length,
                epoch: epoch17b,
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: serverPrefs17b,
              persisted: persisted17b,
              revision: persisted17b ? 1 : 0,
              epoch: epoch17b,
              writable: writable17b,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws17b: ReturnType<typeof useWorkspace> | null = null;
    function Harness17b() {
      ws17b = useWorkspace();
      return null;
    }
    const view17b = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness17b />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    // 1. Initial GET finishes on empty writable server -> migratedPrefsRef becomes true
    await act(async () => {
      await Promise.resolve();
    });
    // 2. Both tabs enter read-only mode
    writable17b = false;
    epoch17b = 'ep-17b-ro';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    // 3. Only Tab B enables Calendar in shared localStorage
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    window.localStorage.setItem('pharos-v2-plugin-rev:calendar', 'tabB-ro-cal');
    window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-plugin:calendar', newValue: '1' }));
    // 4. Server recovers as empty writable -> migration re-armed and runs with calendar:true before/with Theme!
    writable17b = true;
    epoch17b = 'ep-17b-writable2';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migBodies17b.length).toBeGreaterThanOrEqual(1));
    await act(async () => {
      await ws17b!.updateUiPreferences({ theme: 'dark' });
    });
    expect(migBodies17b[0]?.plugins?.calendar).toBe(true);
    expect(serverPrefs17b.plugins.calendar).toBe(true);
    expect(serverPrefs17b.theme).toBe('dark');
    view17b.unmount();

    // R17-3 (Codex P2 #3): Delayed rev-3 PUT ack MUST NOT overwrite rev-4 Calendar confirmed by Tab B
    // on the same epoch when Tab A missed SSE!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let releaseRev3Put17c: (() => void) | null = null;
    let getRev17c = 2;
    let serverPrefs17c = mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
      theme: 'light',
      plugins: { calendar: false },
    });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const rev3Snap = mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
              theme: 'dark',
              plugins: { calendar: false },
            });
            await new Promise<void>((r) => {
              releaseRev3Put17c = r;
            });
            return new Response(
              JSON.stringify({
                preferences: rev3Snap,
                persisted: true,
                revision: 3,
                epoch: 'ep-17c',
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: serverPrefs17c,
              persisted: true,
              revision: getRev17c,
              epoch: 'ep-17c',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws17c: ReturnType<typeof useWorkspace> | null = null;
    function Harness17c() {
      ws17c = useWorkspace();
      return null;
    }
    const view17c = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness17c />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('0'));
    // Tab A sends Theme PUT (delayed at revision 3)
    const rev3Put = ws17c!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(releaseRev3Put17c).not.toBeNull());
    // Meanwhile Tab B confirms Calendar=true at revision 4 on the same epoch & writes shared watermark + cache
    getRev17c = 4;
    serverPrefs17c = mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
      theme: 'dark',
      plugins: { calendar: true },
    });
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-17c', rev: 4 }),
    );
    window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-plugin:calendar', newValue: '1' }));
    // Tab A's delayed revision 3 PUT resolves -> MUST NOT overwrite Calendar='1' back to '0'!
    await act(async () => {
      releaseRev3Put17c!();
      expect(await rev3Put).toBe(true);
    });
    await waitFor(() => expect(getPluginPrefs().calendar).toBe(true));
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    view17c.unmount();

    // R17-4 (Codex P2 #4): Blank-workspace automatic sample hiding rechecks live storage and NEVER
    // overwrites another tab's explicit "Show examples" choice made during delayed hydration!
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let releaseReadonlyGet17d: (() => void) | null = null;
    const blankData17d: WorkspaceData = {
      ...INITIAL_WORKSPACE,
      projects: INITIAL_WORKSPACE.projects.filter((p) => p.isSample),
    };
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(blankData17d), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          await new Promise<void>((r) => {
            releaseReadonlyGet17d = r;
          });
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-17d',
              writable: false,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws17d: ReturnType<typeof useWorkspace> | null = null;
    function Harness17d() {
      ws17d = useWorkspace();
      return <div data-samples-hidden={String(ws17d.samplesHidden)} />;
    }
    const view17d = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness17d />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseReadonlyGet17d).not.toBeNull());
    // Tab B explicitly clicks "Show examples" while Tab A's initial read-only GET is still pending
    window.localStorage.setItem('pharos-v2-hide-samples', '0');
    window.localStorage.removeItem('pharos-v2-hide-samples-auto');
    window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-hide-samples', newValue: '0' }));
    await act(async () => {
      releaseReadonlyGet17d!();
    });
    await waitFor(() => expect(ws17d!.samplesHidden).toBe(false));
    expect(window.localStorage.getItem('pharos-v2-hide-samples')).toBe('0');
    expect(window.localStorage.getItem('pharos-v2-hide-samples-auto')).toBeNull();
    view17d.unmount();

    // R18-1 (Claude P3 #2 + Codex P2 #1): Persisted server -> enter read-only via 404 GET (serverPersistedRef stays true)
    // -> Tab B enables Calendar -> recover onto empty writable epoch -> Tab A's Theme save migrates Calendar first!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let mode18a: 'persisted' | 'ro404' | 'emptyWritable' = 'persisted';
    let serverPrefs18a = mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
      theme: 'light',
      plugins: { calendar: false },
    });
    const migBodies18a: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (url.includes('ifAbsent=1')) {
              migBodies18a.push(body);
              serverPrefs18a = mergeUiPreferences(DEFAULT_UI_PREFERENCES, body);
            } else {
              serverPrefs18a = mergeUiPreferences(serverPrefs18a, body);
            }
            return new Response(
              JSON.stringify({
                preferences: serverPrefs18a,
                persisted: true,
                revision: migBodies18a.length + 1,
                epoch: 'ep-18a-new',
                changed: true,
              }),
              { status: 200 },
            );
          }
          if (mode18a === 'ro404') {
            return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
          }
          if (mode18a === 'emptyWritable') {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: false,
                revision: 0,
                epoch: 'ep-18a-new',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: serverPrefs18a,
              persisted: true,
              revision: 2,
              epoch: 'ep-18a-old',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws18a: ReturnType<typeof useWorkspace> | null = null;
    function Harness18a() {
      ws18a = useWorkspace();
      return null;
    }
    const view18a = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness18a />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('0'));
    // Enter read-only via 404 GET (serverPersistedRef remains true)
    mode18a = 'ro404';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    // Tab B enables Calendar in shared localStorage (no storage event even needed!)
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    window.localStorage.setItem('pharos-v2-plugin-rev:calendar', 'tabB-18a-cal');
    // Recover onto empty writable epoch (do NOT allow auto-migrate on SSE; trigger via Theme save)
    mode18a = 'emptyWritable';
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', {
        reason: 'preferences_updated',
        syncPreferences: true,
      });
    });
    await act(async () => {
      await ws18a!.updateUiPreferences({ theme: 'dark' });
    });
    expect(migBodies18a.length).toBeGreaterThanOrEqual(1);
    expect(migBodies18a[0]?.plugins?.calendar).toBe(true);
    expect(serverPrefs18a.plugins.calendar).toBe(true);
    expect(serverPrefs18a.theme).toBe('dark');
    view18a.unmount();

    // R18-2 (Claude P3 #1 + Codex P2 #2): Delayed rev-3 GET arriving after Tab B confirmed rev-4
    // protects localStorage AND automatically triggers a catch-up GET to bring rev-4 into React UI!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let releaseStaleGet18b: (() => void) | null = null;
    let getIdx18b = 0;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx18b += 1;
          if (getIdx18b === 1) {
            await new Promise<void>((r) => {
              releaseStaleGet18b = r;
            });
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                  theme: 'light',
                  plugins: { calendar: false },
                }),
                persisted: true,
                revision: 3,
                epoch: 'ep-18b',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                theme: 'dark',
                plugins: { calendar: true },
              }),
              persisted: true,
              revision: 4,
              epoch: 'ep-18b',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws18b: ReturnType<typeof useWorkspace> | null = null;
    function Harness18b() {
      ws18b = useWorkspace();
      return null;
    }
    const view18b = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness18b />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseStaleGet18b).not.toBeNull());
    // Tab B confirms rev 4 in shared localStorage before Tab A's rev 3 GET arrives
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-18b', rev: 4, seq: 1 }),
    );
    await act(async () => {
      releaseStaleGet18b!();
    });
    // Bounded catch-up GET runs automatically and brings rev-4 theme:'dark' + Calendar:true into Tab A!
    await waitFor(() => expect(ws18b!.theme).toBe('dark'));
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    expect(getIdx18b).toBe(2);
    view18b.unmount();

    // R18-3 (Codex P2 #3): Delayed response from previous epoch-1 MUST NOT overwrite newer epoch-2's
    // shared cache or watermark written by Tab B, and triggers catch-up to epoch-2!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let releaseEp1Put18c: (() => void) | null = null;
    let currentServerEpoch18c = 'ep-18c-1';
    let currentServerPrefs18c = mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
      theme: 'light',
      plugins: { calendar: false },
    });
    let currentServerRev18c = 2;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            await new Promise<void>((r) => {
              releaseEp1Put18c = r;
            });
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                  theme: 'dark',
                  plugins: { calendar: false },
                }),
                persisted: true,
                revision: 3,
                epoch: 'ep-18c-1',
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: currentServerPrefs18c,
              persisted: true,
              revision: currentServerRev18c,
              epoch: currentServerEpoch18c,
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws18c: ReturnType<typeof useWorkspace> | null = null;
    function Harness18c() {
      ws18c = useWorkspace();
      return null;
    }
    const view18c = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness18c />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('0'));
    const ep1Put = ws18c!.updateUiPreferences({ theme: 'dark' });
    await waitFor(() => expect(releaseEp1Put18c).not.toBeNull());
    // Server restarts as ep-18c-2 and Tab B confirms calendar:true + writes new epoch watermark
    currentServerEpoch18c = 'ep-18c-2';
    currentServerRev18c = 1;
    currentServerPrefs18c = mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
      theme: 'light',
      plugins: { calendar: true },
    });
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-18c-2', rev: 1, seq: 2 }),
    );
    // Delayed ep-18c-1 PUT resolves -> MUST NOT overwrite ep-18c-2 cache or watermark, AND catches up!
    await act(async () => {
      releaseEp1Put18c!();
      expect(await ep1Put).toBe(true);
    });
    await waitFor(() => expect(ws18c!.theme).toBe('light'));
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    expect(JSON.parse(window.localStorage.getItem('pharos-v2-prefs-server-rev') || '{}').epoch).toBe(
      'ep-18c-2',
    );
    view18c.unmount();

    // R18-4 (Codex P2 #4): Cross-tab automatic sample hiding (raw==='1' && isAuto) is adopted by
    // another tab during delayed hydration and preserved when a real project + Theme save arrive!
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let releaseGet18d: (() => void) | null = null;
    let curWsData18d: WorkspaceData = blankData17d;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(curWsData18d), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: 'ep-18d',
                changed: true,
              }),
              { status: 200 },
            );
          }
          await new Promise<void>((r) => {
            releaseGet18d = r;
          });
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-18d',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws18d: ReturnType<typeof useWorkspace> | null = null;
    function Harness18d() {
      ws18d = useWorkspace();
      return null;
    }
    const view18d = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness18d />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseGet18d).not.toBeNull());
    // Tab B auto-hides examples while Tab A's hydration is still pending
    window.localStorage.setItem('pharos-v2-hide-samples', '1');
    window.localStorage.setItem('pharos-v2-hide-samples-auto', '1');
    window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-hide-samples', newValue: '1' }));
    // First real project arrives before hydration completes, then Theme save runs
    curWsData18d = data;
    await act(async () => {
      releaseGet18d!();
      await ws18d!.refreshWorkspace();
    });
    expect(ws18d!.samplesHidden).toBe(true);
    await act(async () => {
      await ws18d!.updateUiPreferences({ theme: 'dark' });
    });
    expect(ws18d!.samplesHidden).toBe(true);
    expect(window.localStorage.getItem('pharos-v2-hide-samples')).toBe('1');
    expect(window.localStorage.getItem('pharos-v2-hide-samples-auto')).toBe('1');
    view18d.unmount();

    // Also isolate R17-4 auto-hide live-storage recheck WITHOUT a StorageEvent!
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let releaseGet18e: (() => void) | null = null;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(blankData17d), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          await new Promise<void>((r) => {
            releaseGet18e = r;
          });
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-18e',
              writable: false,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws18e: ReturnType<typeof useWorkspace> | null = null;
    function Harness18e() {
      ws18e = useWorkspace();
      return null;
    }
    const view18e = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness18e />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseGet18e).not.toBeNull());
    // Write '0' WITHOUT firing StorageEvent to directly test auto-hide useEffect's live-storage recheck!
    window.localStorage.setItem('pharos-v2-hide-samples', '0');
    await act(async () => {
      releaseGet18e!();
    });
    await waitFor(() => expect(ws18e!.samplesHidden).toBe(false));
    expect(window.localStorage.getItem('pharos-v2-hide-samples')).toBe('0');
    expect(window.localStorage.getItem('pharos-v2-hide-samples-auto')).toBeNull();
    view18e.unmount();

    // R19-1a (Claude Trigger A + Codex P2 #1): Persisted e1 switches to empty writable e2 ->
    // subsequent Calendar save on e2 is NOT classified stale against e1 watermark, updates stores & watermark to e2!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let phase19a: 'e1' | 'e2Empty' = 'e1';
    let serverPrefs19a = mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
      theme: 'light',
      plugins: { calendar: false },
    });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            serverPrefs19a = mergeUiPreferences(DEFAULT_UI_PREFERENCES, body);
            return new Response(
              JSON.stringify({
                preferences: serverPrefs19a,
                persisted: true,
                revision: 1,
                epoch: 'ep-19a-2',
                changed: true,
              }),
              { status: 200 },
            );
          }
          if (phase19a === 'e1') {
            return new Response(
              JSON.stringify({
                preferences: serverPrefs19a,
                persisted: true,
                revision: 2,
                epoch: 'ep-19a-1',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-19a-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws19a: ReturnType<typeof useWorkspace> | null = null;
    function Harness19a() {
      ws19a = useWorkspace();
      return null;
    }
    const view19a = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness19a />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() =>
      expect(
        JSON.parse(window.localStorage.getItem('pharos-v2-prefs-server-rev') || '{}').epoch,
      ).toBe('ep-19a-1'),
    );
    // Server restarts empty as ep-19a-2
    phase19a = 'e2Empty';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await act(async () => {
      expect(await ws19a!.updateUiPreferences({ plugins: { calendar: true } })).toBe(true);
    });
    expect(getPluginPrefs().calendar).toBe(true);
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    expect(
      JSON.parse(window.localStorage.getItem('pharos-v2-prefs-server-rev') || '{}').epoch,
    ).toBe('ep-19a-2');
    view19a.unmount();

    // R19-1b (Claude Trigger B): Server restarts from e1 to persisted e2 while demo mode is open ->
    // exiting demo applies e2 preferences to stores & advances watermark to e2!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let phase19b: 'e1' | 'e2' = 'e1';
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (phase19b === 'e1') {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                  theme: 'light',
                  plugins: { calendar: false },
                }),
                persisted: true,
                revision: 2,
                epoch: 'ep-19b-1',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                theme: 'dark',
                plugins: { calendar: true },
              }),
              persisted: true,
              revision: 1,
              epoch: 'ep-19b-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws19b: ReturnType<typeof useWorkspace> | null = null;
    function Harness19b() {
      ws19b = useWorkspace();
      return null;
    }
    const view19b = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness19b />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() =>
      expect(
        JSON.parse(window.localStorage.getItem('pharos-v2-prefs-server-rev') || '{}').epoch,
      ).toBe('ep-19b-1'),
    );
    act(() => {
      ws19b!.setDemoSandbox(true);
    });
    // Server restarts as ep-19b-2 while demo mode is active
    phase19b = 'e2';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await act(async () => {
      ws19b!.setDemoSandbox(false);
    });
    await waitFor(() => expect(getPluginPrefs().calendar).toBe(true));
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    expect(
      JSON.parse(window.localStorage.getItem('pharos-v2-prefs-server-rev') || '{}').epoch,
    ).toBe('ep-19b-2');
    view19b.unmount();

    // R19-2 (Codex P2 #2): Delayed rev-2 GET arriving while Tab A is at rev-3 and Tab B confirmed rev-4
    // still checks watermark before returning early and triggers catch-up to rev-4!
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let releaseRev2Get19c: (() => void) | null = null;
    let getIdx19c = 0;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx19c += 1;
          if (getIdx19c === 1) {
            await new Promise<void>((r) => {
              releaseRev2Get19c = r;
            });
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'light' }),
                persisted: true,
                revision: 2,
                epoch: 'ep-19c',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (getIdx19c === 2) {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'light' }),
                persisted: true,
                revision: 3,
                epoch: 'ep-19c',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
              persisted: true,
              revision: 4,
              epoch: 'ep-19c',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws19c: ReturnType<typeof useWorkspace> | null = null;
    function Harness19c() {
      ws19c = useWorkspace();
      return null;
    }
    const view19c = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness19c />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseRev2Get19c).not.toBeNull());
    // GET #2 brings Tab A to rev 3
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(getIdx19c).toBe(2));
    // Tab B confirms rev 4 in shared watermark while Tab A misses SSE
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-19c', rev: 4, seq: 1 }),
    );
    // Delayed rev-2 GET arrives (< rev 3) -> MUST still check watermark and catch up to rev-4 theme:'dark'!
    await act(async () => {
      releaseRev2Get19c!();
    });
    await waitFor(() => expect(ws19c!.theme).toBe('dark'));
    expect(getIdx19c).toBe(3);
    view19c.unmount();

    // R19-3 (Codex P2 #3): Delayed ep-1 writable:false GET arriving after Tab B confirmed writable ep-2
    // must NOT lock Tab A into read-only mode; triggers catch-up to ep-2 and subsequent PUT succeeds!
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let releaseEp1RoGet19d: (() => void) | null = null;
    let getIdx19d = 0;
    const ep2Puts19d: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            ep2Puts19d.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 2,
                epoch: 'ep-19d-2',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx19d += 1;
          if (getIdx19d === 1) {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 1,
                epoch: 'ep-19d-1',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (getIdx19d === 2) {
            await new Promise<void>((r) => {
              releaseEp1RoGet19d = r;
            });
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 1,
                epoch: 'ep-19d-1',
                writable: false,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
              persisted: true,
              revision: 1,
              epoch: 'ep-19d-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws19d: ReturnType<typeof useWorkspace> | null = null;
    function Harness19d() {
      ws19d = useWorkspace();
      return null;
    }
    const view19d = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness19d />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx19d).toBe(1));
    // Trigger GET #2 (delayed ep-1 writable:false)
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(releaseEp1RoGet19d).not.toBeNull());
    // Tab B confirms restarted writable ep-19d-2 before delayed ep-19d-1 writable:false arrives
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-19d-2', rev: 1, seq: 2 }),
    );
    await act(async () => {
      releaseEp1RoGet19d!();
    });
    // Tab A stays writable, catches up to ep-19d-2, and next PUT hits the server!
    await waitFor(() => expect(ws19d!.theme).toBe('dark'));
    await act(async () => {
      expect(await ws19d!.updateUiPreferences({ sidebarPinned: false })).toBe(true);
    });
    expect(ep2Puts19d).toEqual([{ sidebarPinned: false }]);
    view19d.unmount();

    // R19-4 (Codex P2 #4): Failed hideSamples PUT preserves cross-tab auto-hiding recorded mid-flight
    // so subsequent Theme save never deletes HIDE_SAMPLES_KEY / HIDE_SAMPLES_AUTO_KEY!
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let releaseFailedVisPut19e: (() => void) | null = null;
    let curWsData19e: WorkspaceData = blankData17d;
    let putNum19e = 0;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(curWsData19e), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            putNum19e += 1;
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            if (putNum19e === 1) {
              await new Promise<void>((r) => {
                releaseFailedVisPut19e = r;
              });
              return new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
            }
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 2,
                epoch: 'ep-19e',
                changed: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: true,
              revision: 1,
              epoch: 'ep-19e',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws19e: ReturnType<typeof useWorkspace> | null = null;
    function Harness19e() {
      ws19e = useWorkspace();
      return null;
    }
    const view19e = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness19e />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    // Start hideSamples=false PUT before auto-hide ran
    const visPut19e = ws19e!.updateUiPreferences({ hideSamples: false });
    await waitFor(() => expect(releaseFailedVisPut19e).not.toBeNull());
    // While PUT is in flight, Tab B auto-hides examples & first real project arrives!
    window.localStorage.setItem('pharos-v2-hide-samples', '1');
    window.localStorage.setItem('pharos-v2-hide-samples-auto', '1');
    window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-hide-samples', newValue: '1' }));
    curWsData19e = data;
    await act(async () => {
      await ws19e!.refreshWorkspace();
    });
    // Now hideSamples PUT fails -> rollback MUST preserve Tab B's auto-hide!
    await act(async () => {
      releaseFailedVisPut19e!();
      expect(await visPut19e).toBe(false);
    });
    expect(ws19e!.samplesHidden).toBe(true);
    // Subsequent Theme save MUST keep both auto-hide keys intact!
    await act(async () => {
      expect(await ws19e!.updateUiPreferences({ theme: 'dark' })).toBe(true);
    });
    expect(ws19e!.samplesHidden).toBe(true);
    expect(window.localStorage.getItem('pharos-v2-hide-samples')).toBe('1');
    expect(window.localStorage.getItem('pharos-v2-hide-samples-auto')).toBe('1');
    view19e.unmount();

    // R20-1 (Codex #1 + Claude P3 #1): Overlapping GETs start without watermark -> GET #1 records e1 (seq=1),
    // GET #2 adopts empty e2 (superseding e1) -> subsequent Calendar save on e2 updates stores & advances watermark to e2!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let releaseGet1_20a: (() => void) | null = null;
    let releaseGet2_20a: (() => void) | null = null;
    let getIdx20a = 0;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: 'ep-20a-2',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx20a += 1;
          if (getIdx20a === 1) {
            await new Promise<void>((r) => {
              releaseGet1_20a = r;
            });
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 1,
                epoch: 'ep-20a-1',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (getIdx20a === 2) {
            await new Promise<void>((r) => {
              releaseGet2_20a = r;
            });
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: false,
                revision: 0,
                epoch: 'ep-20a-2',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-20a-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws20a: ReturnType<typeof useWorkspace> | null = null;
    function Harness20a() {
      ws20a = useWorkspace();
      return null;
    }
    const view20a = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness20a />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseGet1_20a).not.toBeNull());
    // Start overlapping GET #2 while watermark is STILL absent
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(releaseGet2_20a).not.toBeNull());
    // GET #1 resolves first -> records ep-20a-1 (seq=1); GET #2 resolves second -> adopts ep-20a-2
    await act(async () => {
      releaseGet1_20a!();
    });
    await waitFor(() =>
      expect(
        JSON.parse(window.localStorage.getItem('pharos-v2-prefs-server-rev') || '{}').epoch,
      ).toBe('ep-20a-1'),
    );
    await act(async () => {
      releaseGet2_20a!();
    });
    await act(async () => {
      expect(await ws20a!.updateUiPreferences({ plugins: { calendar: true } })).toBe(true);
    });
    expect(getPluginPrefs().calendar).toBe(true);
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    expect(
      JSON.parse(window.localStorage.getItem('pharos-v2-prefs-server-rev') || '{}').epoch,
    ).toBe('ep-20a-2');
    view20a.unmount();

    // R20-2 (Codex #2): Delayed rev-1 migration ack arriving after this tab reached rev-2 and Tab B
    // confirmed rev-3 still triggers catch-up so this tab adopts rev-3 theme:'dark'!
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem('pharos-v2-m1-theme', 'light');
    MockEventSource.instances = [];
    let releaseDelayedMig20b: (() => void) | null = null;
    let getIdx20b = 0;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT' && url.includes('ifAbsent=1')) {
            await new Promise<void>((r) => {
              releaseDelayedMig20b = r;
            });
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'light' }),
                persisted: true,
                revision: 1,
                epoch: 'ep-20b',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx20b += 1;
          if (getIdx20b === 1) {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: false,
                revision: 0,
                epoch: 'ep-20b',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (getIdx20b === 2) {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'light' }),
                persisted: true,
                revision: 2,
                epoch: 'ep-20b',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
              persisted: true,
              revision: 3,
              epoch: 'ep-20b',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws20b: ReturnType<typeof useWorkspace> | null = null;
    function Harness20b() {
      ws20b = useWorkspace();
      return null;
    }
    const view20b = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness20b />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseDelayedMig20b).not.toBeNull());
    // Tab reaches rev 2 via GET #2
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(getIdx20b).toBe(2));
    // Tab B confirms rev 3 in shared watermark
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-20b', rev: 3, seq: 1 }),
    );
    // Delayed rev-1 migration ack resolves (< rev 2) -> MUST still trigger catch-up to rev-3 theme:'dark'!
    await act(async () => {
      releaseDelayedMig20b!();
    });
    await waitFor(() => expect(ws20b!.theme).toBe('dark'));
    expect(getIdx20b).toBe(3);
    view20b.unmount();

    // R20-3 (Codex #3): Rejected old-epoch e1 GET arriving after Tab A adopted e2 (rev 1) and Tab B
    // confirmed e2 (rev 2) STILL triggers catch-up to e2 rev 2!
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let releaseOldEp1Get20c: (() => void) | null = null;
    let getIdx20c = 0;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx20c += 1;
          if (getIdx20c === 1) {
            await new Promise<void>((r) => {
              releaseOldEp1Get20c = r;
            });
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'light' }),
                persisted: true,
                revision: 5,
                epoch: 'ep-20c-1',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (getIdx20c === 2) {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'light' }),
                persisted: true,
                revision: 1,
                epoch: 'ep-20c-2',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
              persisted: true,
              revision: 2,
              epoch: 'ep-20c-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws20c: ReturnType<typeof useWorkspace> | null = null;
    function Harness20c() {
      ws20c = useWorkspace();
      return null;
    }
    const view20c = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness20c />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseOldEp1Get20c).not.toBeNull());
    // GET #2 adopts ep-20c-2 at rev 1
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(getIdx20c).toBe(2));
    // Tab B confirms ep-20c-2 rev 2
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-20c-2', rev: 2, seq: 1 }),
    );
    // Delayed old-epoch ep-20c-1 GET arrives -> rejected by acceptServerEpoch, STILL triggers catch-up to rev 2!
    await act(async () => {
      releaseOldEp1Get20c!();
    });
    await waitFor(() => expect(ws20c!.theme).toBe('dark'));
    expect(getIdx20c).toBe(3);
    view20c.unmount();

    // R20-4 (Codex #4): Delayed same-epoch writable:false GET at rev 1 arriving after Tab B confirmed
    // writable rev 2 on the SAME epoch must NOT enter read-only mode; catches up to rev 2 & stays writable!
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let releaseStaleRoRev1_20d: (() => void) | null = null;
    let getIdx20d = 0;
    const puts20d: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            puts20d.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark', ...body }),
                persisted: true,
                revision: 3,
                epoch: 'ep-20d',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx20d += 1;
          if (getIdx20d === 1) {
            await new Promise<void>((r) => {
              releaseStaleRoRev1_20d = r;
            });
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 1,
                epoch: 'ep-20d',
                writable: false,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
              persisted: true,
              revision: 2,
              epoch: 'ep-20d',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws20d: ReturnType<typeof useWorkspace> | null = null;
    function Harness20d() {
      ws20d = useWorkspace();
      return null;
    }
    const view20d = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness20d />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseStaleRoRev1_20d).not.toBeNull());
    // Tab B confirmed writable rev 2 on the SAME epoch before delayed rev-1 writable:false arrives
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-20d', rev: 2, seq: 1 }),
    );
    await act(async () => {
      releaseStaleRoRev1_20d!();
    });
    await waitFor(() => expect(ws20d!.theme).toBe('dark'));
    await act(async () => {
      expect(await ws20d!.updateUiPreferences({ sidebarPinned: false })).toBe(true);
    });
    expect(puts20d).toEqual([{ sidebarPinned: false }]);
    view20d.unmount();

    // R20-5 (Codex #5): Intervening theme-only GET (hideSamples:null) arriving while hideSamples:false PUT
    // is in flight must NOT delete cross-tab auto-hide keys before the failed PUT rolls back!
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let releaseFailedVisPut20e: (() => void) | null = null;
    let curWsData20e: WorkspaceData = blankData17d;
    let getIdx20e = 0;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(curWsData20e), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            await new Promise<void>((r) => {
              releaseFailedVisPut20e = r;
            });
            return new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
          }
          getIdx20e += 1;
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                theme: getIdx20e >= 2 ? 'dark' : 'light',
                hideSamples: null,
              }),
              persisted: true,
              revision: getIdx20e,
              epoch: 'ep-20e',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws20e: ReturnType<typeof useWorkspace> | null = null;
    function Harness20e() {
      ws20e = useWorkspace();
      return null;
    }
    const view20e = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness20e />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    const visPut20e = ws20e!.updateUiPreferences({ hideSamples: false });
    await waitFor(() => expect(releaseFailedVisPut20e).not.toBeNull());
    // Tab B auto-hides examples & first real project arrives
    window.localStorage.setItem('pharos-v2-hide-samples', '1');
    window.localStorage.setItem('pharos-v2-hide-samples-auto', '1');
    curWsData20e = data;
    await act(async () => {
      await ws20e!.refreshWorkspace();
    });
    // Intervening theme-only GET (rev 2, hideSamples:null) arrives BEFORE failed PUT resolves!
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', {
        reason: 'preferences_updated',
        syncPreferences: true,
      });
    });
    await waitFor(() => expect(ws20e!.theme).toBe('dark'));
    expect(window.localStorage.getItem('pharos-v2-hide-samples')).toBe('1');
    expect(window.localStorage.getItem('pharos-v2-hide-samples-auto')).toBe('1');
    // Now hideSamples PUT fails -> examples remain hidden!
    await act(async () => {
      releaseFailedVisPut20e!();
      expect(await visPut20e).toBe(false);
    });
    expect(ws20e!.samplesHidden).toBe(true);
    expect(window.localStorage.getItem('pharos-v2-hide-samples')).toBe('1');
    expect(window.localStorage.getItem('pharos-v2-hide-samples-auto')).toBe('1');
    view20e.unmount();

    // R21-1 (Codex #1): First persisted e2 response applies uiOnly when Tab B recorded e1 mid-hydration;
    // confirmed identical e2 catch-up MUST perform a full apply so Calendar/stores/watermark update to e2!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let releaseInitE2_21a: (() => void) | null = null;
    let getIdx21a = 0;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx21a += 1;
          if (getIdx21a === 1) {
            await new Promise<void>((r) => {
              releaseInitE2_21a = r;
            });
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                theme: 'dark',
                plugins: { calendar: true },
              }),
              persisted: true,
              revision: 1,
              epoch: 'ep-21a-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws21a: ReturnType<typeof useWorkspace> | null = null;
    function Harness21a() {
      ws21a = useWorkspace();
      return null;
    }
    const view21a = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness21a />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseInitE2_21a).not.toBeNull());
    // Tab B records e1 with calendar:'0' while Tab A's initial e2 GET is in flight
    window.localStorage.setItem('pharos-v2-plugin:calendar', '0');
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-21a-1', rev: 1, seq: 1 }),
    );
    await act(async () => {
      releaseInitE2_21a!();
    });
    // Catch-up GET #2 returns identical e2 -> MUST write stores & watermark to e2!
    await waitFor(() => expect(getPluginPrefs().calendar).toBe(true));
    expect(ws21a!.theme).toBe('dark');
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    expect(
      JSON.parse(window.localStorage.getItem('pharos-v2-prefs-server-rev') || '{}').epoch,
    ).toBe('ep-21a-2');
    view21a.unmount();

    // R21-2 (Claude P3 + Codex #2): Nonzero watermark adoption (e0/seq1 -> Tab B writes e1/seq2 mid-flight ->
    // Tab A adopts e2) unblocks on stable catch-up so subsequent e2 saves update stores & watermark!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-21b-0', rev: 1, seq: 1 }),
    );
    let releaseInitE2_21b: (() => void) | null = null;
    let getIdx21b = 0;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: 'ep-21b-2',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx21b += 1;
          if (getIdx21b === 1) {
            await new Promise<void>((r) => {
              releaseInitE2_21b = r;
            });
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-21b-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws21b: ReturnType<typeof useWorkspace> | null = null;
    function Harness21b() {
      ws21b = useWorkspace();
      return null;
    }
    const view21b = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness21b />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseInitE2_21b).not.toBeNull());
    // Tab B records e1/seq2 before Tab A's e2 GET resolves
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-21b-1', rev: 1, seq: 2 }),
    );
    await act(async () => {
      releaseInitE2_21b!();
    });
    await waitFor(() => expect(getIdx21b).toBe(2));
    // Calendar save on e2 MUST persist to localStorage and advance watermark to ep-21b-2!
    await act(async () => {
      expect(await ws21b!.updateUiPreferences({ plugins: { calendar: true } })).toBe(true);
    });
    expect(getPluginPrefs().calendar).toBe(true);
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    expect(
      JSON.parse(window.localStorage.getItem('pharos-v2-prefs-server-rev') || '{}').epoch,
    ).toBe('ep-21b-2');
    view21b.unmount();

    // R21-3 (Codex #3): Unbound tab after initial 501 (serverEpochRef===null) catches up via shared
    // watermark storage event when Tab B confirms writable persistence (even without SSE)!
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let getIdx21c = 0;
    const puts21c: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            puts21c.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark', ...body }),
                persisted: true,
                revision: 2,
                epoch: 'ep-21c',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx21c += 1;
          if (getIdx21c === 1) {
            return new Response(JSON.stringify({ error: 'unsupported' }), { status: 501 });
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
              persisted: true,
              revision: 1,
              epoch: 'ep-21c',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws21c: ReturnType<typeof useWorkspace> | null = null;
    function Harness21c() {
      ws21c = useWorkspace();
      return null;
    }
    const view21c = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness21c />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx21c).toBe(1));
    // Server recovers and Tab B writes shared watermark -> fires StorageEvent (no SSE needed!)
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-21c', rev: 1, seq: 1 }),
    );
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'pharos-v2-prefs-server-rev' }),
      );
    });
    await waitFor(() => expect(ws21c!.theme).toBe('dark'));
    await act(async () => {
      expect(await ws21c!.updateUiPreferences({ sidebarPinned: false })).toBe(true);
    });
    expect(puts21c).toEqual([{ sidebarPinned: false }]);
    view21c.unmount();

    // R21-4 (Codex #4): Delayed 501 GET ignores obsolete read-only transition when another tab has
    // already confirmed a strictly higher revision on the SAME epoch (same seq, higher rev)!
    window.localStorage.clear();
    window.sessionStorage.clear();
    MockEventSource.instances = [];
    let releaseDelayed501_21d: (() => void) | null = null;
    let getIdx21d = 0;
    const puts21d: UpdateUiPreferencesInput[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            puts21d.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark', ...body }),
                persisted: true,
                revision: 3,
                epoch: 'ep-21d',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx21d += 1;
          if (getIdx21d === 1) {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 1,
                epoch: 'ep-21d',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (getIdx21d === 2) {
            await new Promise<void>((r) => {
              releaseDelayed501_21d = r;
            });
            return new Response(JSON.stringify({ error: 'transient proxy 501' }), { status: 501 });
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
              persisted: true,
              revision: 2,
              epoch: 'ep-21d',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws21d: ReturnType<typeof useWorkspace> | null = null;
    function Harness21d() {
      ws21d = useWorkspace();
      return null;
    }
    const view21d = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness21d />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx21d).toBe(1));
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(releaseDelayed501_21d).not.toBeNull());
    // Tab B confirms same-epoch rev 2 (same seq=1, higher rev=2!) while GET #2 is in flight
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-21d', rev: 2, seq: 1 }),
    );
    await act(async () => {
      releaseDelayed501_21d!();
    });
    await waitFor(() => expect(ws21d!.theme).toBe('dark'));
    await act(async () => {
      expect(await ws21d!.updateUiPreferences({ sidebarPinned: false })).toBe(true);
    });
    expect(puts21d).toEqual([{ sidebarPinned: false }]);
    view21d.unmount();

    // R22-1 (Codex #1): Exhausted catch-up retries MUST STILL reject superseded 404/501 responses
    // instead of falling through into read-only mode over a newer cross-tab revision.
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    const held22a: Array<() => void> = [];
    let getIdx22a = 0;
    const puts22a: unknown[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body));
            puts22a.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark', ...body }),
                persisted: true,
                revision: 3,
                epoch: 'ep-22a',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx22a += 1;
          const idx = getIdx22a;
          if (idx === 1) {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 1,
                epoch: 'ep-22a',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (idx === 2 || idx === 3 || idx === 4) {
            await new Promise<void>((r) => {
              held22a.push(r);
            });
            return new Response(JSON.stringify({ error: 'obsolete 501' }), { status: 501 });
          }
          // Catch-up GETs #5 and #6: hold #5/#6 until after 3rd superseded 501 resolves
          await new Promise<void>((r) => {
            held22a.push(r);
          });
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
              persisted: true,
              revision: 2,
              epoch: 'ep-22a',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws22a: ReturnType<typeof useWorkspace> | null = null;
    function Harness22a() {
      ws22a = useWorkspace();
      return null;
    }
    const view22a = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness22a />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx22a).toBe(1));
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 2 });
    });
    await waitFor(() => expect(held22a.length).toBe(3));
    // Tab B confirms same-epoch rev 2 while GETs #2, #3, #4 are in flight
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-22a', rev: 2, seq: 1 }),
    );
    // Release #2 (retry 1/2), #3 (retry 2/2), and #4 (retries exhausted!)
    await act(async () => {
      held22a[0]!();
      held22a[1]!();
    });
    await waitFor(() => expect(held22a.length).toBe(5));
    await act(async () => {
      held22a[2]!();
    });
    // Exhausted-retry superseded 501 MUST NOT have switched Tab A into read-only mode — assert
    // BEFORE releasing held catch-up GETs #5 and #6 so they cannot mask an erroneous read-only transition!
    await act(async () => {
      expect(await ws22a!.updateUiPreferences({ sidebarPinned: false })).toBe(true);
    });
    expect(puts22a).toEqual([{ sidebarPinned: false }]);
    await act(async () => {
      held22a[3]!();
      held22a[4]!();
    });
    await waitFor(() => expect(ws22a!.theme).toBe('dark'));
    view22a.unmount();

    // R22-2 (Codex #2): Exiting demo mode while in unbound read-only state MUST check the shared
    // watermark and catch up when another tab confirmed writable persistence during demo (no SSE).
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let getIdx22b = 0;
    const puts22b: unknown[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body));
            puts22b.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark', ...body }),
                persisted: true,
                revision: 2,
                epoch: 'ep-22b',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx22b += 1;
          if (getIdx22b === 1) {
            return new Response(JSON.stringify({ error: 'initial 501' }), { status: 501 });
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
              persisted: true,
              revision: 1,
              epoch: 'ep-22b',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws22b: ReturnType<typeof useWorkspace> | null = null;
    function Harness22b() {
      ws22b = useWorkspace();
      return null;
    }
    const view22b = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness22b />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx22b).toBe(1));
    await act(async () => {
      ws22b!.setDemoSandbox(true);
    });
    // Tab B confirms writable persistence in shared watermark while Tab A is in demo mode (no SSE)
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-22b', rev: 1, seq: 1 }),
    );
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-prefs-server-rev' }));
    });
    expect(getIdx22b).toBe(1);
    // Exiting demo mode MUST trigger catch-up, recover writable mode, and sync server state
    await act(async () => {
      ws22b!.setDemoSandbox(false);
    });
    await waitFor(() => expect(ws22b!.theme).toBe('dark'));
    await act(async () => {
      expect(await ws22b!.updateUiPreferences({ sidebarPinned: false })).toBe(true);
    });
    expect(puts22b).toEqual([{ sidebarPinned: false }]);
    view22b.unmount();

    // R22-3 (Codex #3 + Claude P3 #1): Failed offline cache writes MUST NOT mark the snapshot as
    // persisted in lastPersistedServerKeyRef; once storage recovers, an identical confirmed GET
    // retries all cache writes (theme, plugins, alerts, sidebar, and shared watermark).
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    resetSidebarPinnedCache();
    MockEventSource.instances = [];
    let getIdx22c = 0;
    const setItemSpy22c = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx22c += 1;
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                theme: 'dark',
                plugins: { calendar: true },
                screenAlertsEnabled: false,
                alertPosition: 'bottom-left',
                sidebarPinned: false,
              }),
              persisted: true,
              revision: 1,
              epoch: 'ep-22c',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws22c: ReturnType<typeof useWorkspace> | null = null;
    function Harness22c() {
      ws22c = useWorkspace();
      return null;
    }
    const view22c = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness22c />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx22c).toBe(1));
    await waitFor(() => expect(ws22c!.theme).toBe('dark'));
    expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBeNull();
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBeNull();
    expect(window.localStorage.getItem('pharos-v2-alert-prefs')).toBeNull();
    expect(window.localStorage.getItem('pharos-v2-sidebar-pinned')).toBeNull();
    expect(window.localStorage.getItem('pharos-v2-prefs-server-rev')).toBeNull();
    // Storage recovers -> identical confirmed GET MUST retry full cache persistence
    setItemSpy22c.mockRestore();
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx22c).toBe(2));
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBe('dark'));
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    expect(JSON.parse(window.localStorage.getItem('pharos-v2-alert-prefs') ?? '{}')).toEqual({
      screenEnabled: false,
      position: 'bottom-left',
    });
    expect(window.localStorage.getItem('pharos-v2-sidebar-pinned')).toBe('0');
    expect(JSON.parse(window.localStorage.getItem('pharos-v2-prefs-server-rev') ?? '{}')).toMatchObject({
      epoch: 'ep-22c',
      rev: 1,
    });
    view22c.unmount();

    // R22-4 (Claude P3 #2): Offline-only tab MUST NOT fire catch-up network requests on cross-tab
    // shared watermark storage events.
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    const offlineFetch22d = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', offlineFetch22d);
    const view22d = render(
      <WorkspaceProvider enableLiveSync={false}>
        <MemoryRouter>
          <div />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-22d', rev: 1, seq: 1 }),
    );
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-prefs-server-rev' }));
    });
    expect(offlineFetch22d).not.toHaveBeenCalled();
    view22d.unmount();

    // R23-1 (Claude P2): A tab that missed another tab's rev update (watermark moved BEFORE
    // request started) MUST still enter read-only mode and save locally once the server permanently
    // returns 501 after bounded catch-ups exhaust.
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let getIdx23a = 0;
    let putIdx23a = 0;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            putIdx23a += 1;
            return new Response(JSON.stringify({ error: 'permanent 501' }), { status: 501 });
          }
          getIdx23a += 1;
          if (getIdx23a === 1) {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 3,
                epoch: 'ep-23a',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify({ error: 'permanent 501' }), { status: 501 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws23a: ReturnType<typeof useWorkspace> | null = null;
    function Harness23a() {
      ws23a = useWorkspace();
      return null;
    }
    const view23a = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness23a />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx23a).toBe(1));
    // Tab B confirmed rev 4 while Tab A was frozen; server then permanently turns 501.
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-23a', rev: 4, seq: 1 }),
    );
    // Tab A wakes and receives SSE reconnect -> GETs #2, #3, #4 all start AFTER rev 4 watermark
    // was visible and all return 501 -> bounded retries exhaust and Tab A enters read-only mode.
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(getIdx23a).toBe(4));
    // Subsequent user save MUST succeed locally in read-only mode without sending another PUT.
    await act(async () => {
      expect(await ws23a!.updateUiPreferences({ theme: 'dark' })).toBe(true);
    });
    expect(putIdx23a).toBe(0);
    expect(ws23a!.theme).toBe('dark');
    expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBe('dark');
    view23a.unmount();

    // R23-2 (Codex P2 + Claude P3 #2): Isolated sidebar cache failure MUST retry ONLY sidebar on
    // identical snapshot recovery without overwriting an unrelated Calendar edit made by another tab.
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    resetSidebarPinnedCache();
    MockEventSource.instances = [];
    let getIdx23b = 0;
    let blockSidebar23b = true;
    const origSetItem23b = window.localStorage.setItem.bind(window.localStorage);
    const sidebarSpy23b = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockSidebar23b && key === 'pharos-v2-sidebar-pinned') {
          throw new Error('QuotaExceededError');
        }
        return origSetItem23b(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx23b += 1;
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                theme: 'light',
                plugins: { bookmarks: false, calendar: false },
                sidebarPinned: false,
              }),
              persisted: true,
              revision: 1,
              epoch: 'ep-23b',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const view23b = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <div />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx23b).toBe(1));
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('0'));
    expect(window.localStorage.getItem('pharos-v2-sidebar-pinned')).toBeNull();
    // Another tab enables Calendar locally while only sidebar failed persistence
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    window.localStorage.setItem('pharos-v2-plugin-rev:calendar', 'tab-b-cal-rev');
    // Storage recovers -> identical GET #2 retries ONLY sidebar, preserving Tab B's Calendar!
    blockSidebar23b = false;
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx23b).toBe(2));
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-sidebar-pinned')).toBe('0'));
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    sidebarSpy23b.mockRestore();
    view23b.unmount();

    // R23-3 (Codex P2 cross-tab edit on failed field + Claude P3 #2 isolated alert-key failure):
    // When ONLY alert storage throws and another tab edits alertPosition before recovery, retrying
    // the identical snapshot MUST persist screenEnabled while preserving Tab B's alertPosition.
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    resetSidebarPinnedCache();
    MockEventSource.instances = [];
    let getIdx23c = 0;
    let blockAlerts23c = true;
    const origSetItem23c = window.localStorage.setItem.bind(window.localStorage);
    const alertsSpy23c = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockAlerts23c && key === 'pharos-v2-alert-prefs') {
          throw new Error('QuotaExceededError');
        }
        return origSetItem23c(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx23c += 1;
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                screenAlertsEnabled: false,
                alertPosition: 'bottom-left',
              }),
              persisted: true,
              revision: 1,
              epoch: 'ep-23c',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const view23c = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <div />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx23c).toBe(1));
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBe('light'));
    expect(window.localStorage.getItem('pharos-v2-alert-prefs')).toBeNull();
    // Tab B writes ONLY alertPosition before storage recovers in Tab A
    blockAlerts23c = false;
    window.localStorage.setItem(
      'pharos-v2-alert-prefs',
      JSON.stringify({ position: 'bottom-right' }),
    );
    window.localStorage.setItem(
      'pharos-v2-alert-prefs-rev',
      JSON.stringify({ position: 'tab-b-pos-rev' }),
    );
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx23c).toBe(2));
    await waitFor(() =>
      expect(JSON.parse(window.localStorage.getItem('pharos-v2-alert-prefs') ?? '{}')).toEqual({
        screenEnabled: false,
        position: 'bottom-right',
      }),
    );
    alertsSpy23c.mockRestore();
    view23c.unmount();

    // R24-1 (Codex P2 #1): Out-of-order catch-up GETs: if catch-up #2 (higher reqSeq) returns 501
    // BEFORE catch-up #1 finishes, Tab A MUST wait for in-flight catch-up #1 instead of entering
    // read-only mode and rejecting catch-up #1's writable 200 recovery!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    const held24a: Array<() => void> = [];
    let getIdx24a = 0;
    const puts24a: unknown[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body));
            puts24a.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark', ...body }),
                persisted: true,
                revision: 3,
                epoch: 'ep-24a',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx24a += 1;
          const idx = getIdx24a;
          if (idx === 1) {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 1,
                epoch: 'ep-24a',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (idx === 2 || idx === 3) {
            await new Promise<void>((r) => {
              held24a.push(r);
            });
            return new Response(JSON.stringify({ error: 'stale 501' }), { status: 501 });
          }
          if (idx === 4) {
            // Catch-up #1 (older reqSeq): resolves SECOND with writable 200 rev 2!
            await new Promise<void>((r) => {
              held24a.push(r);
            });
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
                persisted: true,
                revision: 2,
                epoch: 'ep-24a',
                writable: true,
              }),
              { status: 200 },
            );
          }
          // Catch-up #2 (newer reqSeq): resolves FIRST with transient 501!
          await new Promise<void>((r) => {
            held24a.push(r);
          });
          return new Response(JSON.stringify({ error: 'transient catchup 501' }), { status: 501 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws24a: ReturnType<typeof useWorkspace> | null = null;
    function Harness24a() {
      ws24a = useWorkspace();
      return null;
    }
    const view24a = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness24a />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx24a).toBe(1));
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(held24a.length).toBe(2));
    // Tab B advances shared watermark to rev 2 while GETs #2 and #3 are in flight
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-24a', rev: 2, seq: 1 }),
    );
    // Releasing #2 and #3 dispatches catch-ups #4 (idx 4) and #5 (idx 5)
    await act(async () => {
      held24a[0]!();
      held24a[1]!();
    });
    await waitFor(() => expect(held24a.length).toBe(4));
    // Release catch-up #5 (501, higher reqSeq) BEFORE catch-up #4 (writable 200, lower reqSeq)
    await act(async () => {
      held24a[3]!();
    });
    // Now release catch-up #4 -> MUST succeed and apply theme: 'dark', keeping Tab A writable!
    await act(async () => {
      held24a[2]!();
    });
    await waitFor(() => expect(ws24a!.theme).toBe('dark'));
    await act(async () => {
      expect(await ws24a!.updateUiPreferences({ sidebarPinned: false })).toBe(true);
    });
    expect(puts24a).toEqual([{ sidebarPinned: false }]);
    view24a.unmount();

    // R24-2 (Codex P2 #2): Failed watermark write when localStorage already holds an older epoch
    // MUST still be retried on identical confirmed snapshot recovery and overwrite the older epoch.
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-24b-old', rev: 1, seq: 1 }),
    );
    let getIdx24b = 0;
    let blockWm24b = true;
    const origSetItem24b = window.localStorage.setItem.bind(window.localStorage);
    const wmSpy24b = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockWm24b && key === 'pharos-v2-prefs-server-rev') {
          throw new Error('QuotaExceededError');
        }
        return origSetItem24b(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx24b += 1;
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
              persisted: true,
              revision: 1,
              epoch: 'ep-24b-new',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const view24b = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <div />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx24b).toBe(1));
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBe('dark'));
    expect(JSON.parse(window.localStorage.getItem('pharos-v2-prefs-server-rev') ?? '{}')).toEqual({
      epoch: 'ep-24b-old',
      rev: 1,
      seq: 1,
    });
    // Storage recovers -> identical confirmed GET #2 MUST retry watermark and advance to ep-24b-new
    blockWm24b = false;
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx24b).toBe(2));
    await waitFor(() =>
      expect(JSON.parse(window.localStorage.getItem('pharos-v2-prefs-server-rev') ?? '{}')).toEqual({
        epoch: 'ep-24b-new',
        rev: 1,
        seq: 2,
      }),
    );
    wmSpy24b.mockRestore();
    view24b.unmount();

    // R24-3 (Codex P2 #3): When storage was completely unreadable (both getItem & setItem threw)
    // during GET #1, a cross-tab storage event after recovery MUST drop that field from failed
    // cache retry so identical GET #2 never overwrites the other tab's newer edit.
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let getIdx24c = 0;
    let blockAllStorage24c = true;
    const origGet24c = window.localStorage.getItem.bind(window.localStorage);
    const origSet24c = window.localStorage.setItem.bind(window.localStorage);
    const getSpy24c = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (blockAllStorage24c) throw new Error('SecurityError');
      return origGet24c(key);
    });
    const setSpy24c = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockAllStorage24c) throw new Error('SecurityError');
        return origSet24c(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx24c += 1;
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                theme: 'dark',
                plugins: { bookmarks: false, calendar: false },
              }),
              persisted: true,
              revision: 1,
              epoch: 'ep-24c',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const view24c = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <div />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx24c).toBe(1));
    // Storage recovers and Tab B enables Calendar + fires storage event
    blockAllStorage24c = false;
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    window.localStorage.setItem('pharos-v2-plugin-rev:calendar', 'tab-b-unreadable-rec');
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-plugin:calendar' }));
    });
    // Identical GET #2 arrives -> retries theme ('dark') but MUST preserve Tab B's Calendar ('1')!
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx24c).toBe(2));
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBe('dark'));
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    getSpy24c.mockRestore();
    setSpy24c.mockRestore();
    view24c.unmount();

    // R24-4 (Codex P2 #4 + Claude P3 #1): Partial retry of sidebar MUST NOT reset
    // lastAcceptedBaselinesRef for skipped Calendar, so subsequent read-only edit + recovery to
    // an empty epoch preserves Tab B's Calendar: true instead of migrating stale Calendar: false!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    resetSidebarPinnedCache();
    MockEventSource.instances = [];
    let phase24d: 'v1' | 'ro' | 'empty' = 'v1';
    let getIdx24d = 0;
    const migBodies24d: unknown[] = [];
    let blockSidebar24d = true;
    const origSet24d = window.localStorage.setItem.bind(window.localStorage);
    const sidebarSpy24d = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockSidebar24d && key === 'pharos-v2-sidebar-pinned') {
          throw new Error('QuotaExceededError');
        }
        return origSet24d(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT' && url.includes('ifAbsent=1')) {
            const body = JSON.parse(String(init.body));
            migBodies24d.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: 'ep-24d-2',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx24d += 1;
          if (phase24d === 'v1') {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                  theme: 'light',
                  plugins: { bookmarks: false, calendar: false },
                  sidebarPinned: false,
                }),
                persisted: true,
                revision: 1,
                epoch: 'ep-24d-1',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (phase24d === 'ro') {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: false,
                revision: 1,
                epoch: 'ep-24d-1',
                writable: false,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-24d-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws24d: ReturnType<typeof useWorkspace> | null = null;
    function Harness24d() {
      ws24d = useWorkspace();
      return null;
    }
    const view24d = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness24d />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx24d).toBe(1));
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('0'));
    // Tab B enables Calendar locally before sidebar cache recovers
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    window.localStorage.setItem('pharos-v2-plugin-rev:calendar', 'tab-b-cal-24d');
    blockSidebar24d = false;
    // Partial retry repairs sidebar without touching Calendar or resetting Calendar's accepted baseline
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx24d).toBe(2));
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-sidebar-pinned')).toBe('0'));
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    // Server goes read-only, Tab A edits theme locally, then server recovers with empty ep-24d-2
    phase24d = 'ro';
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 2 });
    });
    await waitFor(() => expect(getIdx24d).toBe(3));
    await act(async () => {
      expect(await ws24d!.updateUiPreferences({ theme: 'dark' })).toBe(true);
    });
    phase24d = 'empty';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migBodies24d.length).toBe(1));
    expect(migBodies24d[0]).toMatchObject({
      theme: 'dark',
      plugins: { calendar: true },
    });
    sidebarSpy24d.mockRestore();
    view24d.unmount();

    // R24-5 (Claude P3 #3): User PUT is the first request to hit permanent 501 after missed
    // cross-tab rev update -> initial save rolls back while catch-ups run, bounded catch-ups
    // exhaust into read-only mode, and a subsequent user save succeeds locally.
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let getIdx24e = 0;
    let putIdx24e = 0;
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            putIdx24e += 1;
            return new Response(JSON.stringify({ error: 'permanent 501' }), { status: 501 });
          }
          getIdx24e += 1;
          if (getIdx24e === 1) {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 3,
                epoch: 'ep-24e',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify({ error: 'permanent 501' }), { status: 501 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws24e: ReturnType<typeof useWorkspace> | null = null;
    function Harness24e() {
      ws24e = useWorkspace();
      return null;
    }
    const view24e = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness24e />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx24e).toBe(1));
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-24e', rev: 4, seq: 1 }),
    );
    // First user save hits 501, rolls back, and triggers bounded catch-ups -> enters read-only
    await act(async () => {
      expect(await ws24e!.updateUiPreferences({ theme: 'dark' })).toBe(false);
    });
    expect(putIdx24e).toBe(1);
    await waitFor(() => expect(getIdx24e).toBe(4));
    // Subsequent user save succeeds locally without another PUT
    await act(async () => {
      expect(await ws24e!.updateUiPreferences({ theme: 'dark' })).toBe(true);
    });
    expect(putIdx24e).toBe(1);
    expect(ws24e!.theme).toBe('dark');
    expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBe('dark');
    view24e.unmount();

    // R25-1 (Codex P2 #1): Unbound tab (reqEpoch === null) with a live shared watermark MUST still
    // honor in-flight catch-up tracking so a newer 501 catch-up cannot enter read-only and reject
    // an older in-flight writable 200 catch-up.
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-25a', rev: 1, seq: 1 }),
    );
    const held25a: Array<() => void> = [];
    let getIdx25a = 0;
    const puts25a: unknown[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body));
            puts25a.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark', ...body }),
                persisted: true,
                revision: 2,
                epoch: 'ep-25a',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx25a += 1;
          const idx = getIdx25a;
          if (idx === 1 || idx === 2) {
            // Initial GET + SSE connected GET both return 501 -> launch catch-ups #3 and #4
            await new Promise<void>((r) => {
              held25a.push(r);
            });
            return new Response(JSON.stringify({ error: 'initial 501' }), { status: 501 });
          }
          if (idx === 3) {
            // Catch-up #1 (older reqSeq): resolves SECOND with writable 200!
            await new Promise<void>((r) => {
              held25a.push(r);
            });
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
                persisted: true,
                revision: 1,
                epoch: 'ep-25a',
                writable: true,
              }),
              { status: 200 },
            );
          }
          // Catch-up #2 (newer reqSeq): resolves FIRST with 501!
          await new Promise<void>((r) => {
            held25a.push(r);
          });
          return new Response(JSON.stringify({ error: 'transient catchup 501' }), { status: 501 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws25a: ReturnType<typeof useWorkspace> | null = null;
    function Harness25a() {
      ws25a = useWorkspace();
      return null;
    }
    const view25a = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness25a />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(held25a.length).toBe(1));
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(held25a.length).toBe(2));
    // Release #1 and #2 -> both 501 with reqEpoch === null -> launch catch-ups #3 and #4
    await act(async () => {
      held25a[0]!();
      held25a[1]!();
    });
    await waitFor(() => expect(held25a.length).toBe(4));
    // Release catch-up #4 (501, higher reqSeq) FIRST while catch-up #3 is still in flight
    await act(async () => {
      held25a[3]!();
    });
    // Now release catch-up #3 (writable 200, lower reqSeq) -> MUST apply theme: 'dark' and stay writable!
    await act(async () => {
      held25a[2]!();
    });
    await waitFor(() => expect(ws25a!.theme).toBe('dark'));
    await act(async () => {
      expect(await ws25a!.updateUiPreferences({ sidebarPinned: false })).toBe(true);
    });
    expect(puts25a).toEqual([{ sidebarPinned: false }]);
    view25a.unmount();

    // R25-2 (Codex P2 #2): After a failed watermark write on ep-A, if Tab B advances shared
    // storage to newer ep-B, a stale GET returning ep-A MUST be treated as superseded and NEVER
    // bump epochAdoptedAtWatermarkSeqRef or overwrite Tab B's ep-B watermark!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let getIdx25b = 0;
    let blockWm25b = true;
    const origSet25b = window.localStorage.setItem.bind(window.localStorage);
    const wmSpy25b = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockWm25b && key === 'pharos-v2-prefs-server-rev') {
          throw new Error('QuotaExceededError');
        }
        return origSet25b(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx25b += 1;
          if (getIdx25b <= 2) {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'light' }),
                persisted: true,
                revision: 1,
                epoch: 'ep-25b-1',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
              persisted: true,
              revision: 1,
              epoch: 'ep-25b-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws25b: ReturnType<typeof useWorkspace> | null = null;
    function Harness25b() {
      ws25b = useWorkspace();
      return null;
    }
    const view25b = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness25b />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx25b).toBe(1));
    expect(window.localStorage.getItem('pharos-v2-prefs-server-rev')).toBeNull();
    // Storage recovers, and Tab B confirms newer ep-25b-2
    blockWm25b = false;
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-25b-2', rev: 1, seq: 2 }),
    );
    // Stale GET #2 returns ep-25b-1 -> MUST be superseded, trigger catch-up GET #3 (ep-25b-2),
    // and NEVER overwrite ep-25b-2 with ep-25b-1!
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx25b).toBe(3));
    await waitFor(() => expect(ws25b!.theme).toBe('dark'));
    expect(JSON.parse(window.localStorage.getItem('pharos-v2-prefs-server-rev') ?? '{}')).toEqual({
      epoch: 'ep-25b-2',
      rev: 1,
      seq: 2,
    });
    wmSpy25b.mockRestore();
    view25b.unmount();

    // R25-3 (Codex P2 #3 + Claude P2-1): Unreadable GET #1 makes both alert fields dirty in memory;
    // after recovery Tab B writes ONLY screenEnabled: false and fires a storage event -> dropping
    // screenAlertsEnabled MUST also clear its dirty memory so retrying alertPosition never overwrites
    // Tab B's screenEnabled: false!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetAlertPrefsCache();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let getIdx25c = 0;
    let blockAll25c = true;
    const origGet25c = window.localStorage.getItem.bind(window.localStorage);
    const origSet25c = window.localStorage.setItem.bind(window.localStorage);
    const getSpy25c = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (blockAll25c) throw new Error('SecurityError');
      return origGet25c(key);
    });
    const setSpy25c = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockAll25c) throw new Error('SecurityError');
        return origSet25c(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx25c += 1;
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                screenAlertsEnabled: true,
                alertPosition: 'bottom-left',
              }),
              persisted: true,
              revision: 1,
              epoch: 'ep-25c',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const view25c = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <div />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx25c).toBe(1));
    // Storage recovers and Tab B writes ONLY screenEnabled: false + fires storage event
    blockAll25c = false;
    window.localStorage.setItem(ALERT_PREFS_KEY, JSON.stringify({ screenEnabled: false }));
    window.localStorage.setItem(
      'pharos-v2-alert-prefs-rev',
      JSON.stringify({ screenEnabled: 'tab-b-screen-rev' }),
    );
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: ALERT_PREFS_KEY }));
    });
    // Identical GET #2 retries ONLY alertPosition ('bottom-left'), preserving Tab B's screenEnabled: false!
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx25c).toBe(2));
    await waitFor(() =>
      expect(JSON.parse(window.localStorage.getItem(ALERT_PREFS_KEY) ?? '{}')).toEqual({
        screenEnabled: false,
        position: 'bottom-left',
      }),
    );
    expect(getAlertPrefs().screenEnabled).toBe(false);
    expect(getAlertPrefs().position).toBe('bottom-left');
    getSpy25c.mockRestore();
    setSpy25c.mockRestore();
    view25c.unmount();

    // R25-4 (Codex P2 #4 + Claude P2-2): Unreadable GET #1 -> storage recovers -> Tab B edits BOTH
    // Calendar and Theme + fires storage events -> Calendar memory fallback is cleared immediately,
    // AND subsequent read-only edit + empty-epoch recovery migration preserves BOTH Tab B's Theme
    // and Tab B's Calendar!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    resetSidebarPinnedCache();
    MockEventSource.instances = [];
    let phase25d: 'v1' | 'ro' | 'empty' = 'v1';
    let getIdx25d = 0;
    const migBodies25d: unknown[] = [];
    let blockAll25d = true;
    const origGet25d = window.localStorage.getItem.bind(window.localStorage);
    const origSet25d = window.localStorage.setItem.bind(window.localStorage);
    const getSpy25d = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (blockAll25d) throw new Error('SecurityError');
      return origGet25d(key);
    });
    const setSpy25d = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockAll25d) throw new Error('SecurityError');
        return origSet25d(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT' && url.includes('ifAbsent=1')) {
            const body = JSON.parse(String(init.body));
            migBodies25d.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: 'ep-25d-2',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx25d += 1;
          if (phase25d === 'v1') {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                  theme: 'light',
                  plugins: { bookmarks: false, calendar: false },
                }),
                persisted: true,
                revision: 1,
                epoch: 'ep-25d-1',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (phase25d === 'ro') {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: false,
                revision: 1,
                epoch: 'ep-25d-1',
                writable: false,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-25d-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws25d: ReturnType<typeof useWorkspace> | null = null;
    function Harness25d() {
      ws25d = useWorkspace();
      return null;
    }
    const view25d = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness25d />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx25d).toBe(1));
    // Storage recovers and Tab B edits both Calendar and Theme + fires storage events
    blockAll25d = false;
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    window.localStorage.setItem('pharos-v2-plugin-rev:calendar', 'tab-b-cal-25d');
    window.localStorage.setItem('pharos-v2-m1-theme', 'dark');
    window.localStorage.setItem('pharos-v2-m1-theme-rev', 'tab-b-theme-25d');
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-plugin:calendar' }));
      window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-m1-theme' }));
    });
    // Stale Calendar memory fallback MUST already be cleared!
    expect(getPluginPrefs().calendar).toBe(true);
    // Server goes read-only, Tab A edits sidebarPinned locally, then recovers on empty ep-25d-2
    phase25d = 'ro';
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx25d).toBe(2));
    await act(async () => {
      expect(await ws25d!.updateUiPreferences({ sidebarPinned: false })).toBe(true);
    });
    phase25d = 'empty';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migBodies25d.length).toBe(1));
    expect(migBodies25d[0]).toMatchObject({
      theme: 'dark',
      sidebarPinned: false,
      plugins: { calendar: true },
    });
    getSpy25d.mockRestore();
    setSpy25d.mockRestore();
    view25d.unmount();

    // R26-1 (Codex P2 #1): Intervening GET adopts watermark seq at lower rev (rev 1 < live rev 2)
    // while two unbound catch-ups are in flight -> newer 501 catch-up MUST still see currentEpoch
    // behind live.rev and wait for the older writable rev 2 catch-up!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-26a', rev: 2, seq: 1 }),
    );
    const held26a: Array<() => void> = [];
    let getIdx26a = 0;
    const puts26a: unknown[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body));
            puts26a.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark', ...body }),
                persisted: true,
                revision: 3,
                epoch: 'ep-26a',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx26a += 1;
          const idx = getIdx26a;
          if (idx === 1 || idx === 2) {
            await new Promise<void>((r) => {
              held26a.push(r);
            });
            return new Response(JSON.stringify({ error: 'initial 501' }), { status: 501 });
          }
          if (idx === 3) {
            // Intervening GET that adopts ep-26a at rev 1 (bumping adoptedWatermarkSeq to 1!)
            await new Promise<void>((r) => {
              held26a.push(r);
            });
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 1,
                epoch: 'ep-26a',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (idx === 4) {
            // Catch-up #1 (older reqSeq): resolves LAST with writable rev 2!
            await new Promise<void>((r) => {
              held26a.push(r);
            });
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
                persisted: true,
                revision: 2,
                epoch: 'ep-26a',
                writable: true,
              }),
              { status: 200 },
            );
          }
          // Catch-up #2 (newer reqSeq): resolves with 501 AFTER intervening rev 1 GET!
          await new Promise<void>((r) => {
            held26a.push(r);
          });
          return new Response(JSON.stringify({ error: 'transient catchup 501' }), { status: 501 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws26a: ReturnType<typeof useWorkspace> | null = null;
    function Harness26a() {
      ws26a = useWorkspace();
      return null;
    }
    const view26a = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness26a />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(held26a.length).toBe(1));
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(held26a.length).toBe(3));
    // Release #1 & #2 (501s) -> launch unbound catch-ups #4 (idx 4) and #5 (idx 5)
    await act(async () => {
      held26a[0]!();
      held26a[1]!();
    });
    await waitFor(() => expect(held26a.length).toBe(5));
    // Release intervening #3 (adopts ep-26a at rev 1, adoptedWatermarkSeq = 1)
    await act(async () => {
      held26a[2]!();
    });
    // Now release catch-up #5 (501, higher reqSeq) while catch-up #4 is still in flight
    await act(async () => {
      held26a[4]!();
    });
    // Release catch-up #4 (writable rev 2) -> MUST apply theme: 'dark' and keep Tab A writable!
    await act(async () => {
      held26a[3]!();
    });
    await waitFor(() => expect(ws26a!.theme).toBe('dark'));
    await act(async () => {
      expect(await ws26a!.updateUiPreferences({ sidebarPinned: false })).toBe(true);
    });
    expect(puts26a).toEqual([{ sidebarPinned: false }]);
    view26a.unmount();

    // R26-2 (Codex P2 #2 + Claude P2): Pre-existing older watermark in localStorage BEFORE a full
    // read+write outage on GET #1 MUST NOT deadlock GET #2 or cause subsequent sidebar PUTs to
    // snap back after storage recovers!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetAlertPrefsCache();
    resetSidebarPinnedCache();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-26b-old', rev: 1, seq: 3 }),
    );
    let getIdx26b = 0;
    let blockAll26b = true;
    const origGet26b = window.localStorage.getItem.bind(window.localStorage);
    const origSet26b = window.localStorage.setItem.bind(window.localStorage);
    const getSpy26b = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (blockAll26b) throw new Error('SecurityError');
      return origGet26b(key);
    });
    const setSpy26b = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockAll26b) throw new Error('SecurityError');
        return origSet26b(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body));
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                  alertPosition: 'bottom-left',
                  ...body,
                }),
                persisted: true,
                revision: 2,
                epoch: 'ep-26b-new',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx26b += 1;
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                alertPosition: 'bottom-left',
              }),
              persisted: true,
              revision: 1,
              epoch: 'ep-26b-new',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws26b: ReturnType<typeof useWorkspace> | null = null;
    function Harness26b() {
      ws26b = useWorkspace();
      return null;
    }
    const view26b = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness26b />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx26b).toBe(1));
    // Storage recovers revealing pre-existing ep-26b-old seq:3
    blockAll26b = false;
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx26b).toBe(2));
    await waitFor(() =>
      expect(JSON.parse(window.localStorage.getItem(ALERT_PREFS_KEY) ?? '{}')).toMatchObject({
        position: 'bottom-left',
      }),
    );
    expect(JSON.parse(window.localStorage.getItem('pharos-v2-prefs-server-rev') ?? '{}')).toEqual({
      epoch: 'ep-26b-new',
      rev: 1,
      seq: 4,
    });
    // Subsequent sidebar PUT MUST persist cleanly without snapping back
    await act(async () => {
      expect(await ws26b!.updateUiPreferences({ sidebarPinned: false })).toBe(true);
    });
    expect(getSidebarPinned()).toBe(false);
    expect(window.localStorage.getItem(SIDEBAR_PINNED_KEY)).toBe('0');
    getSpy26b.mockRestore();
    setSpy26b.mockRestore();
    view26b.unmount();

    // R26-3 (Codex P2 #3): Browser-notification-only storage event after an unreadable outage MUST
    // NOT clear dirty server alert opt-out fields merely because older stored values exist!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetAlertPrefsCache();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    const preOutageAlerts26c = JSON.stringify({ screenEnabled: true, position: 'top-right' });
    window.localStorage.setItem(ALERT_PREFS_KEY, preOutageAlerts26c);
    let getIdx26c = 0;
    let blockAll26c = true;
    const origGet26c = window.localStorage.getItem.bind(window.localStorage);
    const origSet26c = window.localStorage.setItem.bind(window.localStorage);
    const getSpy26c = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (blockAll26c) throw new Error('SecurityError');
      return origGet26c(key);
    });
    const setSpy26c = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockAll26c) throw new Error('SecurityError');
        return origSet26c(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx26c += 1;
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                screenAlertsEnabled: false,
                alertPosition: 'bottom-left',
              }),
              persisted: true,
              revision: 1,
              epoch: 'ep-26c',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const view26c = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <div />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx26c).toBe(1));
    // Storage recovers; Tab B toggles ONLY browserEnabled: true (leaving screenEnabled/position intact)
    blockAll26c = false;
    const postBrowserAlerts26c = JSON.stringify({
      screenEnabled: true,
      position: 'top-right',
      browserEnabled: true,
    });
    window.localStorage.setItem(ALERT_PREFS_KEY, postBrowserAlerts26c);
    window.localStorage.setItem(
      'pharos-v2-alert-prefs-rev',
      JSON.stringify({ browserEnabled: 'tab-b-browser-only' }),
    );
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: ALERT_PREFS_KEY,
          oldValue: preOutageAlerts26c,
          newValue: postBrowserAlerts26c,
        }),
      );
    });
    // Server opt-out MUST still be active and retried on identical GET #2 without losing browserEnabled!
    expect(getAlertPrefs().screenEnabled).toBe(false);
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx26c).toBe(2));
    await waitFor(() =>
      expect(JSON.parse(window.localStorage.getItem(ALERT_PREFS_KEY) ?? '{}')).toEqual({
        screenEnabled: false,
        position: 'bottom-left',
        browserEnabled: true,
      }),
    );
    getSpy26c.mockRestore();
    setSpy26c.mockRestore();
    view26c.unmount();

    // R26-4 (Codex P2 #4): Entering read-only mode BEFORE storage recovers MUST NOT lose cross-tab
    // protection for previously failed server cache fields during subsequent empty-epoch migration.
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPluginMemoryFallback();
    resetSidebarPinnedCache();
    MockEventSource.instances = [];
    let phase26d: 'v1' | 'ro' | 'empty' = 'v1';
    let getIdx26d = 0;
    const migBodies26d: unknown[] = [];
    let blockAll26d = true;
    const origGet26d = window.localStorage.getItem.bind(window.localStorage);
    const origSet26d = window.localStorage.setItem.bind(window.localStorage);
    const getSpy26d = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (blockAll26d) throw new Error('SecurityError');
      return origGet26d(key);
    });
    const setSpy26d = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockAll26d) throw new Error('SecurityError');
        return origSet26d(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT' && url.includes('ifAbsent=1')) {
            const body = JSON.parse(String(init.body));
            migBodies26d.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: 'ep-26d-2',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx26d += 1;
          if (phase26d === 'v1') {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                  theme: 'light',
                  plugins: { bookmarks: false, calendar: false },
                }),
                persisted: true,
                revision: 1,
                epoch: 'ep-26d-1',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (phase26d === 'ro') {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: false,
                revision: 1,
                epoch: 'ep-26d-1',
                writable: false,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-26d-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws26d: ReturnType<typeof useWorkspace> | null = null;
    function Harness26d() {
      ws26d = useWorkspace();
      return null;
    }
    const view26d = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness26d />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx26d).toBe(1));
    // Server enters read-only mode WHILE storage is STILL unreadable!
    phase26d = 'ro';
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx26d).toBe(2));
    // NOW storage recovers and Tab B edits both Calendar and Theme + fires storage events
    blockAll26d = false;
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    window.localStorage.setItem('pharos-v2-plugin-rev:calendar', 'tab-b-cal-26d');
    window.localStorage.setItem('pharos-v2-m1-theme', 'dark');
    window.localStorage.setItem('pharos-v2-m1-theme-rev', 'tab-b-theme-26d');
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-plugin:calendar' }));
      window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-m1-theme' }));
    });
    expect(getPluginPrefs().calendar).toBe(true);
    // Tab A makes a local sidebar edit in read-only mode, then server recovers on empty ep-26d-2
    await act(async () => {
      expect(await ws26d!.updateUiPreferences({ sidebarPinned: false })).toBe(true);
    });
    phase26d = 'empty';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migBodies26d.length).toBe(1));
    expect(migBodies26d[0]).toMatchObject({
      theme: 'dark',
      sidebarPinned: false,
      plugins: { calendar: true },
    });
    getSpy26d.mockRestore();
    setSpy26d.mockRestore();
    view26d.unmount();

    // R26-5 (Claude P3): A storage event arriving while storage is STILL unreadable MUST NOT clear
    // sidebar/plugin in-memory fallbacks or drop them from retry!
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetSidebarPinnedCache();
    resetPluginMemoryFallback();
    MockEventSource.instances = [];
    let getIdx26e = 0;
    let blockAll26e = true;
    const origGet26e = window.localStorage.getItem.bind(window.localStorage);
    const origSet26e = window.localStorage.setItem.bind(window.localStorage);
    const getSpy26e = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (blockAll26e) throw new Error('SecurityError');
      return origGet26e(key);
    });
    const setSpy26e = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockAll26e) throw new Error('SecurityError');
        return origSet26e(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx26e += 1;
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                sidebarPinned: false,
              }),
              persisted: true,
              revision: 1,
              epoch: 'ep-26e',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const view26e = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <div />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx26e).toBe(1));
    expect(getSidebarPinned()).toBe(false);
    // Storage event fires while storage is STILL unreadable -> MUST preserve memory fallback & retry target!
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: SIDEBAR_PINNED_KEY }));
    });
    expect(getSidebarPinned()).toBe(false);
    // Storage recovers -> identical GET #2 still retries and persists SIDEBAR_PINNED_KEY = '0'!
    blockAll26e = false;
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx26e).toBe(2));
    await waitFor(() => expect(window.localStorage.getItem(SIDEBAR_PINNED_KEY)).toBe('0'));
    getSpy26e.mockRestore();
    setSpy26e.mockRestore();
    view26e.unmount();
  });

  it('R27-1: bound catch-ups compare against currentEpoch after intervening epoch switch at lower rev', async () => {
    const data = makeWorkspaceWithOwnProject();
    const held: Array<() => void> = [];
    let getIdx = 0;
    const puts: unknown[] = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT') {
            const body = JSON.parse(String(init.body));
            puts.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark', ...body }),
                persisted: true,
                revision: 3,
                epoch: 'ep-27a-B',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx += 1;
          const idx = getIdx;
          if (idx === 1) {
            // Initial bind to epoch A
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 1,
                epoch: 'ep-27a-A',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (idx === 2 || idx === 3) {
            // Two GETs started while bound to A return 501 -> launch bound catch-ups #5 and #6
            await new Promise<void>((r) => {
              held.push(r);
            });
            return new Response(JSON.stringify({ error: 'stale A 501' }), { status: 501 });
          }
          if (idx === 4) {
            // Intervening GET adopts B at rev 1 (bumping adoptedWatermarkSeq to 2 while live B is rev 2)
            await new Promise<void>((r) => {
              held.push(r);
            });
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: true,
                revision: 1,
                epoch: 'ep-27a-B',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (idx === 5) {
            // Catch-up #1 (older reqSeq, reqEpoch: A): resolves LAST with writable B rev 2!
            await new Promise<void>((r) => {
              held.push(r);
            });
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
                persisted: true,
                revision: 2,
                epoch: 'ep-27a-B',
                writable: true,
              }),
              { status: 200 },
            );
          }
          // Catch-up #2 (newer reqSeq, reqEpoch: A): returns 501 AFTER intervening B rev 1 GET!
          await new Promise<void>((r) => {
            held.push(r);
          });
          return new Response(JSON.stringify({ error: 'transient catchup 501' }), { status: 501 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws: ReturnType<typeof useWorkspace> | null = null;
    function Harness() {
      ws = useWorkspace();
      return null;
    }
    const view = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx).toBe(1));
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(held.length).toBe(2));
    // Tab B confirms epoch B rev 2 (seq: 2) while #2 and #3 are in flight
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-27a-B', rev: 2, seq: 2 }),
    );
    // Start intervening #4 AFTER watermark B (seq: 2) is installed so it adopts seq: 2!
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 2 });
    });
    await waitFor(() => expect(held.length).toBe(3));
    // Release #2 & #3 -> launch catch-ups #5 and #6 while still bound to A
    await act(async () => {
      held[0]!();
      held[1]!();
    });
    await waitFor(() => expect(held.length).toBe(5));
    // Intervening #4 adopts B rev 1 with reqWatermark seq: 2 -> currentEpoch=B, adoptedWatermarkSeq=2!
    await act(async () => {
      held[2]!();
    });
    // Catch-up #6 (reqEpoch: A, higher reqSeq) returns 501 -> MUST compare against currentEpoch B (1 < 2) and wait!
    await act(async () => {
      held[4]!();
    });
    // Catch-up #5 (writable B rev 2) resolves -> MUST apply theme: 'dark' and keep Tab A writable!
    await act(async () => {
      held[3]!();
    });
    await waitFor(() => expect(ws!.theme).toBe('dark'));
    await act(async () => {
      expect(await ws!.updateUiPreferences({ sidebarPinned: false })).toBe(true);
    });
    expect(puts).toEqual([{ sidebarPinned: false }]);
    view.unmount();
  });

  it('R27-2: mid-flight storage outage after readable GET start still confirms epoch so stale GET cannot overwrite newer epoch', async () => {
    const data = makeWorkspaceWithOwnProject();
    let releaseGet1: (() => void) | null = null;
    let getIdx = 0;
    let blockAll = false;
    const origGet = window.localStorage.getItem.bind(window.localStorage);
    const origSet = window.localStorage.setItem.bind(window.localStorage);
    const getSpy = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (blockAll) throw new Error('SecurityError');
      return origGet(key);
    });
    const setSpy = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockAll) throw new Error('SecurityError');
        return origSet(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx += 1;
          if (getIdx === 1) {
            await new Promise<void>((r) => {
              releaseGet1 = r;
            });
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'light' }),
                persisted: true,
                revision: 1,
                epoch: 'ep-27b-A',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (getIdx === 2) {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'light' }),
                persisted: true,
                revision: 1,
                epoch: 'ep-27b-A',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
              persisted: true,
              revision: 1,
              epoch: 'ep-27b-B',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws: ReturnType<typeof useWorkspace> | null = null;
    function Harness() {
      ws = useWorkspace();
      return null;
    }
    const view = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    // GET #1 started while storage WAS readable; now outage begins mid-flight BEFORE GET #1 resolves
    await waitFor(() => expect(releaseGet1).not.toBeNull());
    blockAll = true;
    await act(async () => {
      releaseGet1!();
    });
    // Storage recovers and Tab B advances shared watermark to newer ep-27b-B
    blockAll = false;
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-27b-B', rev: 1, seq: 2 }),
    );
    // Stale GET #2 returning ep-27b-A MUST be superseded and NEVER overwrite ep-27b-B!
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx).toBe(3));
    await waitFor(() => expect(ws!.theme).toBe('dark'));
    expect(JSON.parse(window.localStorage.getItem('pharos-v2-prefs-server-rev') ?? '{}')).toEqual({
      epoch: 'ep-27b-B',
      rev: 1,
      seq: 2,
    });
    getSpy.mockRestore();
    setSpy.mockRestore();
    view.unmount();
  });

  it('R27-3: genuine cross-tab StorageEvent received during unreadable outage is preserved and deferred until storage recovers', async () => {
    const data = makeWorkspaceWithOwnProject();
    let getIdx = 0;
    let blockAll = true;
    const origGet = window.localStorage.getItem.bind(window.localStorage);
    const origSet = window.localStorage.setItem.bind(window.localStorage);
    const getSpy = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (blockAll) throw new Error('SecurityError');
      return origGet(key);
    });
    const setSpy = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockAll) throw new Error('SecurityError');
        return origSet(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx += 1;
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                theme: 'dark',
                plugins: { bookmarks: false, calendar: false },
              }),
              persisted: true,
              revision: 1,
              epoch: 'ep-27c',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const view = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <div />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx).toBe(1));
    expect(getPluginPrefs().calendar).toBe(false);
    // Genuine cross-tab StorageEvent (with newValue: '1') arrives WHILE Tab A's storage is still unreadable
    origSet('pharos-v2-plugin:calendar', '1');
    origSet('pharos-v2-plugin-rev:calendar', 'tab-b-outage-cal');
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'pharos-v2-plugin:calendar',
          oldValue: null,
          newValue: '1',
        }),
      );
    });
    // Still unreadable -> in-memory fallback stays active during outage
    expect(getPluginPrefs().calendar).toBe(false);
    // Storage recovers -> identical GET #2 retries theme ('dark'), preserves Calendar ('1'), and clears fallback!
    blockAll = false;
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx).toBe(2));
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBe('dark'));
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    expect(getPluginPrefs().calendar).toBe(true);
    getSpy.mockRestore();
    setSpy.mockRestore();
    view.unmount();
  });

  it('R27-4: direct switch from persisted epoch to empty writable epoch during outage still clears server fallback on recovery', async () => {
    const data = makeWorkspaceWithOwnProject();
    let phase: 'v1' | 'empty' = 'v1';
    let getIdx = 0;
    const migBodies: unknown[] = [];
    let blockAll = true;
    const origGet = window.localStorage.getItem.bind(window.localStorage);
    const origSet = window.localStorage.setItem.bind(window.localStorage);
    const getSpy = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (blockAll) throw new Error('SecurityError');
      return origGet(key);
    });
    const setSpy = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockAll) throw new Error('SecurityError');
        return origSet(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT' && url.includes('ifAbsent=1')) {
            const body = JSON.parse(String(init.body));
            migBodies.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: 'ep-27d-2',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx += 1;
          if (phase === 'v1') {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                  theme: 'light',
                  plugins: { bookmarks: false, calendar: false },
                }),
                persisted: true,
                revision: 1,
                epoch: 'ep-27d-1',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-27d-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const view = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <div />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx).toBe(1));
    // Direct switch to empty writable ep-27d-2 WHILE storage is still unreadable (no read-only transition)
    phase = 'empty';
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx).toBe(2));
    // Storage recovers -> Tab B saves Calendar: true and Theme: dark + fires storage events
    blockAll = false;
    window.localStorage.setItem('pharos-v2-plugin:calendar', '1');
    window.localStorage.setItem('pharos-v2-plugin-rev:calendar', 'tab-b-cal-27d');
    window.localStorage.setItem('pharos-v2-m1-theme', 'dark');
    window.localStorage.setItem('pharos-v2-m1-theme-rev', 'tab-b-theme-27d');
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-plugin:calendar' }));
      window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-m1-theme' }));
    });
    expect(getPluginPrefs().calendar).toBe(true);
    // Next SSE connected migrates Tab B's Calendar: true and Theme: dark (NOT stale Calendar: false!)
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migBodies.length).toBe(1));
    expect(migBodies[0]).toMatchObject({
      theme: 'dark',
      plugins: { calendar: true },
    });
    getSpy.mockRestore();
    setSpy.mockRestore();
    view.unmount();
  });

  it('R27-5: older queued storage event does not invalidate a newer blocked read-only Theme edit', async () => {
    const data = makeWorkspaceWithOwnProject();
    let phase: 'v1' | 'ro' | 'empty' = 'v1';
    let getIdx = 0;
    const migBodies: unknown[] = [];
    window.localStorage.setItem('pharos-v2-m1-theme', 'light');
    let blockAll = true;
    const origGet = window.localStorage.getItem.bind(window.localStorage);
    const origSet = window.localStorage.setItem.bind(window.localStorage);
    const getSpy = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (blockAll) throw new Error('SecurityError');
      return origGet(key);
    });
    const setSpy = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockAll) throw new Error('SecurityError');
        return origSet(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT' && url.includes('ifAbsent=1')) {
            const body = JSON.parse(String(init.body));
            migBodies.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: 'ep-27e-2',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx += 1;
          if (phase === 'v1') {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'light' }),
                persisted: true,
                revision: 1,
                epoch: 'ep-27e-1',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (phase === 'ro') {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: false,
                revision: 1,
                epoch: 'ep-27e-1',
                writable: false,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-27e-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws: ReturnType<typeof useWorkspace> | null = null;
    function Harness() {
      ws = useWorkspace();
      return null;
    }
    const view = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx).toBe(1));
    // Enter read-only mode during outage; Tab A makes a newer blocked read-only edit theme: 'dark'
    phase = 'ro';
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx).toBe(2));
    await act(async () => {
      expect(await ws!.updateUiPreferences({ theme: 'dark' })).toBe(true);
    });
    expect(ws!.theme).toBe('dark');
    // Storage recovers (still holding pre-outage 'light') and an older queued storage event fires
    blockAll = false;
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'pharos-v2-m1-theme', newValue: 'light' }));
    });
    // Server recovers on empty ep-27e-2 -> Tab A's newer theme: 'dark' MUST survive!
    phase = 'empty';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migBodies.length).toBe(1));
    expect(migBodies[0]).toMatchObject({ theme: 'dark' });
    getSpy.mockRestore();
    setSpy.mockRestore();
    view.unmount();
  });

  it('R28-1: newer confirmed server revision during outage clears stale deferred cross-tab drop so recovery retries server value', async () => {
    const data = makeWorkspaceWithOwnProject();
    let getIdx = 0;
    let rev = 1;
    let blockAll = true;
    const origGet = window.localStorage.getItem.bind(window.localStorage);
    const origSet = window.localStorage.setItem.bind(window.localStorage);
    const getSpy = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (blockAll) throw new Error('SecurityError');
      return origGet(key);
    });
    const setSpy = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockAll) throw new Error('SecurityError');
        return origSet(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx += 1;
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                plugins: { bookmarks: false, calendar: false },
              }),
              persisted: true,
              revision: rev,
              epoch: 'ep-28a',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const view = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <div />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx).toBe(1));
    // Cross-tab event during outage adds plugin:calendar to deferredCrossTabDropRef
    origSet('pharos-v2-plugin:calendar', '1');
    origSet('pharos-v2-plugin-rev:calendar', 'tab-b-outage-28a');
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'pharos-v2-plugin:calendar',
          oldValue: null,
          newValue: '1',
        }),
      );
    });
    // Still in outage: newer server rev 2 confirms calendar: false -> MUST clear stale deferred drop!
    rev = 2;
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx).toBe(2));
    // Storage recovers -> identical rev 2 GET #3 MUST retry calendar: false and persist '0'!
    blockAll = false;
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 2 });
    });
    await waitFor(() => expect(getIdx).toBe(3));
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('0'));
    expect(getPluginPrefs().calendar).toBe(false);
    getSpy.mockRestore();
    setSpy.mockRestore();
    view.unmount();
  });

  it('R28-2: empty-epoch migration while still unreadable migrates cross-tab StorageEvent value and preserves it across recovery', async () => {
    const data = makeWorkspaceWithOwnProject();
    let phase: 'v1' | 'ro' | 'empty' | 'post' = 'v1';
    let getIdx = 0;
    const migBodies: UpdateUiPreferencesInput[] = [];
    let persistedAfterMig: UiPreferences | null = null;
    let blockAll = true;
    const origGet = window.localStorage.getItem.bind(window.localStorage);
    const origSet = window.localStorage.setItem.bind(window.localStorage);
    const getSpy = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (blockAll) throw new Error('SecurityError');
      return origGet(key);
    });
    const setSpy = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockAll) throw new Error('SecurityError');
        return origSet(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT' && url.includes('ifAbsent=1')) {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            migBodies.push(body);
            persistedAfterMig = mergeUiPreferences(DEFAULT_UI_PREFERENCES, body);
            phase = 'post';
            return new Response(
              JSON.stringify({
                preferences: persistedAfterMig,
                persisted: true,
                revision: 1,
                epoch: 'ep-28b-2',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx += 1;
          if (phase === 'v1') {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                  theme: 'light',
                  plugins: { bookmarks: false, calendar: false },
                }),
                persisted: true,
                revision: 1,
                epoch: 'ep-28b-1',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (phase === 'ro') {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: false,
                revision: 1,
                epoch: 'ep-28b-1',
                writable: false,
              }),
              { status: 200 },
            );
          }
          if (phase === 'post' && persistedAfterMig) {
            return new Response(
              JSON.stringify({
                preferences: persistedAfterMig,
                persisted: true,
                revision: 1,
                epoch: 'ep-28b-2',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-28b-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws: ReturnType<typeof useWorkspace> | null = null;
    function Harness() {
      ws = useWorkspace();
      return null;
    }
    const view = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx).toBe(1));
    // Concrete cross-tab StorageEvent carries Tab B's Calendar: true while storage stays unreadable
    origSet('pharos-v2-plugin:calendar', '1');
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'pharos-v2-plugin:calendar',
          oldValue: null,
          newValue: '1',
        }),
      );
    });
    // Server turns read-only, Tab A edits theme: 'dark', then server recovers empty while STILL unreadable
    phase = 'ro';
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx).toBe(2));
    await act(async () => {
      expect(await ws!.updateUiPreferences({ theme: 'dark' })).toBe(true);
    });
    phase = 'empty';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migBodies.length).toBe(1));
    expect(migBodies[0]!.theme).toBe('dark');
    expect(migBodies[0]!.plugins?.calendar).toBe(true);
    // Storage recovers -> identical GET #4 persists theme: 'dark' AND preserves Calendar: '1'!
    blockAll = false;
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 2 });
    });
    await waitFor(() => expect(getIdx).toBe(4));
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBe('dark'));
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    expect(getPluginPrefs().calendar).toBe(true);
    getSpy.mockRestore();
    setSpy.mockRestore();
    view.unmount();
  });

  it('R28-3: setBrowserNotificationsEnabled after storage recovery never flushes stale dirty server alert fields over cross-tab edits', async () => {
    const data = makeWorkspaceWithOwnProject();
    let getIdx = 0;
    let blockAll = true;
    const origGet = window.localStorage.getItem.bind(window.localStorage);
    const origSet = window.localStorage.setItem.bind(window.localStorage);
    const getSpy = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (blockAll) throw new Error('SecurityError');
      return origGet(key);
    });
    const setSpy = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockAll) throw new Error('SecurityError');
        return origSet(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx += 1;
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                screenAlertsEnabled: true,
                alertPosition: 'bottom-left',
              }),
              persisted: true,
              revision: 1,
              epoch: 'ep-28c',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const view = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <div />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx).toBe(1));
    // During outage, Tab B sets screenEnabled: false and dispatches concrete StorageEvent
    const tabBAlerts = JSON.stringify({ screenEnabled: false });
    origSet(ALERT_PREFS_KEY, tabBAlerts);
    origSet('pharos-v2-alert-prefs-rev', JSON.stringify({ screenEnabled: 'tab-b-28c' }));
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: ALERT_PREFS_KEY,
          oldValue: null,
          newValue: tabBAlerts,
        }),
      );
    });
    // Storage recovers -> user toggles browser notifications IMMEDIATELY (before any SSE flush!)
    blockAll = false;
    setBrowserNotificationsEnabled(true);
    // Tab B's screenEnabled: false MUST NOT be overwritten with stale dirty screenEnabled: true
    // (while untouched sibling position: 'bottom-left' still flushes cleanly alongside browserEnabled: true)!
    expect(JSON.parse(window.localStorage.getItem(ALERT_PREFS_KEY) ?? '{}')).toEqual({
      screenEnabled: false,
      position: 'bottom-left',
      browserEnabled: true,
    });
    getSpy.mockRestore();
    setSpy.mockRestore();
    view.unmount();
  });

  it('R28-4: readable response arriving during demo mode confirms its epoch so stale demo-exit GET cannot overwrite newer shared epoch', async () => {
    const data = makeWorkspaceWithOwnProject();
    let releaseGet1: (() => void) | null = null;
    let getIdx = 0;
    const origSet = window.localStorage.setItem.bind(window.localStorage);
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx += 1;
          if (getIdx === 1) {
            await new Promise<void>((r) => {
              releaseGet1 = r;
            });
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'light' }),
                persisted: true,
                revision: 1,
                epoch: 'ep-28d-A',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (getIdx === 2) {
            // Delayed stale response after demo exit
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'light' }),
                persisted: true,
                revision: 1,
                epoch: 'ep-28d-A',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
              persisted: true,
              revision: 1,
              epoch: 'ep-28d-B',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws: ReturnType<typeof useWorkspace> | null = null;
    function Harness() {
      ws = useWorkspace();
      return null;
    }
    const view = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(releaseGet1).not.toBeNull());
    // Enter demo mode BEFORE GET #1 resolves (GET #1 started with readable storage!)
    await act(async () => {
      ws!.setDemoSandbox(true);
    });
    await act(async () => {
      releaseGet1!();
    });
    // Tab B writes newer ep-28d-B while Tab A is in demo mode, then Tab A exits demo mode
    origSet(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-28d-B', rev: 1, seq: 2 }),
    );
    await act(async () => {
      ws!.setDemoSandbox(false);
    });
    // Demo-exit GET #2 returns stale ep-28d-A -> MUST be superseded, catch up to ep-28d-B, and NEVER overwrite ep-28d-B!
    await waitFor(() => expect(getIdx).toBe(3));
    await waitFor(() => expect(ws!.theme).toBe('dark'));
    expect(JSON.parse(window.localStorage.getItem('pharos-v2-prefs-server-rev') ?? '{}')).toEqual({
      epoch: 'ep-28d-B',
      rev: 1,
      seq: 2,
    });
    view.unmount();
  });

  it('R28-5: older queued storage event does not revert a newer blocked read-only hideSamples choice in React state', async () => {
    const data = makeWorkspaceWithOwnProject();
    window.localStorage.setItem('pharos-v2-hide-samples', '1');
    let getIdx = 0;
    let blockWrite = false;
    const origSet = window.localStorage.setItem.bind(window.localStorage);
    const setSpy = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockWrite) throw new Error('QuotaExceededError');
        return origSet(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx += 1;
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-28e-ro',
              writable: false,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws: ReturnType<typeof useWorkspace> | null = null;
    function Harness() {
      ws = useWorkspace();
      return null;
    }
    const view = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx).toBe(1));
    expect(ws!.samplesHidden).toBe(true);
    // Storage writes fail -> Tab A makes a newer blocked read-only edit hideSamples: false
    blockWrite = true;
    await act(async () => {
      expect(await ws!.updateUiPreferences({ hideSamples: false })).toBe(true);
    });
    expect(ws!.samplesHidden).toBe(false);
    // Storage recovers (still holding pre-edit '1') and an older queued storage event fires
    blockWrite = false;
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'pharos-v2-hide-samples', newValue: '1' }),
      );
    });
    // React state MUST stay samplesHidden: false (not reverted to hidden by older queued event!)
    expect(ws!.samplesHidden).toBe(false);
    setSpy.mockRestore();
    view.unmount();
  });

  it('R29-1: GET started while unreadable that resolves after reads recover during demo still confirms epoch so stale demo-exit GET cannot overwrite newer epoch', async () => {
    const data = makeWorkspaceWithOwnProject();
    let releaseGet1: (() => void) | null = null;
    let getIdx = 0;
    let blockRead = true;
    const origGet = window.localStorage.getItem.bind(window.localStorage);
    const getSpy = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (blockRead) throw new Error('SecurityError');
      return origGet(key);
    });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          getIdx += 1;
          if (getIdx === 1) {
            await new Promise<void>((r) => {
              releaseGet1 = r;
            });
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'light' }),
                persisted: true,
                revision: 1,
                epoch: 'ep-29a-A',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (getIdx === 2) {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'light' }),
                persisted: true,
                revision: 1,
                epoch: 'ep-29a-A',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, { theme: 'dark' }),
              persisted: true,
              revision: 1,
              epoch: 'ep-29a-B',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws: ReturnType<typeof useWorkspace> | null = null;
    function Harness() {
      ws = useWorkspace();
      return null;
    }
    const view = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    // GET #1 started while storage was UNREADABLE; now enter demo mode and recover reads BEFORE GET #1 resolves
    await waitFor(() => expect(releaseGet1).not.toBeNull());
    await act(async () => {
      ws!.setDemoSandbox(true);
    });
    blockRead = false;
    await act(async () => {
      releaseGet1!();
    });
    // Tab B writes newer ep-29a-B while Tab A is in demo, then Tab A exits demo
    window.localStorage.setItem(
      'pharos-v2-prefs-server-rev',
      JSON.stringify({ epoch: 'ep-29a-B', rev: 1, seq: 2 }),
    );
    await act(async () => {
      ws!.setDemoSandbox(false);
    });
    // Stale demo-exit GET #2 (ep-29a-A) MUST be superseded and NEVER overwrite ep-29a-B!
    await waitFor(() => expect(getIdx).toBe(3));
    await waitFor(() => expect(ws!.theme).toBe('dark'));
    expect(JSON.parse(window.localStorage.getItem('pharos-v2-prefs-server-rev') ?? '{}')).toEqual({
      epoch: 'ep-29a-B',
      rev: 1,
      seq: 2,
    });
    getSpy.mockRestore();
    view.unmount();
  });

  it('R29-2: rev-only deferred cross-tab edit during outage is omitted from empty-epoch migration and never overwritten on recovery', async () => {
    const data = makeWorkspaceWithOwnProject();
    let phase: 'v1' | 'ro' | 'empty' | 'post' = 'v1';
    let getIdx = 0;
    const migBodies: UpdateUiPreferencesInput[] = [];
    let persistedAfterMig: UiPreferences | null = null;
    let blockAll = true;
    const origGet = window.localStorage.getItem.bind(window.localStorage);
    const origSet = window.localStorage.setItem.bind(window.localStorage);
    const getSpy = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (blockAll) throw new Error('SecurityError');
      return origGet(key);
    });
    const setSpy = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockAll) throw new Error('SecurityError');
        return origSet(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT' && url.includes('ifAbsent=1')) {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            migBodies.push(body);
            persistedAfterMig = mergeUiPreferences(DEFAULT_UI_PREFERENCES, body);
            phase = 'post';
            return new Response(
              JSON.stringify({
                preferences: persistedAfterMig,
                persisted: true,
                revision: 1,
                epoch: 'ep-29b-2',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx += 1;
          if (phase === 'v1') {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                  theme: 'light',
                  plugins: { bookmarks: false, calendar: false },
                }),
                persisted: true,
                revision: 1,
                epoch: 'ep-29b-1',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (phase === 'ro') {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: false,
                revision: 1,
                epoch: 'ep-29b-1',
                writable: false,
              }),
              { status: 200 },
            );
          }
          if (phase === 'post' && persistedAfterMig) {
            return new Response(
              JSON.stringify({
                preferences: persistedAfterMig,
                persisted: true,
                revision: 1,
                epoch: 'ep-29b-2',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-29b-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws: ReturnType<typeof useWorkspace> | null = null;
    function Harness() {
      ws = useWorkspace();
      return null;
    }
    const view = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx).toBe(1));
    // Rev-only StorageEvent arrives while unreadable (no value in event -> hasValue: false)
    origSet('pharos-v2-plugin:calendar', '1');
    origSet('pharos-v2-plugin-rev:calendar', 'tab-b-rev-29b');
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'pharos-v2-plugin-rev:calendar',
          oldValue: null,
          newValue: 'tab-b-rev-29b',
        }),
      );
    });
    phase = 'ro';
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx).toBe(2));
    await act(async () => {
      expect(await ws!.updateUiPreferences({ theme: 'dark' })).toBe(true);
    });
    phase = 'empty';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migBodies.length).toBe(1));
    expect(migBodies[0]!.theme).toBe('dark');
    expect(migBodies[0]!.plugins?.calendar).toBeUndefined();
    // Storage recovers -> identical GET #4 MUST NOT overwrite Tab B's Calendar: '1' with server default '0'!
    blockAll = false;
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 2 });
    });
    await waitFor(() => expect(getIdx).toBe(4));
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBe('dark'));
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    expect(getPluginPrefs().calendar).toBe(true);
    getSpy.mockRestore();
    setSpy.mockRestore();
    view.unmount();
  });

  it('R30-1: storage recovery while ifAbsent=1 migration PUT is in flight still preserves omitted cross-tab Calendar value', async () => {
    const data = makeWorkspaceWithOwnProject();
    let phase: 'v1' | 'ro' | 'empty' = 'v1';
    let getIdx = 0;
    const migBodies: UpdateUiPreferencesInput[] = [];
    let blockAll = true;
    const origGet = window.localStorage.getItem.bind(window.localStorage);
    const origSet = window.localStorage.setItem.bind(window.localStorage);
    const getSpy = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (blockAll) throw new Error('SecurityError');
      return origGet(key);
    });
    const setSpy = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockAll) throw new Error('SecurityError');
        return origSet(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT' && url.includes('ifAbsent=1')) {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            migBodies.push(body);
            // Storage recovers BEFORE the migration PUT response returns!
            blockAll = false;
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: 'ep-30a-2',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx += 1;
          if (phase === 'v1') {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                  theme: 'light',
                  plugins: { bookmarks: false, calendar: false },
                }),
                persisted: true,
                revision: 1,
                epoch: 'ep-30a-1',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (phase === 'ro') {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: false,
                revision: 1,
                epoch: 'ep-30a-1',
                writable: false,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-30a-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws: ReturnType<typeof useWorkspace> | null = null;
    function Harness() {
      ws = useWorkspace();
      return null;
    }
    const view = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx).toBe(1));
    origSet('pharos-v2-plugin:calendar', '1');
    origSet('pharos-v2-plugin-rev:calendar', 'tab-b-rev-30a');
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'pharos-v2-plugin-rev:calendar',
          oldValue: null,
          newValue: 'tab-b-rev-30a',
        }),
      );
    });
    phase = 'ro';
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx).toBe(2));
    await act(async () => {
      expect(await ws!.updateUiPreferences({ theme: 'dark' })).toBe(true);
    });
    phase = 'empty';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migBodies.length).toBe(1));
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBe('dark'));
    expect(migBodies[0]!.plugins?.calendar).toBeUndefined();
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    expect(getPluginPrefs().calendar).toBe(true);
    getSpy.mockRestore();
    setSpy.mockRestore();
    view.unmount();
  });

  it('R30-2: SSE GET completing before in-flight ifAbsent=1 migration response still protects omitted cross-tab field', async () => {
    const data = makeWorkspaceWithOwnProject();
    let phase: 'v1' | 'ro' | 'empty' | 'post' = 'v1';
    let getIdx = 0;
    let releaseMig: (() => void) | null = null;
    let persistedAfterMig: UiPreferences | null = null;
    let blockAll = true;
    const origGet = window.localStorage.getItem.bind(window.localStorage);
    const origSet = window.localStorage.setItem.bind(window.localStorage);
    const getSpy = vi.spyOn(window.localStorage, 'getItem').mockImplementation((key: string) => {
      if (blockAll) throw new Error('SecurityError');
      return origGet(key);
    });
    const setSpy = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key: string, value: string) => {
        if (blockAll) throw new Error('SecurityError');
        return origSet(key, value);
      });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT' && url.includes('ifAbsent=1')) {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            persistedAfterMig = mergeUiPreferences(DEFAULT_UI_PREFERENCES, body);
            phase = 'post';
            await new Promise<void>((r) => {
              releaseMig = r;
            });
            return new Response(
              JSON.stringify({
                preferences: persistedAfterMig,
                persisted: true,
                revision: 1,
                epoch: 'ep-30b-2',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx += 1;
          if (phase === 'v1') {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                  theme: 'light',
                  plugins: { bookmarks: false, calendar: false },
                }),
                persisted: true,
                revision: 1,
                epoch: 'ep-30b-1',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (phase === 'ro') {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: false,
                revision: 1,
                epoch: 'ep-30b-1',
                writable: false,
              }),
              { status: 200 },
            );
          }
          if (phase === 'post' && persistedAfterMig) {
            return new Response(
              JSON.stringify({
                preferences: persistedAfterMig,
                persisted: true,
                revision: 1,
                epoch: 'ep-30b-2',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-30b-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws: ReturnType<typeof useWorkspace> | null = null;
    function Harness() {
      ws = useWorkspace();
      return null;
    }
    const view = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx).toBe(1));
    origSet('pharos-v2-plugin:calendar', '1');
    origSet('pharos-v2-plugin-rev:calendar', 'tab-b-rev-30b');
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'pharos-v2-plugin-rev:calendar',
          oldValue: null,
          newValue: 'tab-b-rev-30b',
        }),
      );
    });
    phase = 'ro';
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx).toBe(2));
    await act(async () => {
      expect(await ws!.updateUiPreferences({ theme: 'dark' })).toBe(true);
    });
    phase = 'empty';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(releaseMig).not.toBeNull());
    // SSE-triggered GET #4 completes BEFORE the migration PUT response resolves while storage is still blocked
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 2 });
    });
    await waitFor(() => expect(getIdx).toBe(4));
    await act(async () => {
      releaseMig!();
    });
    // Storage recovers -> identical GET #5 MUST persist theme: 'dark' WITHOUT overwriting Calendar: '1'!
    blockAll = false;
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 3 });
    });
    await waitFor(() => expect(getIdx).toBe(5));
    await waitFor(() => expect(window.localStorage.getItem('pharos-v2-m1-theme')).toBe('dark'));
    expect(window.localStorage.getItem('pharos-v2-plugin:calendar')).toBe('1');
    expect(getPluginPrefs().calendar).toBe(true);
    getSpy.mockRestore();
    setSpy.mockRestore();
    view.unmount();
  });

  it('R30-3: direct persisted-to-empty switch with captured cross-tab value seeds and migrates that value without a read-only transition', async () => {
    const data = makeWorkspaceWithOwnProject();
    let phase: 'v1' | 'empty' = 'v1';
    let getIdx = 0;
    const migBodies: UpdateUiPreferencesInput[] = [];
    const origSet = window.localStorage.setItem.bind(window.localStorage);
    const getSpy = vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    const setSpy = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT' && url.includes('ifAbsent=1')) {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            migBodies.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: 'ep-30c-2',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx += 1;
          if (phase === 'v1') {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                  plugins: { bookmarks: false, calendar: false },
                }),
                persisted: true,
                revision: 1,
                epoch: 'ep-30c-1',
                writable: true,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-30c-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    const view = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <div />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx).toBe(1));
    origSet('pharos-v2-plugin:calendar', '1');
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'pharos-v2-plugin:calendar',
          oldValue: null,
          newValue: '1',
        }),
      );
    });
    // Direct switch to empty writable ep-30c-2 while still unreadable -> migrates captured calendar: true!
    phase = 'empty';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migBodies.length).toBe(1));
    expect(migBodies[0]!.plugins?.calendar).toBe(true);
    getSpy.mockRestore();
    setSpy.mockRestore();
    view.unmount();
  });

  it('R30-4: deferred capture does not migrate auto-hidden hideSamples as explicit choice or resurrect removed preferences', async () => {
    const data = makeWorkspaceWithOwnProject();
    let phase: 'v1' | 'ro' | 'empty' = 'v1';
    let getIdx = 0;
    const migBodies: UpdateUiPreferencesInput[] = [];
    const getSpy = vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    const setSpy = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    vi.stubGlobal('EventSource', MockEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/workspace')) return new Response(JSON.stringify(data), { status: 200 });
        if (url === '/api/settings/mention-groups') return new Response(JSON.stringify({ groups: [] }), { status: 200 });
        if (url.startsWith('/api/settings/preferences')) {
          if (init?.method === 'PUT' && url.includes('ifAbsent=1')) {
            const body = JSON.parse(String(init.body)) as UpdateUiPreferencesInput;
            migBodies.push(body);
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, body),
                persisted: true,
                revision: 1,
                epoch: 'ep-30d-2',
                changed: true,
              }),
              { status: 200 },
            );
          }
          getIdx += 1;
          if (phase === 'v1') {
            return new Response(
              JSON.stringify({
                preferences: mergeUiPreferences(DEFAULT_UI_PREFERENCES, {
                  theme: 'light',
                  hideSamples: null,
                }),
                persisted: true,
                revision: 1,
                epoch: 'ep-30d-1',
                writable: true,
              }),
              { status: 200 },
            );
          }
          if (phase === 'ro') {
            return new Response(
              JSON.stringify({
                preferences: DEFAULT_UI_PREFERENCES,
                persisted: false,
                revision: 1,
                epoch: 'ep-30d-1',
                writable: false,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              preferences: DEFAULT_UI_PREFERENCES,
              persisted: false,
              revision: 0,
              epoch: 'ep-30d-2',
              writable: true,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    let ws: ReturnType<typeof useWorkspace> | null = null;
    function Harness() {
      ws = useWorkspace();
      return null;
    }
    const view = render(
      <WorkspaceProvider enableLiveSync={true}>
        <MemoryRouter>
          <Harness />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    await waitFor(() => expect(getIdx).toBe(1));
    // Auto-hide pair (HIDE_SAMPLES_KEY='1' then HIDE_SAMPLES_AUTO_KEY='1') AND theme set then removed
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'pharos-v2-hide-samples', oldValue: null, newValue: '1' }),
      );
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'pharos-v2-hide-samples-auto',
          oldValue: null,
          newValue: '1',
        }),
      );
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'pharos-v2-m1-theme', oldValue: null, newValue: 'dark' }),
      );
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'pharos-v2-m1-theme', oldValue: 'dark', newValue: null }),
      );
    });
    phase = 'ro';
    await act(async () => {
      MockEventSource.instances[0]!.emit('workspace_updated', { reason: 'preferences_updated', seq: 1 });
    });
    await waitFor(() => expect(getIdx).toBe(2));
    await act(async () => {
      expect(await ws!.updateUiPreferences({ sidebarPinned: false })).toBe(true);
    });
    phase = 'empty';
    await act(async () => {
      MockEventSource.instances[0]!.emit('connected', { ok: true });
    });
    await waitFor(() => expect(migBodies.length).toBe(1));
    expect(migBodies[0]!.sidebarPinned).toBe(false);
    expect(migBodies[0]!.hideSamples).toBeUndefined();
    expect(migBodies[0]!.theme).toBeUndefined();
    getSpy.mockRestore();
    setSpy.mockRestore();
    view.unmount();
  });
});
