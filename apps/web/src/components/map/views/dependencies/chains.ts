import { computeConnections } from '@pharos/schema';
import type { MapData, MapItem } from '../../types';

/**
 * The Dependencies view's counting rules (the study's rules for "waits on" links), with no
 * drawing in them so each one can be tested on its own.
 *
 *   edge             task B waits on task A: drawn A -> B (from computeConnections' upstream tasks)
 *   chain            tasks joined by edges, in either direction (a connected group)
 *   longest chain    the longest path of edges, counted in tasks; its whole group sits on top
 *   open chain       a group with a task that is not done
 *   finished chain   a group whose tasks are all done
 *   waits            not done, and waits on a task that is not done (links only; "blocked" is not counted)
 *   out of order     done, and waits on a task that is not done
 *   on no chain      a task with no edge at all
 *
 * A loop of links (A waits on B, B waits on A, or a task on itself) is guarded: the link that
 * closes the loop is still drawn, but it counts toward no path length and no column.
 */

/** How an edge is drawn: out of order wins over the longest chain, so the red flag always shows. */
export type EdgeKind = 'odd' | 'longest' | 'wait' | 'plain';

export interface ChainEdge {
  /** The task waited on. */
  from: string;
  /** The task that waits. */
  to: string;
  kind: EdgeKind;
  /** The edge closes a loop: left out of path lengths and columns. */
  loop: boolean;
}

export type ChainKind = 'longest' | 'open' | 'finished';

export interface Chain {
  kind: ChainKind;
  /** Task ids in the group, in project order. */
  ids: string[];
  /** Column of each task: its depth from the group's first tasks (loop edges left out). */
  column: Map<string, number>;
  /** How many columns the group needs. */
  columns: number;
}

export interface DependencyChains {
  edges: ChainEdge[];
  /** The longest path, first task to last; empty when there is no edge. */
  longest: string[];
  /** The longest chain's group first, then open chains, then finished chains. */
  chains: Chain[];
  /** Tasks that wait on unfinished work (dashed on screen). */
  waiting: Set<string>;
  /** Tasks marked done before a task they wait on. */
  outOfOrder: Set<string>;
  /** Tasks with no edge, in project order. */
  onNoChain: string[];
  /** Whether a loop of links was found. */
  hasLoop: boolean;
}

/** The task a task waits on, by the shared connection rule (same project, no self-links). */
function upstreamOf(data: Pick<MapData, 'stages' | 'items' | 'documents' | 'decisions' | 'files'>): Map<string, string[]> {
  const input = {
    stages: data.stages,
    items: data.items,
    documents: data.documents,
    decisions: data.decisions,
    files: data.files,
  };
  const ids = new Set(data.items.map((i) => i.id));
  const by = new Map<string, string[]>();
  for (const item of data.items) {
    if ((item.dependsOnItemIds ?? []).length === 0) continue;
    const up = computeConnections(input, { kind: 'task', id: item.id }, { includeArchived: true })
      .upstreamTasks.map((t) => t.id)
      .filter((id) => ids.has(id));
    if (up.length > 0) by.set(item.id, up);
  }
  // A task that waits on itself is still a loop worth guarding: computeConnections drops it,
  // so it is kept here as a loop edge
  for (const item of data.items) {
    if ((item.dependsOnItemIds ?? []).includes(item.id)) {
      const list = by.get(item.id) ?? [];
      if (!list.includes(item.id)) by.set(item.id, [...list, item.id]);
    }
  }
  return by;
}

/** The ranking of stages, for breaking ties (earlier phase first). */
function stageRank(data: Pick<MapData, 'stages'>): Map<string, number> {
  const rank = new Map<string, number>();
  [...data.stages]
    .sort((a, b) => a.order - b.order)
    .forEach((s, n) => rank.set(s.id, n));
  return rank;
}

