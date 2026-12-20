import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { WorkspaceReviewMode } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { refreshReviewMode, resetReviewModeCache } from './lib/reviewMode';
import { SettingsPage } from './pages/SettingsPage';
import { WorkspaceProvider } from './state/workspace';

const REVIEW_MODE_URL = '/api/settings/review-mode';

type Call = { method: string; ui: string | null; body: string | null };
type Listener = (ev: { data?: string }) => void;

/** A stand-in for the live stream: the test sends the events itself. */
class FakeEventSource {
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];
  readyState = 1;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, Listener[]>();
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, fn: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  removeEventListener() {}
  close() {}
  emit(type: string, data?: unknown) {
    for (const fn of this.listeners.get(type) ?? []) fn({ data: data === undefined ? undefined : JSON.stringify(data) });
  }
}

/** The server's side of the review policy: what it stores, and how it answers a change. */
interface FakeServer {
  reviewMode: WorkspaceReviewMode;
  writable: boolean;
  /** Answer to the next changes; the stored mode stays as it is while this refuses. */
  refuse: (() => Response) | null;
  /** When set, the server handles a change at once, but its answer waits on this. */
  hold: Promise<void> | null;
  /** When set, the next read is answered from what the server holds now, but only after this. */
  holdNextRead: Promise<void> | null;
  calls: Call[];
  preferenceReads: number;
}

function stubServer(over: Partial<FakeServer> = {}, live = false): FakeServer {
  const server: FakeServer = {
    reviewMode: 'strict',
    writable: true,
    refuse: null,
    hold: null,
    holdNextRead: null,
    calls: [],
    preferenceReads: 0,
    ...over,
  };
  const answer = () =>
    Response.json({
      reviewMode: server.reviewMode,
      writable: server.writable,
      updatedAt: '2026-12-19T00:00:00.000Z',
    });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === '/api/workspace') {
        return live ? Response.json(INITIAL_WORKSPACE) : new Response('{}', { status: 500 });
      }
      if (url === '/api/settings/preferences' && method === 'GET') {
        server.preferenceReads += 1;
        return Response.json({});
      }
      if (url !== REVIEW_MODE_URL) return Response.json({});
      server.calls.push({
        method,
        ui: new Headers(init?.headers).get('X-Pharos-UI'),
        body: typeof init?.body === 'string' ? init.body : null,
      });
      if (method === 'PUT') {
        let saved: Response;
        if (server.refuse) {
          saved = server.refuse();
        } else {
          server.reviewMode = (JSON.parse(String(init?.body)) as { reviewMode: WorkspaceReviewMode }).reviewMode;
          saved = answer();
        }
        if (server.hold) await server.hold;
        return saved;
      }
      const read = answer();
      const holdRead = server.holdNextRead;
      server.holdNextRead = null;
      if (holdRead) await holdRead;
      return read;
    }),
  );
  vi.stubGlobal('EventSource', live ? FakeEventSource : undefined);
  return server;
}

