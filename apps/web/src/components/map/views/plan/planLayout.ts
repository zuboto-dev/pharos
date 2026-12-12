import type { Item } from '@pharos/schema';
import {
  FOLD_OVER,
  sortDone,
  sortNewest,
  sortNotDone,
  sortWaitingDecisions,
  type LayoutInput,
  type MapLayout,
  type Rect,
} from '../../../../lib/mapDepth';

/**
 * The plan: the first layer of the Plan view. All phases across the width, each with what is left
 * in it: phases with open work get the most room; under each phase its piles (Not done, Done,
 * Decisions, Reports). A pile of 3 or fewer shows its rows in place; a bigger one folds into a
 * stack, one square per thing, that opens in place. A progress line runs on top. Reports and
 * decisions sit under the phase the map places them in today (`groupOnStages`).
 */

export type PlanPileKind = 'notdone' | 'done' | 'decisions' | 'reports';

export interface PlanPile {
  /** `<stageId>:<kind>`, the key the person opens and folds it by. */
  key: string;
  stageId: string;
  kind: PlanPileKind;
  count: number;
  /** Every member in order (`item:`, `decision:`, `doc:`); the first is the most worth seeing. */
  members: string[];
  /** The header row above the rows (a folded pile's header sits inside its stack instead). */
  head?: Rect;
  /** Rows shown in place. */
  rows: Array<{ key: string; rect: Rect }>;
  /** The members not shown as rows: a stack of squares that opens in place. */
  stack?: { rect: Rect; members: string[] };
  /** Bigger than the rule of 3 (Not done: more than `PLAN_ROWS_MAX`), so it opens and folds. */
  foldable: boolean;
  open: boolean;
}

export interface PlanOverview {
  /** The progress line on top: one mark per phase, a line between them. */
  spine: {
    y: number;
    marks: Array<{ stageId: string; x: number; complete: boolean }>;
    /** The phase the project is in now. */
    here?: { stageId: string; x: number };
  };
  /** "n of m tasks done" over the last phase. */
  total: { done: number; all: number; rect: Rect };
  piles: PlanPile[];
  /** Each row's place by its key. */
  rowRects: Map<string, Rect>;
  /** A member folded into a stack → the stack's place. */
  stackOf: Map<string, Rect>;
  legend: Rect;
}

export type PlanMapLayout = MapLayout & { plan?: PlanOverview };

export interface PlanLayoutInput extends LayoutInput {
  /** Piles opened in place by the person, by `<stageId>:<kind>`. */
  planOpen?: ReadonlySet<string>;
  currentStageId?: string;
}

const PAD_X = 16;
const GAP = 12;
const SPINE_Y = 30;
const HEAD_Y = 52;
export const PLAN_HEAD_H = 84;
const PILE_HEAD_H = 22;
/** An opened stack's header holds its 28 px fold button. */
const PILE_FOLD_H = 28;
export const PLAN_ROW_H = 28;
const ROW_STEP = PLAN_ROW_H + 2;
const GROUP_GAP = 10;
/** One square per thing in a stack, this size and step. */
export const SQUARE = 8;
export const SQUARE_STEP = 11;
/** A stack's header line and the room for its offset cards. */
export const STACK_HEAD_H = 32;
const STACK_EXTRA = 12;
/** Not done shows this many rows; more fold into a stack under them. */
export const PLAN_ROWS_MAX = 12;
/** Phase widths: no open work, some, the most. */
export const PLAN_W_DONE = 148;
export const PLAN_W_OPEN = 196;
export const PLAN_W_MOST = 240;

/** A phase's width: narrow with nothing open; wider the more open work it holds. */
export function planStageWidth(open: number, maxOpen: number): number {
  if (open <= 0 || maxOpen <= 0) return PLAN_W_DONE;
  return PLAN_W_OPEN + Math.round(((PLAN_W_MOST - PLAN_W_OPEN) * open) / maxOpen);
}

/** Squares per row in a stack this wide. */
export function squaresPerRow(w: number): number {
  return Math.max(1, Math.floor((w - 20) / SQUARE_STEP));
}

const notDone = (i: Item) => i.status !== 'done';

