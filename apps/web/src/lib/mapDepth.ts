import type { AttachedFile, Decision, Item, PharosDocument, Stage } from '@pharos/schema';
import { isDecisionLinkedToTask } from './counts';
import type { FindTarget, MapPlace, StageRelated } from './mapPlaces';

/**
 * Layers on the project map, entered by clicking (after Sensecape's levels of canvases):
 *  - layer 1: the phases and the arrows between them;
 *  - layer 2: inside one phase: all its tasks in piles: Not done (cards with their dependency
 *    lines, blocked first) and Done (a folded stack until opened); the tasks of other phases
 *    linked to them, faded, with their phase name; each decision and report linked to a task as a
 *    small chip beside it; the rest of the phase's decisions, reports and files in their piles;
 *  - layer 3: inside one task: its outcomes and done-when, what it waits on and what waits on
 *    it, and the reports, decisions and files connected to it.
 * Inside a phase or task the row of phases stays on top, small, as context.
 */
export type MapLayer = 1 | 2 | 3;

export interface LayerPath {
  stageId?: string;
  taskId?: string;
}

export function layerOf(path: LayerPath): MapLayer {
  if (path.stageId && path.taskId) return 3;
  if (path.stageId) return 2;
  return 1;
}

export function samePath(a: LayerPath, b: LayerPath): boolean {
  return (a.stageId ?? '') === (b.stageId ?? '') && (a.taskId ?? '') === (b.taskId ?? '');
}

