import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { WALKTHROUGH_LIBRARY } from './components/ExampleVideoModal';
import {
  AGENT_TABS,
  FIRST_PROJECT_PROMPT,
  connectNote,
  connectSnippets,
  setupCommand,
} from './components/FirstRunPanel';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { GuidesPage } from './pages/GuidesPage';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { OnboardingPage } from './pages/OnboardingPage';
import { PortfolioPage } from './pages/PortfolioPage';
import { SettingsPage } from './pages/SettingsPage';
import { onboardingTour, TOUR_DONE_KEY } from './state/onboardingTour';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  onboardingTour.reset();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

const emptyWorkspace: WorkspaceData = {
  projects: [],
  stages: [],
  items: [],
  documents: [],
  requests: [],
  decisions: [],
  files: [],
};

function onlySamples(): WorkspaceData {
  const sampleIds = new Set(INITIAL_WORKSPACE.projects.filter((p) => p.isSample).map((p) => p.id));
  const own = <T extends { projectId: string }>(rows: T[]) =>
    rows.filter((r) => sampleIds.has(r.projectId));
  return {
    projects: INITIAL_WORKSPACE.projects.filter((p) => sampleIds.has(p.id)),
    stages: own(INITIAL_WORKSPACE.stages),
    items: own(INITIAL_WORKSPACE.items),
    documents: own(INITIAL_WORKSPACE.documents),
    requests: own(INITIAL_WORKSPACE.requests),
    decisions: own(INITIAL_WORKSPACE.decisions),
    files: own(INITIAL_WORKSPACE.files),
  };
}