export function computeChains(
  data: Pick<MapData, 'stages' | 'items' | 'documents' | 'decisions' | 'files'>,
): DependencyChains {
  const items = data.items;
  const byId = new Map<string, MapItem>(items.map((i) => [i.id, i]));
  const order = new Map<string, number>(items.map((i, n) => [i.id, n]));
  const done = (id: string) => byId.get(id)?.status === 'done';
  const up = upstreamOf(data);

  // All edges, waited-on -> waiter
  const raw: Array<{ from: string; to: string }> = [];
  for (const [to, froms] of up) for (const from of froms) raw.push({ from, to });

  // Successors, in project order, for a steady walk
  const next = new Map<string, string[]>();
  for (const e of raw) {
    const list = next.get(e.from);
    if (list) list.push(e.to);
    else next.set(e.from, [e.to]);
  }
  for (const list of next.values()) list.sort((a, b) => order.get(a)! - order.get(b)!);

  // Loop guard: a depth-first walk marks the edges that close a loop (back edges)
  const loopEdge = new Set<string>();
  const state = new Map<string, 1 | 2>();
  const nodes = [...new Set(raw.flatMap((e) => [e.from, e.to]))].sort((a, b) => order.get(a)! - order.get(b)!);
  for (const start of nodes) {
    if (state.has(start)) continue;
    // Iterative walk: [node, index of the next successor]
    const stack: Array<[string, number]> = [[start, 0]];
    state.set(start, 1);
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      const succ = next.get(top[0]) ?? [];
      if (top[1] >= succ.length) {
        state.set(top[0], 2);
        stack.pop();
        continue;
      }
      const to = succ[top[1]]!;
      top[1] += 1;
      const s = state.get(to);
      if (s === 1) loopEdge.add(`${top[0]}>${to}`);
      else if (s === undefined) {
        state.set(to, 1);
        stack.push([to, 0]);
      }
    }
  }
  const isLoop = (from: string, to: string) => loopEdge.has(`${from}>${to}`);

  // Without loop edges the links form no loop: depth (column) and longest path to each task
  const prev = new Map<string, string[]>();
  for (const e of raw) {
    if (isLoop(e.from, e.to)) continue;
    const list = prev.get(e.to);
    if (list) list.push(e.from);
    else prev.set(e.to, [e.from]);
  }
  const depth = new Map<string, number>();
  const bestPrev = new Map<string, string | undefined>();
  const depthOf = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    // Iterative, so a long chain cannot overflow the stack
    const work: string[] = [id];
    while (work.length > 0) {
      const cur = work[work.length - 1]!;
      if (depth.has(cur)) {
        work.pop();
        continue;
      }
      const ps = prev.get(cur) ?? [];
      const missing = ps.filter((p) => !depth.has(p));
      if (missing.length > 0) {
        work.push(...missing);
        continue;
      }
      let best: string | undefined;
      let d = 0;
      for (const p of ps) {
        const pd = depth.get(p)! + 1;
        if (pd > d || (pd === d && best !== undefined && order.get(p)! < order.get(best)!)) {
          d = pd;
          best = p;
        }
      }
      depth.set(cur, d);
      bestPrev.set(cur, best);
      work.pop();
    }
    return depth.get(id)!;
  };
  for (const n of nodes) depthOf(n);

  // The longest path: the most tasks; ties go to a path ending in unfinished work, then an earlier
  // due date, then an earlier phase, then project order
  const rank = stageRank(data);
  let end: string | undefined;
  const better = (a: string, b: string): boolean => {
    const da = depth.get(a)!;
    const db = depth.get(b)!;
    if (da !== db) return da > db;
    if (done(a) !== done(b)) return !done(a);
    const dueA = byId.get(a)?.dueDate ?? '';
    const dueB = byId.get(b)?.dueDate ?? '';
    if (dueA !== dueB) return dueA !== '' && (dueB === '' || dueA < dueB);
    const ra = rank.get(byId.get(a)?.stageId ?? '') ?? Number.MAX_SAFE_INTEGER;
    const rb = rank.get(byId.get(b)?.stageId ?? '') ?? Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra < rb;
    return order.get(a)! < order.get(b)!;
  };
  for (const n of nodes) {
    if ((depth.get(n) ?? 0) === 0) continue;
    if (end === undefined || better(n, end)) end = n;
  }
  const longest: string[] = [];
  for (let at: string | undefined = end; at !== undefined; at = bestPrev.get(at)) longest.unshift(at);
  const onLongest = new Set<string>();
  for (let k = 1; k < longest.length; k += 1) onLongest.add(`${longest[k - 1]}>${longest[k]}`);

  const edges: ChainEdge[] = raw.map(({ from, to }) => {
    const kind: EdgeKind =
      done(to) && !done(from)
        ? 'odd'
        : onLongest.has(`${from}>${to}`)
          ? 'longest'
          : !done(from)
            ? 'wait'
            : 'plain';
    return { from, to, kind, loop: isLoop(from, to) };
  });

  const waiting = new Set<string>();
  const outOfOrder = new Set<string>();
  for (const { from, to } of raw) {
    if (done(from)) continue;
    if (done(to)) outOfOrder.add(to);
    else waiting.add(to);
  }

  // Groups: tasks joined by an edge in either direction
  const near = new Map<string, Set<string>>();
  for (const { from, to } of raw) {
    if (!near.has(from)) near.set(from, new Set());
    if (!near.has(to)) near.set(to, new Set());
    near.get(from)!.add(to);
    near.get(to)!.add(from);
  }
  const groupOf = new Map<string, number>();
  const groups: string[][] = [];
  for (const n of nodes) {
    if (groupOf.has(n)) continue;
    const g: string[] = [];
    const stack = [n];
    groupOf.set(n, groups.length);
    while (stack.length > 0) {
      const m = stack.pop()!;
      g.push(m);
      for (const o of near.get(m) ?? []) {
        if (groupOf.has(o)) continue;
        groupOf.set(o, groups.length);
        stack.push(o);
      }
    }
    g.sort((a, b) => order.get(a)! - order.get(b)!);
    groups.push(g);
  }

  const toChain = (ids: string[], kind: ChainKind): Chain => {
    const column = new Map(ids.map((id) => [id, depth.get(id) ?? 0]));
    const columns = Math.max(...column.values()) + 1;
    return { kind, ids, column, columns };
  };
  const top = end !== undefined ? groupOf.get(end) : undefined;
  const open: Chain[] = [];
  const finished: Chain[] = [];
  groups.forEach((g, n) => {
    if (n === top) return;
    if (g.every(done)) finished.push(toChain(g, 'finished'));
    else open.push(toChain(g, 'open'));
  });
  // Bigger groups first, then project order (the list is already in project order)
  const bySize = (a: Chain, b: Chain) => b.ids.length - a.ids.length;
  open.sort(bySize);
  finished.sort(bySize);
  const chains = [...(top !== undefined ? [toChain(groups[top]!, 'longest')] : []), ...open, ...finished];

  const linked = new Set(nodes);
  return {
    edges,
    longest,
    chains,
    waiting,
    outOfOrder,
    onNoChain: items.filter((i) => !linked.has(i.id)).map((i) => i.id),
    hasLoop: loopEdge.size > 0,
  };
}
