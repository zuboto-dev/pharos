import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { Decision, PharosDocument, Project, Stage, WorkspaceData } from '@pharos/schema';
import { AppShell } from '../../../AppShell';
import { INITIAL_WORKSPACE } from '../../../../data/fixtures';
import { ProjectProgressPage } from '../../../../pages/ProjectProgressPage';
import { ReportReaderPage } from '../../../../pages/ReportReaderPage';
import { WorkspaceProvider } from '../../../../state/workspace';
import { pickAt } from '../../../../lib/pickOnScreen';
import { boardsFor } from '../../registry';
import type { MapData, MapDecision, MapDocument, MapItem, MapViewProps } from '../../types';
import {
  BOARD_NODE_H,
  BOARD_NODE_W,
  MAX_BOARD_JSON_CHARS,
  MAX_BOARD_NODES,
  boardEdgeMid,
  layoutBoard,
  listBoards,
  parseBoard,
  parseBoardJson,
  resolveBoard,
  type Board,
} from './board';
import { BoardView } from './BoardView';

/**
 * Boards made by agents: a report carrying a `pharos-board` block, drawn on the map with live
 * state from what each box points to. Only board views are compared here.
 */

const stage = (id: string, title: string, order: number): Stage =>
  ({ id, projectId: 'prj_t', title, order, status: 'active', summary: title }) as Stage;
const STAGES = [stage('stg_m4', 'M4 · Use gate', 0), stage('stg_m5', 'M5 · Ship', 1)];

function task(id: string, title: string, status: MapItem['status'], dependsOnItemIds: string[] = []): MapItem {
  return {
    id,
    projectId: 'prj_t',
    stageId: 'stg_m5',
    title,
    kind: 'action',
    status,
    summary: title,
    outcomes: [],
    dependsOnItemIds,
    relatedDocumentIds: [],
    evidenceFileIds: [],
  } as unknown as MapItem;
}

/** A report whose HTML carries this board block. */
function boardDoc(id: string, title: string, block: unknown, extra: Partial<PharosDocument> = {}): MapDocument {
  const json = typeof block === 'string' ? block : JSON.stringify(block);
  return {
    id,
    projectId: 'prj_t',
    folder: 'Boards',
    title,
    kind: 'board',
    summary: title,
    takeaway: title,
    certainty: 'sourced',
    html: `<main class="page pharos-editorial"><h1>${title}</h1><svg viewBox="0 0 10 10"></svg><script type="application/pharos-board+json">${json}</script></main>`,
    sourceFileIds: [],
    qualityWarnings: [],
    pinned: false,
    updatedAt: '2026-12-09T20:00:00Z',
    ...extra,
  } as MapDocument;
}

const RELEASE = {
  title: 'Path to a public release',
  by: 'Gemini',
  nodes: [
    { id: 'a', ref: 'task:itm_ship_privacy_scrub' },
    { id: 'b', ref: 'task:itm_ship_oss_hygiene' },
    { id: 'c', ref: { type: 'decision', id: 'dec_merge_oss_hygiene_1209' } },
    { id: 'd', ref: 'task:itm_ship_web_bridge' },
    { id: 'e', ref: 'task:itm_ship_mcpb_cli' },
    { id: 'f', ref: 'task:itm_ship_desktop_packaging' },
    { id: 'g', label: 'Public repository goes live', shape: 'goal' },
    { id: 'h', ref: 'report:doc_prod_ship_feasibility_1209' },
    { id: 'x', ref: 'task:itm_gone' },
  ],
  edges: [
    { from: 'b', to: 'c' },
    { from: 'a', to: 'g', label: 'must finish first' },
    { from: 'c', to: 'g' },
    { from: 'd', to: 'g' },
    { from: 'e', to: 'f' },
    { from: 'f', to: 'g' },
    { from: 'h', to: 'd' },
  ],
};

