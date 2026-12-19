import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { AppShell } from './components/AppShell';
import { PICK_TOGGLE_ATTR } from './components/ClipboardPicker';
import { CONNECTION_WORD } from './components/Marks';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { NARROW_QUERY, SIDEBAR_PINNED_KEY } from './lib/sidebar';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { PortfolioPage } from './pages/PortfolioPage';
import { WorkspaceProvider } from './state/workspace';

const fsSpecifier = 'node:fs';
const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
  existsSync: (path: string) => boolean;
  readFileSync: (path: string, encoding: 'utf8') => string;
};

const realMatchMedia = window.matchMedia;

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.matchMedia = realMatchMedia;
  window.localStorage.clear();
  document.documentElement.classList.remove('dark');
});

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location">{loc.pathname}</div>;
}

function renderShell(path = '/', mode: 'offline' | 'server' = 'offline') {
  return render(
    <WorkspaceProvider initialData={INITIAL_WORKSPACE} initialConnectionMode={mode}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<PortfolioPage />} />
            <Route path="/inbox" element={<NeedsYouPage />} />
          </Route>
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

/** Makes the window narrow (true) or wide (false) for the sidebar's media query. */
function setNarrow(narrow: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: query === NARROW_QUERY ? narrow : false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const pinnedSidebar = () => document.querySelector('[data-sidebar="pinned"]');
const rail = () => document.querySelector<HTMLElement>('[data-rail]');
const peek = () => document.querySelector<HTMLElement>('[data-sidebar="peek"]');
const drawer = () => document.querySelector<HTMLElement>('[data-sidebar="drawer"]');
const railNav = () => document.querySelector<HTMLElement>('[data-rail-nav]')!;

describe('Collapsible sidebar: pinned full sidebar and slim icon rail', () => {
  it.each([
    ['server', null],
    ['offline', CONNECTION_WORD.sample],
  ] as const)('uses the same connection sign in the sidebar and rail in %s mode', (mode, label) => {
    renderShell('/', mode);
    const checkSign = (host: Element) => {
      const dot = host.querySelector('[role="img"]');
      if (label === null) expect(dot).toBeNull();
      else expect(dot?.getAttribute('aria-label')).toBe(label);
    };
    checkSign(pinnedSidebar()!.querySelector('[data-sidebar-head]')!);
    fireEvent.click(screen.getByRole('button', { name: 'Fold the sidebar to icons' }));
    checkSign(within(rail()!).getByRole('link', { name: 'Pharos: Portfolio' }));
  });

  it('is pinned by default, folds to the rail and back, and keeps the choice across reloads', () => {
    const first = renderShell();
    expect(pinnedSidebar()).toBeTruthy();
    expect(rail()).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Fold the sidebar to icons' }));
    expect(pinnedSidebar()).toBeNull();
    expect(rail()).toBeTruthy();
    expect(window.localStorage.getItem(SIDEBAR_PINNED_KEY)).toBe('0');
    // The rail keeps the main places as icons with their names in the tooltip
    expect(within(rail()!).getByRole('link', { name: /^Portfolio/ })).toBeTruthy();
    expect(within(rail()!).getByRole('link', { name: /^Inbox/ })).toBeTruthy();
    first.unmount();

    // A reload: the rail comes back
    const second = renderShell();
    expect(rail()).toBeTruthy();
    expect(pinnedSidebar()).toBeNull();
    fireEvent.click(within(rail()!).getByRole('button', { name: 'Pin sidebar' }));
    expect(pinnedSidebar()).toBeTruthy();
    expect(window.localStorage.getItem(SIDEBAR_PINNED_KEY)).toBe('1');
    second.unmount();

    renderShell();
    expect(pinnedSidebar()).toBeTruthy();
  });

  it('slides the full sidebar over the page on hover and closes it when the pointer leaves', () => {
    vi.useFakeTimers();
    window.localStorage.setItem(SIDEBAR_PINNED_KEY, '0');
    renderShell();
    expect(peek()).toBeNull();

    fireEvent.mouseEnter(railNav());
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(peek()).toBeTruthy();
    // The page keeps its width: the sliding sidebar is fixed over it, the rail stays in place
    expect(peek()!.className).toContain('fixed');
    expect(peek()!.className).toContain('ph-peek-in');
    expect(within(peek()!).getByRole('link', { name: /Portfolio/ })).toBeTruthy();

    // Moving from the rail onto the sliding sidebar keeps it open
    fireEvent.mouseLeave(rail()!);
    fireEvent.mouseEnter(peek()!);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(peek()).toBeTruthy();

    fireEvent.mouseLeave(peek()!);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(peek()).toBeNull();
  });

  it('opens on keyboard focus; Escape closes it and gives the focus back to the rail', () => {
    window.localStorage.setItem(SIDEBAR_PINNED_KEY, '0');
    renderShell();
    const portfolio = within(railNav()).getByRole('link', { name: /^Portfolio/ });
    act(() => {
      portfolio.focus();
    });
    expect(peek()).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(peek()).toBeNull();
    expect(document.activeElement).toBe(portfolio);

    // The focus given back does not open it again at once
    act(() => {
      portfolio.blur();
      portfolio.focus();
    });
    expect(peek()).toBeNull();
  });

  it('pins from the sliding sidebar and closes it when you move to another page', () => {
    window.localStorage.setItem(SIDEBAR_PINNED_KEY, '0');
    renderShell();
    act(() => {
      within(railNav()).getByRole('link', { name: /^Portfolio/ }).focus();
    });
    fireEvent.click(within(peek()!).getByRole('link', { name: /Inbox/ }));
    expect(screen.getByTestId('location').textContent).toBe('/inbox');
    expect(peek()).toBeNull();

    act(() => {
      railNav().querySelector<HTMLElement>('a')!.blur();
      within(railNav()).getByRole('link', { name: /^Inbox/ }).focus();
    });
    fireEvent.click(within(peek()!).getByRole('button', { name: 'Keep the sidebar open' }));
    expect(pinnedSidebar()).toBeTruthy();
    expect(window.localStorage.getItem(SIDEBAR_PINNED_KEY)).toBe('1');
  });

  it('on a narrow window shows the rail even when pinned, and its button opens a drawer', () => {
    setNarrow(true);
    window.localStorage.setItem(SIDEBAR_PINNED_KEY, '1');
    renderShell();
    expect(pinnedSidebar()).toBeNull();
    expect(rail()!.getAttribute('data-rail')).toBe('narrow');
    // Hover does not open it on a narrow window; the button does
    fireEvent.mouseEnter(railNav());
    expect(drawer()).toBeNull();

    const toggle = within(rail()!).getByRole('button', { name: 'Open sidebar' });
    fireEvent.click(toggle);
    expect(drawer()).toBeTruthy();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    // A click beside the drawer closes it
    fireEvent.click(document.querySelector('[data-drawer-backdrop]')!);
    expect(drawer()).toBeNull();

    fireEvent.click(toggle);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(drawer()).toBeNull();

    fireEvent.click(toggle);
    fireEvent.click(within(drawer()!).getByRole('button', { name: 'Close the sidebar' }));
    expect(drawer()).toBeNull();
    // The saved choice is left alone for the wide window
    expect(window.localStorage.getItem(SIDEBAR_PINNED_KEY)).toBe('1');
  });

  it('keeps Copy reference working in both states, and pick mode never picks its own button', () => {
    renderShell();
    const toggles = () => document.querySelectorAll(`[${PICK_TOGGLE_ATTR}]`);
    const full = within(pinnedSidebar() as HTMLElement).getByRole('button', { name: /Copy reference/ });
    expect(toggles()).toHaveLength(1);
    fireEvent.click(full);
    expect(full.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(full);
    expect(full.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: 'Fold the sidebar to icons' }));
    const slim = within(rail()!).getByRole('button', { name: 'Copy reference' });
    expect(toggles()).toHaveLength(1);
    expect(slim.hasAttribute(PICK_TOGGLE_ATTR)).toBe(true);
    fireEvent.click(slim);
    expect(slim.getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(window, { key: 'x', code: 'KeyX', metaKey: true, shiftKey: true });
    expect(slim.getAttribute('aria-pressed')).toBe('false');

    // With the sidebar slid out, both visible buttons stop pick mode instead of being picked; the
    // rail's comes first, so it is the one that takes the focus back from a report frame
    act(() => {
      within(railNav()).getByRole('link', { name: /^Portfolio/ }).focus();
    });
    expect(toggles()).toHaveLength(2);
    expect(toggles()[0]).toBe(slim);
    expect(peek()!.contains(toggles()[1]!)).toBe(true);
    fireEvent.click(slim);
    expect(slim.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(slim);
    expect(slim.getAttribute('aria-pressed')).toBe('false');
  });

  it('renders every state in light and dark', () => {
    for (const theme of ['light', 'dark'] as const) {
      window.localStorage.setItem('pharos-v2-m1-theme', theme);
      for (const pinned of ['1', '0']) {
        window.localStorage.setItem(SIDEBAR_PINNED_KEY, pinned);
        const view = renderShell();
        expect(document.documentElement.classList.contains('dark')).toBe(theme === 'dark');
        expect(pinned === '1' ? pinnedSidebar() : rail()).toBeTruthy();
        // Colours come from the theme's variables only
        const side = (pinnedSidebar() ?? rail()) as HTMLElement;
        expect(side.getAttribute('style')).toContain('var(--card)');
        view.unmount();
      }
    }
  });

  it('moves in a short, calm way and not at all when the system asks for less motion', () => {
    const cssPath = fs.existsSync('src/index.css') ? 'src/index.css' : 'apps/web/src/index.css';
    const css = fs.readFileSync(cssPath, 'utf8');
    const seconds = (cls: string) => {
      const m = new RegExp(`\\.${cls}\\s*\\{[^}]*animation:\\s*[\\w-]+\\s+([\\d.]+)s`).exec(css);
      return m ? Number(m[1]) : NaN;
    };
    expect(seconds('ph-peek-in')).toBeLessThanOrEqual(0.2);
    expect(seconds('ph-menu-in')).toBeLessThanOrEqual(0.2);
    const reduced = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).toContain('.ph-peek-in');
    expect(reduced).toContain('.ph-menu-in');
  });
});
