import { cleanup, render, screen } from '@testing-library/react';
import { normalizeVisualReportHtml } from '@pharos/schema';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HtmlReportFrame } from './components/HtmlReportFrame';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { WorkspaceProvider } from './state/workspace';

/** The Diagram Kit merge review's shape: kit page, drawn diagram, its own script naming the bridge mark. */
const KIT_REPORT = `<!doctype html><html lang="en"><head><title>Kit</title>
<style>:where(.pharos-dg){--dg-surface:#ffffff}:where(html.dark .pharos-dg){--dg-surface:#141414}</style></head>
<body><main class="page pharos-editorial"><h1>Diagrams</h1>
<figure class="pharos-dg"><svg data-pharos-dg viewBox="0 0 200 80"><rect width="120" height="40" style="fill:var(--dg-surface)"/></svg></figure></main>
<script>(function(){ var b = document.querySelector('script[data-pharos-bridge="1"]'); window.__kitSawBridge = !!b; })();</script>
</body></html>`;

describe('The bridge in the Diagram Kit report follows the theme and sends its height', () => {
  const posted: Array<{ type?: string; height?: number }> = [];

  beforeAll(() => {
    // Run the bridge the frame gets for this report, with this test window as the frame
    const doc = normalizeVisualReportHtml(KIT_REPORT, 'Kit');
    const script = /<script data-pharos-bridge="1">([\s\S]*?)<\/script>/.exec(doc)?.[1];
    expect(script).toBeTruthy();
    const parent = { postMessage: (msg: { type?: string; height?: number }) => posted.push(msg) };
    const frameWindow = new Proxy(window, {
      get(target, key) {
        if (key === 'parent') return parent;
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
      set(target, key, value) {
        return Reflect.set(target, key, value, target);
      },
    });
    new Function('window', script!)(frameWindow);
  });

  beforeEach(() => {
    posted.length = 0;
    document.documentElement.classList.remove('dark');
    document.head.querySelectorAll('style[data-pharos-light-only]').forEach((s) => s.remove());
  });

  const theme = (t: 'light' | 'dark') =>
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'pharos:theme', theme: t } }));

  it('switches a dark-aware report to dark and back', () => {
    theme('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    theme('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('keeps a light-only report light in dark mode', () => {
    const mark = document.createElement('style');
    mark.setAttribute('data-pharos-frame', '1');
    mark.setAttribute('data-pharos-light-only', '1');
    document.head.appendChild(mark);
    theme('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('sends its height to the page', async () => {
    Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: 5594 });
    theme('light');
    await new Promise((r) => setTimeout(r, 60));
    expect(posted.some((m) => m.type === 'pharos:height' && m.height === 5594)).toBe(true);
  });
});

describe('Offline, a report shown from memory gets the bridge too', () => {
  afterEach(() => cleanup());

  it('puts the bridge into a stored report that was saved without one', () => {
    render(
      <MemoryRouter>
        <WorkspaceProvider initialData={INITIAL_WORKSPACE} initialConnectionMode="offline">
          <HtmlReportFrame html={KIT_REPORT} title="Kit offline" />
        </WorkspaceProvider>
      </MemoryRouter>,
    );
    const iframe = screen.getByTitle('Kit offline');
    const shown = new DOMParser().parseFromString(iframe.getAttribute('srcdoc') ?? '', 'text/html');
    expect(shown.querySelectorAll('script[data-pharos-bridge="1"]').length).toBe(1);
    expect(shown.querySelector('style[data-pharos-frame="1"]')).toBeTruthy();
  });
});
