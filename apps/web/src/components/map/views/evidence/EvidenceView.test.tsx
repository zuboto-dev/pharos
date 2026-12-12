import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import type { Decision, PharosDocument, WorkspaceData } from '@pharos/schema';
import { AppShell } from '../../../AppShell';
import { INITIAL_WORKSPACE } from '../../../../data/fixtures';
import { ProjectProgressPage } from '../../../../pages/ProjectProgressPage';
import { WorkspaceProvider } from '../../../../state/workspace';
import { mapContextFor } from '../../../../lib/mapPlaces';
import { pickAt } from '../../../../lib/pickOnScreen';
import { hasReports } from '../../availability';
import { availableViews, MAP_VIEWS, viewById } from '../../registry';
import type { MapData } from '../../types';
import { computeEvidenceLayout } from './evidenceLayout';

/**
 * Evidence: one row per report (tasks → report → decision → files), grouped into reports that
 * back a decision and reports that back none, with empty slots where a link is missing. Only the
 * evidence view is checked here; other views are left to their own tests.
 */

const P = 'prj_prod';
const NOW = '2026-12-08T10:00:00.000Z';

function report(id: string, title: string, extra: Partial<PharosDocument> = {}): PharosDocument {
  return {
    id,
    projectId: P,
    folder: 'Reviews',
    title,
    kind: 'report',
    summary: title,
    takeaway: title,
    certainty: 'confirmed',
    html: '<p>x</p>',
    sourceFileIds: [],
    qualityWarnings: [],
    pinned: false,
    updatedAt: NOW,
    ...extra,
  };
}
function decision(id: string, title: string, extra: Partial<Decision> = {}): Decision {
  return {
    id,
    projectId: P,
    title,
    context: title,
    options: [
      { id: 'a', label: 'A', summary: 'A' },
      { id: 'b', label: 'B', summary: 'B' },
    ],
    status: 'decided',
    chosenOptionId: 'a',
    sourceFileIds: [],
    updatedAt: NOW,
    ...extra,
  };
}

/**
 * Pharos Product, with reports and decisions added (titles from Pharos Product):
 *  - Architecture Blueprint (fixture): five tasks, cites the charter, backs no decision
 *  - Merge Review: Anti-Slop System: backs one answered decision, cites the charter, no task
 *  - v2 Architecture & M1-M3 Log: backs two decisions, one task points to it
 *  - Three ways to show how work flows on the roadmap: backs a decision that waits on you
 *  - Pharos design rules (draft): no decision, no task, no file
 *  - Pick one look for all of Pharos (six families): a decision with no report
 *  - an archived report, left out everywhere
 */
function evidenceWorkspace(): WorkspaceData {
  const w = structuredClone(INITIAL_WORKSPACE);
  w.documents.push(
    report('doc_ev_slop', 'Merge Review: Anti-Slop System', { sourceFileIds: ['file_prod_charter'] }),
    report('doc_ev_v2', 'v2 Architecture & M1-M3 Log', { folder: 'Blueprint' }),
    report('doc_ev_flow', 'Three ways to show how work flows on the roadmap'),
    report('doc_ev_rules', 'Pharos design rules (draft)', { folder: 'Blueprint', certainty: 'draft' }),
    report('doc_ev_old', 'Design review: v2 screens', { archivedAt: NOW }),
  );
  w.decisions.push(
    decision('dec_ev_slop', 'Merge anti-slop report system into main?', { documentId: 'doc_ev_slop' }),
    decision('dec_ev_visual', 'Visual Report Format', { documentId: 'doc_ev_v2', updatedAt: '2026-12-01T00:00:00.000Z' }),
    decision('dec_ev_stack', 'Local Stack & Automation Cap', { documentId: 'doc_ev_v2', updatedAt: '2026-12-02T00:00:00.000Z' }),
    decision('dec_ev_flow', 'Pick how the roadmap shows the workflow: A, B or C', {
      documentId: 'doc_ev_flow',
      status: 'open',
      chosenOptionId: undefined,
    }),
    decision('dec_ev_look', 'Pick one look for all of Pharos (six families)'),
  );
  const t = w.items.find((i) => i.id === 'itm_prod_2')!;
  t.relatedDocumentIds = [...(t.relatedDocumentIds ?? []), 'doc_ev_v2'];
  return w;
}

