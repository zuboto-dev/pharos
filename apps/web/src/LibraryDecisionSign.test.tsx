import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { Decision, PharosDocument, WorkspaceData } from '@pharos/schema';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const VIEWS = [
  ['Compact list', 'list'],
  ['Cards', 'grid'],
  ['Cards with pictures', 'media'],
  ['List with pictures', 'rows'],
] as const;

const base = INITIAL_WORKSPACE.decisions.find((d) => d.id === 'dec_rem_1')!;
function decision(over: Partial<Decision> & Pick<Decision, 'id' | 'documentId'>): Decision {
  return { ...base, ...over };
}

/**
 * Accessibility Audit with four reports:
 * - "waiting" (pinned): two open decisions and one answered (waiting wins);
 * - "answered": one decision, decided on "Run Manual OCR Today";
 * - "several": two answered decisions;
 * - "none": no decision.
 */
function decisionWorkspace(): {
  data: WorkspaceData;
  waiting: PharosDocument;
  answered: PharosDocument;
  several: PharosDocument;
  none: PharosDocument;
} {
  const batch = INITIAL_WORKSPACE.documents.find((d) => d.id === 'doc_rem_batch')!;
  const signoff = INITIAL_WORKSPACE.documents.find((d) => d.id === 'doc_rem_signoff')!;
  const waiting: PharosDocument = { ...batch, pinned: true };
  const answered: PharosDocument = { ...signoff, pinned: false };
  const several: PharosDocument = { ...signoff, id: 'doc_rem_several', title: 'Vendor Letters' };
  const none: PharosDocument = { ...signoff, id: 'doc_rem_none', title: 'Glossary Notes' };
  const data: WorkspaceData = {
    ...INITIAL_WORKSPACE,
    documents: [
      ...INITIAL_WORKSPACE.documents.filter((d) => d.projectId !== 'prj_rem'),
      waiting,
      answered,
      several,
      none,
    ],
    decisions: [
      ...INITIAL_WORKSPACE.decisions.filter((d) => d.id !== 'dec_rem_1'),
      decision({ id: 'dec_w_late', documentId: waiting.id, dueDate: '2026-12-20', title: 'Later one' }),
      decision({ id: 'dec_w_soon', documentId: waiting.id, dueDate: '2026-12-10', title: 'Sooner one' }),
      decision({
        id: 'dec_w_done',
        documentId: waiting.id,
        status: 'decided',
        chosenOptionId: 'opt_ask_client',
      }),
      decision({
        id: 'dec_a',
        documentId: answered.id,
        status: 'decided',
        chosenOptionId: 'opt_ocr_now',
      }),
      decision({ id: 'dec_s1', documentId: several.id, status: 'decided', chosenOptionId: 'opt_ocr_now' }),
      decision({ id: 'dec_s2', documentId: several.id, status: 'declined' }),
    ],
  };
  return { data, waiting, answered, several, none };
}

function Address() {
  const { pathname, search } = useLocation();
  return <output data-testid="address">{pathname + search}</output>;
}