function sample(): MapData {
  const items = [
    task('itm_ship_privacy_scrub', 'Scrub personal name from web tests/comments before public GitHub push', 'blocked'),
    task('itm_ship_oss_hygiene', 'Open-source release hygiene: LICENSE, CI workflow & public README', 'done'),
    task('itm_ship_web_bridge', 'Clean OSS extension seams: PharosStore interface, auth hook & report sandbox origin', 'open'),
    task('itm_ship_mcpb_cli', 'One-command CLI launcher (pnpm pharos) & Claude Desktop .mcpb bundle', 'in_progress'),
    task('itm_ship_desktop_packaging', 'Open-source Desktop App (Electron .dmg/.exe) & self-hosted Docker image', 'open', ['itm_ship_mcpb_cli']),
  ];
  const decisions = [
    {
      id: 'dec_merge_oss_hygiene_1209',
      projectId: 'prj_t',
      title: 'Merge open-source hygiene (LICENSE, CI, README) into main?',
      status: 'decided',
      sourceFileIds: [],
    } as unknown as MapDecision,
  ];
  const documents: MapDocument[] = [
    { ...boardDoc('doc_prod_ship_feasibility_1209', 'Multi-Environment Architecture & OSS Plan', {}), kind: 'report', html: '<main><h1>Plan</h1></main>' },
    boardDoc('doc_board_release', 'Path to a public release', RELEASE),
  ];
  return {
    project: { id: 'prj_t', name: 'Pharos Product' } as Project,
    stages: STAGES,
    items,
    documents,
    decisions,
    files: [],
  };
}

function props(data: MapData, over: Partial<MapViewProps> = {}) {
  const left = document.createElement('div');
  const right = document.createElement('div');
  document.body.append(left, right);
  const select = vi.fn();
  const openReport = vi.fn();
  const p: MapViewProps = {
    data,
    changed: {},
    onlyChanged: false,
    highlight: 'all',
    archived: { shown: false, count: 0, toggle: () => undefined },
    selected: null,
    select,
    setSelected: vi.fn(),
    openReport,
    openTask: vi.fn(),
    arrivedBySwitch: false,
    box: { width: 1100, height: 600 },
    fullScreen: false,
    panelWidth: 0,
    bar: { left, right },
    ...over,
  };
  return { p, select, openReport };
}

const renderBoard = (p: MapViewProps, docId = 'doc_board_release') =>
  render(
    <MemoryRouter>
      <BoardView {...p} docId={docId} />
    </MemoryRouter>,
  );

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('Board: reading and checking the block', () => {
  it('reads both forms: the pharos-board+json type with "kind:id" refs, and the study\'s id="pharos-board" with {type, id} refs', () => {
    const a = parseBoard(sample().documents[1]!.html)!;
    expect(a.ok).toBe(true);
    const board = (a as { ok: true; board: Board }).board;
    expect(board.title).toBe('Path to a public release');
    expect(board.by).toBe('Gemini');
    expect(board.nodes.find((n) => n.id === 'a')!.ref).toEqual({ kind: 'task', id: 'itm_ship_privacy_scrub' });
    expect(board.nodes.find((n) => n.id === 'c')!.ref).toEqual({ kind: 'decision', id: 'dec_merge_oss_hygiene_1209' });
    expect(board.nodes.find((n) => n.id === 'g')!.kind).toBe('goal');
    expect(board.edges).toHaveLength(7);

    const study = parseBoard(
      `<main><script type="application/json" id="pharos-board">${JSON.stringify(RELEASE)}</script></main>`,
    )!;
    expect(study.ok).toBe(true);
    // A report with no block is not a board; other scripts are not read
    expect(parseBoard('<main><script>var x = 1;</script></main>')).toBeNull();
  });

  it('never throws: bad JSON, no node list or a block over the size cap gives a reason', () => {
    expect(parseBoardJson('{not json')).toEqual({ ok: false, reason: expect.any(String) });
    expect(parseBoardJson('[1,2]').ok).toBe(false);
    expect(parseBoardJson('{"edges": []}').ok).toBe(false);
    expect(parseBoardJson(`{"nodes": [], "pad": "${'x'.repeat(MAX_BOARD_JSON_CHARS)}"}`).ok).toBe(false);
  });

  it('caps the boxes, drops repeated ids, lines to unknown boxes and unreadable refs, and says so', () => {
    const nodes = Array.from({ length: MAX_BOARD_NODES + 5 }, (_, i) => ({ id: `n${i}`, label: `Box ${i}` }));
    const r = parseBoardJson(
      JSON.stringify({
        nodes: [...nodes, { id: 'n0', label: 'again' }, { label: 'no id' }],
        edges: [{ from: 'n0', to: 'n1' }, { from: 'n0', to: 'nowhere' }, { from: 'n1', to: 'n1' }],
      }),
    );
    expect(r.ok).toBe(true);
    const board = (r as { ok: true; board: Board }).board;
    expect(board.nodes).toHaveLength(MAX_BOARD_NODES);
    expect(board.edges).toEqual([{ from: 'n0', to: 'n1', label: undefined, style: 'plain' }]);
    expect(board.notes.join(' ')).toMatch(/first 60 of 65 boxes/);
    expect(board.notes.join(' ')).toMatch(/repeated/);
    expect(board.notes.join(' ')).toMatch(/2 lines/);

    const bad = parseBoardJson(JSON.stringify({ nodes: [{ id: 'q', ref: 'ticket:42' }, { id: 'p', ref: 'nocolon' }] }));
    const bn = (bad as { ok: true; board: Board }).board.nodes;
    expect(bn[0]!.badRef).toBe('ticket:42');
    expect(bn[1]!.badRef).toBe('nocolon');
  });
});

