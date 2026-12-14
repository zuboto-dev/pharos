import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import {
  DecisionSchema,
  DocumentSchema,
  WorkspaceDataSchema,
  type WorkspaceData,
} from '@pharos/schema';
import { AppShell } from './components/AppShell';
import {
  ALERT_PREFS_KEY,
  detectWorkspaceAlerts,
  resetAlertPrefsCache,
  setBrowserNotificationsEnabled,
  setScreenAlertsEnabled,
} from './lib/liveAlerts';
import { SettingsPage } from './pages/SettingsPage';
import { WorkspaceProvider, useWorkspace } from './state/workspace';

function baseWorkspace(): WorkspaceData {
  return WorkspaceDataSchema.parse({
    projects: [
      {
        id: 'prj_alpha',
        name: 'Alpha Launch',
        slug: 'alpha-launch',
        category: 'Product',
        summary: 'Main launch project.',
        goal: 'Ship Alpha cleanly.',
        status: 'on_track',
        accent: 'blue',
        pinned: false,
        sortOrder: 0,
        currentStageId: 'stg_1',
        isSample: false,
        updatedAt: '2026-12-14T10:00:00Z',
      },
      {
        id: 'prj_sample',
        name: 'Sample Demo',
        slug: 'sample-demo',
        category: 'Sample',
        summary: 'Sample project.',
        goal: 'Demonstrate Pharos.',
        status: 'on_track',
        accent: 'blue',
        pinned: false,
        sortOrder: 1,
        currentStageId: 'stg_s1',
        isSample: true,
        updatedAt: '2026-12-14T10:00:00Z',
      },
    ],
    stages: [
      {
        id: 'stg_1',
        projectId: 'prj_alpha',
        title: 'Build',
        order: 0,
        status: 'active',
        summary: 'Active build phase',
      },
    ],
    items: [
      {
        id: 'itm_ms_1',
        projectId: 'prj_alpha',
        stageId: 'stg_1',
        title: 'Beta release ready',
        kind: 'milestone',
        status: 'in_progress',
        summary: 'Ship beta to testers',
        priority: 'high',
        outcomes: [],
        updatedAt: '2026-12-14T10:00:00Z',
        comments: [],
      },
      {
        id: 'itm_act_1',
        projectId: 'prj_alpha',
        stageId: 'stg_1',
        title: 'Refactor parser',
        kind: 'action',
        status: 'in_progress',
        summary: 'Internal cleanup',
        priority: 'normal',
        outcomes: [],
        updatedAt: '2026-12-14T10:00:00Z',
        comments: [],
      },
    ],
    documents: [
      {
        id: 'doc_1',
        projectId: 'prj_alpha',
        title: 'Launch Brief',
        kind: 'brief',
        folder: 'Strategy',
        summary: 'Initial launch brief',
        takeaway: 'On track',
        certainty: 'sourced',
        html: '<main><p>v1</p></main>',
        htmlHash: 'h_v1',
        revisionNumber: 1,
        lastContentUpdatedAt: '2026-12-14T10:00:00Z',
        sourceFileIds: [],
        updatedAt: '2026-12-14T10:00:00Z',
        pinned: false,
        comments: [],
      },
    ],
    files: [],
    requests: [],
    decisions: [
      {
        id: 'dec_closed',
        projectId: 'prj_alpha',
        title: 'Choose primary region',
        context: 'Hosting decision.',
        question: 'Which region first?',
        options: [
          { id: 'opt_1', label: 'US Central', summary: 'Lowest latency' },
          { id: 'opt_2', label: 'EU West', summary: 'GDPR residency' },
        ],
        status: 'decided',
        chosenOptionId: 'opt_1',
        decidedBy: 'owner',
        sourceFileIds: [],
        updatedAt: '2026-12-14T09:00:00Z',
        comments: [],
      },
    ],
  });
}

