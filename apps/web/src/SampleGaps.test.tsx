import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import { normalizeVisualReportHtml, type WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import {
  sampleExplainedTermsReportHtml,
  sampleFillInReportHtml,
} from './data/reports/skill-example-reports';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { PortfolioPage } from './pages/PortfolioPage';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { WorkspaceProvider, useWorkspace } from './state/workspace';

/** Words that must never reach the owner's screen: code names, internal ids and labels. */
const CODE_WORDS = /\b(SQLite|V2|v2|L1|L2|L3|MCP|JSON|stdout)\b|\b(req|dec)(?=_|\b)/g;

function codeWordsIn(text: string): string[] {
  const hits = new Set<string>();
  for (const m of text.matchAll(CODE_WORDS)) {
    const at = m.index ?? 0;
    hits.add(`${m[0]} … ${text.slice(Math.max(0, at - 30), at + 30).replace(/\s+/g, ' ')}`);
  }
  return [...hits];
}

/** What a person can read: text plus tooltips, labels and placeholders. */
function screenText(root: HTMLElement): string {
  const parts = [root.textContent ?? ''];
  for (const el of root.querySelectorAll('[title],[aria-label],[placeholder]')) {
    for (const a of ['title', 'aria-label', 'placeholder']) {
      const v = el.getAttribute(a);
      if (v) parts.push(v);
    }
  }
  return parts.join('\n');
}

/** A report's readable text: scripts and styles dropped, tags removed, tooltips kept. */
function reportText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style').forEach((el) => el.remove());
  return screenText(doc.documentElement as unknown as HTMLElement);
}

function quietFrames() {
  const happyDom = (
    window as { happyDOM?: { settings?: { disableIframePageLoading?: boolean } } }
  ).happyDOM;
  if (happyDom?.settings) happyDom.settings.disableIframePageLoading = true;
}

let latest: WorkspaceData = INITIAL_WORKSPACE;
function Observer() {
  latest = useWorkspace().data;
  return null;
}

function renderApp(
  entry: string,
  opts: { data?: WorkspaceData; mode?: 'server' | 'offline' } = {},
) {
  quietFrames();
  return render(
    <WorkspaceProvider
      initialData={opts.data ?? structuredClone(INITIAL_WORKSPACE)}
      initialConnectionMode={opts.mode ?? 'offline'}
    >
      <MemoryRouter initialEntries={[entry]}>
        <Observer />
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<PortfolioPage />} />
            <Route path="/inbox" element={<NeedsYouPage />} />
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
            <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

function frameOf(title: string) {
  const iframe = screen.getByTitle(title) as HTMLIFrameElement;
  const frameWindow = { postMessage: vi.fn() } as unknown as Window & {
    postMessage: ReturnType<typeof vi.fn>;
  };
  Object.defineProperty(iframe, 'contentWindow', { value: frameWindow, configurable: true });
  const send = (data: unknown) => {
    const ev = new MessageEvent('message', { data });
    Object.defineProperty(ev, 'source', { value: frameWindow });
    fireEvent(window, ev);
  };
  // The owner clicks in the report: focus moves into the frame and the page loses it.
  const ownerClicksIn = () => {
    iframe.tabIndex = 0;
    iframe.focus();
    fireEvent(window, new Event('blur'));
  };
  return { iframe, frameWindow, send, ownerClicksIn };
}

function bridgeOf(html: string, title: string): string {
  const m = normalizeVisualReportHtml(html, title).match(
    /<script\b[^>]*data-pharos-bridge="1"[^>]*>([\s\S]*?)<\/script>/i,
  );
  if (!m) throw new Error('Expected the Pharos bridge script');
  return m[1]!;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.localStorage.clear();
  document.body.innerHTML = '';
});