describe('Board: layout', () => {
  const overlaps = (layout: ReturnType<typeof layoutBoard>) => {
    const boxes = [...layout.boxes.values()];
    for (let i = 0; i < boxes.length; i += 1)
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) return true;
      }
    return false;
  };

  it('lays out boxes without x/y in columns by the longest path in, with no two boxes overlapping', () => {
    const board = (parseBoard(sample().documents[1]!.html) as { ok: true; board: Board }).board;
    const layout = layoutBoard(board);
    expect(layout.boxes.size).toBe(board.nodes.length);
    expect(overlaps(layout)).toBe(false);
    const x = (id: string) => layout.boxes.get(id)!.x;
    // e → f → g: the goal sits right of everything that leads to it
    expect(x('e')).toBeLessThan(x('f'));
    expect(x('f')).toBeLessThan(x('g'));
    expect(x('h')).toBeLessThan(x('d'));
    expect(x('b')).toBeLessThan(x('c'));
    // A line's words never sit on a box (a line that skips a column runs between the rows)
    for (const e of board.edges) {
      const m = boardEdgeMid(layout.boxes.get(e.from)!, layout.boxes.get(e.to)!, board.direction);
      for (const b of layout.boxes.values()) expect(m.x > b.x && m.x < b.x + b.w && m.y > b.y && m.y < b.y + b.h).toBe(false);
    }
    expect(layout.boxes.get('g')!.w).toBe(BOARD_NODE_W);
    expect(layout.boxes.get('g')!.h).toBe(BOARD_NODE_H);
  });

  it('survives a loop, keeps the agent\'s x/y, and puts the rest below them without overlap', () => {
    const r = parseBoardJson(
      JSON.stringify({
        nodes: [
          { id: 'p', label: 'Placed', x: 0, y: 0 },
          { id: 'q', label: 'Placed too', x: 100, y: 10 },
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
          { id: 'c', label: 'C' },
        ],
        edges: [
          { from: 'a', to: 'b' },
          { from: 'b', to: 'c' },
          { from: 'c', to: 'a' },
        ],
      }),
    );
    const layout = layoutBoard((r as { ok: true; board: Board }).board);
    expect(layout.boxes.get('p')!.x).toBe(0);
    expect(layout.boxes.get('q')!.x).toBe(100);
    const placedBottom = Math.max(layout.boxes.get('p')!.y, layout.boxes.get('q')!.y) + BOARD_NODE_H;
    for (const id of ['a', 'b', 'c']) expect(layout.boxes.get(id)!.y).toBeGreaterThanOrEqual(placedBottom);
    const free = new Map([...layout.boxes].filter(([id]) => ['a', 'b', 'c'].includes(id)));
    expect(overlaps({ ...layout, boxes: free })).toBe(false);
    expect(layout.boxes.get('a')!.x).toBeLessThan(layout.boxes.get('b')!.x);
  });
});