function renderLibrary(data: WorkspaceData) {
  return render(
    <WorkspaceProvider initialData={data} initialConnectionMode="offline">
      <MemoryRouter initialEntries={['/projects/prj_rem/docs']}>
        <Routes>
          <Route
            path="/projects/:projectId/docs"
            element={
              <>
                <ReportsLibraryPage />
                <Address />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

const item = (root: ParentNode, id: string) =>
  root.querySelector<HTMLElement>(`[data-library-item="${id}"]`)!;
const decisionSlot = (root: ParentNode, id: string) =>
  item(root, id).querySelector<HTMLElement>('[data-slot="decision"]')!;
const order = (root: ParentNode) =>
  [...root.querySelectorAll<HTMLElement>('[data-library-item]')].map((el) => el.dataset['libraryItem']);

describe('Library: a sign for the decisions tied to each report', () => {
  it('shows the orange number of decisions waiting on the owner, with its tooltip, in all four views', () => {
    const { data, waiting } = decisionWorkspace();
    const { container } = renderLibrary(data);
    for (const [label] of VIEWS) {
      fireEvent.click(screen.getByRole('button', { name: label }));
      const slot = decisionSlot(container, waiting.id);
      const count = slot.querySelector<HTMLElement>('[data-waiting-count]')!;
      // Waiting wins over the answered decision on the same report
      expect(count.textContent).toBe('2');
      expect(count.getAttribute('title')).toBe('2 decisions waiting on you');
      expect(within(slot).getByRole('button', { name: '2 decisions waiting on you' })).toBeTruthy();
      expect(slot.querySelector('[data-decision-answered]')).toBeNull();
      // The waiting report is pinned: the sign shows inside the Pinned group
      expect(slot.closest('[data-library-group]')!.getAttribute('data-library-group')).toBe('pinned');
    }
  });

  it('says "1 decision waiting on you" for a single one', () => {
    const { data, waiting } = decisionWorkspace();
    data.decisions = data.decisions.filter((d) => d.id !== 'dec_w_late');
    const { container } = renderLibrary(data);
    const count = decisionSlot(container, waiting.id).querySelector('[data-waiting-count]')!;
    expect(count.textContent).toBe('1');
    expect(count.getAttribute('title')).toBe('1 decision waiting on you');
  });

  it('a click opens the soonest-due decision in the side panel and stays in the Library', () => {
    const { data, waiting } = decisionWorkspace();
    const { container } = renderLibrary(data);
    fireEvent.click(screen.getByRole('button', { name: 'Compact list' }));
    expect(container.querySelector('[data-decision-details]')).toBeNull();
    fireEvent.click(
      within(decisionSlot(container, waiting.id)).getByRole('button', {
        name: '2 decisions waiting on you',
      }),
    );
    const panel = screen.getByRole('dialog', { name: 'Decision details: Sooner one' });
    expect(panel.getAttribute('data-decision-details')).toBe('dec_w_soon');
    expect(screen.getByTestId('address').textContent).toBe(
      '/projects/prj_rem/docs?decision=dec_w_soon',
    );
    // Still the Library underneath, same rows
    expect(container.querySelectorAll('[data-library-item]')).toHaveLength(4);
  });

  it('opening and closing the panel keeps the chosen topic', () => {
    const { data, waiting } = decisionWorkspace();
    const { container } = renderLibrary(data);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(waiting.folder) }));
    const shown = order(container);
    expect(shown).toContain(waiting.id);
    fireEvent.click(
      within(decisionSlot(container, waiting.id)).getByRole('button', {
        name: '2 decisions waiting on you',
      }),
    );
    expect(container.querySelector('[data-decision-details="dec_w_soon"]')).toBeTruthy();
    expect(order(container)).toEqual(shown);
    fireEvent.mouseDown(container.querySelector('.fixed.inset-0.z-40')!);
    expect(container.querySelector('[data-decision-details]')).toBeNull();
    expect(order(container)).toEqual(shown);
  });

  it('shows nothing when every decision is answered: an answered decision needs nothing from the owner', () => {
    const { data, answered, several } = decisionWorkspace();
    const { container } = renderLibrary(data);
    for (const [label] of VIEWS) {
      fireEvent.click(screen.getByRole('button', { name: label }));
      for (const doc of [answered, several]) {
        const slot = decisionSlot(container, doc.id);
        expect(slot.childElementCount, label).toBe(0);
      }
      expect(container.querySelector('[data-decision-answered]'), label).toBeNull();
    }
  });

  it('a report with no decision keeps an empty slot of the same width', () => {
    const { data, none, waiting } = decisionWorkspace();
    const { container } = renderLibrary(data);
    for (const [label] of VIEWS) {
      fireEvent.click(screen.getByRole('button', { name: label }));
      const empty = decisionSlot(container, none.id);
      expect(empty.childElementCount).toBe(0);
      expect(empty.className).toMatch(/\bw-8\b/);
      expect(empty.className).toBe(decisionSlot(container, waiting.id).className);
    }
  });

  it('keeps the current order of reports: the sign does not move waiting reports first', () => {
    const { data, waiting, answered, several, none } = decisionWorkspace();
    data.documents = data.documents.map((d) => (d.id === waiting.id ? { ...d, pinned: false } : d));
    // Put the waiting report last
    const rem = data.documents.filter((d) => d.projectId === 'prj_rem');
    const ordered = [answered.id, several.id, none.id, waiting.id].map(
      (id) => rem.find((d) => d.id === id)!,
    );
    data.documents = [...data.documents.filter((d) => d.projectId !== 'prj_rem'), ...ordered];
    const { container } = renderLibrary(data);
    for (const [label] of VIEWS) {
      fireEvent.click(screen.getByRole('button', { name: label }));
      expect(order(container)).toEqual([answered.id, several.id, none.id, waiting.id]);
    }
  });
});
