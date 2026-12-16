import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import {
  computeChangesSince,
  normalizeVisualReportHtml,
  type WorkspaceData,
} from '@pharos/schema';
import { isViewerSrc } from './components/ImageViewer';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { WorkspaceProvider, useWorkspace } from './state/workspace';

function extractBridgeScript(html: string): string {
  const normalized = normalizeVisualReportHtml(html, 'Bridge Test');
  const match = normalized.match(
    /<script\b[^>]*data-pharos-bridge="1"[^>]*>([\s\S]*?)<\/script>/i,
  );
  if (!match) throw new Error('Expected injected Pharos bridge script');
  return match[1]!;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.localStorage.clear();
  delete (window as { __pharosBridgeReady?: boolean }).__pharosBridgeReady;
  document.body.innerHTML = '';
  const happyDom = (
    window as {
      happyDOM?: {
        settings?: {
          disableIframePageLoading?: boolean;
          handleDisabledFileLoadingAsSuccess?: boolean;
        };
      };
    }
  ).happyDOM;
  if (happyDom?.settings) {
    happyDom.settings.disableIframePageLoading = false;
    happyDom.settings.handleDisabledFileLoadingAsSuccess = false;
  }
});

describe('Report forms bridge script', () => {
  it('requests and fills saved values on load, posts changed marked fields with debounce/immediate timing, ignores unmarked inputs, and enforces limits', () => {
    vi.useFakeTimers();

    const posted: unknown[] = [];
    const fakeParent = {
      postMessage: vi.fn((msg: unknown) => {
        posted.push(msg);
      }),
    };
    const origParentDesc = Object.getOwnPropertyDescriptor(window, 'parent');
    Object.defineProperty(window, 'parent', { value: fakeParent, configurable: true });

    try {
      const reportBody = `
        <section>
          <h1>Checklist</h1>
          <input id="f-text" type="text" data-field="site_plan_note" />
          <input id="f-date" type="date" data-field="target_date" />
          <input id="f-check" type="checkbox" data-field="site_plan_done" />
          <input id="f-radio-a" type="radio" name="method" data-field="filing_method" value="online" />
          <input id="f-radio-b" type="radio" name="method" data-field="filing_method" value="counter" />
          <select id="f-select" data-field="hoa_status">
            <option value="waiting">Waiting</option>
            <option value="approved">Approved</option>
          </select>
          <textarea id="f-area" data-field="extra_notes"></textarea>

          <input id="unmarked-text" type="text" />
          <input id="unmarked-check" type="checkbox" />
          <input id="bad-key" type="text" data-field="bad key!" />
          <input id="unsupported-type" type="password" data-field="secret_pw" />
        </section>
      `;
      document.body.innerHTML = reportBody;

      const scriptCode = extractBridgeScript(reportBody);
      new Function(scriptCode)();

      // 1. On load, bridge requests saved values from the parent page
      expect(posted).toContainEqual({ type: 'pharos:fields-request' });
      posted.length = 0;

      // 2. Parent replies with saved values -> bridge fills all field types without echoing pharos:fields back
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            type: 'pharos:fields-values',
            values: {
              site_plan_note: 'Sheet A2',
              target_date: '2026-12-20',
              site_plan_done: true,
              filing_method: 'counter',
              hoa_status: 'approved',
              extra_notes: 'Include stamped beam sheet.',
            },
          },
        }),
      );

      expect((document.getElementById('f-text') as HTMLInputElement).value).toBe('Sheet A2');
      expect((document.getElementById('f-date') as HTMLInputElement).value).toBe('2026-12-20');
      expect((document.getElementById('f-check') as HTMLInputElement).checked).toBe(true);
      expect((document.getElementById('f-radio-a') as HTMLInputElement).checked).toBe(false);
      expect((document.getElementById('f-radio-b') as HTMLInputElement).checked).toBe(true);
      expect((document.getElementById('f-select') as HTMLSelectElement).value).toBe('approved');
      expect((document.getElementById('f-area') as HTMLTextAreaElement).value).toBe(
        'Include stamped beam sheet.',
      );

      vi.advanceTimersByTime(1000);
      expect(
        posted.filter((m) => (m as { type?: string })?.type === 'pharos:fields'),
      ).toHaveLength(0);

      // 3. Checkbox, radio, and select post immediately (no 600 ms wait)
      const checkEl = document.getElementById('f-check') as HTMLInputElement;
      checkEl.checked = false;
      checkEl.dispatchEvent(new Event('change', { bubbles: true }));
      expect(posted).toContainEqual({
        type: 'pharos:fields',
        values: { site_plan_done: false },
      });
      posted.length = 0;

      const radioA = document.getElementById('f-radio-a') as HTMLInputElement;
      radioA.checked = true;
      radioA.dispatchEvent(new Event('change', { bubbles: true }));
      expect(posted).toContainEqual({
        type: 'pharos:fields',
        values: { filing_method: 'online' },
      });
      posted.length = 0;

      const selectEl = document.getElementById('f-select') as HTMLSelectElement;
      selectEl.value = 'waiting';
      selectEl.dispatchEvent(new Event('change', { bubbles: true }));
      expect(posted).toContainEqual({
        type: 'pharos:fields',
        values: { hoa_status: 'waiting' },
      });
      posted.length = 0;

      // 4. Text, date, and textarea are debounced 600 ms and strings are capped at 4000 chars
      const textEl = document.getElementById('f-text') as HTMLInputElement;
      textEl.value = 'z'.repeat(4500);
      textEl.dispatchEvent(new Event('input', { bubbles: true }));

      const dateEl = document.getElementById('f-date') as HTMLInputElement;
      dateEl.value = '2026-12-28';
      dateEl.dispatchEvent(new Event('change', { bubbles: true }));

      vi.advanceTimersByTime(599);
      expect(
        posted.filter((m) => (m as { type?: string })?.type === 'pharos:fields'),
      ).toHaveLength(0);

      vi.advanceTimersByTime(1);
      const debouncedMsgs = posted.filter(
        (m) => (m as { type?: string })?.type === 'pharos:fields',
      ) as Array<{ type: string; values: Record<string, string | boolean> }>;
      expect(debouncedMsgs).toHaveLength(1);
      expect(debouncedMsgs[0]!.values.site_plan_note).toBe('z'.repeat(4000));
      expect(debouncedMsgs[0]!.values.target_date).toBe('2026-12-28');
      posted.length = 0;

      // 5. Non-marked inputs, invalid data-field keys, and unsupported input types are never posted
      const unmarkedText = document.getElementById('unmarked-text') as HTMLInputElement;
      unmarkedText.value = 'Should never post';
      unmarkedText.dispatchEvent(new Event('input', { bubbles: true }));
      unmarkedText.dispatchEvent(new Event('change', { bubbles: true }));

      const unmarkedCheck = document.getElementById('unmarked-check') as HTMLInputElement;
      unmarkedCheck.checked = true;
      unmarkedCheck.dispatchEvent(new Event('change', { bubbles: true }));

      const badKeyInput = document.getElementById('bad-key') as HTMLInputElement;
      badKeyInput.value = 'Invalid key';
      badKeyInput.dispatchEvent(new Event('input', { bubbles: true }));

      const pwInput = document.getElementById('unsupported-type') as HTMLInputElement;
      pwInput.value = 'hunter2';
      pwInput.dispatchEvent(new Event('input', { bubbles: true }));

      vi.advanceTimersByTime(1000);
      expect(
        posted.filter((m) => (m as { type?: string })?.type === 'pharos:fields'),
      ).toHaveLength(0);

      // 6. Max 100 keys limit enforced: inputs beyond the 100th distinct valid key are not posted
      const container = document.createElement('div');
      for (let i = 0; i < 105; i++) {
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.setAttribute('data-field', `extra_${i}`);
        inp.id = `extra-${i}`;
        container.appendChild(inp);
      }
      document.body.appendChild(container);

      for (let i = 0; i < 105; i++) {
        const inp = document.getElementById(`extra-${i}`) as HTMLInputElement;
        inp.value = `val-${i}`;
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      }
      vi.advanceTimersByTime(600);
      const limitMsgs = posted.filter(
        (m) => (m as { type?: string })?.type === 'pharos:fields',
      ) as Array<{ type: string; values: Record<string, string | boolean> }>;
      expect(limitMsgs).toHaveLength(1);
      // 6 original fields exist ahead of extra_0..extra_104, so only 94 of extra_* fit in the 100-field budget
      expect(Object.keys(limitMsgs[0]!.values).length).toBeLessThanOrEqual(100);
      expect(limitMsgs[0]!.values.extra_104).toBeUndefined();
    } finally {
      if (origParentDesc) {
        Object.defineProperty(window, 'parent', origParentDesc);
      }
    }
  });
});

