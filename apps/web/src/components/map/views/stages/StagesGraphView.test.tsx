import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { Item, Project, Stage, WorkspaceData } from '@pharos/schema';
import { MapFrame } from '../../MapFrame';
import { availableViews, MAP_VIEWS } from '../../registry';
import type { MapData } from '../../types';
import { WorkspaceProvider } from '../../../../state/workspace';
import { INITIAL_WORKSPACE } from '../../../../data/fixtures';
import { computeStagesGraphLayout } from './stagesLayout';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const project: Project = {
  id: 'prj_stage_graph',
  name: 'Release Graph Lab',
  slug: 'release-graph-lab',
  category: 'Product',
  summary: 'Stage status and versions graph test workspace',
  goal: 'Verify chronological status trajectory and version brackets',
  status: 'on_track',
  accent: 'blue',
  currentStageId: 'stg_3',
  isSample: false,
  updatedAt: '2026-12-15T12:00:00.000Z',
};

const stages: Stage[] = [
  {
    id: 'stg_1',
    projectId: project.id,
    title: 'M1 · Prototype',
    order: 0,
    status: 'done',
    summary: 'Initial prototype',
    targetDate: '2026-12-09',
    version: 'v0.1',
  },
  {
    id: 'stg_2',
    projectId: project.id,
    title: 'M2 · Local Storage',
    order: 1,
    status: 'done',
    summary: 'SQLite storage layer',
    targetDate: '2026-12-10',
    version: 'v0.1',
  },
  {
    id: 'stg_3',
    projectId: project.id,
    title: 'M3 · Live Use Gate',
    order: 2,
    status: 'active',
    summary: 'Daily use validation',
    targetDate: '2026-12-18',
    version: 'v0.3',
  },
  {
    id: 'stg_4',
    projectId: project.id,
    title: 'M4 · v0.4 Roadmap',
    order: 3,
    status: 'upcoming',
    summary: 'Next release scope (version inferred from title)',
  },
  {
    id: 'stg_5',
    projectId: project.id,
    title: 'M5 · Future Exploration',
    order: 4,
    status: 'upcoming',
    summary: 'No version assigned yet',
  },
];

function makeItem(id: string, stageId: string, status: Item['status'], extra: Partial<Item> = {}): Item {
  return {
    id,
    projectId: project.id,
    stageId,
    title: `Task ${id}`,
    kind: 'action',
    status,
    summary: 'Summary',
    outcomes: [],
    dependsOnItemIds: [],
    relatedDocumentIds: [],
    evidenceFileIds: [],
    updatedAt: '2026-12-15T10:00:00.000Z',
    ...extra,
  };
}

const items: Item[] = [
  makeItem('itm_1', 'stg_1', 'done'),
  makeItem('itm_2', 'stg_1', 'done'),
  makeItem('itm_3', 'stg_2', 'done'),
  makeItem('itm_4', 'stg_3', 'done'),
  makeItem('itm_5', 'stg_3', 'in_progress'),
  makeItem('itm_6', 'stg_3', 'blocked'),
  makeItem('itm_7', 'stg_4', 'done'),
  makeItem('itm_8', 'stg_4', 'open', { dueDate: '2026-12-29' }),
  makeItem('itm_9', 'stg_4', 'open', { archivedAt: '2026-12-14T00:00:00.000Z' }),
];

const mapData: MapData = {
  project,
  stages,
  items: items.map((i) => ({
    ...i,
    dependsOnItemIds: i.dependsOnItemIds ?? [],
    relatedDocumentIds: i.relatedDocumentIds ?? [],
    evidenceFileIds: i.evidenceFileIds ?? [],
  })),
  documents: [],
  decisions: [],
  files: [],
};

const workspaceData: WorkspaceData = {
  ...INITIAL_WORKSPACE,
  projects: [project, ...INITIAL_WORKSPACE.projects],
  stages: [...stages, ...INITIAL_WORKSPACE.stages],
  items: [...items, ...INITIAL_WORKSPACE.items],
};

