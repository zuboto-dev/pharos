import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import type { Item, PharosDocument, WorkspaceData } from '@pharos/schema';
import { AppShell } from '../../../AppShell';
import { INITIAL_WORKSPACE } from '../../../../data/fixtures';
import { ProjectProgressPage } from '../../../../pages/ProjectProgressPage';
import { WorkspaceProvider } from '../../../../state/workspace';
import { mapContextFor } from '../../../../lib/mapPlaces';
import { pickAt } from '../../../../lib/pickOnScreen';
import { hasDates } from '../../availability';
import { availableViews, MAP_VIEWS } from '../../registry';
import type { MapData, MapItem } from '../../types';
import {
  BUSY_DAY,
  computeTimelineLayout,
  HOUR_W,
  hourDays,
  localClock,
  STACK_CAP,
  timelineColumns,
  timelineModel,
  toCentral,
  toLocalTime,
  xOf,
} from './timelineLayout';

/**
 * The Timeline view: tasks, reports and decisions on a date line in local time, one lane per
 * stage. Only the Timeline view is checked here; other views may come and go.
 */

let lastLocation = '';
/** The browser's Back button, as the router sees it. */
let goBack: () => void = () => undefined;
function LocationProbe() {
  const loc = useLocation();
  const navigate = useNavigate();
  lastLocation = `${loc.pathname}${loc.search}`;
  goBack = () => {
    void navigate(-1);
  };
  return null;
}

/** 2:36 pm Central on Wed Dec 9, 2026 (UTC-6 in winter). */
const NOW = new Date('2026-12-09T20:36:00.000Z');

let widthDesc: PropertyDescriptor | undefined;
beforeEach(() => {
  widthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1100 });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  if (widthDesc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', widthDesc);
  else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  vi.restoreAllMocks();
  window.localStorage.clear();
});

/** 17 tasks done in the same minute: Dec 8, 8:28 pm Central (= Dec 9, 02:28 UTC). */
const BURST = Array.from({ length: 17 }, (_, n) => `itm_tl_burst_${String(n).padStart(2, '0')}`);

const PATCH: Record<string, Partial<Item>> = {
  itm_prm_1: { doneAt: '2026-12-08T15:05:00.000Z' }, // done with an hour: Dec 8, 9:05 am
  itm_prm_6: { doneAt: '2026-12-07' }, // done that day, no hour: a bar
  itm_prm_5: { dueDate: undefined }, // open, no due date: the side column
};

function timelineWorkspace(): WorkspaceData {
  const items = INITIAL_WORKSPACE.items.map((i) => (PATCH[i.id] ? { ...i, ...PATCH[i.id] } : i));
  const base = items.find((i) => i.id === 'itm_prm_7')!;
  const burst: Item[] = BURST.map((id) => ({ ...base, id, doneAt: '2026-12-09T02:28:00.000Z', updatedAt: '2026-12-09T02:28:00.000Z' }));
  const docBase = INITIAL_WORKSPACE.documents.find((d) => d.projectId === 'prj_permit') ?? INITIAL_WORKSPACE.documents[0]!;
  const report: PharosDocument = { ...docBase, id: 'doc_tl_report', projectId: 'prj_permit', updatedAt: '2026-12-08T22:00:00.000Z' };
  const decBase = INITIAL_WORKSPACE.decisions.find((d) => d.projectId === 'prj_permit') ?? INITIAL_WORKSPACE.decisions[0]!;
  const decisions = [
    ...INITIAL_WORKSPACE.decisions.filter((d) => d.projectId !== 'prj_permit'),
    {
      ...decBase,
      id: 'dec_tl_open',
      projectId: 'prj_permit',
      stageId: 'stg_prm_3',
      status: 'open' as const,
      dueDate: '2026-12-12',
      decidedBy: undefined,
      chosenOptionId: undefined,
    },
  ];
  return {
    ...INITIAL_WORKSPACE,
    items: [...items, ...burst],
    documents: [...INITIAL_WORKSPACE.documents.filter((d) => d.projectId !== 'prj_permit'), report],
    decisions,
  };
}