describe('Board: live state', () => {
  it('each box reads the thing it points to now: done, blocked, in progress, waits, answered; broken when gone', () => {
    const data = sample();
    const board = (parseBoard(data.documents[1]!.html) as { ok: true; board: Board }).board;
    const tone = (nodes: ReturnType<typeof resolveBoard>, id: string) => nodes.find((n) => n.node.id === id)!.tone;
    let nodes = resolveBoard(board, data);
    expect(tone(nodes, 'a')).toBe('blocked');
    expect(tone(nodes, 'b')).toBe('done');
    expect(tone(nodes, 'c')).toBe('done');
    expect(tone(nodes, 'd')).toBe('open');
    expect(tone(nodes, 'e')).toBe('progress');
    expect(tone(nodes, 'f')).toBe('waiting');
    expect(tone(nodes, 'g')).toBe('goal');
    expect(tone(nodes, 'h')).toBe('report');
    expect(tone(nodes, 'x')).toBe('broken');
    // The title is Pharos's, not the agent's
    expect(nodes.find((n) => n.node.id === 'a')!.title).toBe(data.items[0]!.title);

    // Days later: the launcher is done and the decision is open again; the same board shows it
    const later: MapData = {
      ...data,
      items: data.items.map((i) => (i.id === 'itm_ship_mcpb_cli' ? { ...i, status: 'done' as const } : i)),
      decisions: data.decisions.map((d) => ({ ...d, status: 'open' as Decision['status'] })),
    };
    nodes = resolveBoard(board, later);
    expect(tone(nodes, 'e')).toBe('done');
    expect(tone(nodes, 'f')).toBe('open');
    expect(tone(nodes, 'c')).toBe('waiting');
  });

  it('on the map, the drawn box carries the live state', () => {
    const { p } = props(sample());
    const { container, rerender } = renderBoard(p);
    expect(container.querySelector('[data-board-node="e"]')!.getAttribute('data-board-tone')).toBe('progress');
    const later = sample();
    later.items = later.items.map((i) => (i.id === 'itm_ship_mcpb_cli' ? { ...i, status: 'done' as const } : i));
    rerender(
      <MemoryRouter>
        <BoardView {...p} data={later} docId="doc_board_release" />
      </MemoryRouter>,
    );
    expect(container.querySelector('[data-board-node="e"]')!.getAttribute('data-board-tone')).toBe('done');
  });
});