describe('Stage graph view (status & versions)', () => {
  it('auto-registers in MAP_VIEWS after Plan and computes completion trajectory, stacked counts, and version bands', () => {
    const view = MAP_VIEWS.find((v) => v.id === 'stages');
    expect(view).toBeTruthy();
    expect(view?.label).toBe('Stage graph');
    expect(view?.order).toBe(15);
    expect(availableViews(mapData).some((v) => v.id === 'stages')).toBe(true);
    expect(availableViews({ ...mapData, stages: [] }).some((v) => v.id === 'stages')).toBe(false);

    const layout = computeStagesGraphLayout(mapData);
    expect(layout.nodes).toHaveLength(5);

    // Archived item itm_9 is excluded from stg_4 counts -> 1 done + 1 open = 50%
    expect(layout.nodes.map((n) => n.percent)).toEqual([100, 100, 33, 50, 0]);
    expect(layout.nodes.map((n) => n.version)).toEqual([
      { label: 'v0.1', source: 'explicit' },
      { label: 'v0.1', source: 'explicit' },
      { label: 'v0.3', source: 'explicit' },
      { label: 'v0.4', source: 'inferred' },
      null,
    ]);

    // Consecutive stages sharing v0.1 merge into a single 2-stage release band
    expect(layout.versionBands.map((b) => ({ label: b.label, stages: b.stageCount, source: b.source }))).toEqual([
      { label: 'v0.1', stages: 2, source: 'explicit' },
      { label: 'v0.3', stages: 1, source: 'explicit' },
      { label: 'v0.4', stages: 1, source: 'inferred' },
    ]);
    // Boundaries at v0.1->v0.3, v0.3->v0.4, and v0.4->unversioned
    expect(layout.boundaryXs).toHaveLength(3);

    // Filtering by version narrows nodes while preserving original phase numbers
    const filtered = computeStagesGraphLayout(mapData, 'v0.4');
    expect(filtered.nodes).toHaveLength(1);
    expect(filtered.nodes[0]?.stage.id).toBe('stg_4');
    expect(filtered.nodes[0]?.phaseNumber).toBe(4);
    expect(filtered.availableVersions).toHaveLength(3);
  });

  it('renders interactive stage cards, version brackets, stacked status bars, version filter, and opens stage panel on click', () => {
    render(
      <WorkspaceProvider initialData={workspaceData}>
        <MemoryRouter initialEntries={[`/projects/${project.id}?view=stages`]}>
          <MapFrame
            project={project}
            stages={stages}
            items={items}
            documents={[]}
            decisions={[]}
            files={[]}
            view="stages"
          />
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    expect(document.querySelector('[data-stages-graph]')).toBeTruthy();
    expect(document.querySelectorAll('[data-stage-card]')).toHaveLength(5);
    expect(document.querySelector('[data-version-band="v0.1"]')?.getAttribute('data-version-source')).toBe('explicit');
    expect(document.querySelector('[data-version-band="v0.4"]')?.getAttribute('data-version-source')).toBe('inferred');

    // Stacked status bar on stg_3 shows done, in_progress, and blocked segments
    const bar3 = document.querySelector('[data-stage-bar="stg_3"]')!;
    expect(bar3.querySelector('[data-bar-seg="done"]')).toBeTruthy();
    expect(bar3.querySelector('[data-bar-seg="in_progress"]')).toBeTruthy();
    expect(bar3.querySelector('[data-bar-seg="blocked"]')).toBeTruthy();

    // Clicking a stage card opens the shared stage details panel with its resolved version tag
    fireEvent.click(document.querySelector('[data-stage-card="stg_4"]')!);
    expect(document.querySelector('[data-panel-kind="stage"]')).toBeTruthy();
    expect(document.querySelector('[data-stage-panel-version="v0.4"]')).toBeTruthy();
    expect(screen.getByText('Next release scope (version inferred from title)')).toBeTruthy();

    // Clicking a version chip filters the graph cleanly to that release
    fireEvent.click(document.querySelector('[data-version-chip="v0.1"]')!);
    expect(document.querySelectorAll('[data-stage-card]')).toHaveLength(2);
    fireEvent.click(document.querySelector('[data-version-chip="all"]')!);
    expect(document.querySelectorAll('[data-stage-card]')).toHaveLength(5);
  });

  it('handles empty, single, sparse-order, unversioned, repeated non-contiguous, completed-deadline, and 20-stage compact geometry', () => {
    // Empty stages
    const empty = computeStagesGraphLayout({ ...mapData, stages: [], items: [] });
    expect(empty.nodes).toEqual([]);
    expect(empty.totals.percent).toBe(0);

    // Single completed stage with no tasks: dedicated summary row sits strictly above version rail & 100% node label
    const single = computeStagesGraphLayout({
      ...mapData,
      stages: [{ ...stages[0]!, order: 10 }],
      items: [],
    });
    expect(single.nodes).toHaveLength(1);
    expect(single.nodes[0]?.phaseNumber).toBe(1);
    expect(single.nodes[0]?.percent).toBe(100);
    expect(single.summaryY + 20).toBeLessThanOrEqual(single.versionRailY);
    expect(single.versionRailY + single.versionRailH + 16).toBeLessThan(single.chartTop);
    // Completed stage targetDate does NOT trigger outstanding deadline highlight
    expect(single.nodes[0]?.hasDeadlines).toBe(false);

    // 20-stage roadmap switches automatically to compact column spacing
    const twentyStages: Stage[] = Array.from({ length: 20 }, (_, i) => ({
      id: `stg_20_${i}`,
      projectId: project.id,
      title: `Phase ${i + 1}`,
      order: i,
      status: i < 10 ? 'done' : i === 10 ? 'active' : 'upcoming',
      summary: `Stage ${i + 1}`,
      version: i % 4 === 0 ? 'v0.1' : i % 4 === 1 ? 'v0.2' : undefined,
    }));
    const wide = computeStagesGraphLayout({ ...mapData, stages: twentyStages, items: [] });
    expect(wide.compact).toBe(true);
    expect(wide.colWidth).toBe(144);
    expect(wide.nodes).toHaveLength(20);
    // Non-contiguous repeated v0.1 entries stay separate version bands
    expect(wide.versionBands.filter((b) => b.label === 'v0.1').length).toBeGreaterThan(1);

    // Completed blocker does NOT count as blocked
    const doneBlocker = computeStagesGraphLayout({
      ...mapData,
      stages: [stages[2]!],
      items: [
        {
          ...makeItem('itm_blk_done', 'stg_3', 'done', { kind: 'blocker', dueDate: '2026-12-10' }),
          dependsOnItemIds: [],
          relatedDocumentIds: [],
          evidenceFileIds: [],
        },
      ],
    });
    expect(doneBlocker.nodes[0]?.counts.blocked).toBe(0);
    expect(doneBlocker.nodes[0]?.counts.done).toBe(1);
  });

  it('supports mixed-case 6-version dropdown, clears stale filters on live updates, ignores archived changed tasks, and aligns sparse phase numbers with panel', () => {
    const sixStages: Stage[] = ['V0.1', 'Release A', 'v0.3', 'v0.4', 'V1.0', 'v2.0'].map((ver, i) => ({
      id: `stg_six_${i}`,
      projectId: project.id,
      title: `Milestone ${i + 1}`,
      order: (i + 1) * 10, // Sparse order values: 10, 20, 30...
      status: i === 0 ? 'done' : 'active',
      summary: `Summary ${i + 1}`,
      version: ver,
    }));
    const sixItems: Item[] = [
      makeItem('itm_six_0', 'stg_six_0', 'done'),
      makeItem('itm_six_1_arch', 'stg_six_1', 'open', { archivedAt: '2026-12-14T00:00:00.000Z' }),
    ];
    const ws6: WorkspaceData = {
      ...INITIAL_WORKSPACE,
      projects: [project, ...INITIAL_WORKSPACE.projects],
      stages: [...sixStages, ...INITIAL_WORKSPACE.stages],
      items: [...sixItems, ...INITIAL_WORKSPACE.items],
    };

    const { rerender } = render(
      <WorkspaceProvider initialData={ws6}>
        <MemoryRouter initialEntries={[`/projects/${project.id}?view=stages`]}>
          <MapFrame
            project={project}
            stages={sixStages}
            items={sixItems}
            documents={[]}
            decisions={[]}
            files={[]}
            changedSince="2026-12-14T00:00:00.000Z"
            changedItemIds={new Set(['itm_six_1_arch'])}
            view="stages"
          />
        </MemoryRouter>
      </WorkspaceProvider>,
    );

    // 6 versions uses the dropdown, and selecting mixed-case "Release A" stays selected!
    const selectEl = document.querySelector<HTMLSelectElement>('[data-stages-version-select]')!;
    expect(selectEl).toBeTruthy();
    fireEvent.change(selectEl, { target: { value: 'release a' } });
    expect(selectEl.value).toBe('release a');
    expect(document.querySelectorAll('[data-stage-card]')).toHaveLength(1);

    // Archived changed task does NOT mark stg_six_1 as changed
    expect(document.querySelector('[data-stage-card="stg_six_1"] [data-changed-mark]')).toBeNull();

    // Clicking stg_six_1 (sparse order: 20, index 1) shows "Phase 2" in BOTH graph and side panel
    fireEvent.click(document.querySelector('[data-stage-card="stg_six_1"]')!);
    expect(document.querySelector('[data-panel-kind="stage"]')?.textContent).toContain('Phase 2');

    // Live update removes "Release A" version -> stale filter clears automatically so all stages remain reachable
    const updatedStages = sixStages.map((s) =>
      s.id === 'stg_six_1' ? { ...s, version: undefined } : s,
    );
    rerender(
      <WorkspaceProvider initialData={ws6}>
        <MemoryRouter initialEntries={[`/projects/${project.id}?view=stages`]}>
          <MapFrame
            project={project}
            stages={updatedStages}
            items={sixItems}
            documents={[]}
            decisions={[]}
            files={[]}
            view="stages"
          />
        </MemoryRouter>
      </WorkspaceProvider>,
    );
    expect(document.querySelectorAll('[data-stage-card]')).toHaveLength(6);
  });
});
