import type { MapData } from '../../types';
import type { Chain, DependencyChains } from './chains';

/**
 * Where each thing sits on the Dependencies plane. The chains fill the left: the longest chain
 * on top, then the open chains, then the finished ones, each group drawn in columns by how deep
 * a task sits; small groups share a row. The tasks on no chain sit in a column on the right.
 */
export const NODE_W = 180;
export const NODE_H = 40;
export const COL_STEP = 210;
export const ROW_STEP = 54;
/** A heading line above a part, and the room it takes. */
export const HEAD_H = 16;
const HEAD_STEP = 24;
const PART_GAP = 16;
/** Two groups sharing a row keep this much apart. */
const GROUP_GAP = 30;
/** The side column of tasks on no chain. */
export const SIDE_W = 304;
const SIDE_GAP = 40;
export const SIDE_LABEL_W = 80;
/** The side column's width when it holds only its heading. */
const SIDE_HEAD_W = 160;
export const SQUARE = 8;
export const SQUARE_GAP = 3;
const SQUARES_PER_ROW = 20;
export const SIDE_ROW_H = 26;
const SIDE_ROW_STEP = 28;
/** At least this many columns wide before groups share a row. */
const MIN_COLUMNS = 4;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Heading {
  kind: 'longest' | 'open' | 'finished' | 'none' | 'notDone';
  x: number;
  y: number;
}

export interface SideStage {
  /** A stage id, or '' for tasks in no phase. */
  stageId: string;
  ids: string[];
  y: number;
}

export interface DependencyLayout {
  width: number;
  height: number;
  /** Task cards on a chain. */
  nodes: Map<string, Box>;
  headings: Heading[];
  /** The side column. */
  side: { x: number; stages: SideStage[]; rows: Map<string, Box>; notDone: string[] };
}

/** Rows inside a group: the longest path first, then each column ordered by where its tasks' links come from. */
function rowsOf(chain: Chain, chains: DependencyChains): Map<string, number> {
  const inGroup = new Set(chain.ids);
  const prev = new Map<string, string[]>();
  for (const e of chains.edges) {
    if (e.loop || !inGroup.has(e.to) || !inGroup.has(e.from)) continue;
    const list = prev.get(e.to);
    if (list) list.push(e.from);
    else prev.set(e.to, [e.from]);
  }
  const row = new Map<string, number>();
  const path = chain.kind === 'longest' ? new Set(chains.longest) : new Set<string>();
  const index = new Map(chain.ids.map((id, n) => [id, n]));
  for (let c = 0; c < chain.columns; c += 1) {
    const here = chain.ids.filter((id) => chain.column.get(id) === c);
    const weight = (id: string) => {
      const ps = (prev.get(id) ?? []).filter((p) => row.has(p));
      return ps.length > 0 ? ps.reduce((s, p) => s + row.get(p)!, 0) / ps.length : 0;
    };
    here.sort((a, b) => {
      const pa = path.has(a) ? 0 : 1;
      const pb = path.has(b) ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return weight(a) - weight(b) || index.get(a)! - index.get(b)!;
    });
    here.forEach((id, n) => row.set(id, n));
  }
  return row;
}

const STATUS_ORDER = (status: string, blocked: boolean, waits: boolean, done: boolean): number =>
  done ? 4 : blocked ? 0 : waits ? 1 : status === 'in_progress' ? 2 : 3;

