import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { MORE_PAGES } from './components/SidebarMore';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { SIDEBAR_PINNED_KEY } from './lib/sidebar';
import { AgentsPage, agentsInWorkspace } from './pages/AgentsPage';
import { BookmarksPage, savedWebLinks } from './pages/BookmarksPage';
import { GuidesPage } from './pages/GuidesPage';
import { PortfolioPage } from './pages/PortfolioPage';
import { SettingsPage } from './pages/SettingsPage';
import { WorkspaceProvider } from './state/workspace';

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  document.documentElement.classList.remove('dark');
});

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location">{`${loc.pathname}${loc.hash}`}</div>;
}

function renderApp(
  path = '/',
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
            <Route path="/agents" element={<AgentsPage />} />
          </Route>
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

const PAGE_TITLES: Record<string, string> = {
  '/settings': 'Settings',
  '/guides': 'Guides',
  '/bookmarks': 'Bookmarks',
  '/agents': 'Connected agents',
};

function stubServer(health: Record<string, unknown>, agent: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.includes('/api/health')
        ? health
        : url.includes('/api/agent-connection')
          ? agent
          : {};
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    }),
  );
}

describe('Sidebar footer More menu', () => {
  for (const state of ['full sidebar', 'slim rail'] as const) {
    it(`opens from the ${state} and reaches Settings, Guides, Bookmarks and Connected agents`, () => {
      if (state === 'slim rail') window.localStorage.setItem(SIDEBAR_PINNED_KEY, '0');
      renderApp();
      const host = document.querySelector<HTMLElement>(
        state === 'slim rail' ? '[data-rail]' : '[data-sidebar="pinned"]',
      )!;
      for (const page of MORE_PAGES) {
        const more = within(host).getByRole('button', { name: 'More' });
        expect(more.getAttribute('aria-haspopup')).toBe('menu');
        fireEvent.click(more);
        expect(more.getAttribute('aria-expanded')).toBe('true');
        const menu = screen.getByRole('menu', { name: 'More' });
        expect(menu.getAttribute('data-more-menu')).toBe(state === 'slim rail' ? 'rail' : 'sidebar');
        const items = within(menu).getAllByRole('menuitem');
        expect(items.map((i) => i.textContent)).toEqual([
          'Settings',
          'Guides',
          'Bookmarks',
          'Connected agents',
        ]);
        fireEvent.click(within(menu).getByRole('menuitem', { name: page.label }));
        expect(screen.getByTestId('location').textContent).toBe(page.to);
        expect(screen.getByRole('heading', { level: 1, name: new RegExp(`^${PAGE_TITLES[page.to]}`) })).toBeTruthy();
        expect(screen.queryByRole('menu')).toBeNull();
      }
    });
  }

  it('closes on Escape and gives the focus back to the More button; arrow keys move in the menu', () => {
    renderApp();
    const more = screen.getByRole('button', { name: 'More' });
    fireEvent.click(more);
    const menu = screen.getByRole('menu');
    const items = within(menu).getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[3]);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(more);
    // A click outside closes it too
    fireEvent.click(more);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('renders each of the four pages in light and dark', () => {
    for (const theme of ['light', 'dark'] as const) {
      window.localStorage.setItem('pharos-v2-m1-theme', theme);
      for (const [path, title] of Object.entries(PAGE_TITLES)) {
        const view = renderApp(path);
        expect(document.documentElement.classList.contains('dark')).toBe(theme === 'dark');
        expect(screen.getByRole('heading', { level: 1, name: new RegExp(`^${title}`) })).toBeTruthy();
        expect(document.querySelector(`[data-more-page="${title}"]`)).toBeTruthy();
        // The shared top bar leads back to the Portfolio
        expect(
          within(document.querySelector('[data-top-bar]') as HTMLElement)
            .getByRole('link', { name: 'Portfolio' })
            .getAttribute('href'),
        ).toBe('/');
        view.unmount();
      }
    }
  });
});

describe('Settings page', () => {
  it('switches the theme and the example projects with icon buttons', () => {
    renderApp('/settings');
    const light = screen.getByRole('button', { name: 'Light' });
    const dark = screen.getByRole('button', { name: 'Dark' });
    expect(light.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(dark);
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(dark.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(light);
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    const samples = document.querySelector('[data-setting="samples"]') as HTMLElement;
    const before = within(samples).getByRole('button').getAttribute('aria-label');
    fireEvent.click(within(samples).getByRole('button'));
    expect(within(samples).getByRole('button').getAttribute('aria-label')).not.toBe(before);
    // Sample data in this browser: no paths, one wordless reset button
    const sample = document.querySelector('[data-setting="sample-data"]') as HTMLElement;
    expect(within(sample).getByRole('button', { name: 'Reset sample data' })).toBeTruthy();
    expect(document.querySelector('[data-setting="db"]')).toBeNull();
  });

  it('shows where the workspace lives, its saved copies and the agent address from the server', async () => {
    stubServer(
      {
        ok: true,
        homeDir: '/home/me/.pharos-v2',
        dbPath: '/home/me/.pharos-v2/pharos.db',
        filesDir: '/home/me/.pharos-v2/files',
        backupsDir: '/home/me/.pharos-v2/backups',
        backupCount: 3,
        latestBackupAt: '2026-12-08T10:00:00.000Z',
        mcpEndpoint: '/mcp',
        toolCount: 7,
      },
      { lastConnectedAt: null, client: null },
    );
    renderApp('/settings', { server: true });
    await waitFor(() => expect(document.querySelector('[data-setting="db"]')).toBeTruthy());
    expect(document.querySelector('[data-setting="home"]')!.textContent).toContain('/home/me/.pharos-v2');
    expect(document.querySelector('[data-setting="db"]')!.textContent).toContain('pharos.db');
    expect(document.querySelector('[data-setting="files"]')!.textContent).toContain('/files');
    expect(document.querySelector('[data-count="backups"]')!.textContent).toBe('3');
    expect(document.querySelector('[data-count="tools"]')!.textContent).toBe('7');
    expect(screen.getByRole('button', { name: 'Copy the database path' })).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId('copy-text').textContent).toContain('pnpm pharos setup'),
    );
    expect(screen.getByTestId('copy-text').textContent).not.toContain('npx pharos');
    // Switching to Claude Code exposes the direct CLI command too
    fireEvent.click(screen.getByRole('combobox', { name: /Agent/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Claude Code' }));
    expect(
      screen.getAllByTestId('copy-text').some((el) => el.textContent?.includes('claude mcp add --scope user --transport http pharos')),
    ).toBe(true);
  });

  it('shows a wordless sign when the server cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('', { status: 500 }))));
    renderApp('/settings', { server: true });
    const sign = await screen.findByRole('img', { name: 'Could not reach the Pharos server' });
    expect(sign.textContent).toBe('');
  });

  it('shows Desktop runtime badge and human-readable 1-click local agent setup in Settings', async () => {
    const win = window as Window & { pharosDesktop?: unknown };
    const prevDesktop = win.pharosDesktop;
    win.pharosDesktop = Object.freeze({
      isDesktop: true,
      platform: 'darwin',
      versions: Object.freeze({ electron: '45.7.0', node: '24.22.0', chrome: '156.0.0.0' }),
    });
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/health')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              version: '0.3.0',
              homeDir: '/home/me/.pharos-v2',
              mcpEndpoint: '/mcp',
              toolCount: 7,
            }),
            { status: 200 },
          ),
        );
      }
      if (url.includes('/api/local-agents/connect') && init?.method === 'POST') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              available: true,
              connected: ['claude'],
              detected: ['antigravity', 'claude'],
              configured: ['antigravity', 'claude'],
            }),
            { status: 200 },
          ),
        );
      }
      if (url.includes('/api/local-agents')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              available: true,
              detected: ['antigravity', 'claude'],
              configured: ['antigravity'],
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      renderApp('/settings', { server: true });
      await waitFor(() => expect(document.querySelector('[data-setting="desktop-app"]')).toBeTruthy());
      expect(document.querySelector('[data-setting="desktop-app"]')!.textContent).toContain(
        'Electron 45.7.0',
      );
      await waitFor(() =>
        expect(document.querySelector('[data-settings-local-connect]')?.textContent).toContain(
          'Ready to connect: Claude Code · already configured: Antigravity',
        ),
      );
      fireEvent.click(document.querySelector('[data-connect-local-btn]') as HTMLButtonElement);
      await waitFor(() =>
        expect(document.querySelector('[data-settings-local-connect]')?.textContent).toContain(
          'All detected local agents are already configured (Antigravity, Claude Code).',
        ),
      );
    } finally {
      if (prevDesktop === undefined) {
        delete win.pharosDesktop;
      } else {
        win.pharosDesktop = prevDesktop;
      }
    }
  });
});