describe('Sample data: plain words only', () => {
  it('the word check catches ids and code names but not dates', () => {
    expect(codeWordsIn('req_prm_1 and dec_prm_1')).toHaveLength(2);
    expect(codeWordsIn('M2 · SQLite Store')).toHaveLength(1);
    expect(codeWordsIn('Due Dec 21, a decision, a request')).toEqual([]);
  });

  it('shows no code words on the Portfolio, every project page, Library, report page and the Inbox', () => {
    window.localStorage.setItem('pharos-v2-hide-samples', '0');
    const screens = ['/', '/inbox'];
    for (const p of INITIAL_WORKSPACE.projects) {
      screens.push(`/projects/${p.id}`, `/projects/${p.id}/docs`);
    }
    for (const d of INITIAL_WORKSPACE.documents) {
      screens.push(`/projects/${d.projectId}/docs/${d.id}`);
    }
    const found: string[] = [];
    for (const entry of screens) {
      const { container, unmount } = renderApp(entry);
      const text = screenText(container);
      if (entry === '/') {
        // The samples are really on screen, not hidden
        for (const p of INITIAL_WORKSPACE.projects) expect(text).toContain(p.name);
      }
      found.push(...codeWordsIn(text).map((h) => `${entry}: ${h}`));
      unmount();
    }
    expect(found).toEqual([]);
  }, 20_000); // walks every screen of every sample project; slow when the laptop is busy

  it('shows no code words in the sidebar project tree with many projects, or in any Library topic', () => {
    window.localStorage.setItem('pharos-v2-hide-samples', '0');
    const found: string[] = [];

    // More than eight projects (the sidebar once switched to a short list there): add plain-named
    // ones beside the samples, two of them archived
    const data = structuredClone(INITIAL_WORKSPACE);
    const extra = Array.from({ length: 6 }, (_, n) => ({
      ...data.projects[0]!,
      id: `prj_extra_${n + 1}`,
      slug: `extra-${n + 1}`,
      name: `Extra Project ${n + 1}`,
      currentStageId: null,
      lastViewedAt: undefined,
      ...(n >= 4 ? { archivedAt: '2026-12-01T00:00:00.000Z' } : {}),
    }));
    data.projects = [...data.projects, ...extra];
    const tree = renderApp('/', { data });
    const side = document.querySelector('aside[data-sidebar]') as HTMLElement;
    // Open the Archived drawer and one section's … menu, so their words are read too
    fireEvent.click(within(side.querySelector('[data-sidebar-archived]')!).getByRole('button'));
    const sectionMenu = side.querySelector('[data-section-menu]');
    expect(sectionMenu).toBeTruthy();
    fireEvent.click(sectionMenu!);
    const treeText = screenText(side.querySelector('[data-sidebar-tree]')!) + screenText(screen.getByRole('menu'));
    for (const p of [...INITIAL_WORKSPACE.projects, ...extra]) expect(treeText).toContain(p.name);
    found.push(...codeWordsIn(treeText).map((h) => `Sidebar: ${h}`));
    tree.unmount();

    // Each project's Library: the Topics list, then every topic opened one by one
    for (const p of INITIAL_WORKSPACE.projects) {
      const { container, unmount } = renderApp(`/projects/${p.id}/docs`);
      const main = container.querySelector('main')!;
      expect(within(main).getByText('Topics')).toBeTruthy();
      const topics = [
        ...new Set(
          INITIAL_WORKSPACE.documents.filter((d) => d.projectId === p.id).map((d) => d.folder),
        ),
      ];
      for (const topic of topics) {
        fireEvent.click(within(main).getByRole('button', { name: new RegExp(`^${topic}`) }));
        found.push(...codeWordsIn(screenText(main)).map((h) => `${p.id} topic ${topic}: ${h}`));
      }
      unmount();
    }
    expect(found).toEqual([]);
  });

  it('keeps code words out of every sample report body (the frame text is not loaded in tests)', () => {
    const found = INITIAL_WORKSPACE.documents.flatMap((d) =>
      d.html ? codeWordsIn(reportText(d.html)).map((h) => `${d.id}: ${h}`) : [],
    );
    expect(found).toEqual([]);
  });
});