export function layoutDependencies(
  data: Pick<MapData, 'stages' | 'items'>,
  chains: DependencyChains,
): DependencyLayout {
  const nodes = new Map<string, Box>();
  const headings: Heading[] = [];
  const rowsByChain = new Map<Chain, Map<string, number>>();
  for (const ch of chains.chains) rowsByChain.set(ch, rowsOf(ch, chains));
  const widthOf = (ch: Chain) => ch.columns * COL_STEP - (COL_STEP - NODE_W);
  const heightOf = (ch: Chain) => {
    const rows = Math.max(...rowsByChain.get(ch)!.values()) + 1;
    return rows * ROW_STEP - (ROW_STEP - NODE_H);
  };
  const limit = Math.max(
    MIN_COLUMNS * COL_STEP - (COL_STEP - NODE_W),
    ...chains.chains.map(widthOf),
  );

  const place = (ch: Chain, x0: number, y0: number) => {
    const rows = rowsByChain.get(ch)!;
    for (const id of ch.ids) {
      nodes.set(id, { x: x0 + ch.column.get(id)! * COL_STEP, y: y0 + rows.get(id)! * ROW_STEP, w: NODE_W, h: NODE_H });
    }
  };

  let y = 0;
  let chainsW = 0;
  const part = (kind: 'longest' | 'open' | 'finished') => {
    const list = chains.chains.filter((c) => c.kind === kind);
    if (list.length === 0) return;
    if (y > 0) y += PART_GAP;
    headings.push({ kind, x: 0, y });
    y += HEAD_STEP;
    // Rows of groups, side by side while they fit in the widest group's width
    let x = 0;
    let shelfH = 0;
    for (const ch of list) {
      const w = widthOf(ch);
      if (x > 0 && x + w > limit) {
        y += shelfH + (ROW_STEP - NODE_H);
        x = 0;
        shelfH = 0;
      }
      place(ch, x, y);
      chainsW = Math.max(chainsW, x + w);
      x += w + GROUP_GAP;
      shelfH = Math.max(shelfH, heightOf(ch));
    }
    y += shelfH;
  };
  part('longest');
  part('open');
  part('finished');
  const chainsH = y;

  // The side column: squares per phase, then the unfinished ones as rows
  const sx = chainsW > 0 ? chainsW + SIDE_GAP : 0;
  const byId = new Map(data.items.map((i) => [i.id, i]));
  const sortKey = (id: string) => {
    const i = byId.get(id)!;
    const done = i.status === 'done';
    const blocked = i.kind === 'blocker' || i.status === 'blocked';
    return STATUS_ORDER(i.status, blocked, chains.waiting.has(id), done);
  };
  const rest = chains.onNoChain;
  let sy = 0;
  headings.push({ kind: 'none', x: sx, y: sy });
  sy += HEAD_STEP;
  const stages: SideStage[] = [];
  const stageIds = new Set(data.stages.map((s) => s.id));
  const groups: Array<[string, string[]]> = [...data.stages]
    .sort((a, b) => a.order - b.order)
    .map((s) => [s.id, rest.filter((id) => byId.get(id)?.stageId === s.id)]);
  groups.push(['', rest.filter((id) => !stageIds.has(byId.get(id)?.stageId ?? ''))]);
  for (const [stageId, ids] of groups) {
    if (ids.length === 0) continue;
    ids.sort((a, b) => sortKey(a) - sortKey(b));
    stages.push({ stageId, ids, y: sy });
    const lines = Math.ceil(ids.length / SQUARES_PER_ROW);
    sy += Math.max(HEAD_H, lines * (SQUARE + SQUARE_GAP)) + 4;
  }
  sy += 12;
  const notDone = rest.filter((id) => byId.get(id)?.status !== 'done').sort((a, b) => sortKey(a) - sortKey(b));
  const rows = new Map<string, Box>();
  if (notDone.length > 0) {
    headings.push({ kind: 'notDone', x: sx, y: sy });
    sy += HEAD_STEP - 4;
    for (const id of notDone) {
      rows.set(id, { x: sx, y: sy, w: SIDE_W, h: SIDE_ROW_H });
      sy += SIDE_ROW_STEP;
    }
  }

  return {
    // With every task on a chain the side column is only its heading
    width: Math.max(sx + (rest.length > 0 ? SIDE_W : SIDE_HEAD_W), chainsW),
    height: Math.max(chainsH, sy),
    nodes,
    headings,
    side: { x: sx, stages, rows, notDone },
  };
}

/** The most squares on one line of the side column (its width). */
export const SQUARES_W = SQUARES_PER_ROW * (SQUARE + SQUARE_GAP);