function renderOnboarding(
  data: WorkspaceData,
  mode?: 'server',
  initialEntries: string[] = ['/'],
) {
  return render(
    <WorkspaceProvider initialData={data} initialConnectionMode={mode} agentPollMs={20}>
      <MemoryRouter initialEntries={initialEntries}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/" element={<PortfolioPage />} />
            <Route path="/inbox" element={<NeedsYouPage />} />
            <Route path="/guides" element={<GuidesPage />} />
            <Route path="/onboarding" element={<OnboardingPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/projects/:projectId" element={<div data-testid="project-route" />} />
            <Route
              path="/projects/:projectId/docs"
              element={<div data-testid="library-route" />}
            />
            <Route
              path="/projects/:projectId/docs/:docId"
              element={<div data-testid="report-route" />}
            />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

describe('First-time onboarding alignment with pnpm pharos setup', () => {
  it('surfaces Antigravity alongside Claude Code, Codex, Cursor, and Desktop / .mcpb without npx pharos', () => {
    expect(AGENT_TABS.map(([id]) => id)).toEqual([
      'auto',
      'antigravity',
      'claude',
      'codex',
      'cursor',
      'desktop',
    ]);

    const defaultUrl = 'http://127.0.0.1:4310/mcp';
    const customUrl = 'http://127.0.0.1:4325/mcp';

    // Default local port omits redundant --url; custom ports include --url automatically.
    expect(setupCommand(defaultUrl)).toBe('pnpm pharos setup');
    expect(setupCommand(defaultUrl, 'antigravity')).toBe('pnpm pharos setup --agent antigravity');
    expect(setupCommand(defaultUrl, 'cursor')).toBe('pnpm pharos setup --agent cursor');
    expect(setupCommand(customUrl)).toBe(`pnpm pharos setup --url ${customUrl}`);
    expect(setupCommand(customUrl, 'codex')).toBe(
      `pnpm pharos setup --agent codex --url ${customUrl}`,
    );

    // Every snippet and helper note uses pnpm pharos / valid client config and never npx pharos.
    for (const [tab] of AGENT_TABS) {
      const snippets = connectSnippets(tab, defaultUrl);
      expect(snippets.length).toBeGreaterThan(0);
      for (const s of snippets) {
        expect(s.text).not.toContain('npx pharos');
        expect(s.where).not.toContain('npx pharos');
      }
      expect(connectNote(tab)).not.toContain('npx pharos');
    }

    // Antigravity manual config matches apps/server/src/setup.ts (`url`, not `serverUrl`).
    const agySnippets = connectSnippets('antigravity', defaultUrl);
    expect(agySnippets[0]?.text).toBe('pnpm pharos setup --agent antigravity');
    expect(agySnippets[1]?.where).toContain('~/.gemini/config/mcp_config.json');
    expect(agySnippets[1]?.text).toBe(`{ "mcpServers": { "pharos": { "url": "${defaultUrl}" } } }`);
    expect(agySnippets[1]?.text).not.toContain('serverUrl');

    // Cursor manual config matches apps/server/src/setup.ts (~/.cursor/mcp.json).
    const cursorSnippets = connectSnippets('cursor', defaultUrl);
    expect(cursorSnippets[0]?.text).toBe('pnpm pharos setup --agent cursor');
    expect(cursorSnippets[1]?.where).toContain('~/.cursor/mcp.json');
    expect(cursorSnippets[1]?.text).toBe(
      `{ "mcpServers": { "pharos": { "url": "${defaultUrl}" } } }`,
    );

    // Claude Code direct command uses --scope user to match setup.ts user-wide config.
    const claudeSnippets = connectSnippets('claude', defaultUrl);
    expect(claudeSnippets[1]?.text).toBe(
      `claude mcp add --scope user --transport http pharos ${defaultUrl}`,
    );

    // Claude Desktop .mcpb & Desktop App option includes build + bundle command and live URL.
    const desktopSnippets = connectSnippets('desktop', defaultUrl);
    expect(desktopSnippets[0]?.text).toBe('pnpm build && pnpm build:mcpb');
    expect(desktopSnippets[1]?.text).toBe(defaultUrl);

    // First prompt explicitly asks for a visual brief.
    expect(FIRST_PROJECT_PROMPT).toContain('visual brief');
  });

  it('shows pnpm pharos setup and pnpm pharos in offline mode (never npx pharos)', () => {
    renderOnboarding(emptyWorkspace);
    const offline = document.querySelector('[data-agent-offline]') as HTMLElement;
    expect(offline).toBeTruthy();
    expect(offline.textContent).toContain('Antigravity, Claude Code, Codex, and Cursor');
    expect(within(offline).getByText('pnpm pharos setup')).toBeTruthy();
    expect(within(offline).getByText('pnpm pharos')).toBeTruthy();
    expect(offline.textContent).not.toContain('npx pharos');
  });

  it('clarifies the blank-workspace vs. starter-examples toggle and syncs with the sidebar', () => {
    const data = onlySamples();
    const firstSampleName = data.projects[0]!.name;
    renderOnboarding(data);

    const toggle = document.querySelector('[data-starter-toggle]') as HTMLElement;
    expect(toggle).toBeTruthy();
    const group = within(toggle).getByRole('group', { name: 'Workspace starter mode' });
    const blankBtn = within(group).getByRole('button', { name: 'Blank workspace' });
    const starterBtn = within(group).getByRole('button', { name: 'Starter examples' });

    // Starts in blank workspace mode with starter examples tucked away.
    expect(blankBtn.getAttribute('aria-pressed')).toBe('true');
    expect(starterBtn.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.textContent).toContain('tucked away');
    expect(screen.queryByText(firstSampleName)).toBeNull();
    expect(window.localStorage.getItem('pharos-v2-hide-samples')).toBe('1');

    // Switching to Starter examples reveals the fictional projects in the sidebar immediately.
    fireEvent.click(starterBtn);
    expect(blankBtn.getAttribute('aria-pressed')).toBe('false');
    expect(starterBtn.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.textContent).toContain('Starter examples shown');
    expect(screen.getAllByText(firstSampleName).length).toBeGreaterThan(0);
    expect(window.localStorage.getItem('pharos-v2-hide-samples')).toBe('0');

    // Switching back to Blank workspace hides them cleanly again.
    fireEvent.click(blankBtn);
    expect(blankBtn.getAttribute('aria-pressed')).toBe('true');
    expect(starterBtn.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByText(firstSampleName)).toBeNull();
    expect(window.localStorage.getItem('pharos-v2-hide-samples')).toBe('1');
  });

  it('always shows Step 2 prompt before connection and lets a user reopen Step 1 after connection', async () => {
    let connectedAt: string | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const body = url.includes('/api/health')
          ? { ok: true, mcpEndpoint: '/mcp' }
          : url.includes('/api/agent-connection')
            ? { lastConnectedAt: connectedAt, client: connectedAt ? 'antigravity' : null }
            : {};
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );

    renderOnboarding(emptyWorkspace, 'server');
    await screen.findByRole('combobox', { name: /Agent/ });

    // Before connection: Step 2 prompt is ALREADY visible with zero extra clicks.
    const step2 = document.querySelector('[data-step="2"]') as HTMLElement;
    expect(within(step2).getByText(/Use Pharos to set up a project/)).toBeTruthy();
    expect(within(step2).getByText(/visual brief on where it stands/)).toBeTruthy();
    expect(within(step2).queryByRole('button', { name: /Show prompt/ })).toBeNull();

    // Once Antigravity connects: Step 1 marks done, Step 2 becomes active, and "Add another" reopens setup.
    connectedAt = '2026-12-12T10:00:00.000Z';
    const step1 = document.querySelector('[data-step="1"]') as HTMLElement;
    await waitFor(() => expect(step1.getAttribute('data-step-state')).toBe('done'));
    expect(within(step1).getByText('antigravity')).toBeTruthy();
    expect(step2.getAttribute('data-step-state')).toBe('current');

    fireEvent.click(within(step1).getByRole('button', { name: 'Add another' }));
    expect(within(step1).getByRole('combobox', { name: /Agent/ })).toBeTruthy();
  });

  it('opens the 21s example usage video modal from FirstRunPanel and hands off cleanly to the interactive tour', async () => {
    renderOnboarding(onlySamples());
    fireEvent.click(document.querySelector('[data-watch-example-video]')!);
    const dialog = screen.getByRole('dialog', { name: 'Pharos example usage walkthrough' });
    expect(dialog).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: /1\. Kick off from chat/ })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: /2\. Visual briefs/ })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: /3\. Decide & cite/ })).toBeTruthy();

    // Clicking "Try the interactive tour now" closes the video modal and launches Step 1 of the tour
    fireEvent.click(within(dialog).getByRole('button', { name: /Try the interactive tour now/ }));
    await waitFor(() => {
      expect(document.querySelector('[data-example-video-modal]')).toBeNull();
      expect(document.querySelector('[data-onboarding-tour]')?.getAttribute('data-tour-step')).toBe(
        'portfolio',
      );
    });
  });

  it('switches between all 4 role walkthroughs in ExampleVideoModal, syncs chapters, traps Tab, and restores focus on Escape', () => {
    expect(WALKTHROUGH_LIBRARY.map((e) => e.id)).toEqual([
      'overview',
      'builders',
      'researchers',
      'founders',
    ]);

    renderOnboarding(INITIAL_WORKSPACE, undefined, ['/guides']);
    const lib = document.querySelector('[data-walkthrough-library]') as HTMLElement;
    expect(lib).toBeTruthy();

    // Launch Researchers directly from the Guides walkthrough card (focus starts on trigger)
    const triggerBtn = within(lib).getByRole('button', { name: /Researchers/ });
    triggerBtn.focus();
    fireEvent.click(triggerBtn);

    const dialog = screen.getByRole('dialog', { name: 'Pharos example usage walkthrough' });
    expect(dialog.getAttribute('data-active-walkthrough')).toBe('researchers');
    const closeBtn = within(dialog).getByRole('button', { name: 'Close walkthrough video' });
    expect(document.activeElement).toBe(closeBtn);
    expect(dialog.querySelector('[data-walkthrough-role="researchers"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(dialog.querySelector('[data-walkthrough-role="overview"]')?.getAttribute('aria-pressed')).toBe('false');

    const firstVideo = dialog.querySelector('video') as HTMLVideoElement;
    expect(firstVideo.getAttribute('src')).toBe('/walkthrough-researchers.mp4');
    expect(firstVideo.getAttribute('poster')).toBe('/walkthrough-researchers-poster.webp');
    expect(firstVideo.getAttribute('aria-label')).toBe('Researchers · 21s walkthrough');
    const playSpy = vi.spyOn(firstVideo, 'play').mockResolvedValue(undefined);
    const ch2Btn = within(dialog).getByRole('button', { name: /2\. Chart \/ Table \/ Sources/ });
    expect(ch2Btn).toBeTruthy();

    // Clicking chapter 2 seeks video to 7s and invokes play()
    fireEvent.click(ch2Btn);
    expect(firstVideo.currentTime).toBe(7);
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(ch2Btn.getAttribute('aria-pressed')).toBe('true');

    // Playback advancing past 14s activates chapter 3 (`aria-pressed="true"`)
    Object.defineProperty(firstVideo, 'currentTime', { value: 15, writable: true, configurable: true });
    fireEvent.timeUpdate(firstVideo);
    expect(dialog.querySelector('[data-video-chapter="terms"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(dialog.querySelector('[data-video-chapter="sources"]')?.getAttribute('aria-pressed')).toBe('false');

    // Switch to Builders inside the modal — replaces <video> node, resets chapter to 0, updates aria-pressed
    fireEvent.click(dialog.querySelector('[data-walkthrough-role="builders"]')!);
    expect(dialog.getAttribute('data-active-walkthrough')).toBe('builders');
    expect(dialog.querySelector('[data-walkthrough-role="builders"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(dialog.querySelector('[data-walkthrough-role="researchers"]')?.getAttribute('aria-pressed')).toBe('false');
    const buildersVideo = dialog.querySelector('video') as HTMLVideoElement;
    expect(buildersVideo).not.toBe(firstVideo);
    expect(buildersVideo.getAttribute('src')).toBe('/walkthrough-builders.mp4');
    expect(buildersVideo.getAttribute('poster')).toBe('/walkthrough-builders-poster.webp');
    expect(dialog.querySelector('[data-video-chapter="review"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(within(dialog).getByRole('button', { name: /3\. CLI visual check/ })).toBeTruthy();

    // Switch to Founders & Consultants, then back to Overview
    fireEvent.click(dialog.querySelector('[data-walkthrough-role="founders"]')!);
    expect(dialog.getAttribute('data-active-walkthrough')).toBe('founders');
    const foundersVideo = dialog.querySelector('video') as HTMLVideoElement;
    expect(foundersVideo).not.toBe(buildersVideo);
    expect(foundersVideo.getAttribute('src')).toBe('/walkthrough-founders.mp4');
    expect(foundersVideo.getAttribute('poster')).toBe('/walkthrough-founders-poster.webp');
    expect(within(dialog).getByRole('button', { name: /2\. Decision Audit brief/ })).toBeTruthy();

    fireEvent.click(dialog.querySelector('[data-walkthrough-role="overview"]')!);
    expect(dialog.getAttribute('data-active-walkthrough')).toBe('overview');
    const overviewVideo = dialog.querySelector('video') as HTMLVideoElement;
    expect(overviewVideo).not.toBe(foundersVideo);
    expect(overviewVideo.getAttribute('src')).toBe('/onboarding-walkthrough.mp4');
    expect(overviewVideo.getAttribute('poster')).toBe('/onboarding-walkthrough-poster.webp');
    expect(dialog.querySelector('[data-video-chapter="kickoff"]')?.getAttribute('aria-pressed')).toBe('true');

    // Tab wrapping stays trapped inside dialog (Shift+Tab on first wraps to last; Tab on last wraps to first)
    const tourBtn = dialog.querySelector('[data-video-start-tour]') as HTMLElement;
    closeBtn.focus();
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(tourBtn);
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(closeBtn);

    // Escape closes the modal and restores focus back to the triggering Guides card
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.querySelector('[data-example-video-modal]')).toBeNull();
    expect(document.activeElement).toBe(triggerBtn);
  });

  it('links directly to the first live visual brief in FirstRunDone once a project and brief arrive', () => {
    const first = renderOnboarding(emptyWorkspace);
    expect(screen.getByRole('region', { name: 'Start with Pharos' })).toBeTruthy();
    first.unmount();

    const own = INITIAL_WORKSPACE.projects.find((p) => !p.isSample)!;
    const ownDoc = INITIAL_WORKSPACE.documents.find((d) => d.projectId === own.id)!;
    const withBrief: WorkspaceData = {
      ...emptyWorkspace,
      projects: [own],
      documents: [ownDoc],
    };

    renderOnboarding(withBrief);
    const done = screen.getByRole('region', { name: 'Your first project is in' });
    expect(done.textContent).toContain('Your first visual brief is live');
    expect(within(done).getByRole('link', { name: /Open brief/ }).getAttribute('href')).toBe(
      `/projects/${own.id}/docs/${ownDoc.id}`,
    );
    expect(within(done).getByRole('link', { name: /Inbox/ }).getAttribute('href')).toBe('/inbox');
    expect(within(done).getByRole('button', { name: /Take 30s tour/ })).toBeTruthy();
  });

  it('walks through all 5 interactive tour steps from FirstRunPanel and opens FindBox on step 5', async () => {
    const data = onlySamples();
    renderOnboarding(data);

    // Demo controls bar must never render in normal workspace usage
    expect(document.querySelector('[data-onboarding-demo-bar]')).toBeNull();

    // Clicking "Take interactive tour" reveals starter examples and opens step 1 (Portfolio)
    fireEvent.click(screen.getByRole('button', { name: /Take interactive tour/ }));
    await waitFor(() => {
      const tourEl = document.querySelector('[data-onboarding-tour]');
      expect(tourEl?.getAttribute('data-tour-step')).toBe('portfolio');
    });

    // Step 2: Plan route
    fireEvent.click(document.querySelector('[data-tour-next]')!);
    await waitFor(() => {
      expect(document.querySelector('[data-onboarding-tour]')?.getAttribute('data-tour-step')).toBe(
        'plan',
      );
      expect(screen.getByTestId('project-route')).toBeTruthy();
    });

    // Step 3: Library route
    fireEvent.click(document.querySelector('[data-tour-next]')!);
    await waitFor(() => {
      expect(document.querySelector('[data-onboarding-tour]')?.getAttribute('data-tour-step')).toBe(
        'library',
      );
      expect(screen.getByTestId('library-route')).toBeTruthy();
    });

    // Back returns to Plan
    fireEvent.click(document.querySelector('[data-tour-prev]')!);
    await waitFor(() => {
      expect(document.querySelector('[data-onboarding-tour]')?.getAttribute('data-tour-step')).toBe(
        'plan',
      );
    });

    // Forward to Library -> Inbox -> Find & Pick
    fireEvent.click(document.querySelector('[data-tour-next]')!);
    fireEvent.click(document.querySelector('[data-tour-next]')!);
    await waitFor(() => {
      expect(document.querySelector('[data-onboarding-tour]')?.getAttribute('data-tour-step')).toBe(
        'inbox',
      );
    });

    fireEvent.click(document.querySelector('[data-tour-next]')!);
    await waitFor(() => {
      expect(document.querySelector('[data-onboarding-tour]')?.getAttribute('data-tour-step')).toBe(
        'finder',
      );
    });

    // Step 5 button opens Cmd+K FindBox directly
    fireEvent.click(document.querySelector('[data-tour-try-finder]')!);
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: /Find/ })).toBeTruthy();
    });

    // Finishing the tour closes it and marks TOUR_DONE_KEY
    fireEvent.click(document.querySelector('[data-tour-next]')!);
    await waitFor(() => {
      expect(document.querySelector('[data-onboarding-tour]')).toBeNull();
    });
    expect(window.localStorage.getItem(TOUR_DONE_KEY)).toBe('1');
  });

  it('can launch the interactive tour and return to /onboarding from GuidesPage', async () => {
    renderOnboarding(INITIAL_WORKSPACE, undefined, ['/guides']);
    expect(screen.getByRole('link', { name: 'Open onboarding page' }).getAttribute('href')).toBe(
      '/onboarding',
    );
    const startBtn = screen.getByRole('button', { name: /Start interactive tour/ });
    fireEvent.click(startBtn);
    await waitFor(() => {
      expect(document.querySelector('[data-onboarding-tour]')?.getAttribute('data-tour-step')).toBe(
        'portfolio',
      );
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(document.querySelector('[data-onboarding-tour]')).toBeNull();
    });
  });

  it('allows revisiting /onboarding with active projects without re-triggering FirstRunDone, and surfaces 1-click connect in Settings', async () => {
    window.localStorage.setItem('pharos-v2-first-screen', 'done');
    const first = renderOnboarding(INITIAL_WORKSPACE, undefined, ['/onboarding']);
    expect(screen.getByRole('region', { name: 'Start with Pharos' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Back to Portfolio/ }).getAttribute('href')).toBe('/');
    expect(window.localStorage.getItem('pharos-v2-first-screen')).toBe('done');
    first.unmount();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/health')) {
          return new Response(JSON.stringify({ ok: true, mcpEndpoint: '/mcp', toolCount: 7 }), {
            status: 200,
          });
        }
        if (url.includes('/api/local-agents')) {
          return new Response(
            JSON.stringify({
              available: true,
              detected: ['antigravity', 'claude'],
              configured: ['antigravity'],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    renderOnboarding(INITIAL_WORKSPACE, 'server', ['/settings']);
    expect(screen.getByRole('link', { name: /Open onboarding/ }).getAttribute('href')).toBe(
      '/onboarding',
    );
    expect(await screen.findByRole('button', { name: /Connect detected agents/ })).toBeTruthy();
  });

  it('supports 1-click local agent auto-connect when loopback /api/local-agents detects installed clients', async () => {
    let configured: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/health')) {
          return new Response(JSON.stringify({ ok: true, mcpEndpoint: '/mcp' }), { status: 200 });
        }
        if (url.includes('/api/agent-connection')) {
          return new Response(JSON.stringify({ lastConnectedAt: null, client: null }), {
            status: 200,
          });
        }
        if (url.includes('/api/local-agents/connect') && init?.method === 'POST') {
          configured = ['antigravity', 'claude'];
          return new Response(
            JSON.stringify({
              ok: true,
              available: true,
              detected: ['antigravity', 'claude'],
              configured,
              connected: configured,
            }),
            { status: 200 },
          );
        }
        if (url.includes('/api/local-agents')) {
          return new Response(
            JSON.stringify({
              available: true,
              detected: ['antigravity', 'claude'],
              configured,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );

    renderOnboarding(emptyWorkspace, 'server');
    const connectBtn = await screen.findByRole('button', { name: /Connect detected agents/ });
    expect(connectBtn).toBeTruthy();

    // Prompt is STILL visible right below without needing any clicks
    expect(screen.getByText(/Use Pharos to set up a project/)).toBeTruthy();

    fireEvent.click(connectBtn);
    await waitFor(() => {
      expect(screen.getByText(/Configured for Antigravity, Claude Code/)).toBeTruthy();
    });
  });

  it('greets a first-time visitor with FirstRunDone even if their agent already created a project before they opened Pharos', () => {
    const own = INITIAL_WORKSPACE.projects.find((p) => !p.isSample)!;
    const ownDoc = INITIAL_WORKSPACE.documents.find((d) => d.projectId === own.id)!;
    const withBrief: WorkspaceData = {
      ...emptyWorkspace,
      projects: [own],
      documents: [ownDoc],
    };

    // Browser has NEVER opened Pharos before (localStorage empty)
    expect(window.localStorage.getItem('pharos-v2-first-screen')).toBeNull();

    const first = renderOnboarding(withBrief, 'server');
    const done = screen.getByRole('region', { name: 'Your first project is in' });
    expect(done.textContent).toContain('Your first visual brief is live');
    expect(within(done).getByRole('button', { name: /21s video/ })).toBeTruthy();
    expect(within(done).getByRole('button', { name: /Take 30s tour/ })).toBeTruthy();
    first.unmount();

    // Subsequent visit does not repeat the welcome banner
    renderOnboarding(withBrief, 'server');
    expect(screen.queryByRole('region', { name: 'Your first project is in' })).toBeNull();
  });

  it('renders isolated onboarding demo controls only with ?demo=onboarding and cycles all 4 stages safely', async () => {
    renderOnboarding(onlySamples(), undefined, ['/?demo=onboarding']);
    const bar = document.querySelector('[data-onboarding-demo-bar]') as HTMLElement;
    expect(bar).toBeTruthy();

    // Stage 1 (default): Already connected — compact done bar + focused prompt card
    expect(screen.getByRole('region', { name: 'Start with Pharos' })).toBeTruthy();
    expect(document.querySelector('[data-step="1"]')?.getAttribute('data-step-state')).toBe('done');
    expect(document.querySelector('[data-step="2"]')?.getAttribute('data-step-state')).toBe(
      'current',
    );

    // Stage 2: 1-Click local connect shows detected clients and connects cleanly in memory on click
    fireEvent.click(within(bar).getByRole('button', { name: /2\. 1-Click local connect/ }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Connect detected agents/ })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Connect detected agents/ }));
    await waitFor(() => {
      expect(document.querySelector('[data-step="1"]')?.getAttribute('data-step-state')).toBe(
        'done',
      );
      expect(document.querySelector('[data-step="2"]')?.getAttribute('data-step-state')).toBe(
        'current',
      );
    });

    // Stage 3: First brief lands adds demo project and reveals FirstRunDone banner (even with cleared first-screen flag)
    fireEvent.click(within(bar).getByRole('button', { name: /3\. First brief lands/ }));
    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'Your first project is in' })).toBeTruthy();
      expect(screen.getAllByText('Q1 Launch Readiness').length).toBeGreaterThan(0);
    });

    // Stage 4: Interactive tour launches directly on the demo project
    fireEvent.click(within(bar).getByRole('button', { name: /4\. Interactive tour/ }));
    await waitFor(() => {
      expect(document.querySelector('[data-onboarding-tour]')?.getAttribute('data-tour-step')).toBe(
        'portfolio',
      );
    });

    // Hiding demo controls cleans up bar and tour
    fireEvent.click(within(bar).getByRole('button', { name: 'Hide demo controls' }));
    await waitFor(() => {
      expect(document.querySelector('[data-onboarding-demo-bar]')).toBeNull();
      expect(document.querySelector('[data-onboarding-tour]')).toBeNull();
    });
  });
});
