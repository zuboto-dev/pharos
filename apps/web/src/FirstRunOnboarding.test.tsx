import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import {
  AGENT_TABS,
  FIRST_PROJECT_PROMPT,
  connectNote,
  connectSnippets,
  setupCommand,
} from './components/FirstRunPanel';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { PortfolioPage } from './pages/PortfolioPage';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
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

function renderOnboarding(data: WorkspaceData, mode?: 'server') {
  return render(
    <WorkspaceProvider initialData={data} initialConnectionMode={mode} agentPollMs={20}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/" element={<PortfolioPage />} />
            <Route path="/inbox" element={<NeedsYouPage />} />
            <Route path="/projects/:projectId" element={<div data-testid="project-route" />} />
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

  it('lets a user peek at Step 2 prompt before connection and reopen Step 1 after connection', async () => {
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

    // Before connection: Step 2 prompt is collapsed, but expandable for lazy-connecting clients.
    const step2 = document.querySelector('[data-step="2"]') as HTMLElement;
    expect(within(step2).queryByText(/Use Pharos to set up a project/)).toBeNull();
    fireEvent.click(within(step2).getByRole('button', { name: 'Show prompt' }));
    expect(within(step2).getByText(/visual brief on where it stands/)).toBeTruthy();

    // Once Antigravity connects: Step 1 marks done, Step 2 becomes active, and "Add another" reopens setup.
    connectedAt = '2026-12-12T10:00:00.000Z';
    const step1 = document.querySelector('[data-step="1"]') as HTMLElement;
    await waitFor(() => expect(step1.getAttribute('data-step-state')).toBe('done'));
    expect(within(step1).getByText('antigravity')).toBeTruthy();
    expect(step2.getAttribute('data-step-state')).toBe('current');

    fireEvent.click(within(step1).getByRole('button', { name: 'Add another' }));
    expect(within(step1).getByRole('combobox', { name: /Agent/ })).toBeTruthy();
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
  });
});