function mapDataFor(data: WorkspaceData, projectId: string): MapData {
  const ctx = mapContextFor(data, projectId)!;
  return {
    project: data.projects.find((p) => p.id === projectId)!,
    stages: [...ctx.stages],
    items: ctx.items.map((i) => ({
      ...i,
      dependsOnItemIds: i.dependsOnItemIds ?? [],
      relatedDocumentIds: i.relatedDocumentIds ?? [],
      evidenceFileIds: i.evidenceFileIds ?? [],
    })),
    documents: ctx.documents.map((d) => ({ ...d, sourceFileIds: d.sourceFileIds ?? [] })),
    decisions: ctx.decisions.map((d) => ({ ...d, sourceFileIds: d.sourceFileIds ?? [] })),
    files: [...(ctx.files ?? [])],
  };
}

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
let widthDesc: PropertyDescriptor | undefined;
beforeEach(() => {
  widthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1100 });
});
afterEach(() => {
  cleanup();
  if (widthDesc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', widthDesc);
  else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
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
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}
const param = (name: string) => new URLSearchParams(lastLocation.split('?')[1] ?? '').get(name);

describe('Evidence: grouping and counts', () => {
  const layout = computeEvidenceLayout(mapDataFor(evidenceWorkspace(), P));

  it('puts reports that back a decision first, then those that back none, a report with two decisions on two rows', () => {
    expect(layout.labels.map((l) => [l.group, l.count])).toEqual([
      ['backed', 3],
      ['unbacked', 2],
    ]);
    const backed = layout.rows.filter((r) => r.group === 'backed');
    const unbacked = layout.rows.filter((r) => r.group === 'unbacked');
    // By phase, then oldest change first; the decision with no report last
    expect(backed.map((r) => r.decision?.id)).toEqual([
      'dec_ev_visual',
      'dec_ev_stack',
      'dec_ev_flow',
      'dec_ev_slop',
      'dec_ev_look',
    ]);
    const v2 = backed.filter((r) => r.reportId === 'doc_ev_v2');
    expect(v2.map((r) => [r.decision?.id, Boolean(r.report), Boolean(r.sameReport)])).toEqual([
      ['dec_ev_visual', true, false],
      ['dec_ev_stack', false, true],
    ]);
    expect(backed[backed.length - 1]!.decision?.id).toBe('dec_ev_look');
    expect(new Set(unbacked.map((r) => r.reportId))).toEqual(new Set(['doc_prod_blueprint', 'doc_ev_rules']));
    // Every unbacked row sits below every backed row
    expect(Math.min(...unbacked.map((r) => r.y))).toBeGreaterThan(Math.max(...backed.map((r) => r.y)));
  });

  it('reads tasks and files through the shared links; the archived report is left out', () => {
    expect(layout.rows.find((r) => r.report?.id === 'doc_prod_blueprint')!.tasks).toHaveLength(5);
    expect(layout.rows.find((r) => r.report?.id === 'doc_ev_v2')!.tasks.map((t) => t.id)).toEqual(['itm_prod_2']);
    expect(layout.rows.some((r) => r.reportId === 'doc_ev_old')).toBe(false);
    expect(layout.files.map((f) => [f.file.id, f.reports, f.fromY.length])).toEqual([['file_prod_charter', 2, 2]]);
  });

  it('folds the files past what fits beside the rows into one node, the most cited kept', () => {
    const w = evidenceWorkspace();
    const base = w.files.find((f) => f.id === 'file_prod_charter')!;
    const many = Array.from({ length: 20 }, (_, k) => ({ ...base, id: `file_ev_${k}`, name: `${k}-plan-light.png` }));
    w.files.push(...many);
    w.documents.find((d) => d.id === 'doc_ev_rules')!.sourceFileIds = many.map((f) => f.id);
    const l = computeEvidenceLayout(mapDataFor(w, P));
    expect(l.counts.files).toBe(21);
    expect(l.files.length + (l.moreFiles?.count ?? 0)).toBe(21);
    expect(l.moreFiles!.count).toBeGreaterThan(0);
    // The charter (two reports) stays a node of its own; one curve per citing report into the fold
    expect(l.files.some((f) => f.file.id === 'file_prod_charter')).toBe(true);
    expect(l.moreFiles!.reports).toBe(1);
  });

  it('counts reports, decisions, files, reports citing no file and reports with no task', () => {
    expect(layout.counts).toEqual({
      reports: 5,
      backed: 3,
      unbacked: 2,
      decisions: 5,
      decisionsWithoutReport: 1,
      files: 1,
      reportsCitingNoFile: 3,
      reportsWithNoTask: 3,
    });
  });
});

describe('Evidence: availability', () => {
  it('is offered when the project has a report, and not when it has only decisions or archived reports', () => {
    const view = viewById('evidence', MAP_VIEWS)!;
    expect(view.order).toBe(30);
    const data = mapDataFor(evidenceWorkspace(), P);
    expect(hasReports(data)).toBe(true);
    expect(availableViews(data).map((v) => v.id)).toContain('evidence');
    const onlyDecisions = { ...data, documents: [] };
    expect(hasReports(onlyDecisions)).toBe(false);
    expect(availableViews(onlyDecisions).map((v) => v.id)).not.toContain('evidence');
    const archived = { ...data, documents: data.documents.map((d) => ({ ...d, archivedAt: NOW })) };
    expect(view.isAvailable(archived)).toBe(false);
  });
});

describe('Evidence on the page', () => {
  it('draws the groups, the empty slots and the footer', () => {
    const { container } = renderAt(`/projects/${P}?view=evidence`, evidenceWorkspace());
    expect(container.querySelector('[data-map-view]')?.getAttribute('data-map-view')).toBe('evidence');
    const groups = [...container.querySelectorAll('[data-evidence-group]')].map((g) => g.textContent);
    expect(groups).toEqual(['3 reports back a decision', '2 reports back no decision']);
    // The decision with no report: an empty report slot on its row
    expect([...container.querySelectorAll('[data-evidence-empty="report"]')].map((e) => e.textContent)).toEqual([
      'no report behind this decision',
    ]);
    // Each report with no decision: an empty decision slot
    expect(container.querySelectorAll('[data-evidence-empty="decision"]')).toHaveLength(2);
    expect(screen.getByText('same report, another decision')).toBeTruthy();
    // The open decision says it waits on you
    const flow = container.querySelector('[data-evidence-decision="dec_ev_flow"] [data-decision-state]')!;
    expect(flow.textContent).toBe('waits on you');
    expect((flow as HTMLElement).style.color).toBe('var(--warn)');
    expect(
      container.querySelector('[data-evidence-decision="dec_ev_slop"] [data-decision-state]')!.textContent,
    ).toBe('answered');
    // One curve from each report citing the charter
    expect(container.querySelectorAll('[data-evidence-wire="file_prod_charter"]')).toHaveLength(2);
    expect(container.querySelector('[data-evidence-file="file_prod_charter"]')!.textContent).toContain(
      'cited by 2 reports',
    );
    expect(container.querySelector('[data-evidence-footer]')!.textContent).toBe(
      '3 of 5 reports cite no file · 3 have no task pointing to them',
    );
  });

  it('opens each column with a click: task, decision, file; a report opens its page', () => {
    const { container } = renderAt(`/projects/${P}?view=evidence`, evidenceWorkspace());
    const panelKind = () => screen.queryByLabelText('Selection details')?.getAttribute('data-panel-kind');

    fireEvent.click(container.querySelector<HTMLElement>('[data-evidence-task="itm_prod_2"]')!);
    expect(panelKind()).toBe('item');
    expect(param('task')).toBe('itm_prod_2');

    fireEvent.click(container.querySelector<HTMLElement>('[data-evidence-file="file_prod_charter"]')!);
    expect(panelKind()).toBe('file');

    fireEvent.click(container.querySelector<HTMLElement>('[data-evidence-decision="dec_ev_flow"]')!);
    expect(param('decision')).toBe('dec_ev_flow');
    expect(panelKind()).toBe('decision');
    // The decision is outlined while its panel is open
    expect(container.querySelector<HTMLElement>('[data-evidence-decision="dec_ev_flow"]')!.style.borderColor).toBe(
      'var(--accent)',
    );
  });

  it("a report opens the report's page, with no panel; Back returns to Evidence", () => {
    const { container } = renderAt(`/projects/${P}?view=evidence`, evidenceWorkspace());
    fireEvent.click(container.querySelector<HTMLElement>('[data-evidence-report="doc_ev_slop"]')!);
    expect(lastLocation).toBe(`/projects/${P}/docs/doc_ev_slop`);
    expect(screen.queryByLabelText('Selection details')).toBeNull();

    act(() => goBack());
    expect(lastLocation).toBe(`/projects/${P}?view=evidence`);
    expect(container.querySelector('[data-map-view]')?.getAttribute('data-map-view')).toBe('evidence');
    expect(screen.queryByLabelText('Selection details')).toBeNull();
  });

  it('switched to with a task chosen, brings that task into the part of the box the panel leaves free', () => {
    const { container } = renderAt(`/projects/${P}?view=list`, evidenceWorkspace());
    // Open Evidence, choose a task, go to the List, come back
    fireEvent.click(screen.getByRole('button', { name: /^View: / }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Evidence' }));
    fireEvent.click(container.querySelector<HTMLElement>('[data-evidence-task="itm_prod_2"]')!);
    fireEvent.click(screen.getByRole('button', { name: /^View: / }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'List' }));
    fireEvent.click(screen.getByRole('button', { name: /^View: / }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Evidence' }));
    const plane = container.querySelector<HTMLElement>('[data-evidence-map] .map-plane')!;
    const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/.exec(plane.style.transform)!;
    const el = container.querySelector<HTMLElement>('[data-evidence-task="itm_prod_2"]')!;
    const s = Number(m[3]);
    const cx = Number(m[1]) + (parseFloat(el.style.left) + parseFloat(el.style.width) / 2) * s;
    expect(cx).toBeGreaterThan(0);
    expect(cx).toBeLessThan(1100 - 360);
    expect(el.style.outline).toContain('var(--accent)');
  });

  it('every task, report, decision and file carries its pick for Copy reference', () => {
    const { container } = renderAt(`/projects/${P}?view=evidence`, evidenceWorkspace());
    const path = `/projects/${P}`;
    const key = (sel: string) => pickAt(container.querySelector(sel), path)?.key;
    expect(key('[data-evidence-task="itm_prod_2"]')).toBe('task:itm_prod_2');
    expect(key('[data-evidence-report="doc_ev_v2"]')).toBe('report:doc_ev_v2');
    expect(key('[data-evidence-decision="dec_ev_look"]')).toBe('decision:dec_ev_look');
    expect(key('[data-evidence-file="file_prod_charter"]')).toBe('file:file_prod_charter');
    // Empty slots and labels are not picks
    expect(pickAt(container.querySelector('[data-evidence-empty="report"]'), path)).toBeNull();
  });
});