describe('detectWorkspaceAlerts (pure diff engine)', () => {
  it('surfaces open decisions, new/updated reports, completed milestones, and owner-addressed notes in priority order', () => {
    const prev = baseWorkspace();
    const next = structuredClone(prev);

    // 1. New open decision
    next.decisions.push(
      DecisionSchema.parse({
        id: 'dec_new',
        projectId: 'prj_alpha',
        title: 'Approve pricing tiers',
        context: 'Pricing structure.',
        options: [
          { id: 'o1', label: '2 tiers', summary: 'Simpler' },
          { id: 'o2', label: '3 tiers', summary: 'More flexibility' },
        ],
        status: 'open',
        sourceFileIds: [],
        updatedAt: '2026-12-14T11:00:00Z',
        comments: [],
      }),
    );

    // 2. Updated report (revisionNumber 1 -> 2)
    next.documents[0]!.revisionNumber = 2;
    next.documents[0]!.htmlHash = 'h_v2';
    next.documents[0]!.lastContentUpdatedAt = '2026-12-14T11:05:00Z';

    // 3. Completed milestone (action task completion stays quiet)
    next.items[0]!.status = 'done';
    next.items[0]!.doneAt = '2026-12-14T11:06:00Z';
    next.items[1]!.status = 'done';

    const alerts = detectWorkspaceAlerts(prev, next, { now: 1000 });
    expect(alerts.map((a) => [a.kind, a.eyebrow, a.title, a.href])).toEqual([
      ['decision', 'Decision waiting', 'Approve pricing tiers', '/projects/prj_alpha?decision=dec_new'],
      ['report', 'Report updated', 'Launch Brief', '/projects/prj_alpha/docs/doc_1'],
      ['milestone', 'Milestone completed', 'Beta release ready', '/projects/prj_alpha?task=itm_ms_1'],
    ]);
  });

  it('ignores owner comments, peer-only handoffs, resolved comments, pins, renames, read-state updates, and hidden samples', () => {
    const prev = baseWorkspace();
    const next = structuredClone(prev);

    // Non-content report metadata updates (pin, rename, lastViewedAt) must stay quiet
    next.documents[0]!.pinned = true;
    next.documents[0]!.title = 'Launch Brief (Renamed)';
    next.documents[0]!.lastViewedAt = '2026-12-14T11:10:00Z';
    next.documents[0]!.updatedAt = '2026-12-14T11:10:00Z';

    // Non-owner-alerting comments
    next.items[1]!.comments = [
      { id: 'cmt_owner', itemId: 'itm_act_1', author: 'owner', to: 'claude', body: 'Please check', createdAt: '2026-12-14T11:01:00Z' },
      { id: 'cmt_peer', itemId: 'itm_act_1', author: 'gemini', to: 'codex', body: 'Ready for review', createdAt: '2026-12-14T11:02:00Z' },
      { id: 'cmt_log', itemId: 'itm_act_1', author: 'claude', body: 'Unaddressed note', createdAt: '2026-12-14T11:03:00Z' },
      {
        id: 'cmt_resolved',
        itemId: 'itm_act_1',
        author: 'claude',
        to: 'owner',
        body: 'Already resolved',
        createdAt: '2026-12-14T11:04:00Z',
        resolvedAt: '2026-12-14T11:05:00Z',
      },
    ];

    // Hidden sample project report
    next.documents.push(
      DocumentSchema.parse({
        id: 'doc_sample_new',
        projectId: 'prj_sample',
        title: 'Sample Brief',
        kind: 'brief',
        folder: 'Demo',
        summary: 'Sample',
        takeaway: 'Sample',
        certainty: 'draft',
        html: '<main><p>sample</p></main>',
        sourceFileIds: [],
        updatedAt: '2026-12-14T11:09:00Z',
        pinned: false,
        comments: [],
      }),
    );

    const alerts = detectWorkspaceAlerts(prev, next, { samplesHidden: true, now: 2000 });
    expect(alerts).toEqual([]);
  });

  it('strips raw Pharos IDs from comment link previews and coalesces large bursts to 3 cards', () => {
    const prev = baseWorkspace();
    const next = structuredClone(prev);

    next.documents[0]!.comments = [
      {
        id: 'cmt_to_owner',
        documentId: 'doc_1',
        author: 'Claude',
        to: 'owner',
        body: 'Published [Launch Brief](doc_1) — ready for sign-off.',
        createdAt: '2026-12-14T11:10:00Z',
      },
    ];
    for (let i = 1; i <= 4; i++) {
      next.documents.push(
        DocumentSchema.parse({
          id: `doc_burst_${i}`,
          projectId: 'prj_alpha',
          title: `Burst Report ${i}`,
          kind: 'report',
          folder: 'Strategy',
          summary: 'Burst',
          takeaway: 'Burst',
          certainty: 'sourced',
          html: `<main><p>${i}</p></main>`,
          sourceFileIds: [],
          updatedAt: '2026-12-14T11:11:00Z',
          pinned: false,
          comments: [],
        }),
      );
    }

    const alerts = detectWorkspaceAlerts(prev, next, { now: 3000 });
    expect(alerts).toHaveLength(3);
    expect(alerts[0]!.kind).toBe('comment');
    expect(alerts[0]!.detail).toBe('Published Launch Brief — ready for sign-off.');
    expect(alerts[0]!.detail).not.toContain('doc_1');
    expect(alerts[0]!.href).toBe('/projects/prj_alpha/docs/doc_1#comments');
    expect(alerts[2]!.kind).toBe('summary');
    expect(alerts[2]!.title).toBe('+3 more updates in your Inbox');
    expect(alerts[2]!.href).toBe('/inbox');
  });
});

