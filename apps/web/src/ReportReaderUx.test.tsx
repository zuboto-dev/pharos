import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  type NavigateFunction,
} from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { WorkspaceProvider } from './state/workspace';

/**
 * The report reader: a copy-link button, long Connected groups folded to their first rows, and
 * linked tasks opened in a drawer over the report instead of leaving it.
 */

let lastLocation = '';
let goTo: NavigateFunction | null = null;
function Probe() {
  const loc = useLocation();
  lastLocation = `${loc.pathname}${loc.search}`;
  goTo = useNavigate();
  return null;
}

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const originalExec = Object.getOwnPropertyDescriptor(document, 'execCommand');

afterEach(() => {
  cleanup();
  lastLocation = '';
  goTo = null;
  window.localStorage.clear();
  vi.useRealTimers();
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else delete (navigator as { clipboard?: unknown }).clipboard;
  if (originalExec) Object.defineProperty(document, 'execCommand', originalExec);
  else delete (document as { execCommand?: unknown }).execCommand;
});

function renderAt(entry: string, data: WorkspaceData) {
  return render(
    <WorkspaceProvider initialData={data}>
      <MemoryRouter initialEntries={[entry]}>
        <Probe />
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

/** The sample workspace; the escrow report gets three more sources and a task a review note. */
function uxData(): WorkspaceData {
  const data = structuredClone(INITIAL_WORKSPACE);
  const base = data.files.find((f) => f.id === 'file_prm_escrow')!;
  for (const n of [1, 2, 3]) {
    data.files.push({
      ...structuredClone(base),
      id: `file_prm_extra_${n}`,
      name: `Extra-${n}.pdf`,
    });
  }
  const escrow = data.documents.find((d) => d.id === 'doc_prm_escrow')!;
  escrow.sourceFileIds = [
    ...escrow.sourceFileIds,
    'file_prm_extra_1',
    'file_prm_extra_2',
    'file_prm_extra_3',
  ];
  const task = data.items.find((i) => i.id === 'itm_prm_3')!;
  task.comments = [
    ...(task.comments ?? []),
    {
      id: 'cmt_review_note',
      itemId: 'itm_prm_3',
      author: 'Reviewer',
      body: 'Review note: the ledger total needs a second check.',
      createdAt: '2026-01-02T10:00:00.000Z',
    },
  ];
  return data;
}

function reportStrip(container: HTMLElement): HTMLElement {
  const el = container.querySelector<HTMLElement>('[data-connected-strip="report"]');
  expect(el).toBeTruthy();
  return el!;
}

function copyButton(): HTMLButtonElement {
  const btn = document.querySelector<HTMLButtonElement>('[data-copy-reference="report"]');
  expect(btn).toBeTruthy();
  return btn!;
}

describe('Report reader: copy reference (no redundant copy-link button)', () => {
  it('copies the report reference with its clean canonical URL, omits redundant copy-link, shows a tick, and clears it', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderAt(
      '/projects/prj_permit/docs/doc_prm_escrow?task=itm_prm_3&decision=dec_prm_1',
      uxData(),
    );

    expect(document.querySelector('[data-copy-report-link]')).toBeNull();
    const btn = copyButton();
    expect(btn.getAttribute('title')).toContain('Copy reference');
    expect(btn.getAttribute('aria-label')).toBe('Copy reference');
    expect(btn.className).toContain('ph-icon-btn');
    expect(btn.querySelector('svg')).toBeTruthy();

    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(btn);
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(copied).toContain(`${window.location.origin}/projects/prj_permit/docs/doc_prm_escrow`);
    expect(copied).not.toContain('task=itm_prm_3');
    expect(copied).not.toContain('decision=dec_prm_1');
    expect(btn.getAttribute('data-copied')).toBe('true');
    expect(btn.getAttribute('title')).toBe('Copied');
    expect(document.querySelector('[aria-live="polite"].sr-only')?.textContent).toBe(
      'Reference copied',
    );

    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(btn.getAttribute('data-copied')).toBeNull();
    expect(btn.getAttribute('title')).toContain('Copy reference');
  });

  it('falls back to a hidden text box when the Clipboard API is missing', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    let copiedText = '';
    const exec = vi.fn(() => {
      copiedText = (document.activeElement as HTMLTextAreaElement | null)?.value ?? '';
      const box = document.querySelector('textarea[readonly]') as HTMLTextAreaElement | null;
      copiedText = copiedText || box?.value || '';
      return true;
    });
    Object.defineProperty(document, 'execCommand', { value: exec, configurable: true });
    renderAt('/projects/prj_permit/docs/doc_prm_capital?section=Intro', uxData());

    await act(async () => {
      fireEvent.click(copyButton());
    });
    expect(exec).toHaveBeenCalledWith('copy');
    expect(copiedText).toContain(`${window.location.origin}/projects/prj_permit/docs/doc_prm_capital`);
    expect(copiedText).not.toContain('section=Intro');
    expect(document.querySelector('textarea[readonly]')).toBeNull();
    expect(copyButton().getAttribute('data-copied')).toBe('true');
  });

  it('a different report starts without the tick', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderAt('/projects/prj_permit/docs/doc_prm_escrow', uxData());
    await act(async () => {
      fireEvent.click(copyButton());
    });
    expect(copyButton().getAttribute('data-copied')).toBe('true');

    act(() => {
      goTo!('/projects/prj_permit/docs/doc_prm_capital');
    });
    expect(screen.getByTitle('Capital & Exhibit Readiness Brief')).toBeTruthy();
    expect(copyButton().getAttribute('data-copied')).toBeNull();
    expect(copyButton().getAttribute('title')).toContain('Copy reference');
  });

  it('a delayed clipboard write from a previous report never marks the newly opened report as copied', async () => {
    let resolveCopy!: () => void;
    const writeText = vi.fn(() => new Promise<void>((r) => { resolveCopy = r; }));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderAt('/projects/prj_permit/docs/doc_prm_escrow', uxData());

    fireEvent.click(copyButton());
    expect(writeText).toHaveBeenCalledTimes(1);

    act(() => {
      goTo!('/projects/prj_permit/docs/doc_prm_capital');
    });
    expect(screen.getByTitle('Capital & Exhibit Readiness Brief')).toBeTruthy();

    await act(async () => {
      resolveCopy();
    });
    expect(copyButton().getAttribute('data-copied')).toBeNull();
    expect(document.querySelector('[aria-live="polite"].sr-only')?.textContent).toBe('');
  });
});

