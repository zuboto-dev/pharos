import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { HtmlReportFrame } from './components/HtmlReportFrame';
import { TaskDetails } from './components/TaskDetails';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { WorkspaceProvider } from './state/workspace';

/**
 * One Connected list on every detail surface (report page, decision panel, file preview, task
 * panel), all from `computeConnections`, so linked tasks, reports, decisions and sources stay
 * one click away after leaving the map.
 */

let lastLocation = '';
function LocationProbe() {
  const loc = useLocation();
  lastLocation = `${loc.pathname}${loc.search}`;
  return null;
}

afterEach(() => {
  cleanup();
  lastLocation = '';
  window.localStorage.clear();
});

function renderAt(entry: string, data: WorkspaceData) {
  return render(
    <WorkspaceProvider initialData={data}>
      <MemoryRouter initialEntries={[entry]}>
        <LocationProbe />
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
            <Route path="/inbox" element={<NeedsYouPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

/** The sample workspace, with one more report linked to a task only through relatedDocumentIds. */
function linkedData(): WorkspaceData {
  const data = structuredClone(INITIAL_WORKSPACE);
  const walk = data.items.find((i) => i.id === 'itm_prm_9')!;
  walk.relatedDocumentIds = [...(walk.relatedDocumentIds ?? []), 'doc_prm_capital'];
  return data;
}

function strip(container: HTMLElement, surface: string): HTMLElement {
  const el = container.querySelector<HTMLElement>(`[data-connected-strip="${surface}"]`);
  expect(el, `connected strip on ${surface}`).toBeTruthy();
  return el!;
}

/** Every link has a tooltip; every button has a tooltip, a name and an icon. */
function expectNamedControls(root: HTMLElement) {
  for (const link of Array.from(root.querySelectorAll('a'))) {
    expect(link.getAttribute('title')?.trim(), link.outerHTML.slice(0, 120)).toBeTruthy();
  }
  for (const button of Array.from(root.querySelectorAll('button'))) {
    expect(button.getAttribute('title')?.trim()).toBeTruthy();
    expect(button.getAttribute('aria-label')?.trim()).toBeTruthy();
    expect(button.querySelector('svg')).toBeTruthy();
  }
}

describe('Report page: Connected strip', () => {
  it('shows a task linked through relatedDocumentIds with its status at once, and one click opens it over the report', () => {
    const { container } = renderAt('/projects/prj_permit/docs/doc_prm_capital', linkedData());
    const el = strip(container, 'report');
    // Above the report itself, not behind a toggle
    const frame = screen.getByTitle('Capital & Exhibit Readiness Brief');
    expect(el.compareDocumentPosition(frame) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const task = el.querySelector<HTMLButtonElement>('[data-connected-task="itm_prm_9"]')!;
    expect(task).toBeTruthy();
    expect(task.tagName).toBe('BUTTON');
    expect(task.textContent).toContain('Walkthrough & Inspection');
    expect(task.querySelector('[data-connected-status="open"]')?.textContent).toBe('Not started');
    expect(task.querySelector('svg')).toBeTruthy();
    expectNamedControls(el);

    // The task opens in a drawer over the report; the report stays the page
    fireEvent.click(task);
    expect(lastLocation).toBe('/projects/prj_permit/docs/doc_prm_capital?task=itm_prm_9');
    const drawer = screen.getByRole('dialog', { name: 'Task details: Walkthrough & Inspection' });
    expect(drawer.getAttribute('data-task-details-drawer')).toBe('itm_prm_9');
    expect(drawer.querySelector('[data-task-details="itm_prm_9"]')).toBeTruthy();
    expect(drawer.querySelector('[data-open-on-map]')?.getAttribute('href')).toBe(
      '/projects/prj_permit?task=itm_prm_9',
    );
  });

  it('one source reads Source, more read Sources', () => {
    const one = renderAt('/projects/prj_permit/docs/doc_prm_capital', linkedData());
    const single = strip(one.container, 'report').querySelector('[data-connected-group="files"]')!;
    expect(single.getAttribute('aria-label')).toBe('Connected source');
    expect(single.firstElementChild?.textContent).toBe('Source');
    expect(single.querySelectorAll('[data-connected-file]')).toHaveLength(1);
    cleanup();

    const many = renderAt('/projects/prj_permit/docs/doc_prm_escrow', linkedData());
    const several = strip(many.container, 'report').querySelector(
      '[data-connected-group="files"]',
    )!;
    expect(several.getAttribute('aria-label')).toBe('Connected sources');
    expect(several.firstElementChild?.textContent).toBe('Sources');
  });

  it('lists the decision (opening its panel) and the sources once, without a duplicate top-bar row', () => {
    const { container } = renderAt('/projects/prj_permit/docs/doc_prm_escrow', linkedData());
    const el = strip(container, 'report');
    const taskIds = () =>
      [...el.querySelectorAll('[data-connected-task]')].map((a) =>
        a.getAttribute('data-connected-task'),
      );
    // Six tasks fold to the first three and a "+3 more" control
    expect(taskIds()).toHaveLength(3);
    const more = el.querySelector<HTMLButtonElement>('[data-connected-toggle="tasks"]')!;
    expect(more.textContent).toBe('+3 more');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expectNamedControls(el);
    fireEvent.click(more);
    const tasks = taskIds();
    expect(tasks).toHaveLength(6);
    expect(tasks).toEqual(
      expect.arrayContaining([
        'itm_prm_6',
        'itm_prm_2',
        'itm_prm_7',
        'itm_prm_3',
        'itm_prm_5',
        'itm_prm_4',
      ]),
    );
    const blocked = el.querySelector('[data-connected-task="itm_prm_3"] [data-connected-status]');
    expect(blocked?.textContent).toBe('Blocked');

    const dec = el.querySelector<HTMLAnchorElement>('[data-connected-decision="dec_prm_1"]')!;
    expect(dec.getAttribute('data-connected-state')).toBe('open');
    expect(dec.getAttribute('href')).toBe(
      '/projects/prj_permit/docs/doc_prm_escrow?decision=dec_prm_1',
    );

    const files = [...el.querySelectorAll('[data-connected-file]')].map((b) =>
      b.getAttribute('data-connected-file'),
    );
    expect(files).toEqual([
      'file_prm_escrow',
      'file_prm_lease',
      'file_prm_zoning',
      'file_prm_plan',
    ]);
    expect(screen.queryByRole('button', { name: /^Sources \(\d+\)$/ })).toBeNull();
    expect(container.querySelector('[data-sources-row]')).toBeNull();

    // The decision row below the report stays
    expect(
      container.querySelector('#report-decision [data-decision-row="dec_prm_1"]'),
    ).toBeTruthy();

    fireEvent.click(dec);
    expect(
      screen.getByRole('dialog', { name: 'Decision details: Deposit #3 Filing Timing' }),
    ).toBeTruthy();
  });

  it('a report with nothing connected shows no strip', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    data.documents.find((d) => d.id === 'doc_prm_checklist')!.sourceFileIds = [];
    const { container } = renderAt('/projects/prj_permit/docs/doc_prm_checklist', data);
    expect(screen.getByTitle('Permit Documents Checklist')).toBeTruthy();
    expect(container.querySelector('[data-connected-strip]')).toBeNull();
  });
});

describe('Decision panel: Connected list', () => {
  it('shows the report, its tasks and the sources not already attached, each one click away', () => {
    const { container } = renderAt('/inbox?decision=dec_prm_1', linkedData());
    const panel = container.querySelector<HTMLElement>('[data-decision-details="dec_prm_1"]')!;
    const el = strip(panel, 'decision');

    const report = el.querySelector<HTMLAnchorElement>('[data-connected-report="doc_prm_escrow"]')!;
    expect(report.getAttribute('href')).toBe('/projects/prj_permit/docs/doc_prm_escrow');
    expect(el.querySelector('[data-connected-task="itm_prm_3"]')?.getAttribute('href')).toBe(
      '/projects/prj_permit?task=itm_prm_3',
    );
    // The decision's own file is already a chip above; the report's other sources are listed
    const files = [...el.querySelectorAll('[data-connected-file]')].map((b) =>
      b.getAttribute('data-connected-file'),
    );
    expect(files).toEqual(['file_prm_lease', 'file_prm_zoning', 'file_prm_plan']);
    expect(within(panel).getByLabelText('Evidence files').textContent).toBe(
      'Escrow-Ledger-Summary.pdf',
    );
    expectNamedControls(el);

    fireEvent.click(within(el).getByRole('button', { name: 'Preview source: Zoning-Audit.pdf' }));
    expect(screen.getByRole('dialog', { name: 'Source: Zoning-Audit.pdf' })).toBeTruthy();
  });

  it('a task in the list opens on its project map', () => {
    const { container } = renderAt('/inbox?decision=dec_prm_1', linkedData());
    const el = strip(container, 'decision');
    fireEvent.click(el.querySelector('[data-connected-task="itm_prm_3"]')!);
    expect(lastLocation).toBe('/projects/prj_permit?task=itm_prm_3');
    expect(container.querySelector('[data-task-details="itm_prm_3"]')).toBeTruthy();
  });

  it('the report in the list opens in the report reader', () => {
    const { container } = renderAt('/inbox?decision=dec_prm_1', linkedData());
    const el = strip(container, 'decision');
    fireEvent.click(el.querySelector('[data-connected-report="doc_prm_escrow"]')!);
    expect(lastLocation).toBe('/projects/prj_permit/docs/doc_prm_escrow');
    expect(screen.getByTitle('Escrow & Permit Readiness')).toBeTruthy();
  });
});

describe('File preview: Connected list', () => {
  function openEscrowPreview() {
    const view = renderAt('/projects/prj_permit/docs/doc_prm_escrow', linkedData());
    const reportStrip = strip(view.container, 'report');
    fireEvent.click(
      within(reportStrip).getByRole('button', {
        name: 'Preview source: Escrow-Ledger-Summary.pdf',
      }),
    );
    const dialog = screen.getByRole('dialog', { name: 'Source: Escrow-Ledger-Summary.pdf' });
    return { ...view, dialog, el: strip(dialog, 'file') };
  }

  it('lists the reports, tasks and decisions that use the file', () => {
    const { el } = openEscrowPreview();
    const ids = (attr: string) =>
      [...el.querySelectorAll(`[${attr}]`)].map((a) => a.getAttribute(attr));
    expect(ids('data-connected-report')).toEqual(
      expect.arrayContaining(['doc_prm_escrow', 'doc_prm_capital', 'doc_prm_checklist']),
    );
    expect(ids('data-connected-task')).toEqual(
      expect.arrayContaining(['itm_prm_7', 'itm_prm_3', 'itm_prm_4']),
    );
    expect(ids('data-connected-decision')).toEqual(['dec_prm_1']);
    expect(el.querySelector('[data-connected-decision="dec_prm_1"]')?.getAttribute('href')).toBe(
      '/projects/prj_permit?decision=dec_prm_1',
    );
    expectNamedControls(el);
  });

  it('a task link closes the preview and opens the task on the map', () => {
    const { container, el } = openEscrowPreview();
    fireEvent.click(el.querySelector('[data-connected-task="itm_prm_3"]')!);
    expect(screen.queryByRole('dialog', { name: 'Source: Escrow-Ledger-Summary.pdf' })).toBeNull();
    expect(lastLocation).toBe('/projects/prj_permit?task=itm_prm_3');
    expect(container.querySelector('[data-task-details="itm_prm_3"]')).toBeTruthy();
  });

  it('a report link closes the preview and opens the report', () => {
    const { el } = openEscrowPreview();
    fireEvent.click(el.querySelector('[data-connected-report="doc_prm_capital"]')!);
    expect(screen.queryByRole('dialog', { name: /^Source:/ })).toBeNull();
    expect(lastLocation).toBe('/projects/prj_permit/docs/doc_prm_capital');
  });

  it('a decision link closes the preview and opens the decision on its project page', () => {
    const { container, el } = openEscrowPreview();
    fireEvent.click(el.querySelector('[data-connected-decision="dec_prm_1"]')!);
    expect(screen.queryByRole('dialog', { name: /^Source:/ })).toBeNull();
    expect(lastLocation).toBe('/projects/prj_permit?decision=dec_prm_1');
    expect(container.querySelector('[data-decision-details="dec_prm_1"]')).toBeTruthy();
  });
});

describe('Task panel: the same connection graph', () => {
  it('shows depends on, unblocks, reports, decision and sources, and a row opens the other task', () => {
    const { container } = renderAt('/projects/prj_permit?task=itm_prm_4', linkedData());
    const panel = container.querySelector<HTMLElement>('[data-task-details="itm_prm_4"]')!;
    const text = panel.textContent ?? '';
    for (const label of ['Depends on', 'Unblocks', 'Report', 'Decision', 'Sources']) {
      expect(text).toContain(label);
    }
    for (const title of [
      'Deposit #3 Escrow Receipt',
      'Structural Sign-Off',
      'Commercial Lease',
      'Municipal Board Filing',
      'Escrow & Permit Readiness',
      'Permit Filing Schedule',
      'Deposit #3 Filing Timing',
      'Escrow-Ledger-Summary.pdf',
      'Zoning-Audit.pdf',
    ]) {
      expect(text).toContain(title);
    }
    expect(within(panel).getByTitle('Open task: Deposit #3 Escrow Receipt').tagName).toBe('BUTTON');
    const report = [...panel.querySelectorAll('a')].find((a) =>
      a.textContent?.includes('Permit Filing Schedule'),
    )!;
    expect(report.getAttribute('href')).toBe('/projects/prj_permit/docs/doc_prm_sched');

    fireEvent.click(within(panel).getByTitle('Open task: Deposit #3 Escrow Receipt'));
    expect(container.querySelector('[data-task-details="itm_prm_3"]')).toBeTruthy();
  });

  it('leaves out archived tasks, as every other surface does', () => {
    const data = linkedData();
    data.items.find((i) => i.id === 'itm_prm_5')!.archivedAt = '2026-01-01T00:00:00.000Z';
    const { container } = renderAt('/projects/prj_permit?task=itm_prm_4', data);
    const panel = container.querySelector<HTMLElement>('[data-task-details="itm_prm_4"]')!;
    expect(panel.textContent).not.toContain('Structural Sign-Off');
  });

  it('without a panel to switch, task rows are links to the map', () => {
    render(
      <WorkspaceProvider initialData={linkedData()}>
        <MemoryRouter initialEntries={['/']}>
          <LocationProbe />
          <TaskDetails itemId="itm_prm_4" />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    const link = screen.getByTitle('Open task: Deposit #3 Escrow Receipt');
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toBe('/projects/prj_permit?task=itm_prm_3');
    fireEvent.click(link);
    expect(lastLocation).toBe('/projects/prj_permit?task=itm_prm_3');
  });
});

describe('Report frame: pharos:open-item', () => {
  function renderFrame() {
    render(
      <WorkspaceProvider initialData={linkedData()}>
        <MemoryRouter initialEntries={['/projects/prj_permit/docs/doc_prm_escrow']}>
          <LocationProbe />
          <HtmlReportFrame html="<p>Report</p>" title="Frame under test" projectId="prj_permit" />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    const iframe = screen.getByTitle('Frame under test') as HTMLIFrameElement;
    const frameWindow = { postMessage: () => undefined } as unknown as Window;
    Object.defineProperty(iframe, 'contentWindow', { value: frameWindow, configurable: true });
    const post = (data: unknown, source: Window | null = frameWindow) =>
      act(() => {
        window.dispatchEvent(new MessageEvent('message', { data, source }));
      });
    return { post };
  }

  it('opens a task of this workspace on its project map', () => {
    const { post } = renderFrame();
    post({ type: 'pharos:open-item', itemId: 'itm_prm_3' });
    expect(lastLocation).toBe('/projects/prj_permit?task=itm_prm_3');
  });

  it('ignores an unknown task, a malformed id, and messages from another window', () => {
    const { post } = renderFrame();
    post({ type: 'pharos:open-item', itemId: 'itm_missing' });
    post({ type: 'pharos:open-item', itemId: 42 });
    post({ type: 'pharos:open-item', itemId: 'itm_prm_3' }, window);
    expect(lastLocation).toBe('/projects/prj_permit/docs/doc_prm_escrow');
  });
});