describe('Board: drawn on the map', () => {
  it('a broken ref is a dashed box with a tooltip and no button; labels are plain words', () => {
    const { p, select } = props(sample());
    const { container } = renderBoard(p);
    const broken = container.querySelector<HTMLElement>('[data-board-node="x"]')!;
    expect(broken.hasAttribute('data-board-broken')).toBe(true);
    expect(broken.className).toMatch(/border-dashed/);
    expect(broken.getAttribute('title')).toMatch(/not in this project/);
    expect(broken.tagName).not.toBe('BUTTON');
    fireEvent.click(broken);
    expect(select).not.toHaveBeenCalled();
    const goal = container.querySelector<HTMLElement>('[data-board-node="g"]')!;
    expect(goal.hasAttribute('data-board-label')).toBe(true);
    expect(goal.querySelector('button')).toBeNull();
    expect(goal.textContent).toBe('Public repository goes live');
  });

  it("refs open their own homes: a task in the panel, a report's page, a decision through the address", () => {
    const { p, select, openReport } = props(sample());
    const { container } = renderBoard(p);
    fireEvent.click(container.querySelector('[data-board-node="a"]')!);
    expect(select).toHaveBeenLastCalledWith({ kind: 'item', id: 'itm_ship_privacy_scrub' });
    const afterTask = select.mock.calls.length;
    fireEvent.click(container.querySelector('[data-board-node="h"]')!);
    // A report opens its page, never the panel
    expect(openReport).toHaveBeenLastCalledWith('doc_prod_ship_feasibility_1209');
    expect(select.mock.calls.length).toBe(afterTask);
    // The board's own report button opens that report's page too
    fireEvent.click(container.querySelector('[data-board-open-report]')!);
    expect(openReport).toHaveBeenLastCalledWith('doc_board_release');
    const before = select.mock.calls.length;
    fireEvent.click(container.querySelector('[data-board-node="c"]')!);
    // The decision opens its panel through ?decision=, not through select
    expect(select.mock.calls.length).toBe(before);
  });

  it('every ref box can be picked for Copy reference with its kind', () => {
    const { p } = props(sample());
    const { container } = renderBoard(p);
    const picks = [...container.querySelectorAll('[data-board-ref]')].map((el) => pickAt(el, '/projects/prj_t')?.key);
    expect(picks.sort()).toEqual(
      [
        'decision:dec_merge_oss_hygiene_1209',
        'report:doc_prod_ship_feasibility_1209',
        'task:itm_ship_desktop_packaging',
        'task:itm_ship_mcpb_cli',
        'task:itm_ship_oss_hygiene',
        'task:itm_ship_privacy_scrub',
        'task:itm_ship_web_bridge',
      ].sort(),
    );
  });

  it('a board that cannot be read shows a wordless sign, never a crash', () => {
    const data = sample();
    data.documents.push(boardDoc('doc_board_bad', 'Broken board', '{oops'));
    const { p } = props(data);
    const { container } = renderBoard(p, 'doc_board_bad');
    const sign = container.querySelector('[data-board-problem] [role="img"]')!;
    expect(sign.textContent).toBe('');
    expect(sign.getAttribute('title')).toMatch(/could not be read/);
  });

  it('the selected thing is outlined; a switch to the board brings it to the middle', () => {
    const { p } = props(sample(), { selected: { kind: 'item', id: 'itm_ship_web_bridge' }, arrivedBySwitch: true, panelWidth: 360 });
    const { container } = renderBoard(p);
    const node = container.querySelector<HTMLElement>('[data-board-node="d"]')!;
    expect(node.hasAttribute('data-selected')).toBe(true);
    const plane = container.querySelector<HTMLElement>('[data-board-plane]')!;
    const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/.exec(plane.style.transform)!;
    const cx = Number(m[1]) + (parseFloat(node.style.left) + parseFloat(node.style.width) / 2) * Number(m[3]);
    expect(Math.abs(cx - (1100 - 360) / 2)).toBeLessThan(2);
  });
});

describe('Board: the dropdown group', () => {
  it('boardsFor lists the project\'s boards (kind "board" or a report carrying the block), newest first, archived left out', () => {
    const data = sample();
    data.documents.push(
      boardDoc('doc_board_old', 'Older board', { nodes: [{ id: 'a', label: 'A' }] }, { updatedAt: '2026-12-01T00:00:00Z', kind: 'report' }),
      boardDoc('doc_board_archived', 'Archived board', { nodes: [] }, { archivedAt: '2026-12-05T00:00:00Z' }),
    );
    expect(boardsFor(data)).toEqual([
      { id: 'doc_board_release', title: 'Path to a public release', by: 'Gemini' },
      { id: 'doc_board_old', title: 'Older board' },
    ]);
    expect(listBoards({ documents: [] })).toEqual([]);
  });
});