function renderSettings(live = false) {
  return render(
    <WorkspaceProvider
      initialData={structuredClone(INITIAL_WORKSPACE)}
      initialConnectionMode="server"
      enableLiveSync={live}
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
}

const row = () => document.querySelector<HTMLElement>('[data-setting="review-mode"]');
const rowState = () => row()?.getAttribute('data-review-mode-state');
const shown = () => row()?.querySelector<HTMLElement>('[data-review-mode-value]') ?? null;
const shownMode = () => shown()?.getAttribute('data-review-mode-value');
const choice = (mode: WorkspaceReviewMode) =>
  document.querySelector<HTMLButtonElement>(`[data-review-mode-choice="${mode}"]`)!;
const toastTexts = () =>
  [...document.querySelectorAll<HTMLElement>('[data-toast-stack] > div')].map((el) => el.getAttribute('title'));
const of = (server: FakeServer, method: string) => server.calls.filter((c) => c.method === method);

/** Waits until the row shows this mode as the server's settled answer. */
const settledOn = (mode: WorkspaceReviewMode) =>
  waitFor(() => {
    expect(rowState()).toBe('ready');
    expect(shownMode()).toBe(mode);
  });

beforeEach(() => {
  resetReviewModeCache();
  FakeEventSource.instances = [];
});

afterEach(() => {
  cleanup();
  resetReviewModeCache();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe('Settings review policy (Strict / Solo)', () => {
  it('reads the policy from the server as the UI and shows Strict by default', async () => {
    const server = stubServer();
    renderSettings();

    await settledOn('strict');
    expect(of(server, 'GET')[0]).toEqual({ method: 'GET', ui: '1', body: null });
    expect(shown()?.textContent).toBe('Strict · Peer required');
    expect(choice('strict').getAttribute('aria-pressed')).toBe('true');
    expect(choice('solo').getAttribute('aria-pressed')).toBe('false');
    expect(choice('solo').disabled).toBe(false);
    expect(of(server, 'PUT')).toEqual([]);
  });

  it('says what each policy asks: a peer is required in Strict, the owner alone is allowed in Solo', async () => {
    stubServer();
    renderSettings();
    await settledOn('strict');

    const says = (mode: WorkspaceReviewMode) => choice(mode).getAttribute('title')!;
    expect(says('strict')).toBe(choice('strict').getAttribute('aria-label'));
    expect(says('strict')).toContain('Strict · Peer required · ');
    expect(says('strict')).toContain('at least one independent agent or peer reviewer');
    expect(says('strict')).toContain('your own review is optional');
    expect(says('strict')).toContain('any one reviewer, or all');
    expect(says('solo')).toContain('Solo · Owner allowed · ');
    expect(says('solo')).toContain('can list you as the only reviewer');
    expect(says('solo')).toContain('no second agent needed');
    expect(says('solo')).toContain('peer reviewers can still be added');
    expect(says('solo')).toContain('you confirm your reviews in Pharos before a task is done');
    // Neither policy is described as "peer and owner both" or "owner only"
    for (const mode of ['strict', 'solo'] as const) {
      expect(says(mode)).not.toMatch(/Peer \+ Owner|Owner Only|you alone/i);
    }
  });

  it('saves Solo with one PUT as the UI and shows Solo', async () => {
    const server = stubServer();
    renderSettings();
    await settledOn('strict');

    fireEvent.click(choice('solo'));

    await settledOn('solo');
    expect(of(server, 'PUT')).toEqual([{ method: 'PUT', ui: '1', body: '{"reviewMode":"solo"}' }]);
    expect(server.reviewMode).toBe('solo');
    expect(shown()?.textContent).toBe('Solo · Owner allowed');
    expect(choice('solo').getAttribute('aria-pressed')).toBe('true');
    expect(choice('strict').getAttribute('aria-pressed')).toBe('false');
    expect(toastTexts()).toEqual([]);
  });

  it('reads the policy again when a review_mode_updated live event arrives', async () => {
    const server = stubServer({}, true);
    renderSettings(true);
    await settledOn('strict');
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const readsBefore = of(server, 'GET').length;

    // Another window (or an agent's host) changed the policy on the server
    server.reviewMode = 'solo';
    act(() => FakeEventSource.instances[0]!.emit('workspace_updated', { reason: 'review_mode_updated' }));

    await settledOn('solo');
    expect(shown()?.textContent).toBe('Solo · Owner allowed');
    expect(choice('solo').getAttribute('aria-pressed')).toBe('true');
    expect(of(server, 'GET')).toHaveLength(readsBefore + 1);
    expect(of(server, 'PUT')).toEqual([]);
    expect(toastTexts()).toEqual([]);
  });

  it('refreshes both review mode and preferences when review_mode_updated carries syncPreferences', async () => {
    const server = stubServer({}, true);
    renderSettings(true);
    await settledOn('strict');
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const readsBefore = of(server, 'GET').length;
    const prefReadsBefore = server.preferenceReads;

    server.reviewMode = 'solo';
    act(() =>
      FakeEventSource.instances[0]!.emit('workspace_updated', {
        reason: 'review_mode_updated',
        syncPreferences: true,
      }),
    );

    await settledOn('solo');
    await waitFor(() => expect(server.preferenceReads).toBe(prefReadsBefore + 1));
    expect(of(server, 'GET')).toHaveLength(readsBefore + 1);
    expect(of(server, 'PUT')).toEqual([]);
  });

  it('reads the policy again when another Pharos process changed it behind an ordinary live event', async () => {
    const server = stubServer({}, true);
    renderSettings(true);
    await settledOn('strict');
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const readsBefore = of(server, 'GET').length;

    // An ordinary update with nothing else behind it leaves the policy alone
    act(() => FakeEventSource.instances[0]!.emit('workspace_updated', { reason: 'section_renamed' }));
    expect(of(server, 'GET')).toHaveLength(readsBefore);

    // A second Pharos process saved Solo; this server noticed it while sending an ordinary update
    server.reviewMode = 'solo';
    act(() =>
      FakeEventSource.instances[0]!.emit('workspace_updated', { reason: 'section_renamed', syncPreferences: true }),
    );

    await settledOn('solo');
    expect(shown()?.textContent).toBe('Solo · Owner allowed');
    expect(of(server, 'GET')).toHaveLength(readsBefore + 1);
    expect(of(server, 'PUT')).toEqual([]);
  });

  it('reads the policy again after a save when a live change arrived while the save was on its way', async () => {
    let release!: () => void;
    const server = stubServer({ hold: new Promise<void>((resolve) => (release = resolve)) }, true);
    renderSettings(true);
    await settledOn('strict');
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));

    fireEvent.click(choice('solo'));
    await waitFor(() => expect(rowState()).toBe('saving'));
    // The server has stored Solo; its answer has not reached this window yet
    expect(server.reviewMode).toBe('solo');
    const readsBefore = of(server, 'GET').length;

    // Another window switches back to Strict, and the live event arrives before the answer does
    server.reviewMode = 'strict';
    act(() => FakeEventSource.instances[0]!.emit('workspace_updated', { reason: 'review_mode_updated' }));
    expect(rowState()).toBe('saving');
    expect(shownMode()).toBe('solo');

    await act(async () => release());

    // The save's own answer says Solo, but the server's latest is Strict: one more read shows it
    await settledOn('strict');
    expect(shown()?.textContent).toBe('Strict · Peer required');
    expect(choice('strict').getAttribute('aria-pressed')).toBe('true');
    expect(choice('solo').disabled).toBe(false);
    expect(of(server, 'PUT')).toEqual([{ method: 'PUT', ui: '1', body: '{"reviewMode":"solo"}' }]);
    expect(of(server, 'GET')).toHaveLength(readsBefore + 1);
    expect(toastTexts()).toEqual([]);
  });

  it('keeps the newer answer when an older read of the policy answers late', async () => {
    const server = stubServer();
    renderSettings();
    await settledOn('strict');

    // The server answers this read with Strict, but the answer is slow
    let releaseOld!: () => void;
    server.holdNextRead = new Promise<void>((resolve) => (releaseOld = resolve));
    const oldRead = refreshReviewMode();
    // The policy changes on the server, and a newer read answers first
    server.reviewMode = 'solo';
    await act(async () => refreshReviewMode());
    await settledOn('solo');

    await act(async () => {
      releaseOld();
      await oldRead;
    });
    expect(rowState()).toBe('ready');
    expect(shownMode()).toBe('solo');
    expect(choice('solo').getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps a saved change when a read that started before it answers late', async () => {
    const server = stubServer();
    renderSettings();
    await settledOn('strict');

    // A read the server answers with Strict, still on its way when the owner chooses Solo
    let releaseOld!: () => void;
    server.holdNextRead = new Promise<void>((resolve) => (releaseOld = resolve));
    const oldRead = refreshReviewMode();

    fireEvent.click(choice('solo'));
    await settledOn('solo');
    const readsAfterSave = of(server, 'GET').length;

    await act(async () => {
      releaseOld();
      await oldRead;
    });
    expect(rowState()).toBe('ready');
    expect(shownMode()).toBe('solo');
    expect(server.reviewMode).toBe('solo');
    expect(of(server, 'GET')).toHaveLength(readsAfterSave);
    expect(toastTexts()).toEqual([]);
  });

  it('reads the policy once more when an older read answers while a save is on its way', async () => {
    let releaseSave!: () => void;
    const server = stubServer({ hold: new Promise<void>((resolve) => (releaseSave = resolve)) });
    renderSettings();
    await settledOn('strict');

    let releaseOld!: () => void;
    server.holdNextRead = new Promise<void>((resolve) => (releaseOld = resolve));
    const oldRead = refreshReviewMode();

    fireEvent.click(choice('solo'));
    await waitFor(() => expect(rowState()).toBe('saving'));
    const readsBefore = of(server, 'GET').length;

    // The older read (Strict) answers first: it must not undo the change being saved
    await act(async () => {
      releaseOld();
      await oldRead;
    });
    expect(rowState()).toBe('saving');
    expect(shownMode()).toBe('solo');

    await act(async () => releaseSave());

    // Its answer was not used, so the server is asked once more after the save
    await waitFor(() => expect(of(server, 'GET')).toHaveLength(readsBefore + 1));
    await settledOn('solo');
    expect(of(server, 'PUT')).toHaveLength(1);
  });

  it('is read-only when the server cannot store the policy', async () => {
    const server = stubServer({ writable: false });
    renderSettings();
    await settledOn('strict');

    expect(shown()?.textContent).toBe('Strict · Peer required · Read-only');
    for (const mode of ['strict', 'solo'] as const) {
      expect(choice(mode).disabled).toBe(true);
      expect(choice(mode).getAttribute('title')).toContain('This workspace cannot change the review policy');
    }

    fireEvent.click(choice('solo'));
    await Promise.resolve();
    expect(of(server, 'PUT')).toEqual([]);
    expect(shownMode()).toBe('strict');
  });

  it.each([
    {
      status: 500,
      refuse: () => new Response('Internal Server Error', { status: 500 }),
      toast: 'Could not change the review policy',
    },
    {
      status: 403,
      refuse: () => Response.json({ error: 'Forbidden: the review policy cannot be changed here.' }, { status: 403 }),
      toast: 'Forbidden: the review policy cannot be changed here.',
    },
  ])('goes back to Strict with a calm toast when the save is refused ($status)', async ({ refuse, toast }) => {
    let release!: () => void;
    const server = stubServer({ refuse, hold: new Promise<void>((resolve) => (release = resolve)) });
    renderSettings();
    await settledOn('strict');

    fireEvent.click(choice('solo'));

    // Shown at once while the change is on its way, with the buttons held
    await waitFor(() => expect(rowState()).toBe('saving'));
    expect(shownMode()).toBe('solo');
    expect(choice('strict').disabled).toBe(true);

    await act(async () => release());

    await settledOn('strict');
    expect(of(server, 'PUT')).toEqual([{ method: 'PUT', ui: '1', body: '{"reviewMode":"solo"}' }]);
    expect(server.reviewMode).toBe('strict');
    expect(shown()?.textContent).toBe('Strict · Peer required');
    expect(choice('strict').getAttribute('aria-pressed')).toBe('true');
    expect(choice('solo').disabled).toBe(false);
    await waitFor(() => expect(toastTexts()).toEqual([toast]));
    // Calm: the grey information mark, never the green "done" mark
    const mark = document.querySelector<HTMLElement>('[data-toast-stack] > div')!;
    expect(mark.getAttribute('style')).not.toContain('var(--ok)');
  });
});
