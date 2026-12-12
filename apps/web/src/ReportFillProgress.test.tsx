import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Window as HappyDomWindow } from 'happy-dom';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeVisualReportHtml, type WorkspaceData } from '@pharos/schema';
import { App } from './App';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { countAnswered, hashHtml, saveCountedFields } from './lib/reportFields';
import { FIELD_SCROLL_OFFSET_PX, TOC_SCROLL_OFFSET_PX, parseReportSections } from './lib/reportToc';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.history.pushState({}, '', '/');
});

type SectionsMsg = {
  type?: string;
  sections?: Array<{
    title: string;
    top: number;
    fields?: { total: number; answered: number; openTop?: number; openKey?: string };
  }>;
  fields?: { total: number; answered: number; keys: string[] };
};

/**
 * Runs the real injected bridge on a made-up questionnaire inside a happy-dom window.
 * `setup` runs before the bridge, like the report's own script would.
 */
function startBridge(bodyHtml: string, setup?: (win: HappyDomWindow) => void) {
  const normalized = normalizeVisualReportHtml(`<body>${bodyHtml}</body>`, 'Fill-in test');
  const match = normalized.match(/<script\b[^>]*data-pharos-bridge="1"[^>]*>([\s\S]*?)<\/script>/i);
  expect(match).toBeTruthy();
  const win = new HappyDomWindow();
  win.document.body.innerHTML = bodyHtml;
  setup?.(win);
  const posted: SectionsMsg[] = [];
  const fakeParent = { postMessage: (msg: unknown) => posted.push(msg as SectionsMsg) };
  Object.defineProperty(win, 'parent', { value: fakeParent, configurable: true });
  const runner = new Function('window', 'document', 'setTimeout', 'clearTimeout', match![1]!);
  runner(win, win.document, setTimeout, clearTimeout);
  win.dispatchEvent(new win.Event('load'));
  vi.advanceTimersByTime(200);
  const latest = () => posted.filter((m) => m.type === 'pharos:sections').at(-1)!;
  return { win, posted, latest, fakeParent };
}

/** happy-dom's own element and event types, seen as the page's. */
function pick(win: HappyDomWindow, selector: string): HTMLInputElement {
  return win.document.querySelector(selector) as unknown as HTMLInputElement;
}

function fire(win: HappyDomWindow, el: HTMLElement, type: string) {
  el.dispatchEvent(new win.Event(type, { bubbles: true }) as unknown as Event);
}

const QUESTIONNAIRE = `
  <section data-section="About you">
    <input type="text" data-field="full_name" />
    <input type="text" data-field="city" />
    <textarea data-field="notes"></textarea>
    <label><input type="radio" name="moved" data-field="moved" value="Yes" /> Yes</label>
    <label><input type="radio" name="moved" data-field="moved" value="No" /> No</label>
    <label><input type="radio" name="moved" data-field="moved" value="Unsure" /> Unsure</label>
    <div id="moved-follow-up" hidden>
      <input type="text" data-field="moved_detail" />
    </div>
    <details><summary>Already on file</summary><input type="text" data-field="on_file" /></details>
    <input type="text" data-field="locked" disabled />
  </section>
  <section data-section="Nothing to fill">
    <p>Read only</p>
  </section>
`;

/** The report's own script: "Yes" shows the follow-up question. */
function showFollowUpOnYes(win: HappyDomWindow) {
  win.document.addEventListener('change', (ev) => {
    const el = ev.target as unknown as HTMLInputElement;
    if (el.getAttribute('data-field') !== 'moved') return;
    const box = win.document.getElementById('moved-follow-up')!;
    if (el.value === 'Yes' && el.checked) box.removeAttribute('hidden');
    else box.setAttribute('hidden', '');
  });
}

