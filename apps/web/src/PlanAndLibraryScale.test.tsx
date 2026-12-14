import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { AttachedFile, Decision, Item, PharosDocument, Stage, WorkspaceData } from '@pharos/schema';
import { INITIAL_WORKSPACE } from './data/fixtures';
import { computePlanLayout, PLAN_W_HISTORY } from './components/map/views/plan/planLayout';
import { groupOnStages, mapContextFor } from './lib/mapPlaces';
import { TaskList, DEFAULT_TASK_FILTERS } from './components/TaskList';
import { ListView } from './components/map/views/list/ListView';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { sidebarLayer } from './state/sidebarLayer';
import { WorkspaceProvider } from './state/workspace';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.history.pushState({}, '', '/');
});

function makeLargePlanWorkspace(doneStagesCount = 10): WorkspaceData {
  const base = structuredClone(INITIAL_WORKSPACE);
  const project = {
    ...base.projects[0]!,
    id: 'prj_long',
    slug: 'long-project',
    name: 'Long Roadmap',
    currentStageId: `stg_long_${doneStagesCount}`,
    isSample: false,
  };
  const stages: Stage[] = [];
  const items: Item[] = [];
  const templateItem = base.items[0]!;
  for (let i = 0; i < doneStagesCount; i++) {
    const sid = `stg_long_${i}`;
    stages.push({
      id: sid,
      projectId: project.id,
      title: `M${i + 1} · Completed Phase ${i + 1}`,
      order: i,
      status: 'done',
      summary: `Completed stage ${i + 1}`,
    });
    for (let t = 0; t < 3; t++) {
      items.push({
        ...templateItem,
        id: `itm_long_${i}_${t}`,
        projectId: project.id,
        stageId: sid,
        title: `Completed task ${i + 1}.${t + 1}`,
        status: 'done',
        dependsOnItemIds: [],
        relatedDocumentIds: [],
        evidenceFileIds: [],
        comments: [],
      });
    }
  }
  const activeSid = `stg_long_${doneStagesCount}`;
  const nextSid = `stg_long_${doneStagesCount + 1}`;
  stages.push(
    {
      id: activeSid,
      projectId: project.id,
      title: `M${doneStagesCount + 1} · Active Work`,
      order: doneStagesCount,
      status: 'active',
      summary: 'Active stage',
    },
    {
      id: nextSid,
      projectId: project.id,
      title: `M${doneStagesCount + 2} · Upcoming`,
      order: doneStagesCount + 1,
      status: 'upcoming',
      summary: 'Next stage',
    },
  );
  items.push(
    {
      ...templateItem,
      id: 'itm_long_active_1',
      projectId: project.id,
      stageId: activeSid,
      title: 'Current open deliverable',
      status: 'in_progress',
      dependsOnItemIds: [],
      relatedDocumentIds: [],
      evidenceFileIds: [],
      comments: [],
    },
    {
      ...templateItem,
      id: 'itm_long_next_1',
      projectId: project.id,
      stageId: nextSid,
      title: 'Upcoming milestone',
      status: 'open',
      dependsOnItemIds: [],
      relatedDocumentIds: [],
      evidenceFileIds: [],
      comments: [],
    },
  );

  return {
    ...base,
    projects: [project],
    stages,
    items,
    documents: [],
    decisions: [],
    files: [],
    requests: [],
  };
}

function makeLargeLibraryWorkspace(): WorkspaceData {
  const base = structuredClone(INITIAL_WORKSPACE);
  const project = {
    ...base.projects[0]!,
    id: 'prj_scale',
    slug: 'scale-lib',
    name: 'Scale Library',
    isSample: false,
  };
  const docTemplate = base.documents[0]!;
  const fileTemplate = base.files[0]!;
  const topics = Array.from({ length: 16 }, (_, idx) => `Topic ${String(idx + 1).padStart(2, '0')}`);

  const documents: PharosDocument[] = [];
  // 10 pinned reports across multiple topics
  for (let i = 0; i < 10; i++) {
    documents.push({
      ...docTemplate,
      id: `doc_pin_${i}`,
      projectId: project.id,
      folder: topics[i % 4]!,
      topic: topics[i % 4]!,
      title: `Pinned Report ${String(i + 1).padStart(2, '0')}`,
      takeaway: `Pinned summary ${i + 1}`,
      pinned: true,
      html: '<main><h1>Pinned</h1></main>',
      htmlOmitted: undefined,
      sourceFileIds: [],
      comments: [],
      updatedAt: `2026-12-${String(14 - (i % 9)).padStart(2, '0')}T10:00:00.000Z`,
      lastViewedAt: '2026-12-14T11:00:00.000Z',
    });
  }
  // 95 non-pinned reports (including 35 older than 30 days and some unread)
  for (let i = 0; i < 95; i++) {
    const isOld = i >= 60;
    const isUnread = i === 90 || i === 91;
    documents.push({
      ...docTemplate,
      id: `doc_reg_${i}`,
      projectId: project.id,
      folder: topics[i % topics.length]!,
      topic: topics[i % topics.length]!,
      title: `${isUnread ? 'AAA Unread' : 'Regular'} Report ${String(i + 1).padStart(3, '0')}`,
      takeaway: `Takeaway ${i + 1}`,
      pinned: false,
      html: '<main><h1>Report</h1></main>',
      htmlOmitted: undefined,
      sourceFileIds: [],
      comments: [],
      updatedAt: isOld
        ? `2026-09-${String((i % 28) + 1).padStart(2, '0')}T10:00:00.000Z`
        : `2026-12-${String(14 - (i % 13)).padStart(2, '0')}T10:00:00.000Z`,
      lastViewedAt: isUnread ? undefined : '2026-12-14T11:00:00.000Z',
    });
  }

  const files: AttachedFile[] = Array.from({ length: 60 }, (_, idx) => ({
    ...fileTemplate,
    id: `file_scale_${idx}`,
    projectId: project.id,
    folder: topics[idx % 4]!,
    topic: topics[idx % 4]!,
    name: idx % 3 === 0 ? `spec-${idx}.pdf` : `diagram-${idx}.png`,
    fileType: idx % 3 === 0 ? 'pdf' : 'image',
    updatedAt: '2026-12-10T10:00:00.000Z',
  }));

  return {
    ...base,
    projects: [project],
    stages: [],
    items: [],
    documents,
    decisions: [],
    files,
    requests: [],
  };
}