describe('Sample report with explained terms', () => {
  const doc = INITIAL_WORKSPACE.documents.find((d) => d.id === 'doc_prm_capital')!;

  it('has exactly two explained terms, drawn with a dotted underline', () => {
    expect(doc.html).toBe(normalizeVisualReportHtml(sampleExplainedTermsReportHtml, doc.title));
    const parsed = new DOMParser().parseFromString(doc.html!, 'text/html');
    const terms = [...parsed.querySelectorAll('[data-explain]')].map((el) =>
      el.getAttribute('data-explain'),
    );
    expect(terms).toEqual(['countersigned escrow receipt', 'permit filing packet lock']);
    expect(doc.html).toMatch(/\[data-tip\][^{]*\{[^}]*border-bottom:\s*1px dotted/);
  });

  it('a click on a term opens its explanation in place, with no ask button, and sends Pharos nothing', () => {
    // Part 1: the bridge script that Pharos puts in the report, run on the report's own body.
    const posted: Array<Record<string, unknown>> = [];
    const parentDesc = Object.getOwnPropertyDescriptor(window, 'parent');
    Object.defineProperty(window, 'parent', {
      value: { postMessage: (m: Record<string, unknown>) => posted.push(m) },
      configurable: true,
    });
    try {
      const body = new DOMParser().parseFromString(doc.html!, 'text/html').body.innerHTML;
      document.body.innerHTML = body;
      new Function(bridgeOf(doc.html!, doc.title))();
      const term = document.querySelectorAll('[data-explain]')[1] as HTMLElement;
      const click = new MouseEvent('click', { bubbles: true, cancelable: true });
      Object.defineProperty(click, 'isTrusted', { value: true });
      term.dispatchEvent(click);
      const pop = document.querySelector('.pharos-term-pop') as HTMLElement | null;
      expect(pop).not.toBeNull();
      expect(pop!.querySelector('.pharos-term-body')!.textContent).toBe(term.getAttribute('data-tip'));
      expect(pop!.querySelector('.pharos-term-ask')).toBeNull();
      expect(pop!.querySelectorAll('button')).toHaveLength(1); // only the close button
    } finally {
      if (parentDesc) Object.defineProperty(window, 'parent', parentDesc);
      document.body.innerHTML = '';
    }
    expect(posted.some((m) => m.type === 'pharos:explain-term')).toBe(false);

    // Part 2: even if a report sends the old message, Pharos opens no request box and saves nothing.
    window.localStorage.setItem('pharos-v2-hide-samples', '0');
    renderApp(`/projects/prj_permit/docs/${doc.id}`);
    const before = latest.requests.length;
    const { send, ownerClicksIn } = frameOf(doc.title);
    ownerClicksIn();
    send({ type: 'pharos:explain-term', term: 'permit filing packet lock', fromClick: true });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(latest.requests.length).toBe(before);
  });
});

describe('Sample fill-in report', () => {
  const doc = INITIAL_WORKSPACE.documents.find((d) => d.id === 'doc_prm_checklist')!;

  it('renders its fields in the report and saves answers in sample mode without the server', async () => {
    expect(doc.html).toBe(normalizeVisualReportHtml(sampleFillInReportHtml, doc.title));
    const fetchMock = vi.fn(async () => {
      throw new Error('sample mode must not call the server');
    });
    vi.stubGlobal('fetch', fetchMock);
    window.localStorage.setItem('pharos-v2-hide-samples', '0');
    renderApp(`/projects/prj_permit/docs/${doc.id}`);
    const { iframe, frameWindow, send, ownerClicksIn } = frameOf(doc.title);

    // Fields render: the frame's page holds every fill-in field, the report's own script and the bridge
    const shown = new DOMParser().parseFromString(iframe.getAttribute('srcdoc') ?? '', 'text/html');
    const fields = new Set(
      [...shown.querySelectorAll('[data-field]')].map((el) => el.getAttribute('data-field')),
    );
    expect(fields.size).toBeGreaterThanOrEqual(15);
    for (const key of ['site_plan_done', 'site_plan_note', 'hoa_status', 'filing_method', 'target_filing_date']) {
      expect(fields.has(key)).toBe(true);
    }
    expect(shown.querySelector('script[data-pharos-bridge="1"]')).toBeTruthy();
    expect(shown.querySelectorAll('script').length).toBeGreaterThanOrEqual(2);

    // Saving: the owner ticks and types in the report
    ownerClicksIn();
    send({
      type: 'pharos:fields',
      values: { site_plan_done: true, site_plan_note: 'Sheet A2', hoa_status: 'approved' },
    });
    await waitFor(() => expect(screen.getByRole('status', { name: 'Saved' })).toBeTruthy());
    const saved = latest.documents.find((d) => d.id === doc.id)!.fieldValues!;
    expect(saved['site_plan_done']?.value).toBe(true);
    expect(saved['site_plan_note']?.value).toBe('Sheet A2');
    expect(saved['hoa_status']?.updatedBy).toBe('owner');
    expect(fetchMock).not.toHaveBeenCalled();

    // Opening it again fills the saved answers back in
    send({ type: 'pharos:fields-request' });
    expect(frameWindow.postMessage).toHaveBeenCalledWith(
      {
        type: 'pharos:fields-values',
        values: { site_plan_done: true, site_plan_note: 'Sheet A2', hoa_status: 'approved' },
      },
      '*',
    );
  });
});

describe('Report by its address in live mode', () => {
  it('opens /projects/<p>/docs/<id> straight from the address, loading the workspace from the server', async () => {
    // Tests normally skip loading from the server; pretend to be a real run so the live path runs.
    vi.stubEnv('MODE', 'development');
    const live: WorkspaceData = structuredClone(INITIAL_WORKSPACE);
    live.projects = live.projects.map((p) => ({ ...p, isSample: false }));
    live.documents = [
      ...live.documents,
      {
        ...live.documents.find((d) => d.id === 'doc_prm_escrow')!,
        id: 'doc_live_only',
        title: 'Only On The Server',
        pinned: false,
      },
    ];
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        calls.push(`${init?.method ?? 'GET'} ${url}`);
        if (url === '/api/workspace') {
          return new Response(JSON.stringify(live), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
      }),
    );
    class FakeEventSource {
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onmessage: (() => void) | null = null;
      addEventListener() {}
      removeEventListener() {}
      close() {}
    }
    vi.stubGlobal('EventSource', FakeEventSource);

    quietFrames();
    const view = render(
      <WorkspaceProvider>
        <MemoryRouter initialEntries={['/projects/prj_permit/docs/doc_live_only']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    const iframe = (await screen.findByTitle('Only On The Server')) as HTMLIFrameElement;
    // Served by the server's own report address, as in live use
    expect(iframe.getAttribute('src')).toMatch(/^\/reports\/doc_live_only\?h=/);
    expect(calls).toContain('GET /api/workspace');
    // Leaving the report tells the server it was read: proof the page runs in live mode
    view.unmount();
    expect(calls).toContain('POST /api/documents/doc_live_only/seen');
  });
});
