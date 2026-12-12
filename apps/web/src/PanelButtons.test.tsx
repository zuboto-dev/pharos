import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function renderAt(entry: string, data: WorkspaceData) {
  return render(
    <WorkspaceProvider initialData={data}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            <Route path="/inbox" element={<NeedsYouPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

/** The fixtures, with one option that asks for changes and one answered decision. */
function panelData(): WorkspaceData {
  const data = structuredClone(INITIAL_WORKSPACE);
  const rem = data.decisions.find((d) => d.id === 'dec_rem_1')!;
  rem.options = [
    ...rem.options,
    { id: 'opt_rem_changes', label: 'Ask for changes', summary: 'Send it back' },
  ];
  const ops = data.decisions.find((d) => d.id === 'dec_ops_1')!;
  ops.status = 'decided';
  ops.chosenOptionId = ops.options[0]!.id;
  ops.decidedBy = 'owner';
  return data;
}

/** Every button in the panel has a name and a tooltip; only dropdowns and answer options carry words without an icon. */
function expectIconButtons(panel: HTMLElement) {
  const buttons = within(panel).getAllByRole('button');
  const comboboxes = within(panel).queryAllByRole('combobox');
  const all = [...buttons, ...comboboxes];
  expect(all.length).toBeGreaterThan(0);
  const named = [
    ...within(panel).getAllByRole('button', { name: /\S/ }),
    ...within(panel).queryAllByRole('combobox', { name: /\S/ }),
  ];
  expect(named.length).toBe(all.length);
  for (const button of all) {
    expect(button.getAttribute('title')?.trim(), button.outerHTML.slice(0, 160)).toBeTruthy();
  }
  const wordOnly = buttons.filter(
    (b) => !b.querySelector('svg') && !b.hasAttribute('data-answer-option'),
  );
  expect(wordOnly.map((b) => b.textContent)).toEqual([]);
  return all;
}

describe('Task panel and decision panel buttons', () => {
  it('task panel: every button has a name and a tooltip, rows lead with an icon', () => {
    const { container } = renderAt('/projects/prj_rem?task=itm_rem_3', panelData());
    const panel = container.querySelector<HTMLElement>('[data-task-details="itm_rem_3"]')!;
    expect(panel).toBeTruthy();
    // Depends on, unblocks, report, sources and the decision row are all present
    expect(panel.textContent).toContain('Depends on');
    expect(panel.textContent).toContain('Unblocks');
    expect(panel.textContent).toContain('Sources');
    const buttons = expectIconButtons(panel);
    expect(buttons.some((b) => b.getAttribute('title')?.startsWith('Open task: '))).toBe(true);
    for (const link of Array.from(panel.querySelectorAll('a'))) {
      expect(link.getAttribute('title')?.trim()).toBeTruthy();
    }
  });

  it('decision panel, open: answer options keep words; the rest are icon buttons, also in the reason box', () => {
    const { container } = renderAt('/inbox?decision=dec_rem_1', panelData());
    const panel = container.querySelector<HTMLElement>('[data-decision-details="dec_rem_1"]')!;
    expect(panel).toBeTruthy();
    expectIconButtons(panel);
    expect(panel.querySelectorAll('[data-answer-option]').length).toBe(3);
    // The option that asks for changes opens the reason box: its send and cancel are icons too
    fireEvent.click(within(panel).getByRole('button', { name: 'Choose Ask for changes' }));
    expect(panel.querySelector('[data-choice-note]')).toBeTruthy();
    expectIconButtons(panel);
    expect(
      within(panel).getByRole('button', { name: 'Cancel note' }).querySelector('svg'),
    ).toBeTruthy();
    for (const link of Array.from(panel.querySelectorAll('a'))) {
      expect(link.getAttribute('title')?.trim()).toBeTruthy();
    }
  });

  it('decision panel, answered: the change button is an icon with a tooltip', () => {
    const { container } = renderAt('/inbox?decision=dec_ops_1', panelData());
    const panel = container.querySelector<HTMLElement>('[data-decision-details="dec_ops_1"]')!;
    expect(panel).toBeTruthy();
    expectIconButtons(panel);
    const change = within(panel).getByRole('button', { name: 'Change decision' });
    expect(change.getAttribute('title')).toBe('Change decision');
    expect(change.querySelector('svg')).toBeTruthy();
  });
});