describe('Plan auto-fold completed past stages', () => {
  it('auto-folds 10 completed prior stages into a compact left-edge Completed stack and expands/re-folds inline in 1 click', () => {
    const data = makeLargePlanWorkspace(10);
    const ctx = mapContextFor(data, 'prj_long')!;
    const foldedLayout = computePlanLayout({
      stages: ctx.stages,
      items: ctx.items,
      documents: ctx.documents,
      decisions: ctx.decisions,
      files: ctx.files,
      stageRelated: groupOnStages(ctx),
      currentStageId: ctx.project.currentStageId ?? undefined,
    });

    expect(foldedLayout.plan?.history?.folded).toBe(true);
    expect(foldedLayout.plan?.history?.stageIds).toHaveLength(10);
    expect(foldedLayout.plan?.history?.rect.w).toBe(PLAN_W_HISTORY);
    expect(foldedLayout.plan?.total.done).toBe(30);
    expect(foldedLayout.plan?.total.all).toBe(32);
    // Compact width keeps active/upcoming stages near 100% scale vs 12 expanded columns
    const expandedLayout = computePlanLayout({
      stages: ctx.stages,
      items: ctx.items,
      documents: ctx.documents,
      decisions: ctx.decisions,
      files: ctx.files,
      stageRelated: groupOnStages(ctx),
      planHistoryOpen: true,
      currentStageId: ctx.project.currentStageId ?? undefined,
    });
    expect(foldedLayout.width).toBeLessThan(850);
    expect(expandedLayout.width).toBeGreaterThan(1800);

    // Interactive render: 2 visible phase columns + 1 Completed history stack
    const { container } = render(
      <WorkspaceProvider initialData={data} initialConnectionMode="offline">
        <MemoryRouter initialEntries={['/projects/prj_long']}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    const historyCard = container.querySelector<HTMLElement>('[data-plan-history]')!;
    expect(historyCard).toBeTruthy();
    expect(historyCard.dataset['planHistoryCount']).toBe('10');
    expect(container.querySelectorAll('[data-map-phase]')).toHaveLength(2);
    expect(container.querySelector('[data-plan-total]')?.textContent).toContain('30 of 32 tasks done');

    // 1-click inline expand shows all 12 phases + Fold button
    fireEvent.click(historyCard);
    expect(container.querySelector('[data-plan-history]')).toBeNull();
    expect(container.querySelectorAll('[data-map-phase]')).toHaveLength(12);
    const foldBtn = container.querySelector<HTMLElement>('[data-plan-history-fold]')!;
    expect(foldBtn).toBeTruthy();
    expect(foldBtn.textContent).toContain('Fold 10 completed');

    // 1-click re-fold restores compact Completed stack
    fireEvent.click(foldBtn);
    expect(container.querySelector('[data-plan-history]')).toBeTruthy();
    expect(container.querySelectorAll('[data-map-phase]')).toHaveLength(2);
  });

  it('safety guard surfaces a completed prior stage whenever it has a waiting owner comment or open decision', () => {
    const data = makeLargePlanWorkspace(6);
    // Add an owner-addressed waiting comment to completed stage 2 (stg_long_2)
    const targetItem = data.items.find((i) => i.stageId === 'stg_long_2')!;
    targetItem.comments = [
      {
        id: 'cmt_wait_hist',
        itemId: targetItem.id,
        author: 'claude',
        to: 'owner',
        body: 'Needs quick double-check',
        requiresAck: true,
        createdAt: '2026-12-14T10:00:00.000Z',
      },
    ];

    const { container } = render(
      <WorkspaceProvider initialData={data} initialConnectionMode="offline">
        <MemoryRouter initialEntries={['/projects/prj_long']}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    // Stage 2 is surfaced visibly instead of hidden in the Completed stack; the other 5 stay folded
    expect(container.querySelector('[data-map-phase="stg_long_2"]')).toBeTruthy();
    expect(container.querySelector<HTMLElement>('[data-plan-history]')?.dataset['planHistoryCount']).toBe('5');
    expect(container.querySelectorAll('[data-map-phase]')).toHaveLength(3);
  });

  it('folds subsequent clean completed phases even when the first completed phase has an open decision', () => {
    const data = makeLargePlanWorkspace(10);
    const decTemplate = INITIAL_WORKSPACE.decisions[0]!;
    data.decisions = [
      {
        ...decTemplate,
        id: 'dec_early_open',
        projectId: 'prj_long',
        stageId: 'stg_long_0',
        documentId: undefined,
        title: 'Early stage follow-up decision',
        status: 'open',
        comments: [],
      },
    ];
    const ctx = mapContextFor(data, 'prj_long')!;
    const layout = computePlanLayout({
      stages: ctx.stages,
      items: ctx.items,
      documents: ctx.documents,
      decisions: ctx.decisions,
      files: ctx.files,
      stageRelated: groupOnStages(ctx),
      currentStageId: ctx.project.currentStageId ?? undefined,
    });

    // Stage 0 surfaces visibly; stages 1..9 (9 clean completed stages) fold into the left history stack
    expect(layout.plan?.history?.folded).toBe(true);
    expect(layout.plan?.history?.stageIds).toHaveLength(9);
    expect(layout.plan?.history?.stageIds).not.toContain('stg_long_0');
    expect(layout.stageRects.has('stg_long_0')).toBe(true);
  });
});

describe('Library pinned management & long-list controls (100+ items)', () => {
  it('folds overflow pinned items (>6), collapses Pinned, persists reorder across remounts, preserves unfiltered order, and bulk unpins', async () => {
    const data = makeLargeLibraryWorkspace();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/pin') && init?.method === 'POST') {
        return new Response(JSON.stringify({ document: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const mount = () =>
      render(
        <WorkspaceProvider initialData={data} initialConnectionMode="server">
          <MemoryRouter initialEntries={['/projects/prj_scale/docs']}>
            <Routes>
              <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
            </Routes>
          </MemoryRouter>
        </WorkspaceProvider>,
      );

    const { container } = mount();

    // Pinned group shows 6 by default with "+4 more" expand button
    const pinnedGroup = () => container.querySelector<HTMLElement>('[data-library-group="pinned"]')!;
    const pinnedIds = () =>
      [...pinnedGroup().querySelectorAll<HTMLElement>('[data-library-item]')].map(
        (el) => el.dataset['libraryItem'],
      );
    expect(pinnedIds()).toHaveLength(6);
    const moreBtn = container.querySelector<HTMLElement>('[data-library-pinned-more]')!;
    expect(moreBtn.textContent).toContain('+4 more');
    fireEvent.click(moreBtn);
    expect(pinnedIds()).toHaveLength(10);

    // Open Manage panel and move doc_pin_1 above doc_pin_0
    fireEvent.click(container.querySelector<HTMLElement>('[data-pinned-manage-toggle]')!);
    expect(container.querySelector('[data-pinned-manager]')).toBeTruthy();
    fireEvent.click(container.querySelector<HTMLElement>('[data-pin-move-up="doc_pin_1"]')!);
    expect(pinnedIds().slice(0, 2)).toEqual(['doc_pin_1', 'doc_pin_0']);

    // Filter to Topic 01 (contains doc_pin_0, doc_pin_4, doc_pin_8) and move doc_pin_4 above doc_pin_0:
    // unfiltered pins (like doc_pin_1 at index 0) must keep their positions!
    fireEvent.click(within(container.querySelector('[data-library-topic="Topic 01"]')!).getByRole('button', { name: /Topic 01/ }));
    fireEvent.click(container.querySelector<HTMLElement>('[data-pin-move-up="doc_pin_4"]')!);
    fireEvent.click(screen.getByRole('button', { name: /All reports/ }));
    expect(pinnedIds().slice(0, 3)).toEqual(['doc_pin_1', 'doc_pin_4', 'doc_pin_2']);

    // Collapse Pinned section and verify persistence across remount
    fireEvent.click(container.querySelector<HTMLElement>('[data-library-pinned-toggle]')!);
    expect(pinnedIds()).toHaveLength(0);
    cleanup();

    const remounted = mount();
    expect(
      remounted.container.querySelectorAll('[data-library-group="pinned"] [data-library-item]'),
    ).toHaveLength(0);
    fireEvent.click(remounted.container.querySelector<HTMLElement>('[data-library-pinned-toggle]')!);
    const reorderedIds = [
      ...remounted.container.querySelectorAll<HTMLElement>('[data-library-group="pinned"] [data-library-item]'),
    ].map((el) => el.dataset['libraryItem']);
    expect(reorderedIds.slice(0, 3)).toEqual(['doc_pin_1', 'doc_pin_4', 'doc_pin_2']);

    // Bulk Unpin all sends idempotent { pinned: false } requests
    fireEvent.click(remounted.container.querySelector<HTMLElement>('[data-pinned-manage-toggle]')!);
    fireEvent.click(remounted.container.querySelector<HTMLElement>('[data-pin-clear-all]')!);
    await act(async () => {
      fireEvent.click(remounted.container.querySelector<HTMLElement>('[data-pin-clear-confirm]')!);
    });

    await waitFor(() => {
      const pinCalls = fetchMock.mock.calls.filter(([u, init]) =>
        String(u).endsWith('/pin') && init?.method === 'POST',
      );
      expect(pinCalls).toHaveLength(10);
      expect(JSON.parse(String(pinCalls[0]?.[1]?.body))).toEqual({ pinned: false });
    });
  });

  it('paginates 105 reports, folds 16 topics, sorts, bulk archives older reports, and filters/paginates 60 sources', async () => {
    const data = makeLargeLibraryWorkspace();
    const { container } = render(
      <WorkspaceProvider initialData={data} initialConnectionMode="offline">
        <MemoryRouter initialEntries={['/projects/prj_scale/docs']}>
          <Routes>
            <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    // Topics rail shows 12 of 16 topics + "+4 more topics"
    expect(container.querySelectorAll('[data-library-topic]')).toHaveLength(12);
    const moreTopics = container.querySelector<HTMLElement>('[data-library-topics-more]')!;
    expect(moreTopics.textContent).toContain('+4 more topics');
    fireEvent.click(moreTopics);
    expect(container.querySelectorAll('[data-library-topic]')).toHaveLength(16);

    // Other reports (95 total) paginate at 24 -> 48 -> all 95
    const otherCount = () =>
      container.querySelectorAll('[data-library-group="other"] [data-library-item]').length;
    expect(otherCount()).toBe(24);
    fireEvent.click(container.querySelector<HTMLElement>('[data-list-more-btn="library-other"]')!);
    expect(otherCount()).toBe(48);
    fireEvent.click(container.querySelector<HTMLElement>('[data-list-show-all="library-other"]')!);
    expect(otherCount()).toBe(95);

    // Sort by Unread first brings unread reports to the top of Other reports
    fireEvent.click(within(container.querySelector('[data-library-sort]')!).getByRole('button'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Unread first' }));
    const firstOtherId = container
      .querySelector<HTMLElement>('[data-library-group="other"] [data-library-item]')
      ?.dataset['libraryItem'];
    expect(firstOtherId === 'doc_reg_90' || firstOtherId === 'doc_reg_91').toBe(true);

    // Bulk select older (30d+) and archive 35 older non-pinned reports in one click
    fireEvent.click(container.querySelector<HTMLElement>('[data-library-select-toggle]')!);
    expect(container.querySelector('[data-library-bulk-bar]')).toBeTruthy();
    fireEvent.click(container.querySelector<HTMLElement>('[data-bulk-select-older]')!);
    const bulkArchiveBtn = container.querySelector<HTMLElement>('[data-bulk-archive]')!;
    expect(bulkArchiveBtn.textContent).toContain('Archive (35)');
    await act(async () => {
      fireEvent.click(bulkArchiveBtn);
    });
    // Remaining active reports: 105 - 35 = 70
    expect(screen.getByRole('button', { name: /All reports/ }).textContent).toContain('70');

    // Sources tab: 60 sources paginate at 25 and filter by type (20 PDFs vs 40 Images)
    fireEvent.click(screen.getByRole('button', { name: /^Sources/ }));
    expect(container.querySelectorAll('[data-source-row]')).toHaveLength(25);
    fireEvent.click(container.querySelector<HTMLElement>('[data-list-more-btn="library-sources"]')!);
    expect(container.querySelectorAll('[data-source-row]')).toHaveLength(50);

    fireEvent.click(within(container.querySelector('[data-library-file-type-filter]')!).getByRole('button'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'PDF' }));
    expect(container.querySelectorAll('[data-source-row]')).toHaveLength(20);
  });
});

describe('Inbox & TaskList long-list management', () => {
  it('paginates 40 open decisions, 35 answered decisions (collapsible), and 40 new reports in Inbox', () => {
    const base = structuredClone(INITIAL_WORKSPACE);
    const project = { ...base.projects[0]!, id: 'prj_inbox_scale', isSample: false };
    const decTemplate = base.decisions[0]!;
    const docTemplate = base.documents[0]!;

    const openDecs: Decision[] = Array.from({ length: 40 }, (_, i) => ({
      ...decTemplate,
      id: `dec_open_${i}`,
      projectId: project.id,
      title: `Open Decision ${i + 1}`,
      status: 'open',
      comments: [],
    }));
    const answeredDecs: Decision[] = Array.from({ length: 35 }, (_, i) => ({
      ...decTemplate,
      id: `dec_done_${i}`,
      projectId: project.id,
      title: `Answered Decision ${i + 1}`,
      status: 'decided',
      chosenOptionId: decTemplate.options[0]!.id,
      comments: [],
    }));
    const unreadDocs: PharosDocument[] = Array.from({ length: 40 }, (_, i) => ({
      ...docTemplate,
      id: `doc_unread_${i}`,
      projectId: project.id,
      title: `Unread Brief ${i + 1}`,
      lastViewedAt: undefined,
      archivedAt: undefined,
      comments: [],
    }));

    const data: WorkspaceData = {
      ...base,
      projects: [project],
      decisions: [...openDecs, ...answeredDecs],
      documents: unreadDocs,
      items: [],
      stages: [],
      files: [],
      requests: [],
    };

    const { container } = render(
      <WorkspaceProvider initialData={data} initialConnectionMode="offline">
        <MemoryRouter initialEntries={['/inbox']}>
          <Routes>
            <Route path="/inbox" element={<NeedsYouPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    // 25 open + 10 answered initially rendered = 35 decision rows (instead of 75)
    expect(container.querySelectorAll('[data-decision-row]')).toHaveLength(35);
    expect(container.querySelectorAll('[data-new-report-row]')).toHaveLength(25);

    // Expand open decisions + collapse Answered section
    fireEvent.click(container.querySelector<HTMLElement>('[data-list-more-btn="inbox-decisions"]')!);
    expect(container.querySelectorAll('[data-decision-row]')).toHaveLength(50);

    fireEvent.click(container.querySelector<HTMLElement>('[data-section-collapse="answered"]')!);
    expect(container.querySelectorAll('[data-decision-row]')).toHaveLength(40);
  });

  it('auto-collapses >= 3 completed phases in TaskList All view and paginates phases with > 25 tasks', () => {
    const data = makeLargePlanWorkspace(4);
    const activeStageId = 'stg_long_4';
    const template = data.items[0]!;
    for (let i = 0; i < 40; i++) {
      data.items.push({
        ...template,
        id: `itm_bulk_open_${i}`,
        projectId: 'prj_long',
        stageId: activeStageId,
        title: `Active task ${i + 1}`,
        status: 'open',
      });
    }

    const { container } = render(
      <WorkspaceProvider initialData={data} initialConnectionMode="offline">
        <TaskList
          stages={data.stages}
          items={data.items}
          filters={{ ...DEFAULT_TASK_FILTERS, status: 'all' }}
          onlyChanged={false}
          selectedId={null}
          onOpen={() => undefined}
        />
      </WorkspaceProvider>,
    );

    // 4 completed stages auto-collapsed; active stage shows 25 of 41 tasks initially
    expect(
      container.querySelectorAll('[data-phase-group="stg_long_0"] [data-task-row]'),
    ).toHaveLength(0);
    expect(
      container.querySelectorAll(`[data-phase-group="${activeStageId}"] [data-task-row]`),
    ).toHaveLength(25);

    // 1-click expands a collapsed completed stage
    fireEvent.click(container.querySelector<HTMLElement>('[data-phase-toggle="stg_long_0"]')!);
    expect(
      container.querySelectorAll('[data-phase-group="stg_long_0"] [data-task-row]'),
    ).toHaveLength(3);

    // Show more expands the 41-task active phase cleanly
    fireEvent.click(
      container.querySelector<HTMLElement>(`[data-list-more-btn="phase-tasks-${activeStageId}"]`)!,
    );
    expect(
      container.querySelectorAll(`[data-phase-group="${activeStageId}"] [data-task-row]`),
    ).toHaveLength(41);
  });

  it('covers Codex R1 fixes: Undo skips pre-archived docs, partial failure still offers Undo, unpin confirm invalidates on topic switch, idempotent single unpin, pagination survives selection, and ListView scrolls to selected completed task on mount', async () => {
    // 1. Bulk archive with mixed active + already-archived + partial server failure:
    //    only newly archived IDs are sent & reverted by Undo, and Undo still appears on partial failure!
    const data = makeLargeLibraryWorkspace();
    data.documents[10]!.archivedAt = '2026-12-01T00:00:00.000Z'; // already archived
    const archivedSent: Array<{ url: string; archived: boolean }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/archive') && init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as { archived: boolean };
          archivedSent.push({ url, archived: body.archived });
          if (url.includes(data.documents[12]!.id)) {
            return new Response('boom', { status: 500 });
          }
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (url.endsWith('/pin') && init?.method === 'POST') {
          return new Response(JSON.stringify({ document: {} }), { status: 200 });
        }
        return new Response(JSON.stringify(data), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    const undoSpy = vi.spyOn(sidebarLayer, 'showUndo');
    const { container } = render(
      <WorkspaceProvider initialData={data} initialConnectionMode="server">
        <MemoryRouter initialEntries={['/projects/prj_scale/docs']}>
          <Routes>
            <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    // Show archived, enable Select, pick pre-archived doc[10] + active doc[11] + failing doc[12]
    fireEvent.click(container.querySelector<HTMLElement>('[data-show-archived="reports"]')!);
    fireEvent.click(container.querySelector<HTMLElement>('[data-library-select-toggle]')!);
    fireEvent.click(container.querySelector<HTMLElement>(`[data-library-select-item="${data.documents[10]!.id}"]`)!);
    fireEvent.click(container.querySelector<HTMLElement>(`[data-library-select-item="${data.documents[11]!.id}"]`)!);
    fireEvent.click(container.querySelector<HTMLElement>(`[data-library-select-item="${data.documents[12]!.id}"]`)!);

    await act(async () => {
      fireEvent.click(container.querySelector<HTMLElement>('[data-bulk-archive]')!);
    });

    // Only active docs [11] and [12] were requested (pre-archived [10] untouched)
    expect(archivedSent.map((c) => c.url)).toEqual([
      `/api/documents/${data.documents[11]!.id}/archive`,
      `/api/documents/${data.documents[12]!.id}/archive`,
    ]);
    // Partial failure (doc[12] 500) still offers Undo scoped ONLY to succeeded doc[11]!
    expect(undoSpy).toHaveBeenCalledTimes(1);
    const undoStep = undoSpy.mock.calls[0]?.[0];
    expect(undoStep?.label).toBe('Archived 1 report');
    archivedSent.length = 0;
    await act(async () => {
      await undoStep?.undo();
    });
    expect(archivedSent).toEqual([
      { url: `/api/documents/${data.documents[11]!.id}/archive`, archived: false },
    ]);

    // 1b. Filtered reorder while sorted by Title A-Z does not disturb pins outside that topic
    fireEvent.click(within(container.querySelector('[data-library-sort]')!).getByRole('button'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Title A–Z' }));
    fireEvent.click(container.querySelector<HTMLElement>('[data-library-pinned-more]')!);
    const beforeAllPinned = [
      ...container.querySelectorAll<HTMLElement>('[data-library-group="pinned"] [data-library-item]'),
    ].map((el) => el.dataset['libraryItem']);
    fireEvent.click(
      within(container.querySelector('[data-library-topic="Topic 01"]')!).getByRole('button', {
        name: /Topic 01/,
      }),
    );
    fireEvent.click(container.querySelector<HTMLElement>('[data-pinned-manage-toggle]')!);
    fireEvent.click(container.querySelector<HTMLElement>('[data-pin-move-up="doc_pin_4"]')!);
    fireEvent.click(screen.getByRole('button', { name: /All reports/ }));
    fireEvent.click(container.querySelector<HTMLElement>('[data-library-pinned-more]')!);
    const afterAllPinned = [
      ...container.querySelectorAll<HTMLElement>('[data-library-group="pinned"] [data-library-item]'),
    ].map((el) => el.dataset['libraryItem']);
    // Unrelated pins (not in Topic 01: doc_pin_1, doc_pin_2, doc_pin_3, doc_pin_5...) keep exact indices
    const topic01Pins = new Set(['doc_pin_0', 'doc_pin_4', 'doc_pin_8']);
    expect(beforeAllPinned.filter((id) => !topic01Pins.has(id!))).toEqual(
      afterAllPinned.filter((id) => !topic01Pins.has(id!)),
    );
    fireEvent.click(container.querySelector<HTMLElement>('[data-pinned-manage-toggle]')!);

    // 2. Unpin-all confirmation invalidates when switching topics, and single unpin sends idempotent { pinned: false }
    fireEvent.click(container.querySelector<HTMLElement>('[data-pinned-manage-toggle]')!);
    fireEvent.click(container.querySelector<HTMLElement>('[data-pin-clear-all]')!);
    expect(container.querySelector('[data-pin-clear-confirm]')).toBeTruthy();
    fireEvent.click(
      within(container.querySelector('[data-library-topic="Topic 01"]')!).getByRole('button', {
        name: /Topic 01/,
      }),
    );
    expect(container.querySelector('[data-pin-clear-confirm]')).toBeNull();

    const pinBodies: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith('/pin') && init?.method === 'POST') {
          pinBodies.push(JSON.parse(String(init.body)));
        }
        return new Response(JSON.stringify(data), { status: 200 });
      }),
    );
    await act(async () => {
      fireEvent.click(container.querySelector<HTMLElement>('[data-pin-remove="doc_pin_0"]')!);
    });
    expect(pinBodies).toEqual([{ pinned: false }]);
    cleanup();

    // 3. Inbox pagination must NOT collapse when opening/closing a decision after expanding to 50
    const inboxData = structuredClone(INITIAL_WORKSPACE);
    const proj = { ...inboxData.projects[0]!, id: 'prj_pg_keep', isSample: false };
    const decTpl = inboxData.decisions[0]!;
    inboxData.projects = [proj];
    inboxData.decisions = Array.from({ length: 60 }, (_, i) => ({
      ...decTpl,
      id: `dec_pg_${i}`,
      projectId: proj.id,
      title: `Decision ${i + 1}`,
      status: 'open',
      comments: [],
    }));
    inboxData.documents = [];
    inboxData.items = [];
    inboxData.stages = [];
    inboxData.files = [];

    const inboxView = render(
      <WorkspaceProvider initialData={inboxData} initialConnectionMode="offline">
        <MemoryRouter initialEntries={['/inbox']}>
          <Routes>
            <Route path="/inbox" element={<NeedsYouPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    expect(inboxView.container.querySelectorAll('[data-decision-row]')).toHaveLength(25);
    fireEvent.click(
      inboxView.container.querySelector<HTMLElement>('[data-list-more-btn="inbox-decisions"]')!,
    );
    expect(inboxView.container.querySelectorAll('[data-decision-row]')).toHaveLength(50);
    // Open decision #30 -> list must stay at 50 (NOT collapse to 30!)
    fireEvent.click(within(inboxView.container.querySelector('[data-decision-row="dec_pg_29"]')!).getByRole('link'));
    expect(inboxView.container.querySelectorAll('[data-decision-row]')).toHaveLength(50);
    cleanup();

    // 4. ListView scrollIntoView finds a selected completed task synchronously on render #1
    const planData = makeLargePlanWorkspace(4);
    const selectedDone = planData.items.find((i) => i.stageId === 'stg_long_0')!;
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;

    render(
      <WorkspaceProvider initialData={planData} initialConnectionMode="offline">
        <ListView
          data={{
            project: planData.projects[0]!,
            stages: planData.stages,
            items: planData.items,
            documents: [],
            decisions: [],
            files: [],
          }}
          changed={{ itemIds: new Set(), docIds: new Set(), decisionIds: new Set() }}
          onlyChanged={false}
          archived={{ count: 0, shown: false, toggle: () => undefined }}
          highlight="all"
          selected={{ kind: 'item', id: selectedDone.id }}
          select={() => undefined}
          openReport={() => undefined}
          openTask={() => undefined}
          setSelected={() => undefined}
          openDecision={undefined}
          arrivedBySwitch
          box={{ width: 900, height: 600 }}
          fullScreen={false}
          panelWidth={0}
          bar={{ left: null, right: null }}
        />
      </WorkspaceProvider>,
    );
    expect(scrollSpy).toHaveBeenCalledTimes(1);
    cleanup();

    // 5. H3 collision-free confirmation: IDs with commas (["a,b","c"] vs ["a","b,c"]) invalidate confirmation cleanly
    const colData = structuredClone(INITIAL_WORKSPACE);
    const colProj = { ...colData.projects[0]!, id: 'prj_col', isSample: false };
    const colTpl = colData.documents[0]!;
    colData.projects = [colProj];
    colData.documents = [
      { ...colTpl, id: 'a,b', projectId: colProj.id, folder: 'Topic A', topic: 'Topic A', title: 'Doc AB', pinned: true },
      { ...colTpl, id: 'c', projectId: colProj.id, folder: 'Topic A', topic: 'Topic A', title: 'Doc C', pinned: true },
      { ...colTpl, id: 'a', projectId: colProj.id, folder: 'Topic B', topic: 'Topic B', title: 'Doc A', pinned: true },
      { ...colTpl, id: 'b,c', projectId: colProj.id, folder: 'Topic B', topic: 'Topic B', title: 'Doc BC', pinned: true },
    ];
    colData.files = [];
    const colView = render(
      <WorkspaceProvider initialData={colData} initialConnectionMode="offline">
        <MemoryRouter initialEntries={['/projects/prj_col/docs']}>
          <Routes>
            <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
          </Routes>
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    fireEvent.click(within(colView.container.querySelector('[data-library-topic="Topic A"]')!).getByRole('button', { name: /Topic A/ }));
    fireEvent.click(colView.container.querySelector<HTMLElement>('[data-pinned-manage-toggle]')!);
    fireEvent.click(colView.container.querySelector<HTMLElement>('[data-pin-clear-all]')!);
    expect(colView.container.querySelector('[data-pin-clear-confirm]')).toBeTruthy();
    // Switch to Topic B (whose join(',') collides with Topic A's!): confirmation MUST disappear
    fireEvent.click(within(colView.container.querySelector('[data-library-topic="Topic B"]')!).getByRole('button', { name: /Topic B/ }));
    expect(colView.container.querySelector('[data-pin-clear-confirm]')).toBeNull();
    cleanup();

    // 6. M8 TaskList manual phase expansion stays open across selecting tasks in another phase or closing details
    const tlData = makeLargePlanWorkspace(4);
    const tlTpl = tlData.items[0]!;
    for (let i = 3; i < 55; i++) {
      tlData.items.push({
        ...tlTpl,
        id: `itm_long_0_${i}`,
        projectId: 'prj_long',
        stageId: 'stg_long_0',
        title: `Completed task 1.${i + 1}`,
        status: 'done',
      });
    }
    const { container: tlC, rerender: tlRerender } = render(
      <WorkspaceProvider initialData={tlData} initialConnectionMode="offline">
        <TaskList
          stages={tlData.stages}
          items={tlData.items}
          filters={{ ...DEFAULT_TASK_FILTERS, status: 'all' }}
          onlyChanged={false}
          selectedId={null}
          onOpen={() => undefined}
        />
      </WorkspaceProvider>,
    );
    fireEvent.click(tlC.querySelector<HTMLElement>('[data-phase-toggle="stg_long_0"]')!);
    fireEvent.click(tlC.querySelector<HTMLElement>('[data-list-more-btn="phase-tasks-stg_long_0"]')!);
    expect(tlC.querySelectorAll('[data-phase-group="stg_long_0"] [data-task-row]')).toHaveLength(50);
    // Select task in another phase -> Phase 0 MUST stay expanded with all 50 rows
    tlRerender(
      <WorkspaceProvider initialData={tlData} initialConnectionMode="offline">
        <TaskList
          stages={tlData.stages}
          items={tlData.items}
          filters={{ ...DEFAULT_TASK_FILTERS, status: 'all' }}
          onlyChanged={false}
          selectedId="itm_long_active_1"
          onOpen={() => undefined}
        />
      </WorkspaceProvider>,
    );
    expect(tlC.querySelectorAll('[data-phase-group="stg_long_0"] [data-task-row]')).toHaveLength(50);
    // Select task inside Phase 0 then clear selection -> MUST stay expanded with all 50 rows
    tlRerender(
      <WorkspaceProvider initialData={tlData} initialConnectionMode="offline">
        <TaskList
          stages={tlData.stages}
          items={tlData.items}
          filters={{ ...DEFAULT_TASK_FILTERS, status: 'all' }}
          onlyChanged={false}
          selectedId="itm_long_0_29"
          onOpen={() => undefined}
        />
      </WorkspaceProvider>,
    );
    expect(tlC.querySelectorAll('[data-phase-group="stg_long_0"] [data-task-row]')).toHaveLength(50);
    tlRerender(
      <WorkspaceProvider initialData={tlData} initialConnectionMode="offline">
        <TaskList
          stages={tlData.stages}
          items={tlData.items}
          filters={{ ...DEFAULT_TASK_FILTERS, status: 'all' }}
          onlyChanged={false}
          selectedId={null}
          onOpen={() => undefined}
        />
      </WorkspaceProvider>,
    );
    expect(tlC.querySelectorAll('[data-phase-group="stg_long_0"] [data-task-row]')).toHaveLength(50);
    // Select task A, manually collapse its phase, close details (null), then reselect A -> phase expands!
    tlRerender(
      <WorkspaceProvider initialData={tlData} initialConnectionMode="offline">
        <TaskList
          stages={tlData.stages}
          items={tlData.items}
          filters={{ ...DEFAULT_TASK_FILTERS, status: 'all' }}
          onlyChanged={false}
          selectedId="itm_long_0_29"
          onOpen={() => undefined}
        />
      </WorkspaceProvider>,
    );
    fireEvent.click(tlC.querySelector<HTMLElement>('[data-phase-toggle="stg_long_0"]')!);
    expect(tlC.querySelectorAll('[data-phase-group="stg_long_0"] [data-task-row]')).toHaveLength(0);
    tlRerender(
      <WorkspaceProvider initialData={tlData} initialConnectionMode="offline">
        <TaskList
          stages={tlData.stages}
          items={tlData.items}
          filters={{ ...DEFAULT_TASK_FILTERS, status: 'all' }}
          onlyChanged={false}
          selectedId={null}
          onOpen={() => undefined}
        />
      </WorkspaceProvider>,
    );
    tlRerender(
      <WorkspaceProvider initialData={tlData} initialConnectionMode="offline">
        <TaskList
          stages={tlData.stages}
          items={tlData.items}
          filters={{ ...DEFAULT_TASK_FILTERS, status: 'all' }}
          onlyChanged={false}
          selectedId="itm_long_0_29"
          onOpen={() => undefined}
        />
      </WorkspaceProvider>,
    );
    expect(tlC.querySelectorAll('[data-phase-group="stg_long_0"] [data-task-row]')).toHaveLength(50);
  });
});