describe('Guides page', () => {
  it('lists the keys, the first prompt to copy and what the marks mean', () => {
    renderApp('/guides');
    expect(document.querySelector('[data-guide="find"]')!.textContent).toContain('K');
    expect(document.querySelector('[data-guide="pick"]')!.textContent).toContain('X');
    expect(screen.getByTestId('copy-text').textContent).toContain('Use Pharos to set up a project');
    expect(screen.getByRole('region', { name: 'What the marks mean' })).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Open Settings: connect an agent' }));
    expect(screen.getByTestId('location').textContent).toBe('/settings#connect');
  });
});

describe('Bookmarks page', () => {
  it('lists the saved web links by project; a row opens the preview or the link', () => {
    const base = INITIAL_WORKSPACE;
    const project = base.projects[0]!;
    const data: WorkspaceData = {
      ...base,
      files: [
        ...base.files,
        {
          id: 'file_link_test',
          projectId: project.id,
          name: 'Design notes on the web',
          folder: 'Links',
          fileType: 'document',
          sizeLabel: 'Link',
          locationType: 'web',
          location: 'https://www.example.com/notes',
          certainty: 'sourced',
          updatedAt: '2026-12-01',
          summary: 'A saved page',
          previewSections: [],
        },
      ],
    };
    const links = savedWebLinks(data);
    expect(links.some((f) => f.id === 'file_link_test')).toBe(true);
    expect(links.every((f) => /^https?:\/\//.test(f.location ?? ''))).toBe(true);

    renderApp('/bookmarks', { data });
    expect(document.querySelector('[data-count="page"]')!.textContent).toBe(String(links.length));
    const row = document.querySelector('[data-bookmark="file_link_test"]') as HTMLElement;
    expect(row.textContent).toContain('example.com');
    const open = within(row).getByRole('link', { name: 'Open Design notes on the web in a new tab' });
    expect(open.getAttribute('href')).toBe('https://www.example.com/notes');
    expect(open.getAttribute('rel')).toBe('noopener noreferrer');
    fireEvent.click(within(row).getByRole('button', { name: 'Preview Design notes on the web' }));
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
  });

  it('shows one short line when there are none', () => {
    renderApp('/bookmarks', { data: { ...INITIAL_WORKSPACE, files: [] } });
    expect(screen.getByText('No saved web links yet')).toBeTruthy();
  });
});

describe('Connected agents page', () => {
  it('shows the server state, the agent tools and the last agent that connected', async () => {
    stubServer(
      { ok: true, toolCount: 7, mcpEndpoint: '/mcp' },
      { lastConnectedAt: new Date(Date.now() - 5 * 60_000).toISOString(), client: 'claude-code' },
    );
    renderApp('/agents', { server: true });
    await waitFor(() => expect(document.querySelector('[data-agent-client]')).toBeTruthy());
    expect(document.querySelector('[data-agent-client]')!.textContent).toBe('claude-code');
    expect(document.querySelector('[data-agents="last"]')!.textContent).toContain('5m ago');
    expect(document.querySelector('[data-agents="tools"] [data-count="tools"]')!.textContent).toBe('7');
    expect(document.querySelector('[data-agents="server"]')).toBeTruthy();
  });

  it('lists the agents named in the workspace with what they hold now', () => {
    const base = INITIAL_WORKSPACE;
    const project = base.projects[0]!;
    const item = base.items.find((i) => i.projectId === project.id)!;
    const data: WorkspaceData = {
      ...base,
      items: [
        {
          ...item,
          id: 'itm_agent_a',
          status: 'in_progress',
          claimedBy: 'Codex',
          claimedAt: '2026-12-09T08:00:00.000Z',
          assignee: undefined,
        },
        { ...item, id: 'itm_agent_b', status: 'open', assignee: 'Codex', claimedBy: undefined },
        { ...item, id: 'itm_owner', status: 'open', assignee: 'owner', claimedBy: undefined, createdBy: 'owner' },
      ],
    };
    const seen = agentsInWorkspace(data);
    const codex = seen.find((a) => a.name === 'Codex')!;
    expect(codex).toMatchObject({ working: 1, waiting: 1 });
    expect(seen.some((a) => a.name.toLowerCase() === 'owner')).toBe(false);

    renderApp('/agents', { data });
    const row = document.querySelector('[data-agent="Codex"]') as HTMLElement;
    expect(row.querySelector('[data-count="working"]')!.textContent).toBe('1');
    expect(row.querySelector('[data-count="assigned"]')!.textContent).toBe('1');
  });

  it('groups orchestrator runs under one Otopus row, includes Muno from report comments, and displays clean claim labels', () => {
    const base = INITIAL_WORKSPACE;
    const project = base.projects[0]!;
    const item = base.items.find((i) => i.projectId === project.id)!;
    const doc = base.documents.find((d) => d.projectId === project.id)!;
    const data: WorkspaceData = {
      ...base,
      items: [
        {
          ...item,
          id: 'itm_otopus_1',
          title: 'First Otopus run',
          status: 'in_progress',
          claimedBy: 'otopus:claude#7',
          claimedAt: '2026-12-18T10:00:00.000Z',
          assignee: undefined,
        },
        {
          ...item,
          id: 'itm_otopus_2',
          title: 'Second Otopus run',
          status: 'in_progress',
          claimedBy: 'otopus:wo_a1b2c3',
          claimedAt: '2026-12-18T11:00:00.000Z',
          assignee: undefined,
        },
        {
          ...item,
          id: 'itm_human',
          title: 'Human review',
          status: 'open',
          assignee: 'Alex Rivera',
          claimedBy: undefined,
        },
      ],
      documents: [
        {
          ...doc,
          comments: [
            {
              id: 'cmt_muno_brief',
              documentId: doc.id,
              author: 'muno',
              to: 'owner',
              body: 'Merge brief updated.',
              createdAt: '2026-12-18T11:30:00.000Z',
            },
          ],
        },
      ],
    };

    const seen = agentsInWorkspace(data);
    const otopus = seen.find((a) => a.handle === 'otopus');
    const muno = seen.find((a) => a.handle === 'muno');
    expect(otopus).toMatchObject({ handle: 'otopus', name: 'Otopus', working: 2, waiting: 0 });
    expect(muno).toMatchObject({ handle: 'muno', name: 'Muno', working: 0, waiting: 0 });
    expect(seen.some((a) => a.name.includes(':'))).toBe(false);
    expect(seen.some((a) => a.name === 'Alex Rivera')).toBe(false);

    renderApp('/agents', { data });
    const row = document.querySelector('[data-agent="Otopus"]') as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.querySelector('[data-count="working"]')!.textContent).toBe('2');
    expect(document.querySelector('[data-agent="Muno"]')).toBeTruthy();

    // Active claims display readable labels instead of raw run IDs
    const claimRow1 = document.querySelector('[data-active-claim="itm_otopus_1"]') as HTMLElement;
    const claimRow2 = document.querySelector('[data-active-claim="itm_otopus_2"]') as HTMLElement;
    expect(claimRow1.textContent).toContain('Otopus (Claude)');
    expect(claimRow2.textContent).toContain('Otopus');
    expect(claimRow2.textContent).not.toContain('wo_a1b2c3');
  });
});
