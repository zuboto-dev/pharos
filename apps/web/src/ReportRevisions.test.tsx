import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Window as HappyDomWindow } from 'happy-dom';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeReportRevisionDiff,
  normalizeVisualReportHtml,
  type DocumentDiffResponse,
  type DocumentRevisionsResponse,
  type WorkspaceData,
} from '@pharos/schema';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { isReportChanged, libraryReportMark } from './lib/changes';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  const happyDom = (
    window as { happyDOM?: { settings?: { disableIframePageLoading?: boolean } } }
  ).happyDOM;
  if (happyDom?.settings) {
    happyDom.settings.disableIframePageLoading = false;
  }
});

describe('Report bridge visual revision highlights (pharos:highlight-changes)', () => {
  function runBridgeHighlightScenario(v1Body: string, v2Body: string) {
    const diff = computeReportRevisionDiff(`<body>${v1Body}</body>`, `<body>${v2Body}</body>`, {
      fromRevision: 1,
      toRevision: 2,
    });
    const normalized = normalizeVisualReportHtml(`<body>${v2Body}</body>`, 'Highlight Test');
    const scriptMatch = normalized.match(
      /<script\b[^>]*data-pharos-bridge="1"[^>]*>([\s\S]*?)<\/script>/i,
    );
    expect(scriptMatch).toBeTruthy();
    const bridgeCode = scriptMatch![1]!;

    const win = new HappyDomWindow();
    const posted: Array<Record<string, unknown>> = [];
    win.document.body.innerHTML = v2Body;

    const fakeParent = {
      postMessage: (msg: unknown) => {
        posted.push(msg as Record<string, unknown>);
      },
    };
    Object.defineProperty(win, 'parent', { value: fakeParent, configurable: true });

    const runner = new Function('window', 'document', 'setTimeout', 'clearTimeout', bridgeCode);
    runner(win, win.document, setTimeout, clearTimeout);

    const dispatchFrom = (source: unknown, data: unknown) => {
      const ev = new win.MessageEvent('message', { data });
      Object.defineProperty(ev, 'source', { value: source });
      win.dispatchEvent(ev);
    };

    return { win, diff, posted, fakeParent, dispatchFrom };
  }

  it('highlights changed blocks, added sections, keeps h2 TOC titles pure, opens closed <details> on pulse, ignores non-parent, and cleans up on disable', () => {
    vi.useFakeTimers();
    const v1 = `<main class="page pharos-editorial">
      <h1>Quarterly Brief</h1>
      <p class="lead">Old lead sentence.</p>
      <div class="kpis">
        <div class="kpi"><div class="val">80%</div><div class="lab">Coverage</div></div>
        <div class="kpi"><div class="val">3</div><div class="lab">Risks</div></div>
      </div>
      <section data-section="Overview">
        <h2>Overview</h2>
        <p id="p-same">Unchanged baseline paragraph.</p>
        <p id="p-edit">Original status text.</p>
        <table>
          <tr id="tr-same"><td>Latency</td><td>18ms</td></tr>
          <tr id="tr-edit"><td>Errors</td><td>1.4%</td></tr>
        </table>
        <details id="det-notes">
          <summary>Notes</summary>
          <p id="p-det">Old hidden note.</p>
        </details>
      </section>
    </main>`;

    const v2 = `<main class="page pharos-editorial">
      <h1>Quarterly Brief</h1>
      <p class="lead">Updated lead sentence.</p>
      <div class="kpis">
        <div class="kpi"><div class="val">80%</div><div class="lab">Coverage</div></div>
        <div class="kpi"><div class="val">0</div><div class="lab">Risks</div></div>
      </div>
      <section data-section="Overview">
        <h2>Overview</h2>
        <p id="p-same">Unchanged baseline paragraph.</p>
        <p id="p-edit">Freshly updated status text.</p>
        <table>
          <tr id="tr-same"><td>Latency</td><td>18ms</td></tr>
          <tr id="tr-edit"><td>Errors</td><td>0.1%</td></tr>
        </table>
        <details id="det-notes">
          <summary>Notes</summary>
          <p id="p-det">New detail note inside collapsible.</p>
        </details>
      </section>
      <section data-section="Rollout">
        <h2>Rollout</h2>
        <p>Staging first, then production.</p>
      </section>
    </main>`;

    const { win, diff, posted, fakeParent, dispatchFrom } = runBridgeHighlightScenario(v1, v2);
    try {
      // Untrusted sender is ignored
      dispatchFrom({ other: true }, {
        type: 'pharos:highlight-changes',
        enabled: true,
        introChanged: diff.introChanged,
        introChangedBlockFingerprints: diff.introChangedBlockFingerprints,
        introChangedFigureIndices: diff.introChangedFigureIndices,
        introChangedSvgIndices: diff.introChangedSvgIndices,
        sections: diff.sections,
      });
      expect(win.document.querySelectorAll('[data-pharos-change]').length).toBe(0);

      // Trusted parent activates highlights
      dispatchFrom(fakeParent, {
        type: 'pharos:highlight-changes',
        enabled: true,
        introChanged: diff.introChanged,
        introChangedBlockFingerprints: diff.introChangedBlockFingerprints,
        introChangedFigureIndices: diff.introChangedFigureIndices,
        introChangedSvgIndices: diff.introChangedSvgIndices,
        sections: diff.sections,
      });

      // Exact changed blocks highlighted, unchanged blocks untouched
      expect(win.document.querySelector('.lead')?.getAttribute('data-pharos-block-change')).toBe('1');
      const kpis = [...win.document.querySelectorAll('.kpi')];
      expect(kpis[0]?.hasAttribute('data-pharos-block-change')).toBe(false);
      expect(kpis[1]?.getAttribute('data-pharos-block-change')).toBe('1');
      expect(win.document.getElementById('p-same')?.hasAttribute('data-pharos-block-change')).toBe(false);
      expect(win.document.getElementById('p-edit')?.getAttribute('data-pharos-block-change')).toBe('1');
      expect(win.document.getElementById('tr-same')?.hasAttribute('data-pharos-block-change')).toBe(false);
      expect(win.document.getElementById('tr-edit')?.getAttribute('data-pharos-block-change')).toBe('1');
      expect(win.document.getElementById('p-det')?.getAttribute('data-pharos-block-change')).toBe('1');
      expect(win.document.getElementById('det-notes')?.getAttribute('data-pharos-change-inside')).toBe('1');

      // Section containers & non-intrusive overlay badges (zero section DOM child mutations)
      const overviewSec = win.document.querySelector('[data-section="Overview"]')!;
      const rolloutSec = win.document.querySelector('[data-section="Rollout"]')!;
      expect(overviewSec.getAttribute('data-pharos-change')).toBe('modified');
      expect(rolloutSec.getAttribute('data-pharos-change')).toBe('added');
      expect(overviewSec.querySelector('[data-pharos-change-badge]')).toBeNull();
      expect(
        win.document.querySelector('[data-pharos-change-overlay] [data-pharos-change-badge-section="Overview"]')?.textContent,
      ).toBe('Updated');
      expect(
        win.document.querySelector('[data-pharos-change-overlay] [data-pharos-change-badge-section="Rollout"]')?.textContent,
      ).toBe('New');

      // Posted change targets for Jump-to-change (intro + 2 sections)
      const targetMsgs = posted.filter((m) => m.type === 'pharos:change-targets');
      expect(targetMsgs.length).toBeGreaterThanOrEqual(1);
      const targets = targetMsgs[targetMsgs.length - 1]!.targets as Array<{ key: string }>;
      expect(targets.map((t) => t.key)).toEqual(['intro', 'sec:0', 'sec:1']);

      // Pulse target marks element briefly and clears cleanly
      dispatchFrom(fakeParent, { type: 'pharos:pulse-change', key: 'sec:1' });
      expect(rolloutSec.getAttribute('data-pharos-change-pulse')).toBe('1');
      vi.advanceTimersByTime(2000);
      expect(rolloutSec.hasAttribute('data-pharos-change-pulse')).toBe(false);

      // Disabling removes every badge and highlight attribute cleanly
      dispatchFrom(fakeParent, { type: 'pharos:highlight-changes', enabled: false });
      expect(win.document.querySelectorAll('[data-pharos-change]').length).toBe(0);
      expect(win.document.querySelectorAll('[data-pharos-block-change]').length).toBe(0);
      expect(win.document.querySelectorAll('[data-pharos-change-badge]').length).toBe(0);
      expect(win.document.querySelectorAll('[data-pharos-change-inside]').length).toBe(0);
    } finally {
      win.close();
      vi.useRealTimers();
    }
  });

  it('keeps h2 fallback TOC titles clean even after badges are appended inside <h2>', () => {
    vi.useFakeTimers();
    const v1 = `<h2>Summary</h2><p>Old text.</p><h2>Details</h2><p>Same text.</p>`;
    const v2 = `<h2>Summary</h2><p>New text.</p><h2>Details</h2><p>Same text.</p>`;
    const { win, diff, posted, fakeParent, dispatchFrom } = runBridgeHighlightScenario(v1, v2);
    try {
      dispatchFrom(fakeParent, {
        type: 'pharos:highlight-changes',
        enabled: true,
        introChanged: diff.introChanged,
        introChangedBlockFingerprints: diff.introChangedBlockFingerprints,
        introChangedFigureIndices: diff.introChangedFigureIndices,
        introChangedSvgIndices: diff.introChangedSvgIndices,
        sections: diff.sections,
      });
      vi.advanceTimersByTime(200);
      const secMsgs = posted.filter((m) => m.type === 'pharos:sections');
      expect(secMsgs.length).toBeGreaterThanOrEqual(1);
      const latest = secMsgs[secMsgs.length - 1]!.sections as Array<{ title: string }>;
      expect(latest.map((s) => s.title)).toEqual(['Summary', 'Details']);
    } finally {
      win.close();
      vi.useRealTimers();
    }
  });

  it('highlights trailing prose, duplicate-paragraph occurrence only, nested-SVG table row, and CSS-hidden shifted sections accurately (P1 #2, P2 #4/#5/#6/#12)', () => {
    vi.useFakeTimers();
    const v1 = `<main>
      <style>.hide-me{display:none}</style>
      <section class="hide-me" data-section="Hidden Draft"><p>Hidden</p></section>
      <section data-section="Metrics">
        <h2>Metrics</h2>
        <p id="dup-1">Approved.</p>
        <table>
          <tr id="svg-row"><td><svg><text>IconLabel</text></svg>Latency</td><td>40ms</td></tr>
        </table>
      </section>
      <p id="trail">Launch on Friday.</p>
    </main>`;
    const v2 = `<main>
      <style>.hide-me{display:none}</style>
      <section class="hide-me" data-section="Hidden Draft"><p>Hidden</p></section>
      <section data-section="Metrics">
        <h2>Metrics</h2>
        <p id="dup-1">Approved.</p>
        <p id="dup-2">Approved.</p>
        <table>
          <tr id="svg-row"><td><svg><text>IconLabel</text></svg>Latency</td><td>12ms</td></tr>
        </table>
      </section>
      <p id="trail">Launch postponed to Monday.</p>
    </main>`;

    const { win, diff, posted, fakeParent, dispatchFrom } = runBridgeHighlightScenario(v1, v2);
    try {
      // Simulate CSS-hidden first section in computed style AND change that hidden section in diff
      // to verify strict titleKey matching never leaks a hidden section's change onto visible Metrics
      const hiddenSec = win.document.querySelector('.hide-me')!;
      const origGetComputedStyle = win.getComputedStyle.bind(win);
      win.getComputedStyle = ((el: Parameters<typeof origGetComputedStyle>[0]) => {
        if (el === (hiddenSec as unknown as Parameters<typeof origGetComputedStyle>[0])) {
          return { display: 'none', visibility: 'visible' } as ReturnType<typeof origGetComputedStyle>;
        }
        return origGetComputedStyle(el);
      }) as typeof win.getComputedStyle;

      dispatchFrom(fakeParent, {
        type: 'pharos:highlight-changes',
        enabled: true,
        introChanged: diff.introChanged,
        introChangedBlockFingerprints: diff.introChangedBlockFingerprints,
        introChangedFigureIndices: diff.introChangedFigureIndices,
        introChangedSvgIndices: diff.introChangedSvgIndices,
        sections: [
          {
            sectionIndex: 0,
            titleKey: 'hidden draft',
            title: 'Hidden Draft',
            kind: 'added',
            changedBlockFingerprints: [],
            changedFigureIndices: [],
            changedSvgIndices: [],
          },
          ...diff.sections,
        ],
      });

      // Metrics matched via titleKey despite CSS-hidden preceding section, AND Hidden Draft's 'added'
      // status did NOT leak onto visible index 0 (Metrics stays 'modified', not overwritten to 'added')!
      const metricsSec = win.document.querySelector('[data-section="Metrics"]')!;
      expect(metricsSec.getAttribute('data-pharos-change')).toBe('modified');
      // Only the newly added 2nd duplicate paragraph is highlighted (NOT the unchanged 1st copy)
      expect(win.document.getElementById('dup-1')?.hasAttribute('data-pharos-block-change')).toBe(false);
      expect(win.document.getElementById('dup-2')?.getAttribute('data-pharos-block-change')).toBe('1');
      // Modified table row containing an inline labeled <svg> STILL matches!
      expect(win.document.getElementById('svg-row')?.getAttribute('data-pharos-block-change')).toBe('1');
      // Trailing paragraph outside named containers is highlighted!
      expect(win.document.getElementById('trail')?.getAttribute('data-pharos-block-change')).toBe('1');

      // pharos:flush-fields responds with pharos:fields-flushed(seq)
      dispatchFrom(fakeParent, { type: 'pharos:flush-fields', seq: 7 });
      expect(
        posted.some((m) => m.type === 'pharos:fields-flushed' && m.seq === 7),
      ).toBe(true);
    } finally {
      win.close();
      vi.useRealTimers();
    }
  });
});