describe('Fill-in progress in the report bridge', () => {
  it('counts a radio group once and leaves out hidden, closed and disabled fields; "Yes" brings the follow-up in', () => {
    vi.useFakeTimers();
    try {
      const { win, latest } = startBridge(QUESTIONNAIRE, showFollowUpOnYes);
      try {
        const first = latest();
        expect(first.sections![0]!.fields).toMatchObject({ total: 4, answered: 0 });
        expect(first.sections![0]!.fields!.openKey).toBe('full_name');
        // A section without fields carries no count, so it shows no sign
        expect(first.sections![1]).toEqual({ title: 'Nothing to fill', top: expect.any(Number) });
        expect(first.fields).toEqual({
          total: 4,
          answered: 0,
          keys: ['full_name', 'city', 'notes', 'moved'],
        });

        // Answer "Yes": the follow-up shows up and is counted
        const yes = pick(win, 'input[value="Yes"]');
        yes.checked = true;
        fire(win, yes, 'change');
        vi.advanceTimersByTime(200);
        const afterYes = latest();
        expect(afterYes.sections![0]!.fields).toMatchObject({ total: 5, answered: 1 });
        expect(afterYes.fields!.keys).toContain('moved_detail');

        // Text answers count once they hold something other than spaces
        const name = pick(win, '[data-field="full_name"]');
        name.value = '   ';
        fire(win, name, 'input');
        vi.advanceTimersByTime(200);
        expect(latest().sections![0]!.fields!.answered).toBe(1);
        name.value = 'A. Sample';
        fire(win, name, 'input');
        vi.advanceTimersByTime(200);
        expect(latest().sections![0]!.fields).toMatchObject({ total: 5, answered: 2, openKey: 'city' });

        // "No" hides the follow-up again: it no longer counts
        const no = pick(win, 'input[value="No"]');
        no.checked = true;
        fire(win, no, 'change');
        vi.advanceTimersByTime(200);
        expect(latest().sections![0]!.fields).toMatchObject({ total: 4, answered: 2 });
      } finally {
        win.close();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('recounts when saved answers arrive, and outlines a field only when Pharos asks', () => {
    vi.useFakeTimers();
    try {
      const { win, latest, fakeParent } = startBridge(QUESTIONNAIRE, showFollowUpOnYes);
      try {
        win.dispatchEvent(
          new win.MessageEvent('message', {
            data: { type: 'pharos:fields-values', values: { full_name: 'A', city: 'B', notes: 'C', moved: 'No' } },
          }),
        );
        vi.advanceTimersByTime(200);
        expect(latest().sections![0]!.fields).toEqual({ total: 4, answered: 4 });
        expect(latest().fields).toMatchObject({ total: 4, answered: 4 });

        const city = pick(win, '[data-field="city"]');
        // A message that does not come from Pharos is ignored
        win.dispatchEvent(
          new win.MessageEvent('message', { data: { type: 'pharos:outline-field', key: 'city' } }),
        );
        expect(city.style.outline).toBe('');
        // From Pharos: outlined briefly, then back to how it was
        const fromPharos = new win.MessageEvent('message', {
          data: { type: 'pharos:outline-field', key: 'city' },
        });
        Object.defineProperty(fromPharos, 'source', { value: fakeParent });
        win.dispatchEvent(fromPharos);
        expect(city.style.outline).toMatch(/2px/);
        vi.advanceTimersByTime(2500);
        expect(city.style.outline).toBe('');
      } finally {
        win.close();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('a report without fields sends sections exactly as before', () => {
    vi.useFakeTimers();
    try {
      const { win, latest } = startBridge(
        '<section data-section="One">Text</section><section data-section="Two">More</section>',
      );
      try {
        const msg = latest();
        expect(msg).toEqual({
          type: 'pharos:sections',
          sections: [
            { title: 'One', top: 0 },
            { title: 'Two', top: 0 },
          ],
        });
      } finally {
        win.close();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Fill-in progress in the table of contents', () => {
  function openReport(search = '') {
    window.history.pushState({}, '', `/projects/prj_permit/docs/doc_prm_escrow${search}`);
    const view = render(<App />);
    const iframe = screen.getByTitle('Escrow & Permit Readiness') as HTMLIFrameElement;
    const postMessage = vi.fn();
    const frameWindow = { postMessage } as unknown as Window;
    Object.defineProperty(iframe, 'contentWindow', { value: frameWindow, configurable: true });
    iframe.getBoundingClientRect = () =>
      ({ top: 120, bottom: 2120, left: 0, right: 800, width: 800, height: 2000, x: 0, y: 120, toJSON: () => ({}) }) as DOMRect;
    const post = (data: unknown) => {
      const event = new MessageEvent('message', { data });
      Object.defineProperty(event, 'source', { value: frameWindow });
      fireEvent(window, event);
    };
    return { view, post, postMessage };
  }

  it('shows a tick, a partial ring and an empty ring with counts in the tooltip, the overall line, and jumps to what is left', () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const { post, postMessage } = openReport();
    post({
      type: 'pharos:sections',
      sections: [
        { title: 'Company', top: 200, fields: { total: 20, answered: 20 } },
        { title: 'Principal', top: 900, fields: { total: 20, answered: 12, openTop: 1180, openKey: 'p_phone' } },
        { title: 'Spouse', top: 1700, fields: { total: 10, answered: 0, openTop: 1760, openKey: 's_name' } },
        { title: 'Notes', top: 2400 },
      ],
      fields: { total: 50, answered: 32, keys: Array.from({ length: 50 }, (_, i) => `k${i}`) },
    });

    const nav = screen.getByRole('navigation', { name: 'Sections' });
    const marks = [...nav.querySelectorAll<HTMLElement>('[data-fill-mark]')];
    expect(marks.map((m) => [m.dataset['fillMark'], m.getAttribute('title')])).toEqual([
      ['done', '20 of 20 answered'],
      ['partial', '12 of 20 answered'],
      ['empty', '0 of 10 answered'],
    ]);

    const overall = within(nav).getByRole('progressbar', { name: '32 of 50 answered' });
    expect(overall.getAttribute('title')).toBe('answered');
    expect(overall.textContent).toContain('32 / 50');

    // An unfinished section: scroll to its first unanswered field and ask the report to outline it
    const buttons = within(nav).getAllByRole('button');
    fireEvent.click(buttons[1]!);
    expect(postMessage).toHaveBeenCalledWith({ type: 'pharos:outline-field', key: 'p_phone' }, '*');
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 120 + 1180 - FIELD_SCROLL_OFFSET_PX, behavior: 'smooth' });

    // A finished section scrolls to its start and asks for nothing
    postMessage.mockClear();
    fireEvent.click(buttons[0]!);
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'pharos:outline-field' }), '*');
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 120 + 200 - TOC_SCROLL_OFFSET_PX, behavior: 'smooth' });

    // The narrow-screen menu shows the same signs and overall line
    fireEvent.click(screen.getByRole('button', { name: /Jump to section/i }));
    const menu = screen.getByRole('menu', { name: 'Jump to section' });
    expect([...menu.querySelectorAll<HTMLElement>('[data-fill-mark]')].map((m) => m.dataset['fillMark'])).toEqual([
      'done',
      'partial',
      'empty',
    ]);
    expect(within(menu).getByRole('progressbar', { name: '32 of 50 answered' })).toBeTruthy();
    fireEvent.click(within(menu).getAllByRole('menuitem')[2]!);
    expect(postMessage).toHaveBeenCalledWith({ type: 'pharos:outline-field', key: 's_name' }, '*');

    // The counted names are kept for the Library card
    const stored = JSON.parse(window.localStorage.getItem('pharos-v2-report-fields-counted:doc_prm_escrow')!);
    expect(stored.keys).toHaveLength(50);
  });

  it('a link to a section still lands at its start, without outlining a field', () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const { post, postMessage } = openReport('?section=Principal');
    post({
      type: 'pharos:sections',
      sections: [
        { title: 'Company', top: 200, fields: { total: 2, answered: 2 } },
        { title: 'Principal', top: 900, fields: { total: 4, answered: 1, openTop: 1180, openKey: 'p_phone' } },
      ],
      fields: { total: 6, answered: 3, keys: ['a', 'b', 'c', 'd', 'e', 'f'] },
    });
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 120 + 900 - TOC_SCROLL_OFFSET_PX, behavior: 'smooth' });
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'pharos:outline-field' }), '*');
  });

  it('a report without fields shows no rings, no overall line and the same entries as before', () => {
    const { post } = openReport();
    post({
      type: 'pharos:sections',
      sections: [
        { title: 'Two renewals', top: 200 },
        { title: 'Runway', top: 640 },
      ],
    });
    const nav = screen.getByRole('navigation', { name: 'Sections' });
    expect(nav.querySelector('[data-fill-mark]')).toBeNull();
    expect(nav.querySelector('[data-fill-overall]')).toBeNull();
    for (const button of within(nav).getAllByRole('button')) {
      // Number and title only
      expect(button.children).toHaveLength(2);
    }
    expect(window.localStorage.getItem('pharos-v2-report-fields-counted:doc_prm_escrow')).toBeNull();
  });

  it('drops malformed counts but keeps the section', () => {
    expect(
      parseReportSections([
        { title: 'A', top: 1, fields: { total: 3, answered: 5 } },
        { title: 'B', top: 2, fields: { total: 2.5, answered: 1 } },
        { title: 'C', top: 3, fields: { total: 2, answered: 1, openTop: 9, openKey: 'bad key!' } },
      ]),
    ).toEqual([
      { title: 'A', top: 1 },
      { title: 'B', top: 2 },
      { title: 'C', top: 3, fields: { total: 2, answered: 1 } },
    ]);
  });
});

