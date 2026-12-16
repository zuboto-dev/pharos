import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function renderTask(data: WorkspaceData, projectId: string, itemId: string) {
  return render(
    <WorkspaceProvider initialData={data}>
      <MemoryRouter initialEntries={[`/projects/${projectId}?task=${itemId}`]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

describe('Task review confirmation gate UI', () => {
  it('shows confirmed checkmarks, toggles Any 1 vs All reviewers, and lets owner confirm, withdraw, or confirm & mark done', async () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const task = data.items.find((i) => i.id === 'itm_rem_3')!;
    task.status = 'in_progress';
    task.assignee = 'Claude';
    task.reviewers = ['Codex', 'owner'];
    task.reviewPolicy = 'all';
    task.reviewConfirmations = [
      { reviewer: 'Codex', confirmedAt: '2026-12-16T09:30:00.000Z', note: 'Diff looks solid.' },
    ];

    const { container } = renderTask(data, task.projectId, task.id);
    const panel = container.querySelector<HTMLElement>(`[data-task-details="${task.id}"]`)!;
    expect(panel).toBeTruthy();

    // Confirmed reviewer chip shows confirmation attribute & checkmark while pending owner does not
    expect(panel.querySelector('[data-reviewer-chip="Codex"]')?.getAttribute('data-reviewer-confirmed')).toBe('true');
    expect(panel.querySelector('[data-reviewer-chip="owner"]')?.getAttribute('data-reviewer-confirmed')).toBeNull();

    const gate = () => panel.querySelector<HTMLElement>('[data-task-review-gate]')!;
    expect(gate().getAttribute('data-review-policy')).toBe('all');
    expect(gate().getAttribute('data-review-satisfied')).toBe('false');
    expect(gate().textContent).toContain('1/2 confirmed');
    expect(gate().textContent).toContain('Diff looks solid.');

    const clickAsync = async (el: HTMLElement) => {
      await act(async () => {
        fireEvent.click(el);
      });
    };

    // Switching rule from All -> Any 1 immediately satisfies the gate (Codex already confirmed)
    await clickAsync(within(gate()).getByRole('button', { name: 'Review rule: All reviewers' }));
    expect(gate().getAttribute('data-review-policy')).toBe('any');
    expect(gate().getAttribute('data-review-satisfied')).toBe('true');

    // Switch back to All so owner confirmation is required
    await clickAsync(within(gate()).getByRole('button', { name: 'Review rule: Any 1 reviewer' }));
    expect(gate().getAttribute('data-review-policy')).toBe('all');
    expect(gate().getAttribute('data-review-satisfied')).toBe('false');

    // Owner confirms without marking done -> gate satisfied, BOTH standalone Mark done and Withdraw buttons shown
    await clickAsync(within(gate()).getByRole('button', { name: 'Confirm review' }));
    expect(gate().getAttribute('data-review-satisfied')).toBe('true');
    expect(panel.querySelector('[data-reviewer-chip="owner"]')?.getAttribute('data-reviewer-confirmed')).toBe('true');
    expect(panel.querySelector('[data-reviewer-chip="owner"]')?.getAttribute('tabindex')).toBe('0');
    expect(panel.querySelector('[data-task-status]')?.getAttribute('data-task-status')).toBe('in_progress');
    expect(within(gate()).getByRole('button', { name: 'Mark task done' })).toBeTruthy();

    // Owner withdraws confirmation -> gate unsatisfied again and Mark done hides
    await clickAsync(within(gate()).getByRole('button', { name: 'Withdraw review confirmation' }));
    expect(gate().getAttribute('data-review-satisfied')).toBe('false');
    expect(within(gate()).queryByRole('button', { name: 'Mark task done' })).toBeNull();

    // Owner confirms again, then completes via standalone Mark done preserving confirmations
    await clickAsync(within(gate()).getByRole('button', { name: 'Confirm review' }));
    await clickAsync(within(gate()).getByRole('button', { name: 'Mark task done' }));
    expect(panel.querySelector('[data-task-status]')?.getAttribute('data-task-status')).toBe('done');
    expect(gate().getAttribute('data-review-satisfied')).toBe('true');
    expect(panel.querySelector('[data-review-confirmations]')?.textContent).toContain('Codex');
    expect(panel.querySelector('[data-review-confirmations]')?.textContent).toContain('You');
  });

  it('hides Confirm & done when owner alone would not satisfy All-reviewers policy', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const task = data.items.find((i) => i.id === 'itm_rem_3')!;
    task.status = 'in_progress';
    task.assignee = 'Claude';
    task.reviewers = ['Codex', 'owner'];
    task.reviewPolicy = 'all';
    task.reviewConfirmations = [];

    const { container } = renderTask(data, task.projectId, task.id);
    const panel = container.querySelector<HTMLElement>(`[data-task-details="${task.id}"]`)!;
    const gate = panel.querySelector<HTMLElement>('[data-task-review-gate]')!;
    expect(within(gate).getByRole('button', { name: 'Confirm review' })).toBeTruthy();
    expect(within(gate).queryByRole('button', { name: 'Confirm review and mark done' })).toBeNull();
  });
});
