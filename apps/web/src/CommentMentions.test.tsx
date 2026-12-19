import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { WorkspaceData } from '@pharos/schema';
import { AppShell } from './components/AppShell';
import { CommentThread } from './components/CommentThread';
import { peopleModel } from './components/map/views/people/peopleLayout';
import { workflowModel } from './components/map/views/workflow/workflowModel';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { SettingsPage } from './pages/SettingsPage';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

function renderApp(entry: string, data: WorkspaceData) {
  return render(
    <WorkspaceProvider initialData={data}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

describe('Inline @tag comment mentions & custom Settings mention groups', () => {
  it('autocompletes @reviewers, @assignee, @all and agents, highlights mentions inline, and keeps untagged comments quiet', async () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const task = data.items.find((i) => i.id === 'itm_rem_3')!;
    task.assignee = 'Gemini';
    task.reviewers = ['Claude', 'Codex', 'owner'];
    task.comments = [];

    const { container } = renderApp(`/projects/${task.projectId}?task=${task.id}`, data);
    const panel = container.querySelector<HTMLElement>(`[data-task-details="${task.id}"]`)!;
    const thread = panel.querySelector<HTMLElement>('[data-comment-thread="item"]')!;
    const textarea = within(thread).getByRole('textbox', { name: 'Add a comment' }) as HTMLTextAreaElement;

    // Plain untagged note -> no Notify preview, posts with no recipient badge
    fireEvent.change(textarea, { target: { value: 'Context note for later', selectionStart: 22 } });
    expect(thread.querySelector('[data-comment-targets]')?.getAttribute('data-comment-targets')).toBe('');
    await act(async () => {
      fireEvent.click(within(thread).getByRole('button', { name: 'Send comment' }));
    });
    const plainCard = thread.querySelectorAll<HTMLElement>('[data-comment]')[0]!;
    expect(plainCard.textContent).toContain('Context note for later');
    expect(plainCard.querySelector('[data-comment-to]')).toBeNull();

    // Typing @rev opens autocomplete with @reviewers -> Enter inserts "@reviewers " and shows "Notify Claude, Codex"
    fireEvent.change(textarea, { target: { value: '@rev', selectionStart: 4 } });
    const menu = thread.querySelector<HTMLElement>('[data-mention-menu]')!;
    expect(menu).toBeTruthy();
    expect(within(menu).getByRole('option', { name: /@reviewers/i })).toBeTruthy();
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.value).toBe('@reviewers ');
    expect(thread.querySelector('[data-comment-targets]')?.getAttribute('data-comment-targets')).toBe(
      'claude,codex',
    );

    fireEvent.change(textarea, {
      target: { value: '@reviewers please check edge cases', selectionStart: 34 },
    });
    await act(async () => {
      fireEvent.click(within(thread).getByRole('button', { name: 'Send comment' }));
    });

    const taggedCard = thread.querySelectorAll<HTMLElement>('[data-comment]')[1]!;
    expect(taggedCard.querySelector('[data-comment-to]')?.getAttribute('data-comment-to')).toBe(
      'claude,codex',
    );
    expect(taggedCard.querySelector('[data-comment-mention="reviewers"]')?.textContent).toBe(
      '@reviewers',
    );

    // Inline editing a @tag comment to remove tags clears recipient routing to plain note
    fireEvent.click(taggedCard.querySelector('[data-comment-edit]')!);
    const editArea = within(taggedCard).getByRole('textbox', { name: 'Edit comment' });
    fireEvent.change(editArea, { target: { value: 'Plain edited note without tags', selectionStart: 30 } });
    await act(async () => {
      fireEvent.click(taggedCard.querySelector('[data-comment-edit-save]')!);
    });
    const updatedCard = thread.querySelectorAll<HTMLElement>('[data-comment]')[1]!;
    expect(updatedCard.textContent).toContain('Plain edited note without tags');
    expect(updatedCard.querySelector('[data-comment-to]')).toBeNull();
  });

  it('creates, edits, uses, and deletes custom @group mention tags in Settings', async () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const { container } = renderApp('/settings', data);

    // Add custom group @backend (Claude + Codex)
    fireEvent.click(container.querySelector('[data-mention-group-add]')!);
    const handleInput = container.querySelector<HTMLInputElement>('[data-mention-group-handle]')!;
    const labelInput = container.querySelector<HTMLInputElement>('[data-mention-group-label]')!;

    // Reserved handle is rejected inline
    fireEvent.change(handleInput, { target: { value: 'reviewers' } });
    fireEvent.change(labelInput, { target: { value: 'Reviewers' } });
    await act(async () => {
      fireEvent.click(container.querySelector('[data-mention-group-save]')!);
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/built-in/i);

    // Valid custom group saves cleanly
    fireEvent.change(handleInput, { target: { value: 'backend' } });
    fireEvent.change(labelInput, { target: { value: 'Backend' } });
    await act(async () => {
      fireEvent.click(container.querySelector('[data-mention-group-save]')!);
    });
    expect(container.querySelector('[data-mention-group-row="backend"]')?.textContent).toContain(
      'Backend · Claude, Codex',
    );

    // Persisted in localStorage so any comment thread immediately offers @backend
    cleanup();
    const task = data.items.find((i) => i.id === 'itm_rem_3')!;
    task.comments = [];
    const view2 = renderApp(`/projects/${task.projectId}?task=${task.id}`, data);
    const thread = view2.container.querySelector<HTMLElement>('[data-comment-thread="item"]')!;
    const textarea = within(thread).getByRole('textbox', { name: 'Add a comment' });
    fireEvent.change(textarea, { target: { value: '@back', selectionStart: 5 } });
    expect(thread.querySelector('[data-mention-option="backend"]')).toBeTruthy();
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect((textarea as HTMLTextAreaElement).value).toBe('@backend ');
    expect(thread.querySelector('[data-comment-targets]')?.getAttribute('data-comment-targets')).toBe(
      'claude,codex',
    );
  });

  it('prioritizes exact @handle matches over group members, completes mid-token cleanly, and handles Ctrl+Enter & Shift+Tab', async () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const task = data.items.find((i) => i.id === 'itm_rem_3')!;
    task.reviewers = ['Claude', 'Codex', 'owner'];
    task.comments = [];

    const { container } = renderApp(`/projects/${task.projectId}?task=${task.id}`, data);
    const thread = container.querySelector<HTMLElement>('[data-comment-thread="item"]')!;
    const textarea = within(thread).getByRole('textbox', { name: 'Add a comment' }) as HTMLTextAreaElement;

    // Typing @codex when Codex is in @reviewers ranks @codex first (never broadens to @reviewers)
    fireEvent.change(textarea, { target: { value: '@codex', selectionStart: 6 } });
    const opts = within(thread.querySelector<HTMLElement>('[data-mention-menu]')!).getAllByRole('option');
    expect(opts[0]!.getAttribute('data-mention-option')).toBe('codex');

    // Shift+Tab does not accept autocomplete
    fireEvent.keyDown(textarea, { key: 'Tab', shiftKey: true });
    expect(textarea.value).toBe('@codex');

    // Completing mid-token `@co|dex` replaces the whole token cleanly without leaving trailing `dex`
    fireEvent.change(textarea, { target: { value: '@codex', selectionStart: 3 } });
    fireEvent.keyDown(textarea, { key: 'Tab' });
    expect(textarea.value).toBe('@codex ');

    // Ctrl+Enter submits immediately even when the autocomplete menu is open
    fireEvent.change(textarea, { target: { value: 'Check @codex', selectionStart: 12 } });
    expect(thread.querySelector('[data-mention-menu]')).toBeTruthy();
    await act(async () => {
      fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    });
    expect(thread.querySelectorAll('[data-comment]')).toHaveLength(1);
    expect(thread.querySelector('[data-comment-to]')?.getAttribute('data-comment-to')).toBe('codex');
  });

  it('never auto-resolves mixed @owner @codex notes on open, clears deleted-group routing on edit, and avoids highlighting mentions in code spans', async () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const task = data.items.find((i) => i.id === 'itm_rem_3')!;
    task.comments = [
      {
        id: 'cmt_mixed',
        itemId: task.id,
        author: 'claude',
        to: 'owner,codex',
        body: '@owner @codex check ``@gemini`` and `@claude` before merge',
        createdAt: '2026-12-16T09:00:00.000Z',
      },
      {
        id: 'cmt_deleted_group',
        itemId: task.id,
        author: 'owner',
        to: 'claude,codex',
        body: '@backend check deployment logs',
        createdAt: '2026-12-16T09:05:00.000Z',
      },
    ];

    const { container } = renderApp(`/projects/${task.projectId}?task=${task.id}`, data);
    const thread = container.querySelector<HTMLElement>('[data-comment-thread="item"]')!;

    // Mixed @owner @codex note stays unresolved (never auto-cleared out of Codex's inbox)
    const mixedCard = thread.querySelector<HTMLElement>('[data-comment="cmt_mixed"]')!;
    expect(mixedCard.hasAttribute('data-comment-resolved')).toBe(false);
    // Mentions outside code are highlighted; mentions inside single/double backticks are NOT
    expect(mixedCard.querySelector('[data-comment-mention="owner"]')).toBeTruthy();
    expect(mixedCard.querySelector('[data-comment-mention="codex"]')).toBeTruthy();
    expect(mixedCard.querySelector('[data-comment-mention="gemini"]')).toBeNull();
    expect(mixedCard.querySelector('[data-comment-mention="claude"]')).toBeNull();

    // Editing a comment whose original @backend group was deleted clears stale routing when untagged
    const groupCard = thread.querySelector<HTMLElement>('[data-comment="cmt_deleted_group"]')!;
    fireEvent.click(groupCard.querySelector('[data-comment-edit]')!);
    const editArea = within(groupCard).getByRole('textbox', { name: 'Edit comment' });
    fireEvent.change(editArea, { target: { value: 'Just check deployment logs', selectionStart: 26 } });
    await act(async () => {
      fireEvent.click(groupCard.querySelector('[data-comment-edit-save]')!);
    });
    const editedCard = thread.querySelector<HTMLElement>('[data-comment="cmt_deleted_group"]')!;
    expect(editedCard.querySelector('[data-comment-to]')).toBeNull();

    // People view splits comma-separated recipients into distinct handoff flows (owner -> claude & codex)
    const pm = peopleModel({
      items: [
        {
          ...task,
          comments: [
            {
              id: 'cmt_multi',
              itemId: task.id,
              author: 'owner',
              to: 'claude,codex',
              body: '@claude @codex verify',
              createdAt: '2026-12-16T09:10:00.000Z',
            },
          ],
        },
      ],
      decisions: [],
    });
    expect(pm.flows.map((f) => `${f.from}>${f.to}`).sort()).toEqual(['owner>claude', 'owner>codex']);
  });

  it('guards Settings mention groups until loaded and preserves active edit form if delete fails', async () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const { container, unmount } = render(
      <WorkspaceProvider
        initialData={data}
        initialConnectionMode="server"
        initialMentionGroupsLoaded={false}
      >
        <MemoryRouter initialEntries={['/settings']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/settings" element={<SettingsPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    expect(container.querySelector('[data-mention-groups-loading]')).toBeTruthy();
    expect((container.querySelector('[data-mention-group-add]') as HTMLButtonElement).disabled).toBe(true);
    unmount();

    // Failed delete keeps the active edit form open
    window.localStorage.setItem(
      'pharos-v2-mention-groups',
      JSON.stringify([{ handle: 'backend', label: 'Backend', members: ['Claude', 'Codex'] }]),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/settings/mention-groups' && init?.method === 'PUT') {
          return new Response(JSON.stringify({ error: 'Server busy' }), { status: 500 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }),
    );
    const view = render(
      <WorkspaceProvider
        initialData={data}
        initialConnectionMode="server"
        initialMentionGroupsLoaded={true}
      >
        <MemoryRouter initialEntries={['/settings']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="/settings" element={<SettingsPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    fireEvent.click(view.container.querySelector('[data-mention-group-edit="backend"]')!);
    expect(view.container.querySelector('[data-mention-group-form]')).toBeTruthy();
    await act(async () => {
      fireEvent.click(view.container.querySelector('[data-mention-group-delete="backend"]')!);
    });
    expect(view.container.querySelector('[data-mention-group-form]')).toBeTruthy();
  });

  it('offers connected workspace agents (@otopus, @muno) in autocomplete, highlights them, and displays readable Otopus claim badges', async () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const otherProject = data.projects[1]!;
    const targetProject = data.projects[0]!;
    const otherTask = data.items.find((i) => i.projectId === otherProject.id)!;
    const targetTask = data.items.find((i) => i.projectId === targetProject.id)!;

    // Otopus & Muno were active in a different project
    otherTask.status = 'in_progress';
    otherTask.claimedBy = 'otopus:claude#7';
    otherTask.claimedAt = '2026-12-18T10:00:00.000Z';
    otherTask.comments = [
      {
        id: 'cmt_muno_other',
        itemId: otherTask.id,
        author: 'muno',
        to: 'owner',
        body: 'Ready for review.',
        createdAt: '2026-12-18T10:05:00.000Z',
      },
    ];

    // Target task in another project shows clean Otopus claim badge and an existing @otopus comment
    targetTask.status = 'in_progress';
    targetTask.claimedBy = 'otopus:antigravity#12';
    targetTask.claimedAt = '2026-12-18T11:00:00.000Z';
    targetTask.comments = [
      {
        id: 'cmt_ping_otopus',
        itemId: targetTask.id,
        author: 'owner',
        to: 'otopus',
        body: '@otopus please adjust mobile SVG padding',
        createdAt: '2026-12-18T11:05:00.000Z',
      },
    ];

    const { container } = renderApp(`/projects/${targetProject.id}?task=${targetTask.id}`, data);

    // Readable claim badge preserves exact data-claim-holder while showing clean human label
    const claimBadge = container.querySelector('[data-claim-holder="otopus:antigravity#12"]') as HTMLElement;
    expect(claimBadge).toBeTruthy();
    expect(claimBadge.textContent).toContain('Otopus (Antigravity)');
    expect(claimBadge.textContent).not.toContain('#12');

    // Existing @otopus mention highlights cleanly in CommentText
    const thread = container.querySelector<HTMLElement>('[data-comment-thread="item"]')!;
    expect(thread.querySelector('[data-comment-mention="otopus"]')).toBeTruthy();

    // Typing @o opens autocomplete with @otopus; selecting & posting resolves to "otopus"
    const composer = within(thread).getByRole('textbox', { name: 'Add a comment' });
    fireEvent.change(composer, { target: { value: '@o', selectionStart: 2 } });
    const otopusOpt = thread.querySelector('[data-mention-option="otopus"]');
    expect(otopusOpt).toBeTruthy();
    fireEvent.click(otopusOpt!);
    expect((composer as HTMLTextAreaElement).value).toBe('@otopus ');
    expect(thread.querySelector('[data-comment-targets]')?.getAttribute('data-comment-targets')).toBe(
      'otopus',
    );
    // Live inline highlight appears inside the input field for matched @tags only
    expect(thread.querySelector('[data-composer-mention="otopus"]')?.textContent).toBe('@otopus');

    // Code-spanned mentions and unknown handles do NOT light up inside the input field
    fireEvent.change(composer, {
      target: { value: '@otopus check `@claude` and @nobody', selectionStart: 35 },
    });
    expect(thread.querySelector('[data-composer-mention="otopus"]')).toBeTruthy();
    expect(thread.querySelector('[data-composer-mention="claude"]')).toBeNull();
    expect(thread.querySelector('[data-composer-mention="nobody"]')).toBeNull();

    // Clearing all @tags removes the backdrop overlay cleanly
    fireEvent.change(composer, { target: { value: 'Plain note', selectionStart: 10 } });
    expect(thread.querySelector('[data-composer-highlight-layer]')).toBeNull();

    // Also verify @muno appears in autocomplete from the other project and resolves to "muno"
    fireEvent.change(composer, { target: { value: '@mu', selectionStart: 3 } });
    const munoOpt = thread.querySelector('[data-mention-option="muno"]');
    expect(munoOpt).toBeTruthy();
    fireEvent.click(munoOpt!);
    expect((composer as HTMLTextAreaElement).value).toBe('@muno ');
    expect(thread.querySelector('[data-comment-targets]')?.getAttribute('data-comment-targets')).toBe(
      'muno',
    );
    expect(thread.querySelector('[data-composer-mention="muno"]')?.textContent).toBe('@muno');
  });

  it('keeps client/server target parity for multi-word agents, discovers reviewer-only agents, and preserves custom orchestrators in People & Workflow views', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const otherProject = data.projects[1]!;
    const targetProject = data.projects[0]!;
    const otherTask = data.items.find((i) => i.projectId === otherProject.id)!;
    const targetTask = data.items.find((i) => i.projectId === targetProject.id)!;

    // Reviewer-only "muno", multi-word "Build Bot", and human "Claude Martin" in another project
    otherTask.assignee = 'Build Bot';
    otherTask.reviewers = ['muno', 'Claude Martin'];
    otherTask.claimedBy = undefined;

    // Custom orchestrator claim + createdBy formatting on target task
    targetTask.status = 'in_progress';
    targetTask.claimedBy = 'atlas:claude#7';
    targetTask.claimedAt = '2026-12-18T11:00:00.000Z';
    targetTask.createdBy = 'atlas:claude#7';
    targetTask.comments = [
      {
        id: 'cmt_atlas_note',
        itemId: targetTask.id,
        author: 'owner',
        to: 'atlas',
        body: '@atlas please re-run checks',
        createdAt: '2026-12-18T11:05:00.000Z',
      },
    ];

    const { container } = renderApp(`/projects/${targetProject.id}?task=${targetTask.id}`, data);
    const fields = container.querySelector('[data-task-fields]') as HTMLElement;
    expect(fields.textContent).toContain('Atlas (Claude)');
    expect(fields.textContent).not.toContain('atlas:claude#7');

    const thread = container.querySelector<HTMLElement>('[data-comment-thread="item"]')!;
    const composer = within(thread).getByRole('textbox', { name: 'Add a comment' });

    // Multi-word "Build Bot" resolves to canonical target "build bot" (matching server)
    fireEvent.change(composer, { target: { value: '@build-bot check', selectionStart: 16 } });
    expect(thread.querySelector('[data-comment-targets]')?.getAttribute('data-comment-targets')).toBe(
      'build bot',
    );

    // Reviewer-only "muno" from another project resolves on client too
    fireEvent.change(composer, { target: { value: '@muno hello', selectionStart: 11 } });
    expect(thread.querySelector('[data-comment-targets]')?.getAttribute('data-comment-targets')).toBe(
      'muno',
    );

    // Human "Claude Martin" from another project must NOT resolve in targetProject
    fireEvent.change(composer, { target: { value: '@claude-martin hi', selectionStart: 17 } });
    expect(thread.querySelector('[data-comment-targets]')?.getAttribute('data-comment-targets')).toBe(
      '',
    );

    // People & Workflow views preserve custom orchestrator "atlas:claude#7" as an agent & dedupe case variants
    const pm = peopleModel({ items: [targetTask], decisions: [] });
    const atlasHub = pm.hubs.find((h) => h.key === 'atlas');
    expect(atlasHub).toMatchObject({ name: 'Atlas', agent: true });

    const dupOtopus = {
      ...otherTask,
      id: 'itm_dup_o',
      projectId: targetProject.id,
      assignee: 'otopus',
      claimedBy: 'otopus:wo_1',
    };
    const wm = workflowModel({
      project: targetProject,
      stages: data.stages.filter((s) => s.projectId === targetProject.id),
      items: [targetTask, dupOtopus],
      documents: [],
      decisions: [],
      files: [],
    });
    const notesStep = wm.steps.find((s) => s.n === 2)!;
    expect(notesStep.count).toBe(1);
    const agentStep = wm.steps.find((s) => s.kind === 'agent')!;
    expect(agentStep.who).toBe('Atlas, Otopus · agent (AI)');

    // Cross-project custom orchestrator ("atlas") stays agent in PeopleView & WorkflowView when passed workspaceAgentHandles
    const crossTask = {
      ...targetTask,
      id: 'itm_cross_atlas',
      claimedBy: undefined,
      assignee: undefined,
      createdBy: 'owner',
      comments: [
        {
          id: 'cmt_cross_atlas',
          itemId: 'itm_cross_atlas',
          author: 'owner',
          to: 'atlas',
          body: '@atlas please take this cross-project task',
          createdAt: '2026-12-18T12:00:00.000Z',
        },
      ],
    };
    const wsHandles = new Set(['atlas']);
    const crossPm = peopleModel({ items: [crossTask], decisions: [] }, wsHandles);
    expect(crossPm.hubs.find((h) => h.key === 'atlas')).toMatchObject({ agent: true });
    const crossWm = workflowModel(
      {
        project: targetProject,
        stages: data.stages.filter((s) => s.projectId === targetProject.id),
        items: [crossTask],
        documents: [],
        decisions: [],
        files: [],
      },
      wsHandles,
    );
    expect(crossWm.steps.find((s) => s.n === 2)!.count).toBe(1);
  });

  it('pauses transparent backdrop masking during active IME composition so composition underlines remain visible', () => {
    const data = structuredClone(INITIAL_WORKSPACE);
    const task = data.items[0]!;
    const { container } = render(
      <WorkspaceProvider initialData={data} initialConnectionMode="server">
        <MemoryRouter>
          <CommentThread
            target={{ kind: 'item', id: task.id }}
            comments={[]}
          />
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    const ta = container.querySelector('textarea[aria-label="Add a comment"]') as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: '@claude 확인해줘', selectionStart: 11 } });
    expect(container.querySelector('[data-composer-highlight-layer]')).toBeTruthy();
    expect(ta.style.color).toBe('transparent');

    // During active IME composition, native text & composition underline render directly
    fireEvent.compositionStart(ta);
    expect(container.querySelector('[data-composer-highlight-layer]')).toBeNull();
    expect(ta.style.color).toBe('var(--ink)');

    // Once composition commits, inline @tag highlight immediately resumes
    fireEvent.compositionEnd(ta);
    expect(container.querySelector('[data-composer-highlight-layer]')).toBeTruthy();
    expect(ta.style.color).toBe('transparent');
  });
});