/** One layer up: task → its phase → all phases. */
export function parentPath(path: LayerPath): LayerPath {
  if (path.taskId) return { stageId: path.stageId };
  return {};
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MapLayout {
  layer: MapLayer;
  path: LayerPath;
  width: number;
  height: number;
  /** Big phase cards on layer 1; the small row of phases on top of layers 2 and 3. */
  stageRects: Map<string, Rect>;
  itemRects: Map<string, Rect>;
  docRects: Map<string, Rect>;
  decRects: Map<string, Rect>;
  fileRects: Map<string, Rect>;
  /** Tasks of another phase shown for a dependency: task id → its phase id. Drawn faded. */
  outside: Map<string, string>;
  /** Cards that can carry an orange mark at this layer (never a faded card); a folded pile counts. */
  markable: Set<string>;
  /** Layer 2: the phase's tasks by pile (not done, blocked first; done, newest first), for the list. */
  stageTasks: { notDone: string[]; done: string[] };
  /** Layer 2: the piles, left to right. */
  piles: Pile[];
  /** A card inside a folded pile → that pile's key (`pile:done`, `pile:answered`). */
  foldedInto: Map<string, string>;
  /** A decision or report shown as a small chip beside its task → the task's id. */
  attachedTo: Map<string, string>;
  /** A task with more linked decisions and reports than fit beside it: the short stack's place. */
  moreRects: Map<string, { rect: Rect; count: number }>;
}

/**
 * Piles inside a phase: its tasks not done and done; the decisions, reports and files no task
 * shown links to. Done tasks and answered decisions fold into a stack, opened with a click.
 */
export type PileKind = 'notdone' | 'done' | 'decisions' | 'answered' | 'reports' | 'files';
export interface Pile {
  key: string;
  kind: PileKind;
  /** The header: icon, name and count (a click folds or unfolds a foldable pile). */
  head: Rect;
  count: number;
  foldable: boolean;
  folded: boolean;
  /** The stack drawn when folded: the top card with a few offset cards under it. */
  stack?: Rect;
  /** Member keys in order (`item:`, `decision:`, `doc:`, `file:`); the first is on top. */
  members: string[];
}

/**
 * The order inside each pile, the top card the one most worth seeing. Shown in plain words on
 * each pile header's tooltip. Decisions keep no asked or decided time of their own, so their last
 * change stands in for it.
 */
export const PILE_ORDER: Record<PileKind, string> = {
  notdone: 'Blocked first, then in progress, high priority, soonest due',
  done: 'Most recently done first',
  decisions: 'Soonest due first, then oldest',
  answered: 'Most recently answered first',
  reports: 'Newest first',
  files: 'Newest first',
};

const blockedItem = (i: Pick<Item, 'status' | 'kind'>) => i.status === 'blocked' || i.kind === 'blocker';
const PRIORITY_RANK: Record<string, number> = { high: 0, normal: 1, low: 2 };
/** Earliest date first; no date after every date. */
const byDueDate = (a?: string, b?: string) => (a ? (b ? a.localeCompare(b) : -1) : b ? 1 : 0);
/** A stable sort by `cmp`, ties kept in the stored order. */
function sortStable<T>(list: readonly T[], cmp: (a: T, b: T) => number): T[] {
  return list
    .map((v, idx) => ({ v, idx }))
    .sort((a, b) => cmp(a.v, b.v) || a.idx - b.idx)
    .map(({ v }) => v);
}
/** Not done: blocked, then in progress before open, then high priority, then soonest due. */
export function sortNotDone<T extends Item>(list: readonly T[]): T[] {
  return sortStable(
    list,
    (a, b) =>
      Number(blockedItem(b)) - Number(blockedItem(a)) ||
      Number(b.status === 'in_progress') - Number(a.status === 'in_progress') ||
      (PRIORITY_RANK[a.priority ?? 'normal'] ?? 1) - (PRIORITY_RANK[b.priority ?? 'normal'] ?? 1) ||
      byDueDate(a.dueDate, b.dueDate),
  );
}
/** Done: the most recently done first. */
export function sortDone<T extends Item>(list: readonly T[]): T[] {
  const doneAt = (i: Item) => i.doneAt ?? i.updatedAt ?? '';
  return sortStable(list, (a, b) => doneAt(b).localeCompare(doneAt(a)));
}
/** Waiting decisions: soonest due first (no date last), then the oldest asked. */
export function sortWaitingDecisions<T extends Decision>(list: readonly T[]): T[] {
  return sortStable(list, (a, b) => byDueDate(a.dueDate, b.dueDate) || (a.updatedAt ?? '').localeCompare(b.updatedAt ?? ''));
}
/** Newest first by last change: answered decisions, reports and files. */
export function sortNewest<T extends { updatedAt?: string }>(list: readonly T[]): T[] {
  return sortStable(list, (a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
}

/**
 * Piles that fold: one rule for all of them. A pile with more than `FOLD_OVER` cards opens folded
 * (a stack with its count) and spreads out when asked; a smaller one is always spread out. Not
 * done never folds, and neither do the waiting decisions (only the answered ones under them).
 */
export const FOLDING_PILES = ['done', 'answered', 'reports', 'files'] as const;
export const FOLD_OVER = 3;
/** Whether a folding pile of this many cards is a stack now, given the piles opened by the person. */
export function pileFolded(kind: (typeof FOLDING_PILES)[number], count: number, open: ReadonlySet<string>): boolean {
  return count > FOLD_OVER && !open.has(kind);
}

export const COL_W = 232;
const COL_GAP = 48;
const PAD_X = 16;
const TOP_Y = 16;
/** Layer 1 phase cards: title, summary, progress. */
const STAGE_H_BIG = 196;
const STAGE_GAP = 40;
/** The row of phases on top of layers 2 and 3. */
const CHIP_W = 184;
const CHIP_MIN_W = 104;
const CHIP_H = 40;
const CHIP_GAP = 28;
const CONTENT_Y = TOP_Y + CHIP_H + 36;
export const ITEM_H = 74;
const ITEM_GAP = 12;
const REL_H = 52;
const FILE_H = 40;
const REL_GAP = 8;
/** A column wraps after this many cards, so a phase with many tasks stays wide, not tall. */
export const MAX_ROWS = 6;
/** The task a layer 3 is about: wider, with all its outcomes and done-when. */
export const FOCUS_W = 320;
export const FOCUS_OUTCOMES = 8;
const OUTCOME_LINE = 18;
const DONE_WHEN_H = 56;
/** At most this many files in one box group. */
const MAX_FILES = 6;
/** A pile's header row above its cards. */
export const PILE_HEAD_H = 28;
const PILE_TOP = CONTENT_Y + PILE_HEAD_H + 8;
/** A folded pile: the top card plus two offset cards under it (the top card with its count). */
export const STACK_OFFSET = 4;
const STACK_FACE_H = 62;
const STACK_LAYERS = 2;
/** Cards in a decisions, reports or files pile: one style, one column. */
const PILE_CARD_H = 44;
const PILE_CARD_GAP = 8;
/** Decisions and reports beside the task they belong to: small chips, joined by a short line. */
export const ATT_W = 176;
export const ATT_H = 30;
export const ATT_GAP = 18;
const ATT_STEP = ATT_H + 6;
/** Chips beside one task; more than this shows the first and a short stack with the rest. */
const ATT_MAX = 2;

/** The task card a layer 3 is about: room for its outcomes and done-when. */
export function focusItemHeight(item: Pick<Item, 'outcomes' | 'doneWhen'>): number {
  const outcomes = Math.min(FOCUS_OUTCOMES, item.outcomes?.length ?? 0);
  return (
    ITEM_H +
    (outcomes > 0 ? 8 + outcomes * OUTCOME_LINE : 0) +
    (item.doneWhen && item.doneWhen.trim() ? DONE_WHEN_H : 0)
  );
}

export interface LayoutInput {
  stages: readonly Stage[];
  items: readonly Item[];
  documents: readonly PharosDocument[];
  decisions: readonly Decision[];
  files?: readonly AttachedFile[];
  stageRelated: ReadonlyMap<string, StageRelated>;
  /** Folding piles opened by the person (`done`, `answered`); every other one stays folded. */
  openPiles?: ReadonlySet<string>;
}

const deps =(i: Item) => i.dependsOnItemIds ?? [];

function chunk<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * What a phase holds that no task of it links to: shown in its own row on layer 2, so every
 * report, decision and file keeps a place on the map.
 */
export function looseInStage(
  stageId: string,
  input: Pick<LayoutInput, 'items' | 'stageRelated'>,
): StageRelated {
  const rel = input.stageRelated.get(stageId);
  if (!rel) return { docs: [], decisions: [], files: [] };
  const inStage = input.items.filter((i) => i.stageId === stageId);
  return {
    decisions: rel.decisions.filter((d) => !inStage.some((i) => isDecisionLinkedToTask(d, i))),
    docs: rel.docs.filter((d) => !inStage.some((i) => (i.relatedDocumentIds ?? []).includes(d.id))),
    files: rel.files.filter((f) => !inStage.some((i) => (i.evidenceFileIds ?? []).includes(f.id))),
  };
}

/** Reports, decisions and files connected to one task (layer 3). */
export function connectedToTask(item: Item, input: Pick<LayoutInput, 'documents' | 'decisions' | 'files'>) {
  const docIds = item.relatedDocumentIds ?? [];
  const fileIds = item.evidenceFileIds ?? [];
  return {
    decisions: input.decisions.filter((d) => isDecisionLinkedToTask(d, item)),
    docs: input.documents.filter((d) => docIds.includes(d.id)),
    files: (input.files ?? []).filter((f) => fileIds.includes(f.id)),
  };
}

/** Rank of each task inside a phase: 0 when it waits on no task of the phase, else one more than what it waits on. */
function ranksInStage(inStage: readonly Item[]): Map<string, number> {
  const ids = new Set(inStage.map((i) => i.id));
  const byId = new Map(inStage.map((i) => [i.id, i]));
  const rank = new Map<string, number>();
  const visiting = new Set<string>();
  const rankOf = (id: string): number => {
    const known = rank.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let r = 0;
    for (const dep of deps(byId.get(id)!)) if (ids.has(dep) && dep !== id) r = Math.max(r, rankOf(dep) + 1);
    visiting.delete(id);
    rank.set(id, r);
    return r;
  };
  for (const i of inStage) rankOf(i.id);
  return rank;
}

/** Every card's place on the canvas for one layer. */
export function computeLayerLayout(path: LayerPath, input: LayoutInput): MapLayout {
  const { stages, items } = input;
  const layer = layerOf(path);
  const stageRects = new Map<string, Rect>();
  const itemRects = new Map<string, Rect>();
  const docRects = new Map<string, Rect>();
  const decRects = new Map<string, Rect>();
  const fileRects = new Map<string, Rect>();
  const outside = new Map<string, string>();
  const markable = new Set<string>();
  const piles: Pile[] = [];
  const foldedInto = new Map<string, string>();
  const attachedTo = new Map<string, string>();
  const moreRects = new Map<string, { rect: Rect; count: number }>();
  const stageTasks = { notDone: [] as string[], done: [] as string[] };
  const extra = { stageTasks, piles, foldedInto, attachedTo, moreRects };

  if (layer === 1) {
    stages.forEach((stage, idx) => {
      stageRects.set(stage.id, { x: PAD_X + idx * (COL_W + STAGE_GAP), y: TOP_Y, w: COL_W, h: STAGE_H_BIG });
      markable.add(`stage:${stage.id}`);
    });
    const width = Math.max(760, PAD_X * 2 + stages.length * COL_W + Math.max(0, stages.length - 1) * STAGE_GAP);
    return {
      layer, path, width, height: TOP_Y + STAGE_H_BIG + 20,
      stageRects, itemRects, docRects, decRects, fileRects, outside, markable, ...extra,
    };
  }

  // The row of phases on top: the context of where you are. It is never wider than it must be:
  // the phase chips narrow (to a floor) so the row does not make a small layer smaller on screen.
  const n = stages.length;
  const gaps = Math.max(0, n - 1) * CHIP_GAP;
  let stripW = PAD_X * 2 + Math.max(0, n - 1) * CHIP_MIN_W + CHIP_W + gaps;
  const placeStrip = (contentW: number) => {
    const target = Math.max(760, contentW);
    // The phase you are in keeps its full width; the others share what is left
    const others = Math.max(1, n - 1);
    const w =
      n > 1
        ? Math.max(CHIP_MIN_W, Math.min(CHIP_W, Math.floor((target - PAD_X * 2 - gaps - CHIP_W) / others)))
        : CHIP_W;
    let cx = PAD_X;
    stages.forEach((stage) => {
      const cw = stage.id === path.stageId ? CHIP_W : w;
      stageRects.set(stage.id, { x: cx, y: TOP_Y, w: cw, h: CHIP_H });
      markable.add(`stage:${stage.id}`);
      cx += cw + CHIP_GAP;
    });
    stripW = cx - CHIP_GAP + PAD_X;
  };
  const stageId = path.stageId!;
  const byId = new Map(items.map((i) => [i.id, i]));
  let x = PAD_X;
  let maxY = CONTENT_Y;
  /** Lays out columns of cards, MAX_ROWS to a column, from `top`; moves x on. */
  const placeColumns = (
    list: readonly Item[],
    w: number,
    height: (i: Item) => number,
    top = CONTENT_Y,
    sideW: (col: readonly Item[]) => number = () => 0,
  ) => {
    for (const col of chunk(list, MAX_ROWS)) {
      let y = top;
      for (const item of col) {
        const h = height(item);
        itemRects.set(item.id, { x, y, w, h });
        y += h + ITEM_GAP;
      }
      maxY = Math.max(maxY, y);
      const side = sideW(col);
      x += w + (side > 0 ? side : 0) + COL_GAP;
    }
  };
  const placeOutside = (list: readonly Item[], top = CONTENT_Y) => {
    for (const i of list) if (i.stageId) outside.set(i.id, i.stageId);
    placeColumns(list, COL_W, () => ITEM_H, top);
  };
  const placeBoxes = (
    rel: { decisions: readonly Decision[]; docs: readonly PharosDocument[]; files: readonly AttachedFile[] },
    startX: number,
    startY: number,
  ): number => {
    const boxes: Array<{ key: string; h: number }> = [
      ...rel.decisions.map((d) => ({ key: `decision:${d.id}`, h: REL_H })),
      ...rel.docs.map((d) => ({ key: `doc:${d.id}`, h: REL_H })),
      ...rel.files.slice(0, MAX_FILES).map((f) => ({ key: `file:${f.id}`, h: FILE_H })),
    ];
    let y = startY;
    for (const b of boxes) {
      setBox(b.key, { x: startX, y, w: COL_W, h: b.h });
      y += b.h + REL_GAP;
    }
    return y;
  };
  function setBox(key: string, r: Rect) {
    const at = key.indexOf(':');
    const kind = key.slice(0, at);
    const id = key.slice(at + 1);
    if (kind === 'decision') decRects.set(id, r);
    else if (kind === 'doc') docRects.set(id, r);
    else fileRects.set(id, r);
    markable.add(key);
  }

  if (layer === 2) {
    const open = input.openPiles ?? new Set<string>();
    const inStage = items.filter((i) => i.stageId === stageId);
    const inIds = new Set(inStage.map((i) => i.id));
    const upIds = new Set<string>();
    for (const i of inStage) for (const d of deps(i)) if (!inIds.has(d) && byId.get(d)?.stageId) upIds.add(d);
    const up = items.filter((i) => upIds.has(i.id));
    const down = items.filter(
      (i) => !inIds.has(i.id) && !upIds.has(i.id) && i.stageId && deps(i).some((d) => inIds.has(d)),
    );
    // Each pile in its order (PILE_ORDER): the top card is the one most worth seeing
    const notDone = sortNotDone(inStage.filter((i) => i.status !== 'done'));
    const done = sortDone(inStage.filter((i) => i.status === 'done'));
    stageTasks.notDone = notDone.map((i) => i.id);
    stageTasks.done = done.map((i) => i.id);
    const doneOpen = !pileFolded('done', done.length, open);

    // Decisions and reports linked to a task shown as a card sit beside it (each once, by the first)
    const shownTasks = [...notDone, ...(doneOpen ? done : [])];
    const attached = new Map<string, string[]>();
    const taken = new Set<string>();
    for (const t of shownTasks) {
      const keys: string[] = [];
      for (const d of input.decisions) {
        const key = `decision:${d.id}`;
        if (!taken.has(key) && isDecisionLinkedToTask(d, t)) keys.push(key);
      }
      for (const docId of t.relatedDocumentIds ?? []) {
        const key = `doc:${docId}`;
        if (!taken.has(key) && input.documents.some((d) => d.id === docId) && !keys.includes(key)) keys.push(key);
      }
      for (const k of keys) taken.add(k);
      // Waiting decisions first, then the newest
      const chip = (key: string) => {
        const id = key.slice(key.indexOf(':') + 1);
        if (key.startsWith('decision:')) {
          const d = input.decisions.find((x) => x.id === id);
          return { waiting: d?.status === 'open', at: d?.updatedAt ?? '' };
        }
        return { waiting: false, at: input.documents.find((x) => x.id === id)?.updatedAt ?? '' };
      };
      const sorted = sortStable(keys, (a, b) => {
        const ca = chip(a);
        const cb = chip(b);
        return Number(cb.waiting) - Number(ca.waiting) || cb.at.localeCompare(ca.at);
      });
      if (sorted.length > 0) attached.set(t.id, sorted);
    }
    const sideW = (col: readonly Item[]) => (col.some((i) => attached.has(i.id)) ? ATT_GAP + ATT_W : 0);

    const pileHead = (key: string, kind: PileKind, x0: number, w: number, count: number, foldable: boolean, folded: boolean, members: string[]) => {
      const pile: Pile = { key, kind, head: { x: x0, y: CONTENT_Y, w, h: PILE_HEAD_H }, count, foldable, folded, members };
      piles.push(pile);
      return pile;
    };

    placeOutside(up, PILE_TOP);
    // Not done: cards with their dependency lines, in columns by what they wait on
    if (notDone.length > 0) {
      const startX = x;
      const ranks = ranksInStage(notDone);
      const maxRank = Math.max(-1, ...ranks.values());
      for (let r = 0; r <= maxRank; r++) {
        placeColumns(notDone.filter((i) => ranks.get(i.id) === r), COL_W, () => ITEM_H, PILE_TOP, sideW);
      }
      for (const i of notDone) markable.add(`item:${i.id}`);
      pileHead('pile:notdone', 'notdone', startX, x - COL_GAP - startX, notDone.length, false, false, notDone.map((i) => `item:${i.id}`));
    }
    // Done: a folded stack, or its cards in columns
    if (done.length > 0) {
      const startX = x;
      const members = done.map((i) => `item:${i.id}`);
      if (doneOpen) {
        placeColumns(done, COL_W, () => ITEM_H, PILE_TOP, sideW);
        for (const i of done) markable.add(`item:${i.id}`);
        pileHead('pile:done', 'done', startX, x - COL_GAP - startX, done.length, done.length > FOLD_OVER, false, members);
      } else {
        const pile = pileHead('pile:done', 'done', startX, COL_W, done.length, true, true, members);
        pile.stack = { x: startX, y: PILE_TOP, w: COL_W, h: ITEM_H + STACK_OFFSET * STACK_LAYERS };
        maxY = Math.max(maxY, PILE_TOP + pile.stack.h + ITEM_GAP);
        markable.add('pile:done');
        for (const k of members) foldedInto.set(k, 'pile:done');
        x += COL_W + COL_GAP;
      }
    }
    placeOutside(down, PILE_TOP);

    // The chips beside their tasks
    for (const [taskId, keys] of attached) {
      const t = itemRects.get(taskId);
      if (!t) continue;
      const shown = keys.length > ATT_MAX ? keys.slice(0, ATT_MAX - 1) : keys;
      shown.forEach((key, idx) => {
        setBox(key, { x: t.x + t.w + ATT_GAP, y: t.y + idx * ATT_STEP, w: ATT_W, h: ATT_H });
        attachedTo.set(key, taskId);
      });
      if (keys.length > shown.length) {
        // The rest: a short stack that opens the task, where all of them are
        moreRects.set(taskId, {
          rect: { x: t.x + t.w + ATT_GAP, y: t.y + shown.length * ATT_STEP, w: ATT_W, h: ATT_H },
          count: keys.length - shown.length,
        });
        for (const key of keys.slice(shown.length)) attachedTo.set(key, taskId);
      }
    }

    // The rest of the phase's decisions, reports and files: one pile each, one column each
    const rel = input.stageRelated.get(stageId) ?? { docs: [], decisions: [], files: [] };
    const restDecisions = rel.decisions.filter((d) => !attachedTo.has(`decision:${d.id}`));
    const restDocs = sortNewest(rel.docs.filter((d) => !attachedTo.has(`doc:${d.id}`)));
    const restFiles = sortNewest(rel.files);
    const placePileCards = (keys: string[], top: number): number => {
      let y = top;
      for (const key of keys) {
        setBox(key, { x, y, w: COL_W, h: PILE_CARD_H });
        y += PILE_CARD_H + PILE_CARD_GAP;
      }
      return y;
    };
    /** A folded pile's stack at this height: its cards give their marks to it. The y under it. */
    const foldInto = (pile: Pile, top: number): number => {
      pile.stack = { x, y: top, w: COL_W, h: STACK_FACE_H + STACK_OFFSET * STACK_LAYERS };
      markable.add(pile.key);
      for (const k of pile.members) foldedInto.set(k, pile.key);
      return top + pile.stack.h + PILE_CARD_GAP;
    };
    if (restDecisions.length > 0) {
      const waiting = sortWaitingDecisions(restDecisions.filter((d) => d.status === 'open'));
      const answered = sortNewest(restDecisions.filter((d) => d.status !== 'open'));
      const all = [...waiting, ...answered].map((d) => `decision:${d.id}`);
      pileHead('pile:decisions', 'decisions', x, COL_W, restDecisions.length, false, false, all);
      let y = placePileCards(waiting.map((d) => `decision:${d.id}`), PILE_TOP);
      if (answered.length > 0) {
        const members = answered.map((d) => `decision:${d.id}`);
        const folded = pileFolded('answered', answered.length, open);
        const sub: Pile = {
          key: 'pile:answered',
          kind: 'answered',
          head: { x, y, w: COL_W, h: PILE_HEAD_H },
          count: answered.length,
          foldable: answered.length > FOLD_OVER,
          folded,
          members,
        };
        piles.push(sub);
        y += PILE_HEAD_H + 8;
        y = folded ? foldInto(sub, y) : placePileCards(members, y);
      }
      maxY = Math.max(maxY, y);
      x += COL_W + COL_GAP;
    }
    // Reports (newest on top) and files: the same rule, a stack when there are more than a few
    if (restDocs.length > 0) {
      const keys = restDocs.map((d) => `doc:${d.id}`);
      const folded = pileFolded('reports', keys.length, open);
      const pile = pileHead('pile:reports', 'reports', x, COL_W, keys.length, keys.length > FOLD_OVER, folded, keys);
      maxY = Math.max(maxY, folded ? foldInto(pile, PILE_TOP) : placePileCards(keys, PILE_TOP));
      x += COL_W + COL_GAP;
    }
    if (restFiles.length > 0) {
      const keys = restFiles.map((f) => `file:${f.id}`);
      const folded = pileFolded('files', keys.length, open);
      const pile = pileHead('pile:files', 'files', x, COL_W, keys.length, keys.length > FOLD_OVER, folded, keys);
      let y = PILE_TOP;
      if (folded) y = foldInto(pile, y);
      else {
        for (const key of keys) {
          setBox(key, { x, y, w: COL_W, h: FILE_H });
          y += FILE_H + REL_GAP;
        }
      }
      maxY = Math.max(maxY, y);
      x += COL_W + COL_GAP;
    }
    const contentW = Math.max(x - COL_GAP + PAD_X, COL_W + PAD_X * 2);
    placeStrip(contentW);
    return {
      layer, path, width: Math.max(760, stripW, contentW), height: maxY + 8,
      stageRects, itemRects, docRects, decRects, fileRects, outside, markable, ...extra,
    };
  }

  // Layer 3: one task, what it waits on, what waits on it, and what is connected to it
  const task = byId.get(path.taskId!);
  if (task) {
    const ups = deps(task).map((d) => byId.get(d)).filter((i): i is Item => Boolean(i));
    const downs = items.filter((i) => deps(i).includes(task.id));
    const mark = (list: Item[]) => {
      for (const i of list) if (i.stageId && i.stageId !== stageId) outside.set(i.id, i.stageId);
    };
    mark(ups);
    mark(downs);
    placeColumns(ups, COL_W, () => ITEM_H);
    placeColumns([task], FOCUS_W, focusItemHeight);
    markable.add(`item:${task.id}`);
    placeColumns(downs.filter((i) => !itemRects.has(i.id)), COL_W, () => ITEM_H);
    const rel = connectedToTask(task, input);
    if (rel.decisions.length + rel.docs.length + rel.files.length > 0) {
      maxY = Math.max(maxY, placeBoxes(rel, x, CONTENT_Y));
      x += COL_W + COL_GAP;
    }
  }
  const contentW = x - COL_GAP + PAD_X;
  placeStrip(contentW);
  return {
    layer, path, width: Math.max(760, stripW, contentW), height: maxY + 8,
    stageRects, itemRects, docRects, decRects, fileRects, outside, markable, ...extra,
  };
}

/** The pile a key belongs to at this layer, folded or not (`pile:done`…), if any. */
export function pileOfKey(layout: MapLayout, key: string): Pile | undefined {
  return layout.piles.find((p) => p.members.includes(key));
}

/** A card's place by its key (stage:, item:, doc:, decision:, file:, pile:). */
export function rectOf(layout: MapLayout, key: string): Rect | undefined {
  const at = key.indexOf(':');
  const kind = key.slice(0, at);
  const id = key.slice(at + 1);
  if (kind === 'stage') return layout.stageRects.get(id);
  if (kind === 'item') return layout.itemRects.get(id);
  if (kind === 'doc') return layout.docRects.get(id);
  if (kind === 'decision') return layout.decRects.get(id);
  if (kind === 'file') return layout.fileRects.get(id);
  if (kind === 'pile') {
    const pile = layout.piles.find((p) => p.key === key);
    return pile ? (pile.stack ?? pile.head) : undefined;
  }
  return undefined;
}

/** Where a card is drawn at this layer: its own place, else the folded pile it is in. */
export function shownRectOf(layout: MapLayout, key: string): Rect | undefined {
  const own = rectOf(layout, key);
  if (own) return own;
  const pile = layout.foldedInto.get(key);
  return pile ? rectOf(layout, pile) : undefined;
}

/** The thing's own box key on the map: a task card, a decision box, a report box. */
export function ownKey(target: FindTarget): string {
  if (target.kind === 'task') return `item:${target.id}`;
  if (target.kind === 'decision') return `decision:${target.id}`;
  if (target.kind === 'file') return `file:${target.id}`;
  return `doc:${target.id}`;
}

/** Tasks a waiting thing belongs to: the task itself, a decision's linked tasks, a report's tasks. */
export function linkedTaskIds(target: FindTarget, place: MapPlace, items: readonly Item[]): string[] {
  if (target.kind === 'report') {
    return items.filter((i) => (i.relatedDocumentIds ?? []).includes(target.id)).map((i) => i.id);
  }
  if (target.kind === 'file') {
    return items.filter((i) => (i.evidenceFileIds ?? []).includes(target.id)).map((i) => i.id);
  }
  return place.taskIds;
}

/**
 * The one card that carries a waiting thing's orange mark at this layer: its own box when shown,
 * else the first of its tasks shown (never a faded one), else its phase (a big card on layer 1,
 * its spot in the row of phases deeper in). So the marks always add up to the header number, and
 * a phase's mark on layer 1 is the sum of the marks inside it.
 */
export function markKeyIn(
  layout: MapLayout,
  target: FindTarget,
  place: MapPlace,
  items: readonly Item[],
): string {
  const own = ownKey(target);
  // Inside a phase, only what sits under that phase is marked there (a phase's mark is the sum
  // of what is inside it); a card in a folded pile gives its mark to the pile
  const inHere = layout.layer !== 2 || layout.path.stageId === place.stageId;
  if (target.kind !== 'task' && inHere) {
    if (layout.markable.has(own)) return own;
    const pile = layout.foldedInto.get(own);
    if (pile) return pile;
  }
  // Only tasks of the phase it sits under, so a phase's mark on layer 1 is what is inside it
  const stageOf = new Map(items.map((i) => [i.id, i.stageId]));
  for (const id of target.kind === 'task' ? [target.id] : linkedTaskIds(target, place, items)) {
    if (stageOf.get(id) !== place.stageId) continue;
    if (layout.markable.has(`item:${id}`)) return `item:${id}`;
    const pile = layout.foldedInto.get(`item:${id}`);
    if (pile) return pile;
  }
  return `stage:${place.stageId}`;
}

/**
 * Where "show me where" opens: the layer that shows the thing as a card of its own, the cards to
 * outline there, and the folded piles to open so they show. A task: inside its phase. A decision:
 * inside its phase, outlining the tasks of that phase linked to it, else its own box. A report:
 * inside its phase (beside its task or in the reports pile), else inside its first task.
 */
export function findLayer(
  target: FindTarget,
  place: MapPlace,
  input: LayoutInput,
  current: LayerPath,
): { path: LayerPath; keys: string[]; open: string[] } {
  const byId = new Map(input.items.map((i) => [i.id, i]));
  const stageId = place.stageId;
  const stagePath = { stageId };
  const curLayout = computeLayerLayout(current, input);
  const allOpen = { ...input, openPiles: new Set<string>(FOLDING_PILES) };
  const shownIn = (lay: MapLayout, keys: string[]) =>
    keys.length > 0 && keys.every((k) => lay.markable.has(k) || lay.foldedInto.has(k));
  // The folded piles (at the state the person has now) that hold any of the keys
  const done = (path: LayerPath, keys: string[]) => {
    // Piles start folded in another phase
    const lay = samePath(path, current)
      ? curLayout
      : computeLayerLayout(path, path.stageId === current.stageId ? input : { ...input, openPiles: new Set<string>() });
    const open = [...new Set(keys.map((k) => lay.foldedInto.get(k)).filter((p): p is string => Boolean(p)))].map(
      (p) => p.slice(5),
    );
    return { path, keys, open };
  };
  if (target.kind === 'task') {
    const keys = [`item:${target.id}`];
    if (shownIn(curLayout, keys)) return done(current, keys);
    return done(stagePath, keys);
  }
  const inPhase = place.taskIds.filter((id) => byId.get(id)?.stageId === stageId);
  if (target.kind === 'decision') {
    const keys = inPhase.length > 0 ? inPhase.map((id) => `item:${id}`) : [`decision:${target.id}`];
    if (shownIn(curLayout, keys)) return done(current, keys);
    const at = computeLayerLayout(stagePath, allOpen);
    return done(stagePath, keys.filter((k) => at.markable.has(k)).length > 0 ? keys : [`stage:${stageId}`]);
  }
  // A report or a file: its own card (in its pile, spread out if folded), else inside its task
  const keys = [ownKey(target)];
  if (shownIn(curLayout, keys)) return done(current, keys);
  const atStage = computeLayerLayout(stagePath, allOpen);
  if (atStage.markable.has(keys[0]!)) return done(stagePath, keys);
  const first = linkedTaskIds(target, place, input.items)
    .map((id) => byId.get(id))
    .find((i) => i?.stageId === stageId) ??
    linkedTaskIds(target, place, input.items).map((id) => byId.get(id)).find((i) => i?.stageId);
  if (first?.stageId) return done({ stageId: first.stageId, taskId: first.id }, keys);
  return done({}, [`stage:${stageId}`]);
}

export interface SpotlightContext {
  items: readonly Item[];
  documents: readonly PharosDocument[];
  decisions: readonly Decision[];
  files?: readonly AttachedFile[];
  stageRelated: ReadonlyMap<string, StageRelated>;
}

/**
 * The dependency chain of one node, up (what it waits on) and down (what waits on it), with the
 * phases, reports, decisions and files along it. Keys use the map's words: stage, item, doc,
 * decision, file.
 */
export function spotlightKeys(focusKey: string | null, ctx: SpotlightContext): Set<string> {
  const set = new Set<string>();
  if (!focusKey) return set;
  const at = focusKey.indexOf(':');
  const kind = focusKey.slice(0, at);
  const id = focusKey.slice(at + 1);
  set.add(focusKey);
  const { items, documents, decisions, stageRelated } = ctx;
  const byId = new Map(items.map((i) => [i.id, i]));
  const dependents = new Map<string, Item[]>();
  for (const i of items) {
    for (const dep of i.dependsOnItemIds ?? []) {
      const list = dependents.get(dep);
      if (list) list.push(i);
      else dependents.set(dep, [i]);
    }
  }
  const addItemChain = (startId: string) => {
    const up = new Set<string>();
    const walkUp = (curr: string) => {
      if (up.has(curr)) return;
      up.add(curr);
      set.add(`item:${curr}`);
      const item = byId.get(curr);
      if (!item) return;
      if (item.stageId) set.add(`stage:${item.stageId}`);
      for (const docId of item.relatedDocumentIds ?? []) {
        set.add(`doc:${docId}`);
        for (const d of decisions) if (d.documentId === docId) set.add(`decision:${d.id}`);
      }
      for (const fid of item.evidenceFileIds ?? []) set.add(`file:${fid}`);
      for (const dep of item.dependsOnItemIds ?? []) walkUp(dep);
    };
    const down = new Set<string>();
    const walkDown = (curr: string) => {
      if (down.has(curr)) return;
      down.add(curr);
      set.add(`item:${curr}`);
      const item = byId.get(curr);
      if (item?.stageId) set.add(`stage:${item.stageId}`);
      for (const next of dependents.get(curr) ?? []) walkDown(next.id);
    };
    walkUp(startId);
    walkDown(startId);
  };

  if (kind === 'item') addItemChain(id);
  else if (kind === 'stage') {
    for (const item of items) if (item.stageId === id) addItemChain(item.id);
    const rel = stageRelated.get(id);
    rel?.docs.forEach((d) => set.add(`doc:${d.id}`));
    rel?.decisions.forEach((d) => set.add(`decision:${d.id}`));
    rel?.files.forEach((f) => set.add(`file:${f.id}`));
  } else if (kind === 'doc') {
    const doc = documents.find((d) => d.id === id);
    (doc?.sourceFileIds ?? []).forEach((fid) => set.add(`file:${fid}`));
    for (const d of decisions) if (d.documentId === id) set.add(`decision:${d.id}`);
    for (const item of items) if ((item.relatedDocumentIds ?? []).includes(id)) addItemChain(item.id);
  } else if (kind === 'decision') {
    const dec = decisions.find((d) => d.id === id);
    (dec?.sourceFileIds ?? []).forEach((fid) => set.add(`file:${fid}`));
    if (dec?.documentId) {
      set.add(`doc:${dec.documentId}`);
      for (const item of items) {
        if ((item.relatedDocumentIds ?? []).includes(dec.documentId)) addItemChain(item.id);
      }
    }
  } else if (kind === 'file') {
    for (const item of items) if ((item.evidenceFileIds ?? []).includes(id)) addItemChain(item.id);
    for (const doc of documents) if ((doc.sourceFileIds ?? []).includes(id)) set.add(`doc:${doc.id}`);
    for (const dec of decisions) if ((dec.sourceFileIds ?? []).includes(id)) set.add(`decision:${dec.id}`);
  }
  return set;
}

/** The part of the map box the map can use (the list on the left and the panel on the right are not). */
export interface FreeArea {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The least move that keeps a layer on screen, done at once: a layer that fits stays wholly in the
 * free area; a larger one leaves no empty strip on either side. A layer already in place does not move.
 */
export function nudgeIntoView(
  pan: { x: number; y: number },
  scale: number,
  size: { x?: number; y?: number; width: number; height: number },
  area: FreeArea,
  pad: { x: number; y: number },
): { x: number; y: number } {
  const axis = (p: number, off: number, len: number, lo: number, hi: number, gap: number) => {
    const min = lo + gap;
    const max = hi - gap;
    if (max <= min) return p;
    const start = p + off * scale;
    const at = len <= max - min ? clamp(start, min, max - len) : clamp(start, max - len, min);
    return at === start ? p : at - off * scale;
  };
  return {
    x: Math.round(axis(pan.x, size.x ?? 0, size.width * scale, area.left, area.right, pad.x)),
    y: Math.round(axis(pan.y, size.y ?? 0, size.height * scale, area.top, area.bottom, pad.y)),
  };
}

/**
 * What must stay on screen when a layer opens: across, its cards and the phase you are in (the
 * rest of the row of phases may run under the panel or past the edge, it is context); down, all
 * of it, so the row of phases stays in view.
 */
export function nudgeBounds(layout: MapLayout): { x: number; y: number; width: number; height: number } {
  if (layout.layer === 1) return { x: 0, y: 0, width: layout.width, height: layout.height };
  const rects = [
    ...layout.itemRects.values(),
    ...layout.docRects.values(),
    ...layout.decRects.values(),
    ...layout.fileRects.values(),
    ...layout.piles.map((p) => p.stack ?? p.head),
  ];
  const here = layout.path.stageId ? layout.stageRects.get(layout.path.stageId) : undefined;
  if (here) rects.push(here);
  if (rects.length === 0) return { x: 0, y: 0, width: layout.width, height: layout.height };
  const minX = Math.max(0, Math.min(...rects.map((r) => r.x)) - PAD_X);
  const maxX = Math.min(layout.width, Math.max(...rects.map((r) => r.x + r.w)) + PAD_X);
  return { x: minX, y: 0, width: maxX - minX, height: layout.height };
}

/**
 * Where a new layer goes so the thing clicked stays where the eye was: the first anchor that is a
 * card in the new layer and has a spot on screen now keeps its top-left corner at that spot, at
 * the same zoom. Without one the map stays where it is.
 */
export function anchorPan(
  pan: { x: number; y: number },
  scale: number,
  from: MapLayout,
  to: MapLayout,
  anchors: ReadonlyArray<{ key: string; screen?: { x: number; y: number } }>,
): { x: number; y: number } {
  for (const a of anchors) {
    const next = rectOf(to, a.key);
    if (!next) continue;
    const prev = rectOf(from, a.key);
    const screen = a.screen ?? (prev ? { x: pan.x + prev.x * scale, y: pan.y + prev.y * scale } : undefined);
    if (!screen) continue;
    return { x: screen.x - next.x * scale, y: screen.y - next.y * scale };
  }
  return pan;
}

/** How long a layer change moves the view: zoom and pan together, about the clicked card. */
export const LAYER_MOVE_MS = 350;

/** Ease-out (cubic): fast at first, settling at the end; never past the end, never back. */
export function easeOut(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return 1 - (1 - c) ** 3;
}

export interface View {
  scale: number;
  pan: { x: number; y: number };
}

/**
 * The view a fraction `e` of the way from `from` to `to`. With an anchor card (its place on the
 * plane of the new layer), its screen spot moves in a straight line while the zoom changes, so
 * the card grows (or shrinks) from where it was rather than the view jumping first.
 */
export function tweenView(from: View, to: View, anchor: Pick<Rect, 'x' | 'y'> | undefined, e: number): View {
  const lerp = (a: number, b: number) => a + (b - a) * e;
  const scale = lerp(from.scale, to.scale);
  if (!anchor) return { scale, pan: { x: lerp(from.pan.x, to.pan.x), y: lerp(from.pan.y, to.pan.y) } };
  const sx = lerp(from.pan.x + anchor.x * from.scale, to.pan.x + anchor.x * to.scale);
  const sy = lerp(from.pan.y + anchor.y * from.scale, to.pan.y + anchor.y * to.scale);
  return { scale, pan: { x: sx - anchor.x * scale, y: sy - anchor.y * scale } };
}

/**
 * The view that fits a layer in the free part of the box: as wide as fits, never past 100% (and
 * not under the smallest zoom), centred across. Down: every layer sits at the top with the normal
 * padding: the plan (layer 1) with its progress line on top and its rows growing down; inside a
 * phase or a task the row of phases, so spread-out piles grow down into the box. Taller than the
 * box: a long pile is reached by dragging.
 */
export function fitLayerView(
  layout: Pick<MapLayout, 'width' | 'height'> & { layer?: MapLayer },
  area: FreeArea,
  pad: { x: number; y: number },
  minScale: number,
): View {
  const w = Math.max(1, area.right - area.left - pad.x * 2);
  const raw = Math.min(1, w / layout.width);
  const scale = Math.max(minScale, Math.floor(raw * 100) / 100);
  const x = area.left + Math.max(pad.x, Math.round((area.right - area.left - layout.width * scale) / 2));
  const y = area.top + restingTop(layout.layer ?? 1, area.bottom - area.top, layout.height * scale, pad.y);
  return { scale, pan: { x, y } };
}

/** Where a layer of this drawn height rests down a box this tall: see `fitLayerView`. */
export function restingTop(_layer: MapLayer, _boxH: number, _drawnH: number, padY: number): number {
  return padY;
}
