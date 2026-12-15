import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { Item, WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { TaskDetails } from './components/TaskDetails';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { AgentsPage } from './pages/AgentsPage';
import { WorkspaceProvider, useWorkspace } from './state/workspace';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function workspaceWithClaims(): WorkspaceData {
  const project = INITIAL_WORKSPACE.projects.find((p) => !p.isSample) ?? INITIAL_WORKSPACE.projects[0]!;
  const baseItem = INITIAL_WORKSPACE.items.find((i) => i.projectId === project.id) ?? INITIAL_WORKSPACE.items[0]!;
  const staleItem: Item = {
    ...baseItem,
    id: 'itm_ui_stale',
    projectId: project.id,
    title: 'Abandoned migration task',
    status: 'in_progress',
    claimedBy: 'gemini',
    claimedAt: '2026-12-15T12:00:00.000Z', // 6h old when NOW = 18:00Z
    updatedAt: '2026-12-15T12:00:00.000Z',
  };
  const freshItem: Item = {
    ...baseItem,
    id: 'itm_ui_fresh',
    projectId: project.id,
    title: 'Fresh active task',
    status: 'in_progress',
    claimedBy: 'claude',
    claimedAt: '2026-12-15T17:45:00.000Z', // 15m old
    updatedAt: '2026-12-15T17:45:00.000Z',
  };
  return {
    ...INITIAL_WORKSPACE,
    items: [staleItem, freshItem, ...INITIAL_WORKSPACE.items],
  };
}

function WorkspaceHarness({
  onReady,
}: {
  onReady: (api: ReturnType<typeof useWorkspace>) => void;
}) {
  const ws = useWorkspace();
  onReady(ws);
  return null;
}

describe('Stale-claim age indicators and owner Force Release controls', () => {
  it('shows stale claim age in TaskDetails, cancels on Escape restoring focus, and releases via 2-step confirmation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T18:00:00.000Z'));

    const parentEscapeSpy = vi.fn();
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') parentEscapeSpy();
    });

    const data = workspaceWithClaims();
    render(
      <WorkspaceProvider initialData={data}>
        <MemoryRouter initialEntries={['/']}>
          <TaskDetails itemId="itm_ui_stale" />
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    const holder = document.querySelector('[data-claim-holder="gemini"]')!;
    expect(holder.getAttribute('data-claim-stale')).toBe('1');
    expect(holder.textContent).toContain('stale');

    // Open confirmation -> Escape cancels without leaking to parent listener & restores focus to trigger
    const releaseBtn = document.querySelector<HTMLButtonElement>('[data-force-release="itm_ui_stale"]')!;
    fireEvent.click(releaseBtn);
    const cancelBtn = document.querySelector<HTMLButtonElement>('[data-force-release-cancel="itm_ui_stale"]')!;
    expect(document.activeElement).toBe(cancelBtn);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.querySelector('[data-force-release-confirm="itm_ui_stale"]')).toBeNull();
    expect(parentEscapeSpy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(
      document.querySelector<HTMLButtonElement>('[data-force-release="itm_ui_stale"]'),
    );

    // 2-step force release succeeds in offline/local mode
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-force-release="itm_ui_stale"]')!);
    const confirmBtn = document.querySelector<HTMLButtonElement>('[data-force-release-confirm="itm_ui_stale"]')!;
    expect(confirmBtn.textContent).toContain('Confirm release');
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(document.querySelector('[data-claim-holder="gemini"]')).toBeNull());
    expect(document.querySelector('[data-task-status="open"]')).toBeTruthy();
  });

  it('auto-invalidates confirmation if claim changes and flips staleness live as clock ticks past 2h', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-15T13:59:00.000Z')); // 1h59m after 12:00Z

    let wsApi!: ReturnType<typeof useWorkspace>;
    const data = workspaceWithClaims();
    render(
      <WorkspaceProvider initialData={data}>
        <WorkspaceHarness onReady={(api) => (wsApi = api)} />
        <MemoryRouter initialEntries={['/']}>
          <TaskDetails itemId="itm_ui_stale" />
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    // At 1h59m, claim is NOT stale yet
    expect(document.querySelector('[data-claim-holder="gemini"]')?.getAttribute('data-claim-stale')).toBeNull();

    // Advance fake clock 60s to 2h00m -> flips stale without any workspace mutation
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(document.querySelector('[data-claim-holder="gemini"]')?.getAttribute('data-claim-stale')).toBe('1');

    // Open confirmation while gemini holds the claim
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-force-release="itm_ui_stale"]')!);
    expect(document.querySelector('[data-force-release-confirm="itm_ui_stale"]')).toBeTruthy();

    // Another agent replaces the claim -> confirmation auto-closes
    act(() => {
      wsApi.editWorkspace((d) => ({
        ...d,
        items: d.items.map((i) =>
          i.id === 'itm_ui_stale'
            ? { ...i, claimedBy: 'claude', claimedAt: '2026-12-15T14:00:30.000Z' }
            : i,
        ),
      }));
    });
    expect(document.querySelector('[data-force-release-confirm="itm_ui_stale"]')).toBeNull();
    expect(document.querySelector('[data-claim-holder="claude"]')).toBeTruthy();
  });

  it('awaits real server responses for 500 rollback, 409 conflict, already-released, concurrent edit preservation, and success on AgentsPage', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T18:00:00.000Z'));

    const data = workspaceWithClaims();
    let wsApi!: ReturnType<typeof useWorkspace>;
    const pendingReleases: Array<{
      body: Record<string, unknown>;
      ctrl: ReturnType<typeof deferred<Response>>;
    }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/items/itm_ui_stale/release') && init?.method === 'POST') {
          const ctrl = deferred<Response>();
          const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
          pendingReleases.push({ body, ctrl });
          return ctrl.promise;
        }
        if (url.includes('/api/workspace')) {
          // Keep refresh failing during rollback assertions to prove client-side rollback handles it cleanly
          return Promise.resolve(new Response('', { status: 500 }));
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true, toolCount: 7 }), { status: 200 }));
      }),
    );

    render(
      <WorkspaceProvider initialData={data} initialConnectionMode="server">
        <WorkspaceHarness onReady={(api) => (wsApi = api)} />
        <MemoryRouter initialEntries={['/agents']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/agents" element={<AgentsPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    const claimRows = [...document.querySelectorAll('[data-active-claim]')];
    expect(claimRows.map((el) => el.getAttribute('data-active-claim'))).toEqual([
      'itm_ui_stale',
      'itm_ui_fresh',
    ]);
    expect(claimRows[0]?.getAttribute('data-claim-stale')).toBe('1');
    expect(claimRows[1]?.getAttribute('data-claim-stale')).toBeNull();

    // 1. 500 error rolls back cleanly after deferred server response settles
    fireEvent.click(document.querySelector('[data-force-release="itm_ui_stale"]')!);
    fireEvent.click(document.querySelector('[data-force-release-confirm="itm_ui_stale"]')!);
    await waitFor(() => expect(pendingReleases).toHaveLength(1));
    expect(pendingReleases[0]!.body).toMatchObject({
      expectedClaimedBy: 'gemini',
      expectedClaimedAt: '2026-12-15T12:00:00.000Z',
    });
    // Optimistically hidden while in-flight
    expect(document.querySelector('[data-active-claim="itm_ui_stale"]')).toBeNull();
    await act(async () => {
      pendingReleases[0]!.ctrl.resolve(new Response('', { status: 500 }));
      await pendingReleases[0]!.ctrl.promise;
    });
    await waitFor(() => expect(document.querySelector('[data-active-claim="itm_ui_stale"]')).toBeTruthy());

    // 2. 409 conflict rolls back optimistic clear AND preserves concurrent newer claim/edit
    fireEvent.click(document.querySelector('[data-force-release="itm_ui_stale"]')!);
    fireEvent.click(document.querySelector('[data-force-release-confirm="itm_ui_stale"]')!);
    await waitFor(() => expect(pendingReleases).toHaveLength(2));
    // Simulate concurrent SSE update arriving while POST is in flight (different agent took claim + renamed title)
    act(() => {
      wsApi.editWorkspace((d) => ({
        ...d,
        items: d.items.map((i) =>
          i.id === 'itm_ui_stale'
            ? {
                ...i,
                title: 'Taken over by Codex',
                claimedBy: 'codex',
                claimedAt: '2026-12-15T17:59:30.000Z',
                updatedAt: '2026-12-15T17:59:30.000Z',
              }
            : i,
        ),
      }));
    });
    await act(async () => {
      pendingReleases[1]!.ctrl.resolve(
        new Response(JSON.stringify({ error: 'Claim changed' }), { status: 409 }),
      );
      await pendingReleases[1]!.ctrl.promise;
    });
    // Rollback must NOT overwrite Codex's newer claim or title!
    await waitFor(() => {
      const item = wsApi.data.items.find((i) => i.id === 'itm_ui_stale');
      expect(item?.claimedBy).toBe('codex');
      expect(item?.title).toBe('Taken over by Codex');
    });

    // 3. `released: false` (already released) completes cleanly with authoritative status
    fireEvent.click(document.querySelector('[data-force-release="itm_ui_stale"]')!);
    fireEvent.click(document.querySelector('[data-force-release-confirm="itm_ui_stale"]')!);
    await waitFor(() => expect(pendingReleases).toHaveLength(3));
    expect(pendingReleases[2]!.body).toMatchObject({
      expectedClaimedBy: 'codex',
      expectedClaimedAt: '2026-12-15T17:59:30.000Z',
    });
    await act(async () => {
      pendingReleases[2]!.ctrl.resolve(
        new Response(
          JSON.stringify({
            id: 'itm_ui_stale',
            projectId: data.projects[0]!.id,
            released: false,
            previousClaimedBy: null,
            status: 'done',
          }),
          { status: 200 },
        ),
      );
      await pendingReleases[2]!.ctrl.promise;
    });
    await waitFor(() => {
      expect(document.querySelector('[data-active-claim="itm_ui_stale"]')).toBeNull();
      expect(wsApi.data.items.find((i) => i.id === 'itm_ui_stale')?.status).toBe('done');
    });
  });
});