describe('Report forms app integration', () => {
  function makeFormWorkspace(): WorkspaceData {
    return {
      ...INITIAL_WORKSPACE,
      projects: INITIAL_WORKSPACE.projects.map((p) =>
        p.id === 'prj_permit' ? { ...p, lastViewedAt: '2026-12-07T10:00:00.000Z' } : p,
      ),
      documents: INITIAL_WORKSPACE.documents.map((d) =>
        d.id === 'doc_prm_escrow'
          ? {
              ...d,
              updatedAt: '2026-12-07T09:00:00.000Z',
              fieldValues: {
                site_plan_done: {
                  value: true,
                  updatedAt: '2026-12-07T09:00:00.000Z',
                  updatedBy: 'claude',
                },
                site_plan_note: {
                  value: 'Sheet A1',
                  updatedAt: '2026-12-07T09:00:00.000Z',
                  updatedBy: 'claude',
                },
              },
            }
          : d,
      ),
    };
  }

  function renderReportReader(initialData: WorkspaceData) {
    const happyDom = (
      window as {
        happyDOM?: {
          settings?: {
            disableIframePageLoading?: boolean;
          };
        };
      }
    ).happyDOM;
    if (happyDom?.settings) {
      happyDom.settings.disableIframePageLoading = true;
    }

    let latestData: WorkspaceData = initialData;
    function Observer() {
      const { data } = useWorkspace();
      latestData = data;
      return null;
    }

    const view = render(
      <WorkspaceProvider initialData={initialData} initialConnectionMode="server">
        <MemoryRouter initialEntries={['/projects/prj_permit/docs/doc_prm_escrow']}>
          <Observer />
          <Routes>
            <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    const iframe = screen.getByTitle('Escrow & Permit Readiness') as HTMLIFrameElement;
    const postMessageSpy = vi.fn();
    const frameWindow = { postMessage: postMessageSpy } as unknown as Window;
    Object.defineProperty(iframe, 'contentWindow', { value: frameWindow, configurable: true });

    return { view, iframe, frameWindow, postMessageSpy, getData: () => latestData };
  }

  it('ignores fields messages from another window, answers fields-request, calls PUT /api/documents/:id/fields on valid messages, and shows fading saved check', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/documents/doc_prm_escrow/fields' && init?.method === 'PUT') {
        const parsed = JSON.parse(String(init.body)) as {
          values: Record<string, string | boolean>;
        };
        const now = '2026-12-08T15:30:00.000Z';
        return new Response(
          JSON.stringify({
            documentId: 'doc_prm_escrow',
            fieldValues: {
              site_plan_done: { value: true, updatedAt: '2026-12-07T09:00:00.000Z', updatedBy: 'claude' },
              ...Object.fromEntries(
                Object.entries(parsed.values).map(([k, v]) => [
                  k,
                  { value: v, updatedAt: now, updatedBy: 'owner' },
                ]),
              ),
            },
            updatedAt: now,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { frameWindow, postMessageSpy, getData } = renderReportReader(makeFormWorkspace());

    // 1. Message from ANOTHER window must be ignored
    const otherWindow = {} as Window;
    const rogueEvent = new MessageEvent('message', {
      data: { type: 'pharos:fields', values: { site_plan_note: 'Spoofed' } },
    });
    Object.defineProperty(rogueEvent, 'source', { value: otherWindow });
    fireEvent(window, rogueEvent);
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. Invalid payload from the real iframe (bad key or oversize value) must also be ignored
    const badKeyEvent = new MessageEvent('message', {
      data: { type: 'pharos:fields', values: { 'bad key': 'nope' } },
    });
    Object.defineProperty(badKeyEvent, 'source', { value: frameWindow });
    fireEvent(window, badKeyEvent);

    const oversizeEvent = new MessageEvent('message', {
      data: { type: 'pharos:fields', values: { site_plan_note: 'x'.repeat(4001) } },
    });
    Object.defineProperty(oversizeEvent, 'source', { value: frameWindow });
    fireEvent(window, oversizeEvent);
    expect(fetchMock).not.toHaveBeenCalled();

    // 3. pharos:fields-request from the iframe replies with saved field values
    const reqEvent = new MessageEvent('message', {
      data: { type: 'pharos:fields-request' },
    });
    Object.defineProperty(reqEvent, 'source', { value: frameWindow });
    fireEvent(window, reqEvent);
    expect(postMessageSpy).toHaveBeenCalledWith(
      {
        type: 'pharos:fields-values',
        values: { site_plan_done: true, site_plan_note: 'Sheet A1' },
      },
      '*',
    );

    // 4a. A valid message the report's own script sends while the owner is NOT in the frame is ignored
    const unattendedEvent = new MessageEvent('message', {
      data: { type: 'pharos:fields', values: { site_plan_note: 'Typed by the report itself' } },
    });
    Object.defineProperty(unattendedEvent, 'source', { value: frameWindow });
    fireEvent(window, unattendedEvent);
    expect(
      fetchMock.mock.calls.some(([u, opts]) => String(u).endsWith('/fields') && opts?.method === 'PUT'),
    ).toBe(false);

    // 4b. The owner clicks into the report (focus moves into the frame), then a valid message saves
    const frameEl = document.querySelector('iframe') as HTMLIFrameElement;
    frameEl.tabIndex = 0;
    frameEl.focus();
    fireEvent(window, new Event('blur'));
    const validEvent = new MessageEvent('message', {
      data: {
        type: 'pharos:fields',
        values: { site_plan_note: 'Updated Sheet A2', filing_method: 'online' },
      },
    });
    Object.defineProperty(validEvent, 'source', { value: frameWindow });
    fireEvent(window, validEvent);

    await waitFor(() => {
      const savedMark = screen.getByRole('status', { name: 'Saved' });
      expect(savedMark.getAttribute('title')).toBe('Saved');
      expect(savedMark.textContent?.trim()).toBe('');
    });

    const putCall = fetchMock.mock.calls.find(
      ([u, opts]) => u === '/api/documents/doc_prm_escrow/fields' && opts?.method === 'PUT',
    );
    expect(putCall).toBeTruthy();
    expect(JSON.parse(String(putCall?.[1]?.body))).toEqual({
      values: { site_plan_note: 'Updated Sheet A2', filing_method: 'online' },
    });

    // The saved check fades and clears cleanly
    await waitFor(
      () => {
        expect(screen.queryByRole('status', { name: 'Saved' })).toBeNull();
      },
      { timeout: 3500 },
    );

    // 5. Updating fields bumps document updatedAt past project.lastViewedAt -> existing changed-since rule flags the project
    const updatedData = getData();
    const project = updatedData.projects.find((p) => p.id === 'prj_permit')!;
    const changes = computeChangesSince({
      lastViewedAt: project.lastViewedAt,
      documents: updatedData.documents.filter((d) => d.projectId === 'prj_permit'),
      items: [],
      decisions: [],
    });
    expect(changes.hasUnseen).toBe(true);
    expect(changes.updatedDocuments.map((d) => d.id)).toContain('doc_prm_escrow');
  });

  it('shows a red error mark when saving fails and retries unsaved values on the next change', async () => {
    let attempt = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/documents/doc_prm_escrow/fields' && init?.method === 'PUT') {
        attempt += 1;
        if (attempt === 1) {
          return new Response(JSON.stringify({ error: 'Temporary failure' }), { status: 500 });
        }
        const parsed = JSON.parse(String(init.body)) as {
          values: Record<string, string | boolean>;
        };
        return new Response(
          JSON.stringify({
            documentId: 'doc_prm_escrow',
            fieldValues: Object.fromEntries(
              Object.entries(parsed.values).map(([k, v]) => [
                k,
                { value: v, updatedAt: '2026-12-08T15:35:00.000Z', updatedBy: 'owner' },
              ]),
            ),
            updatedAt: '2026-12-08T15:35:00.000Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { frameWindow } = renderReportReader(makeFormWorkspace());
    // The owner clicks into the report first, so its answers count.
    const frameEl = document.querySelector('iframe') as HTMLIFrameElement;
    frameEl.tabIndex = 0;
    frameEl.focus();
    fireEvent(window, new Event('blur'));

    // First change fails -> red mark with tooltip appears
    const ev1 = new MessageEvent('message', {
      data: { type: 'pharos:fields', values: { site_plan_note: 'First unsaved edit' } },
    });
    Object.defineProperty(ev1, 'source', { value: frameWindow });
    fireEvent(window, ev1);

    await waitFor(() => {
      const errMark = screen.getByRole('status', { name: /Could not save/i });
      expect(errMark.getAttribute('title')).toMatch(/Could not save/i);
      expect(errMark.getAttribute('data-field-save-status')).toBe('error');
    });

    // Next change retries BOTH the previously failed key AND the new key
    const ev2 = new MessageEvent('message', {
      data: { type: 'pharos:fields', values: { filing_method: 'counter' } },
    });
    Object.defineProperty(ev2, 'source', { value: frameWindow });
    fireEvent(window, ev2);

    await waitFor(() => {
      expect(screen.getByRole('status', { name: 'Saved' })).toBeTruthy();
    });

    const putCalls = fetchMock.mock.calls.filter(
      ([u, opts]) => u === '/api/documents/doc_prm_escrow/fields' && opts?.method === 'PUT',
    );
    expect(putCalls).toHaveLength(2);
    expect(JSON.parse(String(putCalls[1]?.[1]?.body))).toEqual({
      values: {
        site_plan_note: 'First unsaved edit',
        filing_method: 'counter',
      },
    });
  });
});

describe('Report picture zoom bridge', () => {
  it('posts pharos:open-image with the clicked picture and the report\'s other pictures, skipping linked ones', () => {
    const posted: unknown[] = [];
    const origParentDesc = Object.getOwnPropertyDescriptor(window, 'parent');
    Object.defineProperty(window, 'parent', {
      value: { postMessage: (msg: unknown) => posted.push(msg) },
      configurable: true,
    });
    try {
      const a = 'data:image/png;base64,AAAA';
      const b = 'data:image/jpeg;base64,BBBB';
      const body = `
        <section>
          <img id="i1" src="${a}" alt="First screen" />
          <a href="#x"><img id="linked" src="data:image/png;base64,CCCC" alt="Linked" /></a>
          <img id="i2" src="${b}" alt="Second screen" />
          <img id="remote" src="https://example.com/x.png" alt="Remote" />
        </section>`;
      document.body.innerHTML = body;
      new Function(extractBridgeScript(body))();
      posted.length = 0;

      fireEvent.click(document.getElementById('i2')!);
      const msg = posted.find(
        (m) => (m as { type?: string }).type === 'pharos:open-image',
      ) as { src: string; alt: string; index: number; images: { src: string; alt: string }[] };
      expect(msg).toBeTruthy();
      expect(msg.src).toBe(b);
      expect(msg.alt).toBe('Second screen');
      expect(msg.index).toBe(1);
      expect(msg.images).toEqual([
        { src: a, alt: 'First screen' },
        { src: b, alt: 'Second screen' },
      ]);

      // A picture inside a link, or one from the web, opens nothing
      posted.length = 0;
      fireEvent.click(document.getElementById('linked')!);
      fireEvent.click(document.getElementById('remote')!);
      expect(posted.filter((m) => (m as { type?: string }).type === 'pharos:open-image')).toHaveLength(0);
    } finally {
      if (origParentDesc) Object.defineProperty(window, 'parent', origParentDesc);
    }
  });

  it('opens same-origin /api/files/<id>/content report images (including signed ?mt= tokens) and rejects traversal/external URLs', () => {
    const posted: unknown[] = [];
    const origParentDesc = Object.getOwnPropertyDescriptor(window, 'parent');
    Object.defineProperty(window, 'parent', {
      value: { postMessage: (msg: unknown) => posted.push(msg) },
      configurable: true,
    });
    try {
      const f1 = '/api/files/file_952bd43d/content';
      const f2 = '/api/files/file_c6afb531/content?mt=1797000000.abcdef123456';
      const badTraversal = '/api/files/../secret/content';
      const body = `
        <section>
          <figure class="shot"><img id="f1" src="${f1}" alt="Concept A Bridge" /></figure>
          <figure class="shot"><img id="f2" src="${f2}" alt="Concept A Deck" /></figure>
          <img id="bad" src="${badTraversal}" alt="Bad path" />
        </section>`;
      document.body.innerHTML = body;
      new Function(extractBridgeScript(body))();
      posted.length = 0;

      fireEvent.click(document.getElementById('f2')!);
      const msg = posted.find(
        (m) => (m as { type?: string }).type === 'pharos:open-image',
      ) as { src: string; alt: string; index: number; images: { src: string; alt: string }[] };
      expect(msg).toBeTruthy();
      expect(msg.src).toBe(f2);
      expect(msg.index).toBe(1);
      expect(msg.images).toEqual([
        { src: f1, alt: 'Concept A Bridge' },
        { src: f2, alt: 'Concept A Deck' },
      ]);

      expect(isViewerSrc(f1)).toBe(true);
      expect(isViewerSrc(f2)).toBe(true);
      expect(isViewerSrc(badTraversal)).toBe(false);
      expect(isViewerSrc('https://example.com/api/files/file_1/content')).toBe(false);
      expect(isViewerSrc('//evil.example/api/files/file_1/content')).toBe(false);
      expect(isViewerSrc('/api/backup')).toBe(false);

      posted.length = 0;
      fireEvent.click(document.getElementById('bad')!);
      expect(posted.filter((m) => (m as { type?: string }).type === 'pharos:open-image')).toHaveLength(0);
    } finally {
      if (origParentDesc) Object.defineProperty(window, 'parent', origParentDesc);
    }
  });
});

describe('Report answers that could not be saved', () => {
  const KEY = 'pharos-v2-report-fields-pending:doc_prm_escrow';

  function renderReader() {
    const happyDom = (
      window as { happyDOM?: { settings?: { disableIframePageLoading?: boolean } } }
    ).happyDOM;
    if (happyDom?.settings) happyDom.settings.disableIframePageLoading = true;
    render(
      <WorkspaceProvider initialData={INITIAL_WORKSPACE} initialConnectionMode="server">
        <MemoryRouter initialEntries={['/projects/prj_permit/docs/doc_prm_escrow']}>
          <Routes>
            <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    const iframe = screen.getByTitle('Escrow & Permit Readiness') as HTMLIFrameElement;
    const postMessageSpy = vi.fn();
    const frameWindow = { postMessage: postMessageSpy } as unknown as Window;
    Object.defineProperty(iframe, 'contentWindow', { value: frameWindow, configurable: true });
    const send = (data: unknown) => {
      const ev = new MessageEvent('message', { data });
      Object.defineProperty(ev, 'source', { value: frameWindow });
      fireEvent(window, ev);
    };
    const ownerClicksIn = () => {
      iframe.tabIndex = 0;
      iframe.focus();
      fireEvent(window, new Event('blur'));
    };
    return { send, ownerClicksIn, postMessageSpy };
  }

  function fieldsServer(failFirst: number) {
    let attempt = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/documents/doc_prm_escrow/fields' && init?.method === 'PUT') {
        attempt += 1;
        if (attempt <= failFirst) throw new TypeError('Failed to fetch');
        const parsed = JSON.parse(String(init.body)) as { values: Record<string, string | boolean> };
        return new Response(
          JSON.stringify({
            documentId: 'doc_prm_escrow',
            fieldValues: Object.fromEntries(
              Object.entries(parsed.values).map(([k, v]) => [
                k,
                { value: v, updatedAt: '2026-12-08T15:40:00.000Z', updatedBy: 'owner' },
              ]),
            ),
            updatedAt: '2026-12-08T15:40:00.000Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const puts = () =>
      fetchMock.mock.calls.filter(
        ([u, opts]) => u === '/api/documents/doc_prm_escrow/fields' && opts?.method === 'PUT',
      );
    return { puts };
  }

  it('keeps unsaved answers in the browser, sends them again every 10 seconds until saved, then clears them', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { puts } = fieldsServer(2);
    const { send, ownerClicksIn } = renderReader();
    ownerClicksIn();
    send({ type: 'pharos:fields', values: { site_plan_note: 'Typed offline' } });

    await waitFor(() => {
      expect(screen.getByRole('status', { name: /Could not save/ })).toBeTruthy();
    });
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual({
      site_plan_note: 'Typed offline',
    });
    expect(puts()).toHaveLength(1);

    // Still failing after 10 s: kept
    vi.advanceTimersByTime(10_000);
    await waitFor(() => expect(puts()).toHaveLength(2));
    await waitFor(() => {
      expect(screen.getByRole('status', { name: /Could not save/ })).toBeTruthy();
    });
    expect(window.localStorage.getItem(KEY)).not.toBeNull();

    // Saved on the next try: cleared
    vi.advanceTimersByTime(10_000);
    await waitFor(() => expect(puts()).toHaveLength(3));
    await waitFor(() => expect(screen.getByRole('status', { name: 'Saved' })).toBeTruthy());
    expect(JSON.parse(String(puts()[2]![1]!.body))).toEqual({
      values: { site_plan_note: 'Typed offline' },
    });
    expect(window.localStorage.getItem(KEY)).toBeNull();

    // Nothing left to send: no more tries
    vi.advanceTimersByTime(30_000);
    expect(puts()).toHaveLength(3);
  });

  it('sends unsaved answers again when the connection comes back', async () => {
    const { puts } = fieldsServer(1);
    const { send, ownerClicksIn } = renderReader();
    ownerClicksIn();
    send({ type: 'pharos:fields', values: { filing_method: 'counter' } });
    await waitFor(() => {
      expect(screen.getByRole('status', { name: /Could not save/ })).toBeTruthy();
    });
    expect(window.localStorage.getItem(KEY)).not.toBeNull();

    fireEvent(window, new Event('online'));
    await waitFor(() => expect(screen.getByRole('status', { name: 'Saved' })).toBeTruthy());
    expect(puts()).toHaveLength(2);
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it('puts answers still unsaved back into the report when it is opened again, and saves them', async () => {
    window.localStorage.setItem(KEY, JSON.stringify({ site_plan_note: 'From last visit' }));
    const { puts } = fieldsServer(1);
    const { send, postMessageSpy } = renderReader();

    // The first try on opening fails: the answer stays and is shown in the report
    await waitFor(() => expect(puts()).toHaveLength(1));
    send({ type: 'pharos:fields-request' });
    const reply = postMessageSpy.mock.calls.find(
      ([m]) => (m as { type?: string }).type === 'pharos:fields-values',
    )?.[0] as { values: Record<string, unknown> };
    expect(reply.values['site_plan_note']).toBe('From last visit');
    expect(window.localStorage.getItem(KEY)).not.toBeNull();

    fireEvent(window, new Event('online'));
    await waitFor(() => expect(puts()).toHaveLength(2));
    await waitFor(() => expect(window.localStorage.getItem(KEY)).toBeNull());
  });
});
