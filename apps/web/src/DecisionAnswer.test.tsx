import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  vi.useRealTimers();
});

const LONG =
  'A very long summary that goes on and on about every detail of this option, so that it would ' +
  'take four or five lines in the panel if nothing cut it, and then some more words to be sure.';

/** The fixtures, with options of very different lengths on one open decision and one answered. */
function answerData(): WorkspaceData {
  const data = structuredClone(INITIAL_WORKSPACE);
  const rem = data.decisions.find((d) => d.id === 'dec_rem_1')!;
  rem.options = [
    { id: 'opt_short', label: 'A', summary: 'Short.', recommended: true },
    {
      id: 'opt_long',
      label: 'B · A rather long option label that would not fit on one line of the panel at all',
      summary: LONG,
      tradeoff: 'A long trade-off as well, which goes with the summary on the same two lines.',
    },
    { id: 'opt_mid', label: 'C · Middle', summary: 'A middle-sized summary for the third row.' },
  ];
  const ops = data.decisions.find((d) => d.id === 'dec_ops_1')!;
  ops.status = 'decided';
  ops.chosenOptionId = ops.options[0]!.id;
  ops.decidedBy = 'owner';
  return data;
}

function renderAt(entry: string, data: WorkspaceData = answerData()) {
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

function openPanel(id = 'dec_rem_1') {
  const view = renderAt(`/inbox?decision=${id}`);
  const panel = view.container.querySelector<HTMLElement>(`[data-decision-details="${id}"]`)!;
  expect(panel).toBeTruthy();
  return { ...view, panel };
}

const rowsOf = (panel: HTMLElement) => [...panel.querySelectorAll<HTMLElement>('[data-option-row]')];
const actionsOf = (panel: HTMLElement) =>
  [...panel.querySelectorAll<HTMLElement>('[data-answer-bar] button')].map((b) =>
    b.getAttribute('data-answer-action'),
  );

describe('Decision panel: one structure for the answer', () => {
  it('lists the options as full-width readable rows without truncating label, summary, or trade-off', () => {
    const { panel } = openPanel();
    const rows = rowsOf(panel);
    expect(rows).toHaveLength(3);
    // One vertical list, every row full width with consistent minimum height (at least 44 px) and natural expansion
    const list = panel.querySelector('[data-answer-options]')!;
    expect(list.className).toContain('flex-col');
    const classes = new Set(rows.map((r) => r.className));
    expect(classes.size).toBe(1);
    const cls = rows[0]!.className.split(/\s+/);
    expect(cls).toContain('w-full');
    const minHeight = cls.find((c) => /^min-h-\d+$/.test(c));
    expect(minHeight, 'rows share a minimum height and grow to show all text').toBeTruthy();
    expect(Number(minHeight!.slice(6)) * 4).toBeGreaterThanOrEqual(44);
    expect(cls.some((c) => /^h-\d+$/.test(c) || c.startsWith('max-h'))).toBe(false);
    for (const row of rows) {
      // Radio mark first, then the full words, then the recommended spot, in every row
      expect(row.firstElementChild?.hasAttribute('data-option-mark')).toBe(true);
      expect(row.lastElementChild?.hasAttribute('data-option-recommended')).toBe(true);
      expect(row.lastElementChild?.className).not.toContain('self-start');
      expect(row.lastElementChild?.className).toContain('items-center');
      expect(row.querySelector('[data-option-label]')!.className).not.toContain('truncate');
      expect(row.querySelector('[data-option-summary]')!.className).not.toContain('line-clamp-');
    }
    // Long labels, summaries, and trade-offs render inline in full without needing a hover tooltip
    const long = panel.querySelector<HTMLElement>('[data-details-option="opt_long"]')!;
    expect(long.querySelector('[data-option-label]')?.textContent).toContain(
      'B · A rather long option label that would not fit on one line of the panel at all',
    );
    expect(long.querySelector('[data-option-summary]')?.textContent).toContain(LONG);
    expect(long.querySelector('[data-option-tradeoff]')?.textContent).toContain(
      'A long trade-off as well, which goes with the summary on the same two lines.',
    );
    // "Recommended" is a quiet mark in the same spot, only on the recommended row
    const marks = panel.querySelectorAll('[data-option-recommended] [aria-label="Recommended by the agent"]');
    expect(marks).toHaveLength(1);
    expect(marks[0]!.closest('[data-option-row]')?.getAttribute('data-details-option')).toBe('opt_short');
  });

  it('keeps Choose off until a row is picked; picking marks the row', () => {
    const { panel } = openPanel();
    const choose = within(panel).getByRole('button', { name: 'Choose' }) as HTMLButtonElement;
    expect(choose.disabled).toBe(true);
    const row = within(panel).getByRole('button', { name: 'Choose C · Middle' });
    expect(row.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(row);
    expect(row.getAttribute('aria-pressed')).toBe('true');
    expect(row.querySelector('[data-option-mark]')?.getAttribute('data-option-mark')).toBe('on');
    expect(choose.disabled).toBe(false);
    // Picking another row moves the mark; nothing is answered yet
    fireEvent.click(within(panel).getByRole('button', { name: 'Choose A' }));
    expect(row.getAttribute('aria-pressed')).toBe('false');
    expect(panel.querySelector('[data-details-answer]')).toBeNull();
    fireEvent.click(choose);
    expect(panel.querySelector('[data-details-answer]')?.textContent).toContain('A');
    expect(within(panel).getByLabelText('Your choice')).toBeTruthy();
  });

  it('holds Choose, Ask for changes, Defer and Decline in that order, all on the 32 px scale', () => {
    const { panel } = openPanel();
    expect(actionsOf(panel)).toEqual(['choose', 'changes', 'defer', 'decline']);
    const buttons = [...panel.querySelectorAll<HTMLElement>('[data-answer-bar] button')];
    for (const b of buttons) {
      expect(b.style.height, b.getAttribute('aria-label')!).toBe('var(--spacing-ctl)');
      expect(b.style.width, 'a fixed width, not sized to its words').toBeTruthy();
      expect(b.getAttribute('title')?.trim()).toBeTruthy();
      expect(b.querySelector('svg')).toBeTruthy();
    }
    // The three secondary actions are icons only, with names
    for (const name of ['Ask for changes', 'Defer', 'Decline']) {
      const b = within(panel).getByRole('button', { name });
      expect(b.textContent?.trim()).toBe('');
      expect(b.style.width).toBe('var(--spacing-ctl)');
    }
    expect(within(panel).getByRole('button', { name: 'Choose' }).style.width).toBe('112px');
  });

  it('keeps the bar out of the scrolling part, so it stays in view', () => {
    const { panel } = openPanel();
    const bar = panel.querySelector<HTMLElement>('[data-details-choose]')!;
    // No scrolling box inside the panel holds the bar (the page's own scroll is outside it)
    const scroller = bar.closest('.overflow-y-auto');
    expect(scroller && panel.contains(scroller)).toBeFalsy();
    expect(bar.className).toContain('shrink-0');
    // The option rows scroll with the rest of the panel
    const listScroller = panel.querySelector('[data-answer-options]')!.closest('.overflow-y-auto');
    expect(listScroller && panel.contains(listScroller)).toBe(true);
  });

  it('nothing floats over Decline: the confirmation marks sit at the bottom left, away from every panel', () => {
    vi.useFakeTimers();
    const { panel, container } = openPanel();
    const decline = within(panel).getByRole('button', { name: 'Decline' }) as HTMLButtonElement;
    expect(decline.disabled).toBe(false);
    // Answering puts a mark on screen: it must not be on the right, where every panel opens
    fireEvent.click(within(panel).getByRole('button', { name: 'Defer' }));
    const stack = container.querySelector<HTMLElement>('[data-toast-stack]')!;
    expect(stack.children.length).toBe(1);
    expect(panel.contains(stack)).toBe(false);
    const cls = stack.className.split(/\s+/);
    expect(cls).toContain('fixed');
    expect(cls).toContain('left-65');
    expect(cls.some((c) => /^right-/.test(c))).toBe(false);
    // Every other floating control in the shell: none is pinned to the right
    for (const el of container.querySelectorAll<HTMLElement>('[class*="fixed"]')) {
      if (el.closest('[data-decision-details]') || el.className.includes('inset-0')) continue;
      expect(el.className, el.outerHTML.slice(0, 120)).not.toMatch(/(^|\s)(right|end)-/);
    }
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(stack.children.length).toBe(0);
  });

  it('after Defer and Change decision, nothing is marked and Choose is off again', () => {
    const { panel } = openPanel();
    fireEvent.click(within(panel).getByRole('button', { name: 'Choose C · Middle' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Defer' }));
    expect(within(panel).getByLabelText('Deferred by you')).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Reopen decision' }));
    const choose = within(panel).getByRole('button', { name: 'Choose' }) as HTMLButtonElement;
    expect(choose.disabled).toBe(true);
    expect(panel.querySelectorAll('[data-answer-option][aria-pressed="true"]')).toHaveLength(0);
    expect(panel.querySelector('[data-choice-note]')).toBeNull();
  });

  it('a box opened with Ask for changes stays open when a plain row is picked after it', () => {
    const data = answerData();
    data.decisions
      .find((d) => d.id === 'dec_rem_1')!
      .options.push({ id: 'opt_changes', label: 'D · Merge with changes', summary: 'After changes.' });
    const view = renderAt('/inbox?decision=dec_rem_1', data);
    const panel = view.container.querySelector<HTMLElement>('[data-decision-details="dec_rem_1"]')!;
    fireEvent.click(within(panel).getByRole('button', { name: 'Ask for changes' }));
    // The option that asks for changes is marked for the owner
    expect(
      within(panel).getByRole('button', { name: 'Choose D · Merge with changes' }).getAttribute('aria-pressed'),
    ).toBe('true');
    fireEvent.click(within(panel).getByRole('button', { name: 'Choose A' }));
    expect(panel.querySelector('[data-choice-note]')).toBeTruthy();
    // A row that asks for changes opens the box by itself; a plain row after it closes it
    fireEvent.click(within(panel).getByRole('button', { name: 'Ask for changes' }));
    expect(panel.querySelector('[data-choice-note]')).toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: 'Choose D · Merge with changes' }));
    expect(panel.querySelector('[data-choice-note]')).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Choose A' }));
    expect(panel.querySelector('[data-choice-note]')).toBeNull();
  });

  it('Ask for changes opens the reason box for the picked row and sends the reason with the answer', () => {
    const { panel } = openPanel();
    fireEvent.click(within(panel).getByRole('button', { name: 'Choose C · Middle' }));
    const ask = within(panel).getByRole('button', { name: 'Ask for changes' });
    fireEvent.click(ask);
    expect(ask.getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Reason' }), {
      target: { value: 'Shorter, please' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Send: C · Middle' }));
    expect(panel.querySelector('[data-details-answer]')?.textContent).toContain('C · Middle');
    expect(
      within(panel.querySelector<HTMLElement>('[data-comment-thread]')!).getByText(
        'C · Middle: Shorter, please',
      ),
    ).toBeTruthy();
  });

  it('Decline opens a reason box; sending declines with the reason in the thread', () => {
    const { panel } = openPanel();
    fireEvent.click(within(panel).getByRole('button', { name: 'Decline' }));
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Reason for declining' }), {
      target: { value: 'Not now' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Send' }));
    expect(within(panel).getByLabelText('Declined by you')).toBeTruthy();
    expect(
      within(panel.querySelector<HTMLElement>('[data-comment-thread]')!).getByText('Declined: Not now'),
    ).toBeTruthy();
  });

  it('answered: shows full chosen label and standalone owner note without truncation, and Change decision reopens it', () => {
    const data = answerData();
    const ops = data.decisions.find((d) => d.id === 'dec_ops_1')!;
    ops.ownerNote = 'Approved with staged rollout after verifying rollback path across all regions.';
    const view = renderAt('/inbox?decision=dec_ops_1', data);
    const panel = view.container.querySelector<HTMLElement>('[data-decision-details="dec_ops_1"]')!;
    const rows = rowsOf(panel);
    expect(rows.length).toBeGreaterThan(1);
    // Not buttons any more: nothing to pick until it is reopened
    expect(within(panel).queryByRole('button', { name: /^Choose/ })).toBeNull();
    expect(rows.filter((r) => r.querySelector('[data-option-mark="on"]'))).toHaveLength(1);
    expect(within(panel).getByLabelText('Your choice')).toBeTruthy();
    const answerBox = panel.querySelector<HTMLElement>('[data-details-answer]')!;
    const ownerNoteEl = answerBox.querySelector<HTMLElement>('[data-details-owner-note]')!;
    expect(ownerNoteEl.textContent).toContain(ops.ownerNote);
    expect(ownerNoteEl.innerHTML).not.toContain('truncate');
    fireEvent.click(within(panel).getByRole('button', { name: 'Change decision' }));
    expect(within(panel).getByRole('button', { name: 'Choose' })).toBeTruthy();
    expect(actionsOf(panel)).toEqual(['choose', 'changes', 'defer', 'decline']);
  });

  it('Ask for changes without picking an option shows Send and posts a change request keeping the decision open', async () => {
    const { panel, container } = openPanel();
    fireEvent.click(within(panel).getByRole('button', { name: 'Ask for changes' }));
    const input = within(panel).getByRole('textbox', { name: 'What should change' });
    const send = within(panel).getByRole('button', {
      name: 'Send change request',
    }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(send.textContent).toContain('Send');
    // Whitespace alone keeps Send disabled
    fireEvent.change(input, { target: { value: '   ' } });
    expect(send.disabled).toBe(true);
    // Typing real feedback enables Send
    fireEvent.change(input, { target: { value: 'Add before/after screenshots' } });
    expect(send.disabled).toBe(false);
    // Enter during IME composition must not submit prematurely
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(panel.querySelector('[data-choice-note]')).toBeTruthy();
    // Clicking Send posts to the thread, shows confirmation toast, closes the box, and keeps the decision open
    await act(async () => {
      fireEvent.click(send);
    });
    expect(panel.querySelector('[data-choice-note]')).toBeNull();
    expect(panel.querySelector('[data-details-answer]')).toBeNull();
    expect(within(panel).getByRole('button', { name: 'Choose' })).toBeTruthy();
    expect(
      within(panel.querySelector<HTMLElement>('[data-comment-thread]')!).getByText(
        'Changes requested: Add before/after screenshots',
      ),
    ).toBeTruthy();
    expect(container.querySelector('[data-toast-stack]')?.textContent).toContain(
      'Change request sent',
    );
  });

  it('standalone Ask for changes submits on Enter and routes explicit @mentions to that agent', async () => {
    const data = answerData();
    data.items.push({
      id: 'itm_otopus_probe',
      projectId: 'prj_rem',
      title: 'Otopus visual check',
      kind: 'action',
      status: 'in_progress',
      summary: 'Active agent item',
      assignee: 'otopus',
      outcomes: [],
      dependsOnItemIds: [],
      relatedDocumentIds: [],
      evidenceFileIds: [],
      updatedAt: '2026-12-19T00:00:00Z',
    });
    const view = renderAt('/inbox?decision=dec_rem_1', data);
    const panel = view.container.querySelector<HTMLElement>('[data-decision-details="dec_rem_1"]')!;
    fireEvent.click(within(panel).getByRole('button', { name: 'Ask for changes' }));
    const input = within(panel).getByRole('textbox', { name: 'What should change' });
    fireEvent.change(input, { target: { value: '@otopus attach dark mode capture' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(panel.querySelector('[data-choice-note]')).toBeNull();
    const thread = panel.querySelector<HTMLElement>('[data-comment-thread]')!;
    expect(thread.textContent).toContain('Changes requested: @otopus attach dark mode capture');
    // Routed directly to otopus rather than broadcast to everyone
    const postedRow = [...thread.querySelectorAll<HTMLElement>('[data-comment]')].find((el) =>
      el.textContent?.includes('attach dark mode capture'),
    );
    expect(postedRow).toBeTruthy();
    expect(postedRow?.querySelector('[data-comment-to]')?.getAttribute('data-comment-to')).toBe(
      'otopus',
    );
  });

  it('Ask for changes preserves typed text if the owner then picks an option row, and switches Send to that option', () => {
    const { panel } = openPanel();
    fireEvent.click(within(panel).getByRole('button', { name: 'Ask for changes' }));
    fireEvent.change(within(panel).getByRole('textbox', { name: 'What should change' }), {
      target: { value: 'Trim intro paragraph' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Choose C · Middle' }));
    const input = within(panel).getByRole('textbox', { name: 'Reason' }) as HTMLInputElement;
    expect(input.value).toBe('Trim intro paragraph');
    fireEvent.click(within(panel).getByRole('button', { name: 'Send: C · Middle' }));
    expect(panel.querySelector('[data-details-answer]')?.textContent).toContain('C · Middle');
    expect(
      within(panel.querySelector<HTMLElement>('[data-comment-thread]')!).getByText(
        'C · Middle: Trim intro paragraph',
      ),
    ).toBeTruthy();
  });

  it('keeps typed change request intact when server comment save fails', async () => {
    const data = answerData();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/comments') && init?.method === 'POST') {
        return new Response(JSON.stringify({ error: 'Server error' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const view = render(
        <WorkspaceProvider
          initialData={data}
          initialConnectionMode="server"
          initialMentionGroupsLoaded={true}
        >
          <MemoryRouter initialEntries={['/inbox?decision=dec_rem_1']}>
            <Routes>
              <Route element={<AppShell />}>
                <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
                <Route path="/inbox" element={<NeedsYouPage />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </WorkspaceProvider>,
      );
      const panel = view.container.querySelector<HTMLElement>('[data-decision-details="dec_rem_1"]')!;
      expect(panel).toBeTruthy();
      fireEvent.click(within(panel).getByRole('button', { name: 'Ask for changes' }));
      const input = within(panel).getByRole('textbox', { name: 'What should change' }) as HTMLInputElement;
      fireEvent.change(input, { target: { value: 'Keep my draft on error' } });
      await act(async () => {
        fireEvent.click(within(panel).getByRole('button', { name: 'Send change request' }));
      });
      // Box stays open with the user's text preserved so they can retry
      expect(panel.querySelector('[data-choice-note]')).toBeTruthy();
      expect(
        (within(panel).getByRole('textbox', { name: 'What should change' }) as HTMLInputElement).value,
      ).toBe('Keep my draft on error');
      expect(view.container.querySelector('[data-toast-stack]')?.textContent).toContain(
        'Could not save comment',
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('switching to another open decision resets the change request box and option selection', () => {
    const data = answerData();
    const ops = data.decisions.find((d) => d.id === 'dec_ops_1')!;
    ops.status = 'open';
    ops.chosenOptionId = undefined;
    const view = renderAt('/inbox?decision=dec_rem_1', data);
    const panel1 = view.container.querySelector<HTMLElement>('[data-decision-details="dec_rem_1"]')!;
    fireEvent.click(within(panel1).getByRole('button', { name: 'Ask for changes' }));
    fireEvent.change(within(panel1).getByRole('textbox', { name: 'What should change' }), {
      target: { value: 'Only for first decision' },
    });
    expect(panel1.querySelector('[data-choice-note]')).toBeTruthy();
    // Click second open decision row in Inbox
    const secondRow = view.container.querySelector<HTMLElement>('[data-decision-row="dec_ops_1"] a')!;
    fireEvent.click(secondRow);
    const panel2 = view.container.querySelector<HTMLElement>('[data-decision-details="dec_ops_1"]')!;
    expect(panel2).toBeTruthy();
    expect(panel2.querySelector('[data-choice-note]')).toBeNull();
    expect((within(panel2).getByRole('button', { name: 'Choose' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('does not auto-select a "Keep unchanged" option and defers unresolved @group tokens to server when groups are unloaded', async () => {
    const data = answerData();
    const rem = data.decisions.find((d) => d.id === 'dec_rem_1')!;
    rem.options = [
      { id: 'opt_ship', label: 'Ship now', summary: 'Proceed.' },
      { id: 'opt_keep', label: 'Keep unchanged', summary: 'Do not modify.' },
    ];
    const payloads: Array<{ body?: string; to?: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('/comments') && init?.method === 'POST') {
          payloads.push(JSON.parse(String(init.body)) as { body?: string; to?: string });
          return new Response(
            JSON.stringify({
              comment: {
                id: 'cmt_srv_1',
                author: 'owner',
                to: 'design-team',
                body: 'Changes requested: @design-team check spacing',
                createdAt: '2026-12-19T12:00:00Z',
              },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
    try {
      const view = render(
        <WorkspaceProvider
          initialData={data}
          initialConnectionMode="server"
          initialMentionGroupsLoaded={false}
        >
          <MemoryRouter initialEntries={['/inbox?decision=dec_rem_1']}>
            <Routes>
              <Route element={<AppShell />}>
                <Route path="/inbox" element={<NeedsYouPage />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </WorkspaceProvider>,
      );
      const panel = view.container.querySelector<HTMLElement>('[data-decision-details="dec_rem_1"]')!;
      fireEvent.click(within(panel).getByRole('button', { name: 'Ask for changes' }));
      // "Keep unchanged" must NOT be auto-selected as a change-request option
      expect(
        within(panel).getByRole('button', { name: 'Choose Keep unchanged' }).getAttribute('aria-pressed'),
      ).toBe('false');
      fireEvent.change(within(panel).getByRole('textbox', { name: 'What should change' }), {
        target: { value: '@design-team check spacing' },
      });
      await act(async () => {
        fireEvent.click(within(panel).getByRole('button', { name: 'Send change request' }));
      });
      expect(payloads).toHaveLength(1);
      // Must omit `to` rather than broadcasting `to: 'all'` when custom groups aren't loaded yet
      expect(payloads[0]!.to).toBeUndefined();
      expect(panel.querySelector('[data-details-answer]')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