describe('ReportReaderPage "What changed" bar, TOC marks & read-only historical revisions', () => {
  function makeWorkspace(opts: { revisionNumber: number; lastViewedRevision?: number }): WorkspaceData {
    return {
      projects: [
        {
          id: 'prj_rev',
          name: 'Product Core',
          slug: 'product-core',
          category: 'Product',
          summary: 'Core roadmap',
          goal: 'Ship v0.4',
          status: 'on_track',
          accent: 'blue',
          currentStageId: null,
          isSample: false,
          updatedAt: '2026-12-14T10:00:00.000Z',
        },
      ],
      stages: [],
      items: [],
      documents: [
        {
          id: 'doc_rev_1',
          projectId: 'prj_rev',
          folder: 'Briefs',
          topic: 'Briefs',
          title: 'Architecture Review',
          kind: 'report',
          summary: 'Review of v0.4 architecture',
          takeaway: 'Latency cut in half; rollout section added.',
          certainty: 'confirmed',
          html: '',
          htmlOmitted: true,
          htmlHash: 'h_v2',
          sectionTitles: ['Overview', 'Rollout Plan'],
          sourceFileIds: [],
          qualityWarnings: [],
          pinned: false,
          revisionNumber: opts.revisionNumber,
          ...(opts.lastViewedRevision !== undefined
            ? { lastViewedRevision: opts.lastViewedRevision }
            : {}),
          lastContentUpdatedAt: '2026-12-14T10:00:00.000Z',
          updatedAt: '2026-12-14T10:00:00.000Z',
        },
      ],
      requests: [],
      decisions: [],
      files: [],
    };
  }

  function mockServerFetch(opts: {
    revisionNumber: number;
    lastViewedRevision?: number;
    diffOverrides?: Partial<DocumentDiffResponse['diff']>;
  }) {
    const ws = makeWorkspace(opts);
    const revResponse: DocumentRevisionsResponse = {
      documentId: 'doc_rev_1',
      currentRevision: opts.revisionNumber,
      lastViewedRevision: opts.lastViewedRevision ?? null,
      revisions: [
        {
          revisionNumber: 2,
          title: 'Architecture Review',
          summary: 'Review v2',
          takeaway: 'Latency cut in half; rollout section added.',
          htmlHash: 'h_v2',
          createdAt: '2026-12-14T10:00:00.000Z',
          isCurrent: true,
        },
        {
          revisionNumber: 1,
          title: 'Architecture Review',
          summary: 'Review v1',
          takeaway: 'Initial architecture draft.',
          htmlHash: 'h_v1',
          createdAt: '2026-12-12T10:00:00.000Z',
        },
      ],
    };
    const diffResponse: DocumentDiffResponse = {
      documentId: 'doc_rev_1',
      currentRevision: opts.revisionNumber,
      lastViewedRevision: opts.lastViewedRevision ?? null,
      diff: {
        fromRevision: 1,
        toRevision: 2,
        fromUpdatedAt: '2026-12-12T10:00:00.000Z',
        toUpdatedAt: '2026-12-14T10:00:00.000Z',
        hasChanges: true,
        titleChanged: false,
        takeawayChanged: true,
        boardChanged: false,
        previousTakeaway: 'Initial architecture draft.',
        currentTakeaway: 'Latency cut in half; rollout section added.',
        introChanged: false,
        introChangedBlockCount: 0,
        introRemovedBlockCount: 0,
        introChangedBlockFingerprints: [],
        introChangedFigureIndices: [],
        introChangedSvgIndices: [],
        addedSections: 1,
        modifiedSections: 1,
        removedSections: [],
        sections: [
          {
            sectionIndex: 0,
            titleKey: 'overview',
            title: 'Overview',
            kind: 'modified',
            changedBlockCount: 1,
            removedBlockCount: 0,
            changedBlockFingerprints: ['12-abc#0'],
            changedFigureIndices: [],
            changedSvgIndices: [],
            preview: 'Latency cut in half.',
          },
          {
            sectionIndex: 1,
            titleKey: 'rollout plan',
            title: 'Rollout Plan',
            kind: 'added',
            changedBlockCount: 2,
            removedBlockCount: 0,
            changedBlockFingerprints: [],
            changedFigureIndices: [],
            changedSvgIndices: [],
            preview: 'Deploy to staging first.',
          },
        ],
        ...(opts.diffOverrides ?? {}),
      },
    };

    const fieldPutCalls: string[] = [];
    const seenPayloads: Array<unknown> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('/api/health')) {
        return new Response(JSON.stringify({ ok: true, version: '0.3.0', toolCount: 7 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('/api/workspace')) {
        return new Response(JSON.stringify(ws), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.startsWith('/api/agent-connection')) {
        return new Response(JSON.stringify({ lastConnectedAt: null, client: null }), { status: 200 });
      }
      if (url === '/api/documents/doc_rev_1/revisions') {
        return new Response(JSON.stringify(revResponse), { status: 200 });
      }
      if (url.startsWith('/api/documents/doc_rev_1/diff')) {
        return new Response(JSON.stringify(diffResponse), { status: 200 });
      }
      if (url === '/api/documents/doc_rev_1/seen') {
        seenPayloads.push(init?.body ? JSON.parse(String(init.body)) : null);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url === '/api/documents/doc_rev_1/fields' && init?.method === 'PUT') {
        fieldPutCalls.push(url);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url === '/api/documents/doc_rev_1') {
        return new Response(JSON.stringify({ document: ws.documents[0] }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    return { ws, fetchSpy, fieldPutCalls, seenPayloads };
  }

  function renderReader(ws: WorkspaceData) {
    const happyDom = (
      window as { happyDOM?: { settings?: { disableIframePageLoading?: boolean } } }
    ).happyDOM;
    if (happyDom?.settings) {
      happyDom.settings.disableIframePageLoading = true;
    }
    return render(
      <WorkspaceProvider initialData={ws} initialConnectionMode="server">
        <MemoryRouter initialEntries={['/projects/prj_rev/docs/doc_rev_1']}>
          <Routes>
            <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
  }

  it('auto-opens What changed bar on unseen revision, marks TOC sections, cycles Jump to change, and views read-only historical snapshot', async () => {
    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const { ws, fieldPutCalls, seenPayloads } = mockServerFetch({ revisionNumber: 2, lastViewedRevision: 1 });
    const view = renderReader(ws);

    // Auto-opens "Updated since your last read" bar
    const bar = await screen.findByLabelText('What changed in this report');
    expect(bar.textContent).toContain('Updated since your last read');
    expect(bar.textContent).toContain('1 new section');
    expect(bar.textContent).toContain('1 updated section');
    expect(bar.textContent).toContain('Takeaway updated:');

    const iframe = screen.getByTitle('Architecture Review') as HTMLIFrameElement;
    // Live iframe URL is version-bound to rev=2
    expect(iframe.getAttribute('src')).toBe('/reports/doc_rev_1?rev=2&h=h_v2');

    const sentToIframe: unknown[] = [];
    const fakeFrameWin = {
      postMessage: (msg: unknown) => sentToIframe.push(msg),
    } as unknown as Window;
    Object.defineProperty(iframe, 'contentWindow', { value: fakeFrameWin, configurable: true });
    iframe.getBoundingClientRect = () =>
      ({ top: 120, bottom: 1620, left: 0, right: 800, width: 800, height: 1500, x: 0, y: 120, toJSON: () => ({}) }) as DOMRect;

    fireEvent.load(iframe);

    // Bridge posts sections + change targets
    const postFromIframe = (data: unknown) => {
      const ev = new MessageEvent('message', { data });
      Object.defineProperty(ev, 'source', { value: fakeFrameWin });
      fireEvent(window, ev);
    };
    postFromIframe({
      type: 'pharos:sections',
      sections: [
        { title: 'Overview', top: 180 },
        { title: 'Rollout Plan', top: 640 },
      ],
    });
    postFromIframe({
      type: 'pharos:change-targets',
      targets: [
        { key: 'sec:0', label: 'Overview', kind: 'modified', sectionIndex: 0, top: 210 },
        { key: 'sec:1', label: 'Rollout Plan', kind: 'added', sectionIndex: 1, top: 640 },
      ],
    });

    // Highlights stay OFF by default when first opening an updated report (calm reading surface)
    const toggleBtn = within(bar).getByRole('button', { name: 'Highlight updates' });
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');
    expect(
      sentToIframe.some(
        (m) =>
          (m as { type?: string; enabled?: boolean }).type === 'pharos:highlight-changes' &&
          (m as { enabled?: boolean }).enabled === true,
      ),
    ).toBe(false);
    const toc = screen.getByRole('navigation', { name: 'Sections' });
    expect(within(toc).queryByTitle('Updated section')).toBeNull();
    expect(within(toc).queryByTitle('New section')).toBeNull();

    // Toggling "Highlight updates" turns on iframe highlights and sticky TOC markers on demand
    fireEvent.click(toggleBtn);
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => {
      expect(
        sentToIframe.some(
          (m) =>
            (m as { type?: string; enabled?: boolean }).type === 'pharos:highlight-changes' &&
            (m as { enabled?: boolean }).enabled === true,
        ),
      ).toBe(true);
    });
    expect(within(toc).getByTitle('Updated section')).toBeTruthy();
    expect(within(toc).getByTitle('New section')).toBeTruthy();

    // Jump to change cycles 1/2 -> 2/2, announces destination in live region, and sends pharos:pulse-change
    const jumpBtn = screen.getByRole('button', { name: /Jump to change/i });
    fireEvent.click(jumpBtn);
    expect(scrollToSpy).toHaveBeenCalled();
    expect(
      sentToIframe.some(
        (m) => (m as { type?: string; key?: string }).type === 'pharos:pulse-change' &&
          (m as { key?: string }).key === 'sec:0',
      ),
    ).toBe(true);
    expect(screen.getByRole('button', { name: /Next change/i }).textContent).toContain('1/2');
    expect(within(bar).getByRole('status').textContent).toContain('Overview');

    // Switch to read-only v1 snapshot via dropdown (reply immediately to pharos:flush-fields)
    const origPostMessage = fakeFrameWin.postMessage;
    fakeFrameWin.postMessage = ((msg: unknown) => {
      origPostMessage(msg);
      const rec = msg as { type?: string; seq?: number };
      if (rec?.type === 'pharos:flush-fields') {
        postFromIframe({ type: 'pharos:fields-flushed', seq: rec.seq });
      }
    }) as Window['postMessage'];
    const revSelect = screen.getByLabelText('Compare or open revision');
    fireEvent.change(revSelect, { target: { value: 'view:1' } });
    const snapshotBar = await screen.findByLabelText('Historical report snapshot');
    expect(snapshotBar.textContent).toContain('Viewing v1');
    expect(snapshotBar.textContent).toContain('Read-only snapshot');

    const v1Iframe = screen.getByTitle('Architecture Review') as HTMLIFrameElement;
    expect(v1Iframe.getAttribute('src')).toBe('/reports/doc_rev_1/revisions/1');

    // Interactive form saves from a read-only snapshot are strictly ignored
    const v1Win = { postMessage: () => {} } as unknown as Window;
    Object.defineProperty(v1Iframe, 'contentWindow', { value: v1Win, configurable: true });
    Object.defineProperty(document, 'activeElement', { value: v1Iframe, configurable: true });
    const fieldEv = new MessageEvent('message', {
      data: { type: 'pharos:fields', values: { note: 'should not save' } },
    });
    Object.defineProperty(fieldEv, 'source', { value: v1Win });
    fireEvent(window, fieldEv);
    expect(fieldPutCalls).toHaveLength(0);

    // Back to latest restores version-bound latest src
    fireEvent.click(screen.getByRole('button', { name: /Back to latest/i }));
    await waitFor(() => {
      expect(screen.getByTitle('Architecture Review').getAttribute('src')).toBe(
        '/reports/doc_rev_1?rev=2&h=h_v2',
      );
    });

    // Unmounting acknowledges the displayed live revision (2) on /seen
    view.unmount();
    expect(seenPayloads).toContainEqual({ revisionNumber: 2 });
  });

  it('stays closed when owner already read latest revision and reopens via TopBar v2 button', async () => {
    const { ws, seenPayloads } = mockServerFetch({ revisionNumber: 2, lastViewedRevision: 2 });
    const view = renderReader(ws);

    const versionBtn = await screen.findByRole('button', { name: /v2/i });
    expect(screen.queryByLabelText('What changed in this report')).toBeNull();

    // Clicking v2 opens the bar on demand with highlights still off until explicitly toggled
    fireEvent.click(versionBtn);
    const bar = await screen.findByLabelText('What changed in this report');
    expect(bar.textContent).toContain('Changes from v1 to v2');
    await waitFor(() => {
      expect(
        within(bar).getByRole('button', { name: 'Highlight updates' }).getAttribute('aria-pressed'),
      ).toBe('false');
    });

    // Leaving before the versioned iframe ever finished loading does NOT send /seen (P1 #1)
    view.unmount();
    expect(seenPayloads).toHaveLength(0);
  });

  it('keeps Jump to change working on intro-only updates when highlights start off, and enables highlights on jump', async () => {
    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const { ws } = mockServerFetch({
      revisionNumber: 2,
      lastViewedRevision: 1,
      diffOverrides: {
        addedSections: 0,
        modifiedSections: 0,
        removedSections: [],
        introChanged: true,
        introChangedBlockCount: 1,
        sections: [],
      },
    });
    renderReader(ws);

    const bar = await screen.findByLabelText('What changed in this report');
    const toggleBtn = within(bar).getByRole('button', { name: 'Highlight updates' });
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');

    // Jump to change is still available for intro-only updates even while highlights are off
    const jumpBtn = within(bar).getByRole('button', { name: /Jump to change/i });
    const iframe = screen.getByTitle('Architecture Review') as HTMLIFrameElement;
    const sentToIframe: unknown[] = [];
    const fakeFrameWin = {
      postMessage: (msg: unknown) => sentToIframe.push(msg),
    } as unknown as Window;
    Object.defineProperty(iframe, 'contentWindow', { value: fakeFrameWin, configurable: true });
    iframe.getBoundingClientRect = () =>
      ({ top: 120, bottom: 1620, left: 0, right: 800, width: 800, height: 1500, x: 0, y: 120, toJSON: () => ({}) }) as DOMRect;
    fireEvent.load(iframe);

    fireEvent.click(jumpBtn);
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');

    // When iframe returns authoritative targets after enabling highlights, pending jump scrolls & pulses intro
    const ev = new MessageEvent('message', {
      data: {
        type: 'pharos:change-targets',
        targets: [{ key: 'intro', label: 'Updated content', kind: 'modified', sectionIndex: -1, top: 44 }],
      },
    });
    Object.defineProperty(ev, 'source', { value: fakeFrameWin });
    fireEvent(window, ev);

    expect(scrollToSpy).toHaveBeenCalled();
    expect(
      sentToIframe.some(
        (m) =>
          (m as { type?: string; key?: string }).type === 'pharos:pulse-change' &&
          (m as { key?: string }).key === 'intro',
      ),
    ).toBe(true);
  });

  it('keeps revision-aware Library and project changed markers active when an unseen revision exists', () => {
    const ws = makeWorkspace({ revisionNumber: 3, lastViewedRevision: 2 });
    const doc = {
      ...ws.documents[0]!,
      // Even if a timestamp were equal or newer, lastViewedRevision < revisionNumber MUST keep it marked changed
      lastViewedAt: '2026-12-14T10:05:00.000Z',
      updatedAt: '2026-12-14T10:00:00.000Z',
    };
    expect(isReportChanged(doc, ws.projects[0])).toBe(true);
    expect(libraryReportMark(doc)).toBe('changed');
  });
});