describe('Fill-in progress on the Library card', () => {
  function checklistWorkspace(): WorkspaceData {
    return {
      ...INITIAL_WORKSPACE,
      documents: INITIAL_WORKSPACE.documents.map((d) =>
        d.id === 'doc_prm_checklist'
          ? {
              ...d,
              fieldValues: {
                a: { value: 'filled', updatedAt: '2026-12-06', updatedBy: 'owner' },
                b: { value: false, updatedAt: '2026-12-06', updatedBy: 'owner' },
                c: { value: '  ', updatedAt: '2026-12-06', updatedBy: 'owner' },
                hidden_extra: { value: 'kept but not counted', updatedAt: '2026-12-06', updatedBy: 'owner' },
              },
            }
          : d,
      ),
    };
  }

  it('shows the same ring with "answered / total" once the report has counted its fields', () => {
    const data = checklistWorkspace();
    const doc = data.documents.find((d) => d.id === 'doc_prm_checklist')!;
    expect(countAnswered(['a', 'b', 'c', 'd'], doc.fieldValues)).toBe(2);

    const renderLibrary = () =>
      render(
        <WorkspaceProvider initialData={data} initialConnectionMode="offline">
          <MemoryRouter initialEntries={['/projects/prj_permit/docs']}>
            <Routes>
              <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
            </Routes>
          </MemoryRouter>
        </WorkspaceProvider>,
      );

    // Never opened in this browser: no ring
    const first = renderLibrary();
    expect(first.container.querySelector('[data-library-fill]')).toBeNull();
    first.unmount();

    saveCountedFields(doc.id, hashHtml(doc.html), ['a', 'b', 'c', 'd']);
    const second = renderLibrary();
    const fill = second.container.querySelector<HTMLElement>('[data-library-fill="doc_prm_checklist"]')!;
    expect(fill).toBeTruthy();
    // Plain numbers in the list, no ring; the words are in the tooltip
    expect(fill.textContent).toBe('2 / 4');
    expect(fill.querySelector('[data-fill-mark]')).toBeNull();
    expect(fill.getAttribute('title')).toBe('2 of 4 answered');
    // Reports without fields show nothing
    expect(second.container.querySelectorAll('[data-library-fill]')).toHaveLength(1);
    second.unmount();

    // The report's HTML changed since it was counted: no stale ring
    saveCountedFields(doc.id, 'old-version', ['a']);
    const third = renderLibrary();
    expect(third.container.querySelector('[data-library-fill]')).toBeNull();
  });
});