describe('Report reader: long Connected groups fold', () => {
  it('shows three of seven sources with "+4 more", unfolds to all with "Show less", folds back', () => {
    const { container } = renderAt('/projects/prj_permit/docs/doc_prm_escrow', uxData());
    const files = () => reportStrip(container).querySelectorAll('[data-connected-file]');
    expect(files()).toHaveLength(3);

    const toggle = reportStrip(container).querySelector<HTMLButtonElement>(
      '[data-connected-toggle="files"]',
    )!;
    expect(toggle.textContent).toBe('+4 more');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('title')?.trim()).toBeTruthy();
    expect(toggle.getAttribute('aria-label')?.trim()).toBeTruthy();
    expect(toggle.querySelector('svg')).toBeTruthy();

    fireEvent.click(toggle);
    expect(files()).toHaveLength(7);
    expect(toggle.textContent).toBe('Show less');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(toggle);
    expect(files()).toHaveLength(3);
    expect(toggle.textContent).toBe('+4 more');
  });

  it('two folded groups on one report name their own group for screen readers', () => {
    const { container } = renderAt('/projects/prj_permit/docs/doc_prm_escrow', uxData());
    const el = reportStrip(container);
    const files = el.querySelector<HTMLButtonElement>('[data-connected-toggle="files"]')!;
    const tasks = el.querySelector<HTMLButtonElement>('[data-connected-toggle="tasks"]')!;
    expect(files.getAttribute('aria-label')).toBe('Show 4 more sources');
    expect(files.getAttribute('title')).toBe('Show 4 more sources');
    expect(tasks.getAttribute('aria-label')).toBe('Show 3 more tasks');
    expect(tasks.getAttribute('title')).toBe('Show 3 more tasks');

    fireEvent.click(files);
    fireEvent.click(tasks);
    expect(files.getAttribute('aria-label')).toBe('Show fewer sources');
    expect(files.getAttribute('title')).toBe('Show fewer sources');
    expect(tasks.getAttribute('aria-label')).toBe('Show fewer tasks');
    expect(tasks.getAttribute('title')).toBe('Show fewer tasks');
    // The visible words stay short
    expect(files.textContent).toBe('Show less');
    expect(tasks.textContent).toBe('Show less');
  });

  it('four sources show whole, never "+1 more"', () => {
    const { container } = renderAt('/projects/prj_permit/docs/doc_prm_escrow', INITIAL_WORKSPACE);
    const el = reportStrip(container);
    expect(el.querySelectorAll('[data-connected-file]')).toHaveLength(4);
    expect(el.querySelector('[data-connected-toggle="files"]')).toBeNull();
    expect(el.textContent).not.toContain('+1 more');
  });

  it('another report starts folded again', () => {
    const data = uxData();
    // The capital report gets the same seven sources, so the group exists on both
    data.documents.find((d) => d.id === 'doc_prm_capital')!.sourceFileIds = [
      ...data.documents.find((d) => d.id === 'doc_prm_escrow')!.sourceFileIds,
    ];
    const { container } = renderAt('/projects/prj_permit/docs/doc_prm_escrow', data);
    fireEvent.click(reportStrip(container).querySelector('[data-connected-toggle="files"]')!);
    expect(reportStrip(container).querySelectorAll('[data-connected-file]')).toHaveLength(7);

    act(() => {
      goTo!('/projects/prj_permit/docs/doc_prm_capital');
    });
    const el = reportStrip(container);
    expect(el.querySelectorAll('[data-connected-file]')).toHaveLength(3);
    expect(el.querySelector('[data-connected-toggle="files"]')?.getAttribute('aria-expanded')).toBe(
      'false',
    );
  });
});