function mapDataFor(data: WorkspaceData, projectId: string): MapData {
  const ctx = mapContextFor(data, projectId)!;
  return {
    project: data.projects.find((p) => p.id === projectId)!,
    stages: [...ctx.stages],
    items: data.items
      .filter((i) => i.projectId === projectId && !i.archivedAt)
      .map((i) => ({
        ...i,
        dependsOnItemIds: i.dependsOnItemIds ?? [],
        relatedDocumentIds: i.relatedDocumentIds ?? [],
        evidenceFileIds: i.evidenceFileIds ?? [],
      })),
    documents: data.documents.filter((d) => d.projectId === projectId).map((d) => ({ ...d, sourceFileIds: d.sourceFileIds ?? [] })),
    decisions: data.decisions.filter((d) => d.projectId === projectId).map((d) => ({ ...d, sourceFileIds: d.sourceFileIds ?? [] })),
    files: [...(ctx.files ?? [])],
  };
}

function renderAt(entry: string, data: WorkspaceData = timelineWorkspace()) {
  return render(
    <WorkspaceProvider initialData={data}>
      <MemoryRouter initialEntries={[entry]}>
        <LocationProbe />
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

const timeline = () => MAP_VIEWS.find((v) => v.id === 'timeline')!;

describe('Timeline: the view and when it shows', () => {
  it('is found by the registry at place 50, a drawn view', () => {
    const v = timeline();
    expect(v.label).toBe('Timeline');
    expect(v.order).toBe(50);
    expect(v.canvas).toBe(true);
  });

  it('shows when a task has a done or due date or a stage has a target date, and not otherwise', () => {
    const d = mapDataFor(timelineWorkspace(), 'prj_permit');
    expect(hasDates(d)).toBe(true);
    expect(availableViews(d).some((v) => v.id === 'timeline')).toBe(true);
    const undatedItems = d.items.map((i) => ({ ...i, doneAt: undefined, dueDate: undefined }));
    const noTargets = d.stages.map((s) => ({ ...s, targetDate: undefined }));
    const none = { ...d, items: undatedItems, stages: noTargets };
    // Every task still has a last change, and reports exist: neither counts
    expect(none.items.every((i) => Boolean(i.updatedAt))).toBe(true);
    expect(availableViews(none).some((v) => v.id === 'timeline')).toBe(false);
    // One stage target is enough
    expect(availableViews({ ...none, stages: d.stages }).some((v) => v.id === 'timeline')).toBe(true);
  });
});

describe('Timeline: local time zones and DST', () => {
  it('turns time stamps into days and hours with Intl across DST and multiple IANA time zones', () => {
    const chicago = 'America/Chicago';
    // Fall back, Nov 1 2026: 1 am comes twice; both land in the same hour of the same day
    expect(toCentral('2026-11-01T06:30:00.000Z', chicago)).toEqual({ day: '2026-11-01', hour: 1, minute: 30 });
    expect(toCentral('2026-11-01T07:30:00.000Z', chicago)).toEqual({ day: '2026-11-01', hour: 1, minute: 30 });
    // A fixed -6 offset would put this on Oct 31; a fixed -5 would put the next one on Nov 2
    expect(toCentral('2026-11-01T05:30:00.000Z', chicago)).toEqual({ day: '2026-11-01', hour: 0, minute: 30 });
    expect(toCentral('2026-11-02T05:30:00.000Z', chicago)).toEqual({ day: '2026-11-01', hour: 23, minute: 30 });
    // Spring forward, Mar 8 2026: 2 am does not exist
    expect(toCentral('2026-03-08T07:30:00.000Z', chicago)).toEqual({ day: '2026-03-08', hour: 1, minute: 30 });
    expect(toCentral('2026-03-08T08:30:00.000Z', chicago)).toEqual({ day: '2026-03-08', hour: 3, minute: 30 });
    // Multi-timezone projection without hardcoding US Central
    expect(toLocalTime('2026-12-09T20:36:00.000Z', 'Asia/Seoul')).toEqual({ day: '2026-12-10', hour: 5, minute: 36 });
    expect(toLocalTime('2026-12-09T20:36:00.000Z', 'UTC')).toEqual({ day: '2026-12-09', hour: 20, minute: 36 });
    // A date with no hour stays fixed to its calendar day regardless of time zone
    expect(toLocalTime('2026-12-18', 'Asia/Seoul')).toEqual({ day: '2026-12-18' });
    expect(toLocalTime('2026-12-18', 'UTC')).toEqual({ day: '2026-12-18' });
    expect(toLocalTime('not a date', chicago)).toBeNull();
  });

  it('buckets a busy fall-back day by its local hours, and its neighbours by day', () => {
    const chicago = 'America/Chicago';
    const d = mapDataFor(timelineWorkspace(), 'prj_permit');
    const base = d.items.find((i) => i.id === 'itm_prm_7')!;
    const at = (id: string, doneAt: string): MapItem => ({ ...base, id, doneAt });
    const items = [
      ...Array.from({ length: BUSY_DAY + 1 }, (_, n) => at(`b${n}`, n % 2 ? '2026-11-01T06:30:00.000Z' : '2026-11-01T07:30:00.000Z')),
      at('late', '2026-11-02T05:30:00.000Z'), // Nov 1, 11:30 pm
      at('next', '2026-11-02T15:00:00.000Z'), // Nov 2, 9 am
    ];
    const model = timelineModel({ stages: d.stages, items, documents: [], decisions: [] }, chicago);
    const now = new Date('2026-11-03T18:00:00.000Z');
    const layout = computeTimelineLayout(model, { now, timeZone: chicago });
    const nov1 = layout.columns.find((c) => c.kind !== 'fold' && c.day === '2026-11-01')!;
    expect(nov1.kind).toBe('hours');
    expect(layout.columns.find((c) => c.kind !== 'fold' && c.day === '2026-11-02')!.kind).toBe('day');
    const xOfMark = (id: string) => layout.marks.find((m) => m.mark.key === `task:${id}`)!.box.x;
    // Both 1:30 am marks share the 1 am slot; 11:30 pm sits in the last slot of Nov 1
    expect(xOfMark('b0')).toBe(xOfMark('b1'));
    expect(xOfMark('b0')).toBe(nov1.x + 1 * HOUR_W + HOUR_W / 2 - 4);
    expect(xOfMark('late')).toBe(nov1.x + 23 * HOUR_W + HOUR_W / 2 - 4);
    // The 17 in the 1 am slot: 12 shown, "+ 5"
    const over = layout.overflow.find((o) => o.hour && o.day === '2026-11-01')!;
    expect(over.hidden).toBe(BUSY_DAY + 1 - STACK_CAP);
    // An old busy day is one column unless the person splits it
    const later = computeTimelineLayout(model, { now: new Date('2026-12-09T18:00:00.000Z'), timeZone: chicago });
    expect(later.columns.find((c) => c.kind !== 'fold' && c.day === '2026-11-01')!.kind).toBe('day');
    expect(hourDays(model, '2026-12-09', new Map([['2026-11-01', true]])).has('2026-11-01')).toBe(true);
  });
});

describe('Timeline: places', () => {
  const chicago = 'America/Chicago';
  const model = () => timelineModel(mapDataFor(timelineWorkspace(), 'prj_permit'), chicago);

  it('stops a tall column at the cap and shows "+ N"; the selection stays in sight', () => {
    const layout = computeTimelineLayout(model(), { now: NOW, timeZone: chicago });
    const burstMarks = layout.marks.filter((m) => m.mark.key.startsWith('task:itm_tl_burst_'));
    expect(burstMarks).toHaveLength(STACK_CAP);
    const over = layout.overflow.find((o) => o.day === '2026-12-08' && o.hour)!;
    expect(over.hidden).toBe(BURST.length - STACK_CAP);
    // Dec 8 is busy (17 > 15) and recent: by the hour; the "+ N" sits above the column
    expect(layout.columns.find((c) => c.kind !== 'fold' && c.day === '2026-12-08')!.kind).toBe('hours');
    expect(over.box.y + over.box.h).toBeLessThanOrEqual(Math.min(...burstMarks.map((m) => m.box.y)));
    const last = BURST[BURST.length - 1]!;
    const kept = computeTimelineLayout(model(), { now: NOW, keepVisible: last, timeZone: chicago });
    expect(kept.marks.some((m) => m.mark.key === `task:${last}`)).toBe(true);
    expect(kept.marks.filter((m) => m.mark.key.startsWith('task:itm_tl_burst_'))).toHaveLength(STACK_CAP);
  });

  it('puts open tasks with no due date in the side column of their lane, after the dates; due tasks on their day', () => {
    const m = model();
    const lane = m.lanes.find((l) => l.key === 'stg_prm_3')!;
    expect(lane.undated.map((i) => i.id)).toEqual(['itm_prm_5']);
    expect(m.marks.some((x) => x.key === 'task:itm_prm_5')).toBe(false);
    const layout = computeTimelineLayout(m, { now: NOW, timeZone: chicago });
    const placed = layout.lanes.find((l) => l.lane.key === 'stg_prm_3')!;
    expect(placed.undated[0]!.box.x).toBeGreaterThanOrEqual(layout.axisEnd);
    expect(placed.undated[0]!.box.x).toBe(layout.sideX);
    const due = layout.marks.find((x) => x.mark.key === 'task:itm_prm_3')!;
    expect(due.mark.kind).toBe('due');
    expect(due.mark.at).toEqual({ day: '2026-12-18' });
    // A done date with no hour is a bar across its day
    const bar = layout.bars.find((b) => b.bar.item.id === 'itm_prm_6')!;
    const dec7 = layout.columns.find((c) => c.kind !== 'fold' && c.day === '2026-12-07')!;
    expect(bar.box.x).toBe(dec7.x + 2);
    expect(bar.box.w).toBe(dec7.w - 4);
  });

  it("draws today's line at now in the active time zone, and marks due days and stage targets on the axis", () => {
    const layout = computeTimelineLayout(model(), { now: NOW, timeZone: chicago });
    const cols = layout.columns;
    const dec9 = cols.find((c) => c.kind !== 'fold' && c.day === '2026-12-09')!;
    // 2:36 pm: 14 h 36 min into Dec 9
    if (dec9.kind === 'hours') expect(layout.today.x).toBeCloseTo(dec9.x + (14 + 36 / 60) * HOUR_W);
    else expect(layout.today.x).toBeCloseTo(dec9.x + ((14 * 60 + 36) / 1440) * dec9.w);
    expect(layout.today.label).toBe('now · 2:36 pm');
    // Same instant in Asia/Seoul lands on Dec 10, 5:36 am
    const seoulModel = timelineModel(mapDataFor(timelineWorkspace(), 'prj_permit'), 'Asia/Seoul');
    const seoulLayout = computeTimelineLayout(seoulModel, { now: NOW, timeZone: 'Asia/Seoul' });
    expect(seoulLayout.today.label).toBe('now · 5:36 am');
    expect(layout.axisMarks.filter((a) => a.kind === 'due').map((a) => a.day)).toEqual(
      expect.arrayContaining(['2026-12-18', '2026-12-21', '2026-12-12']),
    );
    expect(layout.axisMarks.some((a) => a.kind === 'target' && a.day === '2027-01-05')).toBe(true);
    // Long empty stretches fold into one column
    const fold = cols.find((c) => c.kind === 'fold');
    expect(fold).toBeDefined();
    expect(timelineColumns(timelineModel({ stages: [], items: [], documents: [], decisions: [] }), '2026-12-09', new Set())).toHaveLength(1);
    expect(xOf(cols, { day: '2020-01-01' })).toBeUndefined();
  });
});

describe('Timeline: on the page', () => {
  it('draws lanes, the today line, the side column, "+ N", and marks that can be picked', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const burstDay = toLocalTime('2026-12-09T02:28:00.000Z')!.day;
    const { container } = renderAt('/projects/prj_permit?view=timeline');
    expect(container.querySelector('[data-map-view]')?.getAttribute('data-map-view')).toBe('timeline');
    expect(container.querySelector('[data-timeline-lane="stg_prm_3"]')).not.toBeNull();
    expect(container.querySelector('[data-timeline-today]')).not.toBeNull();
    expect(container.querySelector('[data-timeline-now]')!.textContent).toBe(`now · ${localClock(NOW)}`);
    expect(container.querySelector('[data-timeline-legend]')!.textContent).toContain('now (local time)');
    expect(container.querySelector(`[data-timeline-day="${burstDay}"]`)!.hasAttribute('data-split')).toBe(true);
    expect([...container.querySelectorAll('[data-timeline-more]')].map((e) => e.textContent)).toContain(`+ ${BURST.length - STACK_CAP}`);
    expect(container.querySelector('[data-timeline-undated="stg_prm_3"]')).not.toBeNull();
    expect(container.querySelector('[data-timeline-bar]')).not.toBeNull();
    // Pick: a task mark, an undated square, a report and a decision give their finder keys
    const path = '/projects/prj_permit';
    const done = container.querySelector('[data-timeline-view] [data-plan-pick="task:itm_prm_1"]');
    expect(pickAt(done, path)?.key).toBe('task:itm_prm_1');
    expect(pickAt(container.querySelector('[data-timeline-undated="stg_prm_3"]'), path)?.key).toBe('task:itm_prm_5');
    expect(pickAt(container.querySelector('[data-timeline-mark="report"]'), path)?.key).toBe('report:doc_tl_report');
    expect(pickAt(container.querySelector('[data-timeline-mark="decision"]'), path)?.key).toBe('decision:dec_tl_open');
  });

  it('a click opens the thing: a task in the panel, a decision in its panel; a day label splits the day', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const { container } = renderAt('/projects/prj_permit?view=timeline');
    expect(container.querySelector('[data-map-view]')?.getAttribute('data-map-view')).toBe('timeline');

    fireEvent.click(container.querySelector<HTMLElement>('[data-timeline-undated="stg_prm_3"]')!);
    expect(screen.getByLabelText('Selection details').getAttribute('data-panel-kind')).toBe('item');
    expect(lastLocation).toContain('itm_prm_5');
    expect(container.querySelector('[data-timeline-undated="stg_prm_3"]')!.hasAttribute('data-selected')).toBe(true);

    fireEvent.click(container.querySelector<HTMLElement>('[data-timeline-mark="decision"]')!);
    expect(lastLocation).toContain('decision=dec_tl_open');
    expect(screen.getByLabelText('Selection details').getAttribute('data-panel-kind')).toBe('decision');

    // Dec 7 is one column; its label shows it by the hour, and again as one column
    const dec7 = () => container.querySelector<HTMLElement>('[data-timeline-day="2026-12-07"]')!;
    expect(dec7().hasAttribute('data-split')).toBe(false);
    fireEvent.click(dec7());
    expect(dec7().hasAttribute('data-split')).toBe(true);
    fireEvent.click(dec7());
    expect(dec7().hasAttribute('data-split')).toBe(false);
  });

  it("a report mark opens the report's page, with no panel; Back returns to the Timeline", () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const { container } = renderAt('/projects/prj_permit?view=timeline');
    fireEvent.click(container.querySelector<HTMLElement>('[data-timeline-mark="report"]')!);
    expect(lastLocation).toBe('/projects/prj_permit/docs/doc_tl_report');
    expect(screen.queryByLabelText('Selection details')).toBeNull();

    act(() => goBack());
    expect(lastLocation).toBe('/projects/prj_permit?view=timeline');
    expect(container.querySelector('[data-map-view]')?.getAttribute('data-map-view')).toBe('timeline');
    expect(screen.queryByLabelText('Selection details')).toBeNull();
  });
});