describe('LiveAlertStack & Settings notification controls', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    window.localStorage.clear();
    resetAlertPrefsCache();
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    window.localStorage.clear();
    resetAlertPrefsCache();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function Harness({
    onRegisterRefresh,
    onRegisterReopen,
  }: {
    onRegisterRefresh?: (fn: () => Promise<boolean>) => void;
    onRegisterReopen?: (fn: (id: string) => void) => void;
  }) {
    const { refreshWorkspace, reopenDecision } = useWorkspace();
    const loc = useLocation();
    onRegisterRefresh?.(refreshWorkspace);
    onRegisterReopen?.(reopenDecision);
    return (
      <div data-testid="route-probe">
        {loc.pathname}
        {loc.search}
        {loc.hash}
      </div>
    );
  }

  it('shows live alert only after initial hydration, navigates on click, and respects Settings mute toggle', async () => {
    const snap1 = baseWorkspace();
    const snap2 = structuredClone(snap1);
    snap2.decisions.push(
      DecisionSchema.parse({
        id: 'dec_live_1',
        projectId: 'prj_alpha',
        title: 'Confirm staging cutover window',
        context: 'Release window selection.',
        options: [
          { id: 'yes', label: 'Tonight', summary: 'Fastest' },
          { id: 'no', label: 'Tomorrow', summary: 'More soak time' },
        ],
        status: 'open',
        sourceFileIds: [],
        updatedAt: '2026-12-14T12:00:00Z',
        comments: [],
      }),
    );

    let currentSnap = snap1;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/workspace')) {
        return new Response(JSON.stringify(currentSnap), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/decisions/dec_closed/reopen')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    let triggerRefresh: (() => Promise<boolean>) | undefined;
    let triggerReopen: ((id: string) => void) | undefined;

    render(
      <WorkspaceProvider initialData={snap1} initialConnectionMode="server">
        <MemoryRouter initialEntries={['/settings']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route
                path="/settings"
                element={
                  <>
                    <SettingsPage />
                    <Harness
                      onRegisterRefresh={(fn) => {
                        triggerRefresh = fn;
                      }}
                      onRegisterReopen={(fn) => {
                        triggerReopen = fn;
                      }}
                    />
                  </>
                }
              />
              <Route path="/projects/:projectId" element={<Harness />} />
              <Route path="/projects/:projectId/docs/:docId" element={<Harness />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    // 1. Initial hydration establishes baseline with zero alerts
    await act(async () => {
      await triggerRefresh!();
    });
    expect(document.querySelector('[data-live-alert-stack]')).toBeNull();

    // 2. Owner reopening a decision locally suppresses self-echo alert
    const snapReopen = structuredClone(snap1);
    snapReopen.decisions[0]!.status = 'open';
    snapReopen.decisions[0]!.updatedAt = '2026-12-14T11:30:00Z';
    currentSnap = snapReopen;
    await act(async () => {
      triggerReopen!('dec_closed');
      await triggerRefresh!();
    });
    expect(document.querySelector('[data-live-alert-stack]')).toBeNull();

    // 3. Subsequent live server snapshot with new agent decision pops calm on-screen alert
    currentSnap = snap2;
    await act(async () => {
      await triggerRefresh!();
    });
    const alertCard = await waitFor(() => {
      const el = document.querySelector('[data-live-alert="decision"]');
      expect(el).toBeTruthy();
      return el!;
    });
    expect(alertCard.textContent).toContain('Decision waiting');
    expect(alertCard.textContent).toContain('Alpha Launch');
    expect(alertCard.textContent).toContain('Confirm staging cutover window');
    expect(alertCard.textContent).not.toContain('dec_live_1');

    // 4. Settings mute button turns off alerts, clears active cards, and persists to localStorage
    const muteBtn = screen.getByRole('button', { name: 'Mute on-screen alerts' });
    fireEvent.click(muteBtn);
    await waitFor(() => expect(document.querySelector('[data-live-alert-stack]')).toBeNull());
    expect(JSON.parse(window.localStorage.getItem(ALERT_PREFS_KEY) ?? '{}')).toMatchObject({
      screenEnabled: false,
    });

    // Re-enable alerts, trigger new report, and verify 1-click navigation + dismiss
    fireEvent.click(screen.getByRole('button', { name: 'Turn on on-screen alerts' }));
    const snap3 = structuredClone(snap2);
    snap3.documents.push(
      DocumentSchema.parse({
        id: 'doc_new_brief',
        projectId: 'prj_alpha',
        title: 'Post-Launch Scorecard',
        kind: 'report',
        folder: 'Strategy',
        summary: 'Scorecard',
        takeaway: 'Green',
        certainty: 'confirmed',
        html: '<main><p>All green</p></main>',
        sourceFileIds: [],
        updatedAt: '2026-12-14T12:10:00Z',
        pinned: false,
        comments: [],
      }),
    );
    currentSnap = snap3;
    await act(async () => {
      await triggerRefresh!();
    });

    const reportAlert = await waitFor(() => {
      const el = document.querySelector('[data-live-alert="report"]');
      expect(el).toBeTruthy();
      return el!;
    });
    fireEvent.click(reportAlert.querySelector('[data-live-alert-open]')!);
    await waitFor(() => expect(document.querySelector('[data-live-alert-stack]')).toBeNull());
    expect(screen.getByTestId('route-probe').textContent).toBe('/projects/prj_alpha/docs/doc_new_brief');
  });

  it('pauses auto-dismiss on hover and fires optional native Notification only when tab is hidden', async () => {
    vi.useFakeTimers();
    const snap1 = baseWorkspace();
    const snap2 = structuredClone(snap1);
    snap2.items[0]!.status = 'done';
    snap2.items[0]!.doneAt = '2026-12-14T12:20:00Z';

    const notices: Array<{ title: string; body?: string }> = [];
    class FakeNotification {
      static permission: NotificationPermission = 'granted';
      static requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
      onclick: (() => void) | null = null;
      close = vi.fn();
      constructor(title: string, opts?: NotificationOptions) {
        notices.push({ title, body: opts?.body });
      }
    }
    vi.stubGlobal('Notification', FakeNotification);
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    setScreenAlertsEnabled(true);
    setBrowserNotificationsEnabled(true);

    let currentSnap = snap1;
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify(currentSnap), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ) as typeof fetch;

    let triggerRefresh: (() => Promise<boolean>) | undefined;

    render(
      <WorkspaceProvider initialData={snap1} initialConnectionMode="server">
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route
                path="/"
                element={
                  <Harness
                    onRegisterRefresh={(fn) => {
                      triggerRefresh = fn;
                    }}
                  />
                }
              />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    await act(async () => {
      await triggerRefresh!();
    });
    currentSnap = snap2;
    await act(async () => {
      await triggerRefresh!();
    });

    const card = document.querySelector('[data-live-alert="milestone"]')!;
    expect(card).toBeTruthy();
    expect(notices).toEqual([
      { title: 'Milestone completed · Alpha Launch', body: 'Beta release ready' },
    ]);

    // Hover pauses countdown well past the 8.5s duration
    fireEvent.mouseEnter(card);
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    expect(document.querySelector('[data-live-alert="milestone"]')).toBeTruthy();

    // Leaving resumes and dismisses cleanly
    fireEvent.mouseLeave(card);
    await act(async () => {
      vi.advanceTimersByTime(9_000);
    });
    expect(document.querySelector('[data-live-alert="milestone"]')).toBeNull();
  });
});