export function computePlanLayout(input: PlanLayoutInput): PlanMapLayout {
  const { stages, items, stageRelated } = input;
  const open = input.planOpen ?? new Set<string>();
  const stageRects = new Map<string, Rect>();
  const markable = new Set<string>();
  const piles: PlanPile[] = [];
  const rowRects = new Map<string, Rect>();
  const stackOf = new Map<string, Rect>();

  const byStage = new Map<string, Item[]>();
  for (const i of items) {
    if (!i.stageId) continue;
    const list = byStage.get(i.stageId);
    if (list) list.push(i);
    else byStage.set(i.stageId, [i]);
  }
  const openCount = (stageId: string) => (byStage.get(stageId) ?? []).filter(notDone).length;
  const maxOpen = Math.max(0, ...stages.map((s) => openCount(s.id)));

  const marks: PlanOverview['spine']['marks'] = [];
  let here: PlanOverview['spine']['here'];
  let x = PAD_X;
  let bottom = HEAD_Y + PLAN_HEAD_H;
  let doneAll = 0;
  let all = 0;

  for (const stage of stages) {
    const w = planStageWidth(openCount(stage.id), maxOpen);
    const head = { x, y: HEAD_Y, w, h: PLAN_HEAD_H };
    stageRects.set(stage.id, head);
    markable.add(`stage:${stage.id}`);
    const its = byStage.get(stage.id) ?? [];
    const done = its.filter((i) => !notDone(i));
    doneAll += done.length;
    all += its.length;
    const cx = x + w / 2;
    marks.push({ stageId: stage.id, x: cx, complete: its.length > 0 && done.length === its.length });
    if (stage.id === input.currentStageId) here = { stageId: stage.id, x: cx };

    const rel = stageRelated.get(stage.id);
    const decs = rel?.decisions ?? [];
    const members: Record<PlanPileKind, string[]> = {
      notdone: sortNotDone(its.filter(notDone)).map((i) => `item:${i.id}`),
      done: sortDone(done).map((i) => `item:${i.id}`),
      decisions: [
        ...sortWaitingDecisions(decs.filter((d) => d.status === 'open')),
        ...sortNewest(decs.filter((d) => d.status !== 'open')),
      ].map((d) => `decision:${d.id}`),
      reports: sortNewest(rel?.docs ?? []).map((d) => `doc:${d.id}`),
    };

    let y = HEAD_Y + PLAN_HEAD_H + 8;
    const addRows = (pile: PlanPile, keys: string[], withHead: boolean) => {
      if (withHead) {
        const hh = pile.foldable && pile.open ? PILE_FOLD_H : PILE_HEAD_H;
        pile.head = { x, y, w, h: hh };
        y += hh;
      }
      for (const key of keys) {
        const rect = { x, y, w, h: PLAN_ROW_H };
        pile.rows.push({ key, rect });
        if (!rowRects.has(key)) rowRects.set(key, rect);
        y += ROW_STEP;
      }
    };
    const addStack = (pile: PlanPile, keys: string[]) => {
      const sw = w - 6;
      const lines = Math.ceil(keys.length / squaresPerRow(sw));
      const rect = { x, y: y + 4, w: sw, h: STACK_HEAD_H + lines * SQUARE_STEP + STACK_EXTRA };
      pile.stack = { rect, members: keys };
      for (const key of keys) stackOf.set(key, rect);
      y += rect.h + 8;
    };
    const pileOf = (kind: PlanPileKind, foldable: boolean): PlanPile => ({
      key: `${stage.id}:${kind}`,
      stageId: stage.id,
      kind,
      count: members[kind].length,
      members: members[kind],
      rows: [],
      foldable,
      open: open.has(`${stage.id}:${kind}`),
    });

    // Not done: rows, never folded; past PLAN_ROWS_MAX the rest are a stack under them
    if (members.notdone.length > 0) {
      const pile = pileOf('notdone', members.notdone.length > PLAN_ROWS_MAX);
      const shown = pile.open || !pile.foldable ? pile.members : pile.members.slice(0, PLAN_ROWS_MAX);
      addRows(pile, shown, true);
      if (shown.length < pile.members.length) addStack(pile, pile.members.slice(shown.length));
      y += GROUP_GAP;
      piles.push(pile);
    }
    // The rule of 3: small piles as rows first, then the stacks (or the opened ones in their place)
    const kinds: PlanPileKind[] = ['done', 'decisions', 'reports'];
    for (const kind of kinds) {
      if (members[kind].length === 0 || members[kind].length > FOLD_OVER) continue;
      const pile = pileOf(kind, false);
      addRows(pile, pile.members, true);
      y += GROUP_GAP;
      piles.push(pile);
    }
    for (const kind of kinds) {
      if (members[kind].length <= FOLD_OVER) continue;
      const pile = pileOf(kind, true);
      if (pile.open) {
        addRows(pile, pile.members, true);
        y += GROUP_GAP;
      } else addStack(pile, pile.members);
      piles.push(pile);
    }
    bottom = Math.max(bottom, y);
    x += w + GAP;
  }

  const width = Math.max(760, x - GAP + PAD_X);
  const lastHead = stages.length > 0 ? stageRects.get(stages[stages.length - 1]!.id) : undefined;
  const total = {
    done: doneAll,
    all,
    rect: lastHead ? { x: lastHead.x + lastHead.w - 240, y: 0, w: 240, h: 16 } : { x: PAD_X, y: 0, w: 240, h: 16 },
  };
  const legend = { x: PAD_X, y: bottom + 8, w: width - PAD_X * 2, h: 16 };
  const plan: PlanOverview = { spine: { y: SPINE_Y, marks, here }, total, piles, rowRects, stackOf, legend };

  return {
    layer: 1,
    path: {},
    width,
    height: legend.y + legend.h + 8,
    stageRects,
    itemRects: new Map(),
    docRects: new Map(),
    decRects: new Map(),
    fileRects: new Map(),
    outside: new Map(),
    markable,
    stageTasks: { notDone: [], done: [] },
    piles: [],
    foldedInto: new Map(),
    attachedTo: new Map(),
    moreRects: new Map(),
    plan,
  };
}

/** Where the plan shows a thing: its row, else the stack it is folded into. */
export function planRectOf(layout: PlanMapLayout, key: string): Rect | undefined {
  const plan = layout.plan;
  if (!plan) return undefined;
  return plan.rowRects.get(key) ?? plan.stackOf.get(key);
}