describe('Report reader: task drawer', () => {
  function openTaskFromStrip(container: HTMLElement) {
    const el = reportStrip(container);
    const toggle = el.querySelector('[data-connected-toggle="tasks"]')!;
    if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
    fireEvent.click(el.querySelector('[data-connected-task="itm_prm_3"]')!);
    return screen.getByRole('dialog', { name: /^Task details: / });
  }

  it('a task in the strip opens over the report with its review notes and a way to the map', () => {
    const { container } = renderAt('/projects/prj_permit/docs/doc_prm_escrow', uxData());
    const drawer = openTaskFromStrip(container);
    expect(lastLocation).toBe('/projects/prj_permit/docs/doc_prm_escrow?task=itm_prm_3');
    expect(drawer.getAttribute('data-task-details-drawer')).toBe('itm_prm_3');
    expect(drawer.getAttribute('data-panel-kind')).toBe('item');
    expect(drawer.textContent).toContain('Review note: the ledger total needs a second check.');
    // Still on the report
    expect(screen.getByTitle('Escrow & Permit Readiness')).toBeTruthy();

    const map = within(drawer).getByRole('link', { name: 'Open on map' });
    expect(map.getAttribute('href')).toBe('/projects/prj_permit?task=itm_prm_3');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: /^Task details: / })).toBeNull();
    expect(lastLocation).toBe('/projects/prj_permit/docs/doc_prm_escrow');
  });

  it('the close button and a click outside close it', () => {
    const { container } = renderAt('/projects/prj_permit/docs/doc_prm_escrow', uxData());
    let drawer = openTaskFromStrip(container);
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close details' }));
    expect(screen.queryByRole('dialog', { name: /^Task details: / })).toBeNull();

    drawer = openTaskFromStrip(container);
    fireEvent.mouseDown(drawer.parentElement!);
    expect(screen.queryByRole('dialog', { name: /^Task details: / })).toBeNull();
  });

  it('a task the report points at (pharos:open-item) opens in the drawer, not the map', () => {
    renderAt('/projects/prj_permit/docs/doc_prm_escrow', uxData());
    const iframe = screen.getByTitle('Escrow & Permit Readiness') as HTMLIFrameElement;
    const frameWindow = { postMessage: () => undefined } as unknown as Window;
    Object.defineProperty(iframe, 'contentWindow', { value: frameWindow, configurable: true });
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'pharos:open-item', itemId: 'itm_prm_3' },
          source: frameWindow,
        }),
      );
    });
    expect(lastLocation).toBe('/projects/prj_permit/docs/doc_prm_escrow?task=itm_prm_3');
    const drawer = screen.getByRole('dialog', { name: /^Task details: / });
    expect(drawer.textContent).toContain('Review note: the ledger total needs a second check.');
  });

  it('task and decision drawers replace each other; only one is open at a time', () => {
    const { container } = renderAt('/projects/prj_permit/docs/doc_prm_escrow', uxData());
    const taskDrawer = openTaskFromStrip(container);

    // The task's decision opens the decision drawer and closes the task drawer
    const decisionLink = [...taskDrawer.querySelectorAll('a')].find((a) =>
      a.textContent?.includes('Deposit #3 Filing Timing'),
    )!;
    expect(decisionLink.getAttribute('href')).toBe(
      '/projects/prj_permit/docs/doc_prm_escrow?decision=dec_prm_1',
    );
    fireEvent.click(decisionLink);
    expect(lastLocation).toBe('/projects/prj_permit/docs/doc_prm_escrow?decision=dec_prm_1');
    const decisionDrawer = screen.getByRole('dialog', {
      name: 'Decision details: Deposit #3 Filing Timing',
    });
    expect(screen.queryByRole('dialog', { name: /^Task details: / })).toBeNull();

    // A task in the decision drawer comes back to the task drawer on the report
    fireEvent.click(decisionDrawer.querySelector('[data-connected-task="itm_prm_3"]')!);
    expect(lastLocation).toBe('/projects/prj_permit/docs/doc_prm_escrow?task=itm_prm_3');
    expect(screen.getByRole('dialog', { name: /^Task details: / })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: /^Decision details: / })).toBeNull();
  });

  it('Escape closes a source opened from the task drawer first, then the drawer', () => {
    const { container } = renderAt('/projects/prj_permit/docs/doc_prm_escrow', uxData());
    const drawer = openTaskFromStrip(container);
    fireEvent.click(within(drawer).getByTitle(/^Escrow-Ledger-Summary\.pdf · /));
    expect(screen.getByRole('dialog', { name: 'Source: Escrow-Ledger-Summary.pdf' })).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: /^Source: / })).toBeNull();
    expect(screen.getByRole('dialog', { name: /^Task details: / })).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: /^Task details: / })).toBeNull();
  });

  it('a decision drawer opened from the strip keeps its own address', async () => {
    const { container } = renderAt(
      '/projects/prj_permit/docs/doc_prm_escrow?task=itm_prm_3',
      uxData(),
    );
    expect(screen.getByRole('dialog', { name: /^Task details: / })).toBeTruthy();
    fireEvent.click(reportStrip(container).querySelector('[data-connected-decision="dec_prm_1"]')!);
    await waitFor(() =>
      expect(lastLocation).toBe('/projects/prj_permit/docs/doc_prm_escrow?decision=dec_prm_1'),
    );
  });

  it('a link with both a task and a decision shows only the decision; closing it leaves no task', () => {
    const entry = '/projects/prj_permit/docs/doc_prm_escrow?task=itm_prm_3&decision=dec_prm_1';
    for (const how of ['escape', 'button'] as const) {
      cleanup();
      renderAt(entry, uxData());
      const decisionDrawer = screen.getByRole('dialog', { name: /^Decision details: / });
      expect(screen.queryByRole('dialog', { name: /^Task details: / })).toBeNull();
      if (how === 'escape') fireEvent.keyDown(document, { key: 'Escape' });
      else fireEvent.click(within(decisionDrawer).getByRole('button', { name: 'Close details' }));
      expect(screen.queryByRole('dialog', { name: /^Decision details: / })).toBeNull();
      expect(screen.queryByRole('dialog', { name: /^Task details: / })).toBeNull();
      expect(lastLocation).toBe('/projects/prj_permit/docs/doc_prm_escrow');
    }
  });

  it('a decision row below the report drops an open task from the address', () => {
    renderAt('/projects/prj_permit/docs/doc_prm_escrow?task=itm_prm_3', uxData());
    expect(screen.getByRole('dialog', { name: /^Task details: / })).toBeTruthy();
    const row = document.querySelector('[data-decision-row="dec_prm_1"] a')!;
    expect(row.getAttribute('href')).toBe(
      '/projects/prj_permit/docs/doc_prm_escrow?decision=dec_prm_1',
    );
    fireEvent.click(row);
    expect(lastLocation).toBe('/projects/prj_permit/docs/doc_prm_escrow?decision=dec_prm_1');
    expect(screen.queryByRole('dialog', { name: /^Task details: / })).toBeNull();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: /^Decision details: / })).toBeNull();
    expect(screen.queryByRole('dialog', { name: /^Task details: / })).toBeNull();
  });
});