// ---- In the pages: the dropdown, the map and the report page ----
let lastLocation = '';
function LocationProbe() {
  const loc = useLocation();
  lastLocation = `${loc.pathname}${loc.search}`;
  return null;
}
let widthDesc: PropertyDescriptor | undefined;
beforeEach(() => {
  widthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1100 });
});
afterEach(() => {
  if (widthDesc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', widthDesc);
  else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
});

/** The fixture workspace with one board added to a project, pointing at two of its tasks and one gone. */
function workspaceWithBoard(): { data: WorkspaceData; project: string; taskIds: string[] } {
  const base = INITIAL_WORKSPACE;
  const project = 'prj_permit';
  const taskIds = base.items.filter((i) => i.projectId === project).slice(0, 2).map((i) => i.id);
  const doc = {
    ...boardDoc('doc_board_release', 'Path to a public release', {
      nodes: [
        { id: 'a', ref: `task:${taskIds[0]}` },
        { id: 'b', ref: `task:${taskIds[1]}` },
        { id: 'g', label: 'Public repository goes live', kind: 'goal' },
        { id: 'x', ref: 'task:itm_gone' },
      ],
      edges: [
        { from: 'a', to: 'g' },
        { from: 'b', to: 'g' },
      ],
    }),
    projectId: project,
  } as PharosDocument;
  return { data: { ...base, documents: [doc, ...base.documents] }, project, taskIds };
}

function renderAt(data: WorkspaceData, url: string) {
  return render(
    <WorkspaceProvider initialData={data}>
      <MemoryRouter initialEntries={[url]}>
        <LocationProbe />
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
            <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </WorkspaceProvider>,
  );
}

describe('Board in the project page', () => {
  it('the dropdown lists the board under "Boards made by agents"; choosing it draws it and puts it in the address', () => {
    const { data, project, taskIds } = workspaceWithBoard();
    const { container } = renderAt(data, `/projects/${project}`);
    fireEvent.click(screen.getByRole('button', { name: /^View:/ }));
    const group = screen.getByRole('group', { name: 'Boards made by agents' });
    const option = group.querySelector<HTMLElement>('[data-view-board="doc_board_release"]')!;
    expect(option.textContent).toContain('Path to a public release');
    fireEvent.click(option);
    expect(container.querySelector('[data-map-view]')!.getAttribute('data-map-view')).toBe('board:doc_board_release');
    expect(new URLSearchParams(lastLocation.split('?')[1]).get('view')).toBe('board:doc_board_release');
    // The dropdown button names the board
    expect(screen.getByRole('button', { name: 'View: Path to a public release' })).toBeTruthy();
    // A box opens the task's one home
    fireEvent.click(container.querySelector<HTMLElement>('[data-board-node="a"]')!);
    expect(screen.getByLabelText('Selection details').getAttribute('data-panel-kind')).toBe('item');
    expect(new URLSearchParams(lastLocation.split('?')[1]).get('task')).toBe(taskIds[0]);
    expect(container.querySelector('[data-board-node="x"]')!.hasAttribute('data-board-broken')).toBe(true);
  });

  it('the report page shows the same drawing and a link to open it on the map', () => {
    const { data, project } = workspaceWithBoard();
    const { container } = renderAt(data, `/projects/${project}/docs/doc_board_release`);
    const block = container.querySelector('[data-board-report="doc_board_release"]')!;
    expect(block.querySelector('[data-board-node="a"]')).toBeTruthy();
    expect(block.querySelector('[data-board-node="x"]')!.hasAttribute('data-board-broken')).toBe(true);
    const link = screen.getByRole('link', { name: /Open on the map/ });
    expect(link.getAttribute('href')).toBe(`/projects/${project}?view=board%3Adoc_board_release`);
    fireEvent.click(link);
    expect(container.querySelector('[data-map-view]')!.getAttribute('data-map-view')).toBe('board:doc_board_release');
  });

  it('a report that is not a board shows no board block', () => {
    const { data, project } = workspaceWithBoard();
    const other = data.documents.find((d) => d.projectId === project && d.kind !== 'board')!;
    const { container } = renderAt(data, `/projects/${project}/docs/${other.id}`);
    expect(container.querySelector('[data-board-report]')).toBeNull();
  });
});
