import type {
  FlowDiagramSpec,
  IdeasDiagramSpec,
  SchemaDiagramSpec,
  ScreensDiagramSpec,
  SequenceDiagramSpec,
  StateDiagramSpec,
  SystemKind,
  SystemsDiagramSpec,
  TreeDiagramSpec,
  TypedDiagramSpec,
} from './schema.js';

/**
 * Pure, deterministic, zero-dependency diagram layout engine.
 *
 * Each of the 8 diagram specs (`flow`, `sequence`, `schema`, `state`, `systems`, `tree`,
 * `ideas`, `screens`) becomes one `DiagramScene` (frames, boxes, lines, notes at exact
 * coordinates) which `render.ts` compiles into inline SVG.
 *
 * Three layers:
 * - text: measuring and wrapping (`TextMeasure`, `textWidth`, `wrapText`);
 * - graph: `graphLayout` turns nodes and edges into positions, curved routes, and group frames
 *   using Sugiyama layered layout (`layeredLayout`), packed tree (`treeLayout`), or elliptical
 *   radial layout (`radialLayout`);
 * - scenes: one compact builder per diagram type, plus `diagramFocusEdges` & `focusSets` for
 *   click-to-focus path highlighting.
 */

export type DiagramShape =
  | 'process'
  | 'decision'
  | 'terminal'
  | 'data'
  | 'actor'
  | 'table'
  | 'state'
  | 'system'
  | 'outcome'
  | 'idea'
  | 'screen';

export type DiagramRow = {
  name: string;
  type?: string;
  key?: 'primary' | 'foreign';
  /** The row's middle, from the box's top. */
  y: number;
};

export type DiagramScreen = {
  frame: 'phone' | 'desktop';
  w: number;
  h: number;
  shot: { x: number; y: number; w: number; h: number };
  figure?: { src: string; alt: string };
};

export type DiagramBox = {
  key: string;
  shape: DiagramShape;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string[];
  detail: string[];
  rows?: DiagramRow[];
  /** Room above and left of the text, for icons, status markers, or screen frames. */
  textTop?: number;
  textLeft?: number;
  /** A state's kind, and whether it is the state something is in now. */
  state?: 'start' | 'normal' | 'end';
  current?: boolean;
  /** A system's icon kind. */
  system?: SystemKind;
  /** A decision-tree outcome's tone. */
  tone?: 'good' | 'bad' | 'neutral';
  /** Idea map distance from centre (0 = centre) and branch index (1..6). */
  level?: number;
  series?: number;
  screen?: DiagramScreen;
};

/** Text on a line, centred on (x, y). */
export type DiagramText = { x: number; y: number; w: number; h: number; lines: string[] };

export type DiagramLine = {
  key: string;
  kind: 'edge' | 'lifeline';
  d: string;
  dashed: boolean;
  /** Arrowhead tip and angle in degrees. */
  head?: { x: number; y: number; angle: number; open: boolean };
  /** Second arrowhead at the start, for bidirectional edges. */
  tail?: { x: number; y: number; angle: number; open: boolean };
  label?: DiagramText;
  /** Idea map branch index (1..6). */
  series?: number;
};

export type DiagramFrame = {
  key: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type DiagramNote = {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  lines: string[];
};

export type DiagramScene = {
  x: number;
  y: number;
  width: number;
  height: number;
  frames: DiagramFrame[];
  boxes: DiagramBox[];
  lines: DiagramLine[];
  notes: DiagramNote[];
};

/** Below this share of its full size a diagram scrolls sideways instead of shrinking further. */
export const DIAGRAM_MIN_SCALE = 0.75;

export const TEXT = { label: 13, detail: 11.5, line: 11.5, mono: 12 } as const;
const LINE_HEIGHT = { label: 17, detail: 15, line: 14 } as const;
const BOX_TEXT_WIDTH = 150;
const LINE_TEXT_WIDTH = 132;

// ── Text measurement & wrapping ──────────────────────────────────────────────

export type TextStyle = 'regular' | 'medium' | 'semibold' | 'mono';

export type TextMeasure = (text: string, size: number, style?: TextStyle) => number;

const isWide = (code: number) =>
  (code >= 0x1100 && code <= 0x115f) ||
  (code >= 0x2e80 && code <= 0xa4cf) ||
  (code >= 0xac00 && code <= 0xd7a3) ||
  (code >= 0xf900 && code <= 0xfaff) ||
  (code >= 0xfe30 && code <= 0xfe6f) ||
  (code >= 0xff00 && code <= 0xff60) ||
  code >= 0x1f300;

/** Estimated text width in pixels at a font size, deterministic with no DOM required. */
export function textWidth(text: string, size: number, mono = false): number {
  let units = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (isWide(code)) units += 1.02;
    else if (mono) units += 0.6;
    else if (/[iljt.,:;'|!()[\]\s]/.test(ch)) units += 0.28;
    else if (/[A-Zmw@%&#]/.test(ch)) units += 0.72;
    else units += 0.53;
  }
  return units * size;
}

const estimate: TextMeasure = (text, size, style) => textWidth(text, size, style === 'mono');

/** Wraps text into lines no wider than `max`, breaking at spaces and inside words only when required. */
export function wrapText(
  text: string,
  max: number,
  size: number,
  measure: TextMeasure = estimate,
  style: TextStyle = 'regular',
): string[] {
  const fits = (value: string) => measure(value, size, style) <= max;
  const lines: string[] = [];
  let line = '';
  const flush = () => {
    if (line) lines.push(line);
    line = '';
  };
  for (const word of text.trim().split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (fits(next)) {
      line = next;
      continue;
    }
    flush();
    if (fits(word)) {
      line = word;
      continue;
    }
    for (const ch of word) {
      if (line && !fits(line + ch)) flush();
      line += ch;
    }
  }
  flush();
  return lines.length ? lines : [''];
}

const widest = (lines: string[], size: number, measure: TextMeasure, style?: TextStyle) =>
  Math.max(0, ...lines.map((l) => measure(l, size, style)));

function lineText(text: string, measure: TextMeasure, max = LINE_TEXT_WIDTH): DiagramText {
  const lines = wrapText(text, max, TEXT.line, measure);
  return {
    x: 0,
    y: 0,
    w: Math.ceil(widest(lines, TEXT.line, measure)) + 8,
    h: lines.length * LINE_HEIGHT.line + 2,
    lines,
  };
}

// ── Graph layout interfaces ──────────────────────────────────────────────────

export type GraphNode = {
  key: string;
  w: number;
  h: number;
  group?: string;
  reserve?: number;
};

export type GraphEdge = {
  key: string;
  from: string;
  to: string;
  label?: { w: number; h: number };
  fromAt?: number;
  toAt?: number;
  flip?: boolean;
};

export type GraphRoute = {
  d: string;
  head: { x: number; y: number; angle: number };
  tail?: { x: number; y: number; angle: number };
  points: { x: number; y: number }[];
  labelAt?: { x: number; y: number };
};

export type GraphLayout = {
  positions: Map<string, { x: number; y: number }>;
  routes: Map<string, GraphRoute>;
  frames: Map<string, { x: number; y: number; w: number; h: number }>;
};

export type GraphMode =
  | { mode: 'layered'; direction: 'right' | 'down' }
  | { mode: 'tree'; direction: 'right' | 'down'; tight?: boolean }
  | { mode: 'radial' };

export type GraphOptions = {
  groupLabelWidth?: (group: string) => number;
};

export function graphLayout(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  mode: GraphMode,
  options: GraphOptions = {},
): GraphLayout {
  if (mode.mode === 'tree') return treeLayout(nodes, edges, mode.direction, mode.tight);
  if (mode.mode === 'radial') return radialLayout(nodes, edges);
  return layeredLayout(nodes, edges, mode.direction, options);
}

// ── Sugiyama layered layout engine ───────────────────────────────────────────

type Stop = { main: number; cross: number };
type Slot = { id: string; at: number; size: number };

type CoreNode = {
  key: string;
  main: number;
  cross: number;
  pull?: number;
  last?: boolean;
  reserve?: number;
};

type CoreEdge = {
  key: string;
  from: string;
  to: string;
  flip?: boolean | undefined;
  fromAt?: number | undefined;
  toAt?: number | undefined;
  fromSlot?: Slot | undefined;
  toSlot?: Slot | undefined;
  label?: { main: number; cross: number } | undefined;
};

type CorePath = { stops: Stop[]; swapped: boolean; labelAt?: Stop };
type CoreLoop = { main: number; at: number; labelMain?: number };

type CoreResult = {
  positions: Map<string, Stop>;
  paths: Map<string, CorePath>;
  loops: Map<string, CoreLoop>;
  bounds: { mainMin: number; mainMax: number; crossMin: number; crossMax: number };
};

type Vertex = {
  id: string;
  main: number;
  cross: number;
  pull: number;
  reserve: number;
  rank: number;
  order: number;
  c: number;
  ups: Vertex[];
  downs: Vertex[];
};

const CROSS_GAP = 28;
const DUMMY_CROSS = 10;
const FRAME_PAD = 12;
const FRAME_LABEL = 20;
const LAYER_GAP = 36;
const HEAD = 7;
const LOOP = 30;
const TOP_SLACK = 40;

/** Minimises squared distance to `targets` while keeping order and gaps (isotonic regression). */
function placeInOrder(sizes: number[], targets: number[], gap: number): number[] {
  const offsets: number[] = [];
  sizes.forEach((size, i) => {
    offsets[i] = i ? offsets[i - 1]! + sizes[i - 1]! / 2 + gap + size / 2 : 0;
  });
  const blocks: { sum: number; n: number }[] = [];
  targets.forEach((target, i) => {
    let block = { sum: target - offsets[i]!, n: 1 };
    while (blocks.length && blocks.at(-1)!.sum / blocks.at(-1)!.n > block.sum / block.n) {
      const last = blocks.pop()!;
      block = { sum: last.sum + block.sum, n: last.n + block.n };
    }
    blocks.push(block);
  });
  const out: number[] = [];
  for (const block of blocks) {
    for (let k = 0; k < block.n; k++) out.push(block.sum / block.n + offsets[out.length]!);
  }
  return out;
}

function crossings(layers: Vertex[][]): number {
  let total = 0;
  for (const layer of layers) {
    const pairs = layer.flatMap((v) => v.downs.map((d) => [v.order, d.order] as const));
    for (let i = 0; i < pairs.length; i++) {
      for (let k = i + 1; k < pairs.length; k++) {
        const a = pairs[i]!;
        const b = pairs[k]!;
        if ((a[0] - b[0]) * (a[1] - b[1]) < 0) total++;
      }
    }
  }
  return total;
}

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

type EdgeEnds = { from: string; to: string; flip?: boolean | undefined };
type Forward<E extends EdgeEnds> = { edge: E; u: string; v: string; reversed: boolean };

function orient<E extends EdgeEnds>(keys: readonly string[], edges: readonly E[]): Forward<E>[] {
  const ranked = edges
    .filter((e) => e.from !== e.to)
    .map((edge) => ({
      edge,
      u: edge.flip ? edge.to : edge.from,
      v: edge.flip ? edge.from : edge.to,
    }));
  const outOf = new Map<string, typeof ranked>();
  for (const r of ranked) outOf.set(r.u, [...(outOf.get(r.u) ?? []), r]);
  const state = new Map<string, 'open' | 'done'>();
  const backward = new Set<(typeof ranked)[number]>();
  const visit = (key: string) => {
    state.set(key, 'open');
    for (const r of outOf.get(key) ?? []) {
      const seen = state.get(r.v);
      if (seen === 'open') backward.add(r);
      else if (!seen) visit(r.v);
    }
    state.set(key, 'done');
  };
  for (const key of keys) if (!state.has(key)) visit(key);
  return ranked.map((r) =>
    backward.has(r)
      ? { edge: r.edge, u: r.v, v: r.u, reversed: true }
      : { edge: r.edge, u: r.u, v: r.v, reversed: false },
  );
}

function longestPath(
  keys: readonly string[],
  forward: readonly { u: string; v: string }[],
): Map<string, number> {
  const rank = new Map(keys.map((key) => [key, 0]));
  for (let pass = 0; pass < keys.length; pass++) {
    let moved = false;
    for (const f of forward) {
      const needed = rank.get(f.u)! + 1;
      if (rank.get(f.v)! < needed) {
        rank.set(f.v, needed);
        moved = true;
      }
    }
    if (!moved) break;
  }
  return rank;
}

function layeredCore(
  nodes: readonly CoreNode[],
  edges: readonly CoreEdge[],
  alignStart: boolean,
): CoreResult {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const real = edges.filter((e) => byKey.has(e.from) && byKey.has(e.to));
  const loops = real.filter((e) => e.from === e.to);
  const forward = orient(
    nodes.map((n) => n.key),
    real,
  );

  const rank = longestPath(
    nodes.map((n) => n.key),
    forward,
  );
  const lastRank = Math.max(0, ...nodes.filter((n) => !n.last).map((n) => rank.get(n.key)!));
  for (const n of nodes) if (n.last) rank.set(n.key, lastRank);

  const vertices = new Map<string, Vertex>();
  const layers: Vertex[][] = [];
  const addVertex = (v: Pick<Vertex, 'id' | 'main' | 'cross' | 'pull' | 'rank'>, reserve = 0) => {
    const layer = (layers[v.rank] ??= []);
    const vertex: Vertex = { ...v, reserve, order: layer.length, c: 0, ups: [], downs: [] };
    layer.push(vertex);
    vertices.set(v.id, vertex);
    return vertex;
  };
  for (const n of nodes) {
    const reserve = n.reserve ?? 0;
    addVertex(
      {
        id: n.key,
        main: n.main,
        cross: n.cross + reserve,
        pull: (n.pull ?? 0) + reserve / 2,
        rank: rank.get(n.key)!,
      },
      reserve,
    );
  }
  const chains = forward.map((f, i) => {
    const from = vertices.get(f.u)!;
    const to = vertices.get(f.v)!;
    const chain = [from];
    for (let r = from.rank + 1; r < to.rank; r++) {
      chain.push(addVertex({ id: `\0${i}:${r}`, main: 0, cross: DUMMY_CROSS, pull: 0, rank: r }));
    }
    chain.push(to);
    chain.forEach((v, k) => {
      const next = chain[k + 1];
      if (next) {
        v.downs.push(next);
        next.ups.push(v);
      }
    });
    return { ...f, chain };
  });

  // Barycentre ordering sweeps
  const reorder = (layer: Vertex[], neighbours: (v: Vertex) => Vertex[]) => {
    const key = new Map(
      layer.map((v) => {
        const near = neighbours(v);
        return [v, near.length ? mean(near.map((n) => n.order)) : v.order] as const;
      }),
    );
    layer.sort((a, b) => key.get(a)! - key.get(b)!);
    layer.forEach((v, i) => (v.order = i));
  };
  let best = layers.map((layer) => [...layer]);
  let fewest = crossings(layers);
  for (let sweep = 0; sweep < 12; sweep++) {
    if (sweep % 2 === 0) for (const layer of layers) reorder(layer, (v) => v.ups);
    else for (const layer of [...layers].reverse()) reorder(layer, (v) => v.downs);
    const count = crossings(layers);
    if (count < fewest) {
      fewest = count;
      best = layers.map((layer) => [...layer]);
    }
  }
  best.forEach((layer, r) => {
    layers[r] = layer;
    layer.forEach((v, i) => (v.order = i));
  });

  // Place across layers
  const tight = (row: Vertex[]) => {
    const places = placeInOrder(
      row.map((v) => v.cross),
      row.map(() => 0),
      CROSS_GAP,
    );
    row.forEach((v, i) => (v.c = places[i]!));
  };
  const settle = (row: Vertex[], near: (v: Vertex) => Vertex[]) => {
    const places = placeInOrder(
      row.map((v) => v.cross),
      row.map((v) => {
        const others = near(v);
        return others.length ? mean(others.map((o) => o.c + o.pull)) - v.pull : v.c;
      }),
      CROSS_GAP,
    );
    row.forEach((v, i) => (v.c = places[i]!));
  };
  for (const row of layers) tight(row);
  for (let sweep = 0; sweep < 8; sweep++) {
    for (const row of layers) settle(row, (v) => v.ups);
    for (const row of [...layers].reverse()) settle(row, (v) => v.downs);
  }
  for (const row of layers) settle(row, (v) => [...v.ups, ...v.downs]);

  if (alignStart && layers.length) {
    const first = layers[0]!;
    tight(first);
    const start = first[0]!;
    const line = start.c + start.pull;
    const top = start.c - start.cross / 2;
    for (const row of layers.slice(1)) {
      settle(row, (v) => v.ups);
      const head = row[0]!;
      const lift = Math.max(
        0,
        line - head.c - head.pull,
        top - TOP_SLACK - head.c + head.cross / 2,
      );
      for (const v of row) v.c += lift;
    }
  }

  // Place along layers
  const gaps = layers.map(() => LAYER_GAP);
  for (const { chain, edge } of chains) {
    if (!edge.label) continue;
    const r = chain[0]!.rank;
    gaps[r] = Math.max(gaps[r]!, edge.label.main + 28);
  }
  for (const loop of loops) {
    const r = rank.get(loop.from)!;
    gaps[r] = Math.max(gaps[r]!, LOOP + 22 + (loop.label?.main ?? 0));
  }
  const starts: number[] = [];
  const sizes = layers.map((layer) => Math.max(0, ...layer.map((v) => v.main)));
  sizes.forEach((size, r) => {
    starts[r] = r ? starts[r - 1]! + sizes[r - 1]! + gaps[r - 1]! : 0;
  });
  const mainStart = (v: Vertex) => starts[v.rank]! + (sizes[v.rank]! - v.main) / 2;

  const positions = new Map<string, Stop>();
  for (const n of nodes) {
    const v = vertices.get(n.key)!;
    positions.set(n.key, { main: mainStart(v), cross: v.c - v.cross / 2 + v.reserve });
  }

  const out = new Map<Vertex, typeof chains>();
  const into = new Map<Vertex, typeof chains>();
  for (const c of chains) {
    const first = c.chain[0]!;
    const last = c.chain.at(-1)!;
    out.set(first, [...(out.get(first) ?? []), c]);
    into.set(last, [...(into.get(last) ?? []), c]);
  }
  const isSwapped = (c: (typeof chains)[number]) => (c.edge.flip ?? false) !== c.reversed;
  const uSlot = (c: (typeof chains)[number]) => (isSwapped(c) ? c.edge.toSlot : c.edge.fromSlot);
  const vSlot = (c: (typeof chains)[number]) => (isSwapped(c) ? c.edge.fromSlot : c.edge.toSlot);
  const portOf = (
    v: Vertex,
    list: typeof chains,
    c: (typeof chains)[number],
    far: (x: typeof c) => Vertex,
    slotOf: (x: typeof c) => Slot | undefined,
  ) => {
    const slot = slotOf(c);
    const sharing = list.filter((x) => slotOf(x)?.id === slot?.id);
    const sorted = [...sharing].sort((a, b) => far(a).c - far(b).c);
    const side = slot?.size ?? v.cross - v.reserve;
    const spacing = Math.min(12, (side - 12) / Math.max(1, sharing.length));
    const middle = slot ? v.c - v.cross / 2 + slot.at : v.c + v.reserve / 2;
    return middle + (sorted.indexOf(c) - (sharing.length - 1) / 2) * spacing;
  };

  const paths = new Map<string, CorePath>();
  for (const c of chains) {
    const first = c.chain[0]!;
    const last = c.chain.at(-1)!;
    const swapped = isSwapped(c);
    const uAt = swapped ? c.edge.toAt : c.edge.fromAt;
    const vAt = swapped ? c.edge.fromAt : c.edge.toAt;
    const startCross =
      uAt !== undefined
        ? first.c - first.cross / 2 + uAt
        : portOf(first, out.get(first)!, c, (x) => x.chain[1]!, uSlot);
    const endCross =
      vAt !== undefined
        ? last.c - last.cross / 2 + vAt
        : portOf(last, into.get(last)!, c, (x) => x.chain.at(-2)!, vSlot);
    const stops: Stop[] = [
      { main: mainStart(first) + first.main, cross: startCross },
      { main: starts[first.rank]! + sizes[first.rank]!, cross: startCross },
    ];
    for (const v of c.chain.slice(1, -1)) {
      stops.push({ main: starts[v.rank]!, cross: v.c });
      stops.push({ main: starts[v.rank]! + sizes[v.rank]!, cross: v.c });
    }
    stops.push({ main: starts[last.rank]!, cross: endCross });
    stops.push({ main: mainStart(last), cross: endCross });
    const path: CorePath = { stops, swapped };
    if (c.edge.label) {
      const nextCross = c.chain.length > 2 ? c.chain[1]!.c : endCross;
      path.labelAt = {
        main: (starts[first.rank]! + sizes[first.rank]! + starts[first.rank + 1]!) / 2,
        cross: (startCross + nextCross) / 2,
      };
    }
    paths.set(c.edge.key, path);
  }

  const loopPaths = new Map<string, CoreLoop>();
  for (const loop of loops) {
    const v = vertices.get(loop.from)!;
    loopPaths.set(loop.key, {
      main: mainStart(v) + v.main,
      at: loop.fromAt !== undefined ? v.c - v.cross / 2 + loop.fromAt : v.c,
      ...(loop.label ? { labelMain: loop.label.main } : {}),
    });
  }

  const mains: number[] = [];
  const crosses: number[] = [];
  for (const v of layers.flat()) {
    mains.push(mainStart(v), mainStart(v) + v.main);
    crosses.push(v.c - v.cross / 2, v.c + v.cross / 2);
  }
  for (const c of chains) {
    const path = paths.get(c.edge.key)!;
    for (const s of path.stops) {
      mains.push(s.main);
      crosses.push(s.cross);
    }
    if (c.edge.label && path.labelAt) {
      crosses.push(
        path.labelAt.cross - c.edge.label.cross / 2,
        path.labelAt.cross + c.edge.label.cross / 2,
      );
    }
  }
  for (const loop of loops) {
    const at = loopPaths.get(loop.key)!;
    mains.push(at.main + LOOP + (at.labelMain ?? 0));
    const half = 17 + (loop.label ? loop.label.cross / 2 : 0);
    crosses.push(at.at - half, at.at + half);
  }
  const bounds = {
    mainMin: Math.min(0, ...mains),
    mainMax: Math.max(0, ...mains),
    crossMin: crosses.length ? Math.min(...crosses) : 0,
    crossMax: crosses.length ? Math.max(...crosses) : 0,
  };
  return { positions, paths, loops: loopPaths, bounds };
}

const fmt = (n: number) => String(Math.round(n * 10) / 10);

function drawPath(path: CorePath, point: (s: Stop) => { x: number; y: number }, right: boolean) {
  const drawn = path.swapped ? [...path.stops].reverse() : path.stops;
  const sign = path.swapped ? -1 : 1;
  const tip = drawn.at(-1)!;
  const line = [...drawn.slice(0, -1), { main: tip.main - sign * HEAD, cross: tip.cross }];
  let d = '';
  line.forEach((s, i) => {
    const p = point(s);
    if (i === 0) {
      d = `M${fmt(p.x)},${fmt(p.y)}`;
      return;
    }
    const prev = line[i - 1]!;
    if (Math.abs(prev.cross - s.cross) < 0.5) {
      d += ` L${fmt(p.x)},${fmt(p.y)}`;
      return;
    }
    const mid = (prev.main + s.main) / 2;
    const a = point({ main: mid, cross: prev.cross });
    const b = point({ main: mid, cross: s.cross });
    d += ` C${fmt(a.x)},${fmt(a.y)} ${fmt(b.x)},${fmt(b.y)} ${fmt(p.x)},${fmt(p.y)}`;
  });
  const route: GraphRoute = {
    d,
    head: { ...point(tip), angle: right ? (sign > 0 ? 0 : 180) : sign > 0 ? 90 : -90 },
    tail: { ...point(drawn[0]!), angle: right ? (sign > 0 ? 180 : 0) : sign > 0 ? -90 : 90 },
    points: drawn.map(point),
  };
  if (path.labelAt) route.labelAt = point(path.labelAt);
  return route;
}

function drawLoop(loop: CoreLoop, point: (s: Stop) => { x: number; y: number }, right: boolean) {
  const a = loop.at - 7;
  const b = loop.at + 7;
  const p0 = point({ main: loop.main, cross: a });
  const c1 = point({ main: loop.main + LOOP, cross: a - 10 });
  const c2 = point({ main: loop.main + LOOP, cross: b + 10 });
  const p1 = point({ main: loop.main + HEAD, cross: b });
  const route: GraphRoute = {
    d: `M${fmt(p0.x)},${fmt(p0.y)} C${fmt(c1.x)},${fmt(c1.y)} ${fmt(c2.x)},${fmt(c2.y)} ${fmt(p1.x)},${fmt(p1.y)}`,
    head: { ...point({ main: loop.main, cross: b }), angle: right ? 180 : -90 },
    points: [p0, c1, c2, p1],
  };
  if (loop.labelMain !== undefined) {
    route.labelAt = point({
      main: loop.main + LOOP - 2 + loop.labelMain / 2,
      cross: loop.at,
    });
  }
  return route;
}

const groupVertex = (group: string) => `\0group:${group}`;

export function layeredLayout(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  direction: 'right' | 'down',
  options: GraphOptions = {},
): GraphLayout {
  const right = direction === 'right';
  const point = (s: Stop) => (right ? { x: s.main, y: s.cross } : { x: s.cross, y: s.main });
  const axes = (w: number, h: number) => (right ? { main: w, cross: h } : { main: h, cross: w });
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const known = edges.filter((e) => byKey.has(e.from) && byKey.has(e.to));
  const groupOf = (key: string) => byKey.get(key)!.group;
  const outerKey = (key: string) => {
    const group = groupOf(key);
    return group === undefined ? key : groupVertex(group);
  };
  const isInside = (e: GraphEdge) =>
    groupOf(e.from) !== undefined && groupOf(e.from) === groupOf(e.to);
  const coreLabel = (e: GraphEdge) => (e.label ? axes(e.label.w, e.label.h) : undefined);
  const inner = (e: GraphEdge): CoreEdge => ({
    key: e.key,
    from: e.from,
    to: e.to,
    flip: e.flip,
    fromAt: e.fromAt,
    toAt: e.toAt,
    label: coreLabel(e),
  });

  const outside = known.filter((e) => !isInside(e));
  const outerKeys = [...new Set(nodes.map((n) => outerKey(n.key)))];
  const collapsed = outside.map((e) => ({
    key: e.key,
    from: outerKey(e.from),
    to: outerKey(e.to),
    flip: e.flip,
  }));
  const leaves = new Map(
    orient(outerKeys, collapsed).map((f) => [f.edge.key, f.u === f.edge.from] as const),
  );

  type Solved = {
    result: CoreResult;
    offset: Stop;
    size: Stop;
    ports: Map<string, string>;
    slots: Map<string, Slot>;
  };
  const endKey = (e: GraphEdge, end: 'from' | 'to') => `${e.key}\0${end}`;
  const solved = new Map<string, Solved>();
  const groups = [...new Set(nodes.flatMap((n) => (n.group !== undefined ? [n.group] : [])))];
  for (const group of groups) {
    const members = nodes.filter((n) => n.group === group);
    const memberKeys = members.map((n) => n.key);
    const own = known.filter((e) => isInside(e) && groupOf(e.from) === group);
    const ranks = longestPath(memberKeys, orient(memberKeys, own));
    const lastRank = Math.max(0, ...ranks.values());
    const coreNodes: CoreNode[] = members.map((n) => ({ key: n.key, ...axes(n.w, n.h) }));
    const coreEdges = own.map(inner);
    const ports = new Map<string, string>();
    for (const e of outside) {
      for (const end of ['from', 'to'] as const) {
        const member = e[end];
        if (groupOf(member) !== group) continue;
        const leaving = (end === 'from') === leaves.get(e.key);
        const direct = leaving ? ranks.get(member) === lastRank : ranks.get(member) === 0;
        if (direct) continue;
        const port = `\0port:${endKey(e, end)}`;
        ports.set(endKey(e, end), port);
        const at = end === 'from' ? e.fromAt : e.toAt;
        coreNodes.push({
          key: port,
          main: 0,
          cross: DUMMY_CROSS,
          ...(leaving ? { last: true } : {}),
        });
        coreEdges.push(
          leaving
            ? { key: port, from: member, to: port, fromAt: at }
            : { key: port, from: port, to: member, toAt: at },
        );
      }
    }
    const result = layeredCore(coreNodes, coreEdges, right);
    const { mainMin, mainMax, crossMin, crossMax } = result.bounds;
    const contentW = right ? mainMax - mainMin : crossMax - crossMin;
    const contentH = right ? crossMax - crossMin : mainMax - mainMin;
    const labelW = options.groupLabelWidth?.(group) ?? 0;
    const frameW = Math.ceil(Math.max(contentW + FRAME_PAD * 2, labelW + 20));
    const frameH = Math.ceil(contentH + FRAME_PAD * 2 + FRAME_LABEL);
    const insetX = (frameW - contentW) / 2;
    const insetY = FRAME_PAD + FRAME_LABEL;
    const size = axes(frameW, frameH);
    const offset = {
      main: (right ? insetX : insetY) - mainMin,
      cross: (right ? insetY : insetX) - crossMin,
    };
    const slots = new Map<string, Slot>();
    for (const e of outside) {
      for (const end of ['from', 'to'] as const) {
        const member = e[end];
        if (groupOf(member) !== group) continue;
        const port = ports.get(endKey(e, end));
        const at = result.positions.get(port ?? member)!;
        const across = port ? DUMMY_CROSS : axes(byKey.get(member)!.w, byKey.get(member)!.h).cross;
        slots.set(endKey(e, end), {
          id: port ?? member,
          at: offset.cross + at.cross + across / 2,
          size: across,
        });
      }
    }
    solved.set(group, { result, offset, size, ports, slots });
  }

  const outerNodes: CoreNode[] = outerKeys.map((key) => {
    const group = groups.find((g) => groupVertex(g) === key);
    if (group === undefined) {
      const n = byKey.get(key)!;
      return { key, ...axes(n.w, n.h), ...(n.reserve ? { reserve: n.reserve } : {}) };
    }
    const { size, slots } = solved.get(group)!;
    const touching = [...slots.values()];
    return {
      key,
      ...size,
      pull: touching.length ? mean(touching.map((s) => s.at)) - size.cross / 2 : 0,
    };
  });
  const memberTop = (member: string) => {
    const { result, offset } = solved.get(groupOf(member)!)!;
    return offset.cross + result.positions.get(member)!.cross;
  };
  const outerEdges: CoreEdge[] = outside.map((e) => {
    const endOf = (end: 'from' | 'to') => {
      const member = e[end];
      const at = end === 'from' ? e.fromAt : e.toAt;
      const group = groupOf(member);
      if (group === undefined) return { at, slot: undefined };
      const inGroup = solved.get(group)!;
      if (at !== undefined && !inGroup.ports.has(endKey(e, end))) {
        return { at: memberTop(member) + at, slot: undefined };
      }
      return { at: undefined, slot: inGroup.slots.get(endKey(e, end)) };
    };
    const from = endOf('from');
    const to = endOf('to');
    return {
      key: e.key,
      from: outerKey(e.from),
      to: outerKey(e.to),
      flip: e.flip,
      fromAt: from.at,
      toAt: to.at,
      fromSlot: from.slot,
      toSlot: to.slot,
      label: coreLabel(e),
    };
  });
  const outer = layeredCore(outerNodes, outerEdges, right);

  const originOf = (group: string): Stop => {
    const at = outer.positions.get(groupVertex(group))!;
    const { offset } = solved.get(group)!;
    return { main: at.main + offset.main, cross: at.cross + offset.cross };
  };
  const moved = (origin: Stop) => (s: Stop) => ({
    main: s.main + origin.main,
    cross: s.cross + origin.cross,
  });

  const positions = new Map<string, { x: number; y: number }>();
  for (const n of nodes) {
    if (n.group === undefined) {
      positions.set(n.key, point(outer.positions.get(n.key)!));
      continue;
    }
    const at = solved.get(n.group)!.result.positions.get(n.key)!;
    positions.set(n.key, point(moved(originOf(n.group))(at)));
  }

  const routes = new Map<string, GraphRoute>();
  const inward = (e: GraphEdge, end: 'from' | 'to', leaving: boolean, cross: number): Stop[] => {
    const member = e[end];
    const group = groupOf(member);
    if (group === undefined) return [];
    const { result, ports } = solved.get(group)!;
    const origin = originOf(group);
    const port = ports.get(endKey(e, end));
    if (port) return result.paths.get(port)!.stops.map(moved(origin));
    const at = result.positions.get(member)!;
    const n = axes(byKey.get(member)!.w, byKey.get(member)!.h);
    return [{ main: origin.main + at.main + (leaving ? n.main : 0), cross }];
  };
  for (const e of outside) {
    const path = outer.paths.get(e.key);
    if (!path) continue;
    const uEnd = path.swapped ? 'to' : 'from';
    const vEnd = path.swapped ? 'from' : 'to';
    routes.set(
      e.key,
      drawPath(
        {
          ...path,
          stops: [
            ...inward(e, uEnd, true, path.stops[0]!.cross),
            ...path.stops,
            ...inward(e, vEnd, false, path.stops.at(-1)!.cross),
          ],
        },
        point,
        right,
      ),
    );
  }
  for (const [key, loop] of outer.loops) routes.set(key, drawLoop(loop, point, right));

  const frames = new Map<string, { x: number; y: number; w: number; h: number }>();
  for (const group of groups) {
    const { result, size } = solved.get(group)!;
    const origin = originOf(group);
    const place = moved(origin);
    for (const [key, path] of result.paths) {
      if (key.startsWith('\0port:')) continue;
      routes.set(
        key,
        drawPath(
          {
            ...path,
            stops: path.stops.map(place),
            ...(path.labelAt ? { labelAt: place(path.labelAt) } : {}),
          },
          point,
          right,
        ),
      );
    }
    for (const [key, loop] of result.loops) {
      routes.set(
        key,
        drawLoop(
          { ...loop, main: loop.main + origin.main, at: loop.at + origin.cross },
          point,
          right,
        ),
      );
    }
    frames.set(group, {
      ...point(outer.positions.get(groupVertex(group))!),
      w: right ? size.main : size.cross,
      h: right ? size.cross : size.main,
    });
  }
  return { positions, routes, frames };
}

// ── Tree & radial layout engines ─────────────────────────────────────────────

type Forest = {
  roots: string[];
  kids: Map<string, { key: string; edge?: GraphEdge }[]>;
  depth: Map<string, number>;
};

function forestOf(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): Forest {
  const known = new Set(nodes.map((n) => n.key));
  const kids: Forest['kids'] = new Map(nodes.map((n) => [n.key, []]));
  const parentOf = new Map<string, string>();
  for (const edge of edges) {
    if (!known.has(edge.from) || !known.has(edge.to) || edge.from === edge.to) continue;
    if (parentOf.has(edge.to)) continue;
    parentOf.set(edge.to, edge.from);
    kids.get(edge.from)!.push({ key: edge.to, edge });
  }
  const roots = nodes.map((n) => n.key).filter((key) => !parentOf.has(key));
  const depth = new Map<string, number>();
  const walk = (key: string, level: number) => {
    depth.set(key, level);
    for (const kid of kids.get(key)!) if (!depth.has(kid.key)) walk(kid.key, level + 1);
  };
  for (const root of roots) walk(root, 0);
  for (const n of nodes) {
    if (depth.has(n.key)) continue;
    const parent = kids.get(parentOf.get(n.key)!)!;
    parent.splice(
      parent.findIndex((kid) => kid.key === n.key),
      1,
    );
    roots.push(n.key);
    walk(n.key, 0);
  }
  return { roots, kids, depth };
}

const TREE_LEVEL_GAP = 44;
const TREE_CROSS_GAP = 18;
const TREE_TIGHT_GAP = 10;
const TREE_TURN = 26;

type Placed = { at: Map<string, number>; bands: Map<number, { min: number; max: number }> };

function stackParts(parts: Placed[], gap: number): Placed {
  const at: Placed['at'] = new Map();
  const bands: Placed['bands'] = new Map();
  for (const part of parts) {
    let shift = 0;
    for (const [level, band] of part.bands) {
      const taken = bands.get(level);
      if (taken) shift = Math.max(shift, taken.max + gap - band.min);
    }
    for (const [key, value] of part.at) at.set(key, value + shift);
    for (const [level, band] of part.bands) {
      const taken = bands.get(level);
      bands.set(level, {
        min: Math.min(taken?.min ?? Infinity, band.min + shift),
        max: Math.max(taken?.max ?? -Infinity, band.max + shift),
      });
    }
  }
  return { at, bands };
}

export function treeLayout(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  direction: 'right' | 'down',
  tight = false,
): GraphLayout {
  const right = direction === 'right';
  const crossGap = tight ? TREE_TIGHT_GAP : TREE_CROSS_GAP;
  const axes = (w: number, h: number) => (right ? { main: w, cross: h } : { main: h, cross: w });
  const point = (main: number, cross: number) =>
    right ? { x: main, y: cross } : { x: cross, y: main };
  const sizes = new Map(nodes.map((n) => [n.key, axes(n.w, n.h)]));
  const { roots, kids, depth } = forestOf(nodes, edges);
  const labelOf = (edge?: GraphEdge) =>
    edge?.label ? axes(edge.label.w, edge.label.h) : undefined;

  const levelSizes: number[] = [];
  const gaps: number[] = [];
  for (const n of nodes) {
    const level = depth.get(n.key)!;
    levelSizes[level] = Math.max(levelSizes[level] ?? 0, sizes.get(n.key)!.main);
    gaps[level] ??= TREE_LEVEL_GAP;
    for (const kid of kids.get(n.key)!) {
      const label = labelOf(kid.edge);
      if (label) gaps[level] = Math.max(gaps[level]!, label.main + 8 + HEAD + TREE_TURN);
    }
  }
  const starts: number[] = [];
  levelSizes.forEach((_, level) => {
    starts[level] = level ? starts[level - 1]! + levelSizes[level - 1]! + gaps[level - 1]! : 0;
  });

  const place = (key: string): Placed => {
    const size = sizes.get(key)!;
    const level = depth.get(key)!;
    const own = { min: -size.cross / 2, max: size.cross / 2 };
    const children = kids.get(key)!;
    if (!children.length) return { at: new Map([[key, 0]]), bands: new Map([[level, own]]) };
    const placed = stackParts(
      children.map((kid) => {
        const part = place(kid.key);
        const label = labelOf(kid.edge);
        const band = part.bands.get(level + 1)!;
        if (label) {
          const middle = part.at.get(kid.key)!;
          band.min = Math.min(band.min, middle - label.cross / 2);
          band.max = Math.max(band.max, middle + label.cross / 2);
        }
        return part;
      }),
      crossGap,
    );
    const middle = (placed.at.get(children[0]!.key)! + placed.at.get(children.at(-1)!.key)!) / 2;
    placed.at.set(key, middle);
    placed.bands.set(level, { min: middle + own.min, max: middle + own.max });
    return placed;
  };
  const { at } = stackParts(roots.map(place), crossGap * 2);

  const positions: GraphLayout['positions'] = new Map();
  for (const n of nodes) {
    const size = sizes.get(n.key)!;
    positions.set(n.key, point(starts[depth.get(n.key)!]!, at.get(n.key)! - size.cross / 2));
  }
  const routes: GraphLayout['routes'] = new Map();
  for (const n of nodes) {
    for (const { key, edge } of kids.get(n.key)!) {
      if (!edge) continue;
      const level = depth.get(n.key)!;
      const fromCross = at.get(n.key)!;
      const toCross = at.get(key)!;
      const out = starts[level]! + sizes.get(n.key)!.main;
      const levelEnd = starts[level]! + levelSizes[level]!;
      const tip = starts[level + 1]!;
      const label = labelOf(edge);
      const turned = tip - HEAD - (label ? label.main + 8 : 6);
      const mid = (levelEnd + turned) / 2;
      const p = (main: number, cross: number) => {
        const { x, y } = point(main, cross);
        return `${fmt(x)},${fmt(y)}`;
      };
      const turn =
        Math.abs(fromCross - toCross) < 0.5
          ? ''
          : ` C${p(mid, fromCross)} ${p(mid, toCross)} ${p(turned, toCross)}`;
      routes.set(edge.key, {
        d: `M${p(out, fromCross)} L${p(levelEnd, fromCross)}${turn} L${p(tip - HEAD, toCross)}`,
        head: { ...point(tip, toCross), angle: right ? 0 : 90 },
        points: [
          point(out, fromCross),
          point(mid, fromCross),
          point(mid, toCross),
          point(tip, toCross),
        ],
        ...(label ? { labelAt: point(tip - HEAD - 4 - label.main / 2, toCross) } : {}),
      });
    }
  }
  return { positions, routes, frames: new Map() };
}

const RADIAL_RING = 66;
const RADIAL_WIDE = 1.5;
const RADIAL_TALL = 0.85;
const RADIAL_MARGIN = 12;

export function radialLayout(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
): GraphLayout {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const { roots, kids, depth } = forestOf(nodes, edges);
  const centre = roots[0];
  if (centre === undefined) return { positions: new Map(), routes: new Map(), frames: new Map() };
  const rest = roots.slice(1);
  const around = new Map(kids);
  around.set(centre, [...kids.get(centre)!, ...rest.map((key) => ({ key }))]);
  const levelOf = new Map(depth);
  const pushOut = (key: string) => {
    levelOf.set(key, levelOf.get(key)! + 1);
    for (const kid of around.get(key)!) pushOut(kid.key);
  };
  rest.forEach(pushOut);
  const leaves = (key: string): number => {
    const children = around.get(key)!;
    return children.length ? children.reduce((n, kid) => n + leaves(kid.key), 0) : 1;
  };
  const angles = new Map<string, number>();
  const slice = (key: string, from: number, to: number) => {
    angles.set(key, (from + to) / 2);
    const children = around.get(key)!;
    const total = children.reduce((n, kid) => n + leaves(kid.key), 0);
    let start = from;
    for (const kid of children) {
      const end = start + ((to - from) * leaves(kid.key)) / total;
      slice(kid.key, start, end);
      start = end;
    }
  };
  const first = around.get(centre)![0];
  const lead = first ? (Math.PI * leaves(first.key)) / leaves(centre) : 0;
  slice(centre, -Math.PI / 2 - lead, (3 * Math.PI) / 2 - lead);

  const middles = (ring: number) =>
    new Map(
      nodes.map((n) => {
        const r = ring * levelOf.get(n.key)!;
        const a = angles.get(n.key)!;
        return [
          n.key,
          { x: r * RADIAL_WIDE * Math.cos(a), y: r * RADIAL_TALL * Math.sin(a) },
        ] as const;
      }),
    );
  const clear = (at: ReturnType<typeof middles>) =>
    nodes.every((a, i) =>
      nodes.slice(i + 1).every((b) => {
        const p = at.get(a.key)!;
        const q = at.get(b.key)!;
        return (
          Math.abs(p.x - q.x) >= (a.w + b.w) / 2 + RADIAL_MARGIN ||
          Math.abs(p.y - q.y) >= (a.h + b.h) / 2 + RADIAL_MARGIN
        );
      }),
    );
  let ring = RADIAL_RING;
  let at = middles(ring);
  for (let step = 0; step < 80 && !clear(at); step++) {
    ring *= 1.05;
    at = middles(ring);
  }

  const positions: GraphLayout['positions'] = new Map();
  for (const n of nodes) {
    const p = at.get(n.key)!;
    positions.set(n.key, { x: p.x - n.w / 2, y: p.y - n.h / 2 });
  }
  const routes: GraphLayout['routes'] = new Map();
  for (const n of nodes) {
    for (const { key, edge } of kids.get(n.key)!) {
      if (!edge) continue;
      routes.set(edge.key, radialRoute(n, at.get(n.key)!, byKey.get(key)!, at.get(key)!));
    }
  }
  return { positions, routes, frames: new Map() };
}

function radialRoute(
  a: GraphNode,
  p: { x: number; y: number },
  b: GraphNode,
  q: { x: number; y: number },
): GraphRoute {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const sideways = Math.abs(dx) - (a.w + b.w) / 2 >= Math.abs(dy) - (a.h + b.h) / 2;
  const sx = dx < 0 ? -1 : 1;
  const sy = dy < 0 ? -1 : 1;
  const start = sideways
    ? { x: p.x + (sx * a.w) / 2, y: p.y }
    : { x: p.x, y: p.y + (sy * a.h) / 2 };
  const tip = sideways ? { x: q.x - (sx * b.w) / 2, y: q.y } : { x: q.x, y: q.y - (sy * b.h) / 2 };
  const end = sideways ? { x: tip.x - sx * HEAD, y: tip.y } : { x: tip.x, y: tip.y - sy * HEAD };
  const c1 = sideways
    ? { x: (start.x + end.x) / 2, y: start.y }
    : { x: start.x, y: (start.y + end.y) / 2 };
  const c2 = sideways
    ? { x: (start.x + end.x) / 2, y: end.y }
    : { x: end.x, y: (start.y + end.y) / 2 };
  return {
    d: `M${fmt(start.x)},${fmt(start.y)} C${fmt(c1.x)},${fmt(c1.y)} ${fmt(c2.x)},${fmt(c2.y)} ${fmt(end.x)},${fmt(end.y)}`,
    head: { ...tip, angle: sideways ? (sx > 0 ? 0 : 180) : sy > 0 ? 90 : -90 },
    points: [start, c1, c2, tip],
  };
}

function spreadLabels(labels: DiagramText[]): void {
  const sorted = [...labels].sort((a, b) => a.y - b.y || a.x - b.x);
  for (let i = 0; i < sorted.length; i++) {
    for (let k = 0; k < i; k++) {
      const a = sorted[k]!;
      const b = sorted[i]!;
      const overlapX = Math.abs(a.x - b.x) < (a.w + b.w) / 2 + 2;
      const overlapY = Math.abs(a.y - b.y) < (a.h + b.h) / 2 + 2;
      if (overlapX && overlapY) b.y = a.y + (a.h + b.h) / 2 + 2;
    }
  }
}

function buildScene(
  parts: Omit<DiagramScene, 'x' | 'y' | 'width' | 'height'>,
  extra: { x: number; y: number }[] = [],
): DiagramScene {
  const rects: { x: number; y: number; w: number; h: number }[] = [
    ...parts.boxes,
    ...parts.frames,
    ...parts.notes,
    ...parts.lines.flatMap((l) =>
      l.label ? [{ ...l.label, x: l.label.x - l.label.w / 2, y: l.label.y - l.label.h / 2 }] : [],
    ),
  ];
  const xs = [...rects.flatMap((r) => [r.x, r.x + r.w]), ...extra.map((p) => p.x)];
  const ys = [...rects.flatMap((r) => [r.y, r.y + r.h]), ...extra.map((p) => p.y)];
  const margin = 6;
  const x = (xs.length ? Math.min(...xs) : 0) - margin;
  const y = (ys.length ? Math.min(...ys) : 0) - margin;
  return {
    ...parts,
    x,
    y,
    width: Math.ceil((xs.length ? Math.max(...xs) : 0) + margin - x),
    height: Math.ceil((ys.length ? Math.max(...ys) : 0) + margin - y),
  };
}

// ── Shared scene builder helpers ─────────────────────────────────────────────

const FLOW_PAD: Record<string, { x: number; y: number }> = {
  process: { x: 14, y: 10 },
  decision: { x: 24, y: 12 },
  terminal: { x: 18, y: 10 },
  data: { x: 14, y: 16 },
};
const FLOW_MIN = 76;

export type DiagramOptions = {
  measure?: TextMeasure | undefined;
};

function textBox(
  item: { key: string; label: string; description?: string | undefined },
  shape: DiagramShape,
  pad: { x: number; y: number },
  measure: TextMeasure,
  more: {
    min?: number;
    textWidth?: number;
    labelStyle?: TextStyle;
    textTop?: number;
    textLeft?: number;
  } = {},
): DiagramBox {
  const { min = FLOW_MIN, textWidth = BOX_TEXT_WIDTH, labelStyle = 'medium' } = more;
  const { textTop = 0, textLeft = 0 } = more;
  const label = wrapText(item.label, textWidth, TEXT.label, measure, labelStyle);
  const detail = item.description
    ? wrapText(item.description, textWidth, TEXT.detail, measure)
    : [];
  const inner = Math.max(
    widest(label, TEXT.label, measure, labelStyle),
    widest(detail, TEXT.detail, measure),
  );
  return {
    key: item.key,
    shape,
    x: 0,
    y: 0,
    w: Math.ceil(Math.max(min, inner + pad.x * 2 + textLeft)),
    h: Math.ceil(
      pad.y * 2 +
        textTop +
        label.length * LINE_HEIGHT.label +
        (detail.length ? detail.length * LINE_HEIGHT.detail + 3 : 0),
    ),
    label,
    detail,
    ...(textTop ? { textTop } : {}),
    ...(textLeft ? { textLeft } : {}),
  };
}

type SceneEdge = {
  from: string;
  to: string;
  label?: string | undefined;
  dashed?: boolean;
  ends?: 'one-way' | 'both' | 'none';
  series?: number | undefined;
};

function graphScene(
  boxes: DiagramBox[],
  edges: readonly SceneEdge[],
  mode: GraphMode,
  measure: TextMeasure,
  extras: {
    groups?: readonly { key: string; label: string; members: readonly string[] }[] | undefined;
    reserve?: ReadonlyMap<string, number>;
    drawn?: (boxes: DiagramBox[]) => { lines: DiagramLine[]; points: { x: number; y: number }[] };
  } = {},
): DiagramScene {
  const groups = extras.groups ?? [];
  const groupOf = new Map<string, string>();
  for (const group of groups) {
    for (const key of group.members) if (!groupOf.has(key)) groupOf.set(key, group.key);
  }
  const texts = edges.map((e) => (e.label ? lineText(e.label, measure) : undefined));
  const layout = graphLayout(
    boxes.map((b) => {
      const group = groupOf.get(b.key);
      const reserve = extras.reserve?.get(b.key);
      return {
        key: b.key,
        w: b.w,
        h: b.h,
        ...(group !== undefined ? { group } : {}),
        ...(reserve ? { reserve } : {}),
      };
    }),
    edges.map((e, i) => ({
      key: String(i),
      from: e.from,
      to: e.to,
      ...(texts[i] ? { label: { w: texts[i]!.w, h: texts[i]!.h } } : {}),
    })),
    mode,
    {
      groupLabelWidth: (key) => {
        const label = groups.find((g) => g.key === key)?.label ?? '';
        return measure(label, TEXT.detail, 'medium');
      },
    },
  );
  for (const box of boxes) Object.assign(box, layout.positions.get(box.key));
  const lines = edges.flatMap((e, i): DiagramLine[] => {
    const route = layout.routes.get(String(i));
    if (!route) return [];
    const label = texts[i];
    if (label && route.labelAt) Object.assign(label, route.labelAt);
    const ends = e.ends ?? 'one-way';
    return [
      {
        key: String(i),
        kind: 'edge',
        d: ends === 'none' ? `${route.d} L${fmt(route.head.x)},${fmt(route.head.y)}` : route.d,
        dashed: e.dashed ?? false,
        ...(ends === 'none' ? {} : { head: { ...route.head, open: false } }),
        ...(ends === 'both' && route.tail ? { tail: { ...route.tail, open: false } } : {}),
        ...(label ? { label } : {}),
        ...(e.series ? { series: e.series } : {}),
      },
    ];
  });
  const own = extras.drawn?.(boxes);
  lines.push(...(own?.lines ?? []));
  spreadLabels(lines.flatMap((l) => (l.label ? [l.label] : [])));
  const frames = groups.flatMap((g): DiagramFrame[] => {
    const frame = layout.frames.get(g.key);
    return frame ? [{ key: g.key, label: g.label, ...frame }] : [];
  });
  return buildScene({ frames, boxes, lines, notes: [] }, [
    ...[...layout.routes.values()].flatMap((r) => r.points),
    ...(own?.points ?? []),
  ]);
}

// ── 1. Flow ──────────────────────────────────────────────────────────────────

export function layoutFlow(spec: FlowDiagramSpec, options: DiagramOptions = {}): DiagramScene {
  const measure = options.measure ?? estimate;
  const unique = [...new Map(spec.nodes.map((n) => [n.key, n])).values()];
  return graphScene(
    unique.map((n) => {
      const kind = n.kind ?? 'process';
      return textBox(n, kind, FLOW_PAD[kind]!, measure);
    }),
    spec.edges.map((e) => ({
      from: e.from,
      to: e.to,
      label: e.label,
      dashed: e.style === 'dashed',
    })),
    { mode: 'layered', direction: spec.direction ?? 'right' },
    measure,
    { groups: (spec.groups ?? []).map((g) => ({ key: g.key, label: g.label, members: g.nodes })) },
  );
}

// ── 2. Sequence ──────────────────────────────────────────────────────────────

const ACTOR_TEXT_WIDTH = 120;
const ACTOR_MIN = 76;
const LANE_MIN = 96;
const STEP_TEXT_WIDTH = 200;
const NOTE_TEXT_WIDTH = 220;
const SELF_W = 26;

export function layoutSequence(
  spec: SequenceDiagramSpec,
  options: DiagramOptions = {},
): DiagramScene {
  const measure = options.measure ?? estimate;
  const actors = [...new Map(spec.actors.map((a) => [a.key, a])).values()];
  const lane = new Map(actors.map((a, i) => [a.key, i]));
  const boxes = actors.map((a): DiagramBox => {
    const label = wrapText(a.label, ACTOR_TEXT_WIDTH, TEXT.label, measure, 'medium');
    return {
      key: a.key,
      shape: 'actor',
      x: 0,
      y: 0,
      w: Math.ceil(Math.max(ACTOR_MIN, widest(label, TEXT.label, measure, 'medium') + 24)),
      h: 16 + label.length * LINE_HEIGHT.label,
      label,
      detail: [],
    };
  });
  const steps = spec.steps.flatMap((step, i) => {
    const a = lane.get(step.from);
    const b = lane.get(step.to);
    return a === undefined || b === undefined
      ? []
      : [{ step, i, a, b, text: lineText(step.label, measure, STEP_TEXT_WIDTH) }];
  });

  const gaps = boxes.slice(1).map((box, i) => Math.max(LANE_MIN, (boxes[i]!.w + box.w) / 2 + 16));
  for (const { a, b, text } of steps) {
    if (a === b) {
      if (gaps[a] !== undefined) gaps[a] = Math.max(gaps[a], SELF_W + text.w + 14);
      continue;
    }
    const from = Math.min(a, b);
    const to = Math.max(a, b);
    const span = gaps.slice(from, to).reduce((sum, g) => sum + g, 0);
    const need = text.w + 24;
    if (span < need) {
      for (let i = from; i < to; i++) gaps[i] = gaps[i]! + (need - span) / (to - from);
    }
  }
  const laneX: number[] = [];
  boxes.forEach((box, i) => {
    laneX[i] = i ? laneX[i - 1]! + gaps[i - 1]! : box.w / 2;
    box.x = laneX[i]! - box.w / 2;
  });

  const top = Math.max(0, ...boxes.map((b) => b.h));
  const lines: DiagramLine[] = [];
  const notes: DiagramNote[] = [];
  const extra: { x: number; y: number }[] = [];
  let y = top + 18;
  for (const { step, i, a, b, text } of steps) {
    const style = step.style ?? 'call';
    const self = a === b;
    const x1 = laneX[a]!;
    const x2 = laneX[b]!;
    const labelY = y + text.h / 2;
    const arrowY = y + text.h + 5;
    let d: string;
    let head: NonNullable<DiagramLine['head']>;
    if (self) {
      text.x = x1 + 8 + text.w / 2;
      text.y = labelY;
      const end = arrowY + 16;
      d = `M${fmt(x1)},${fmt(arrowY)} H${fmt(x1 + SELF_W)} V${fmt(end)} H${fmt(x1 + HEAD)}`;
      head = { x: x1, y: end, angle: 180, open: style !== 'call' };
      y = end + 8;
    } else {
      text.x = (x1 + x2) / 2;
      text.y = labelY;
      const sign = x2 > x1 ? 1 : -1;
      d = `M${fmt(x1)},${fmt(arrowY)} H${fmt(x2 - sign * HEAD)}`;
      head = { x: x2, y: arrowY, angle: sign > 0 ? 0 : 180, open: style !== 'call' };
      y = arrowY + 8;
    }
    lines.push({
      key: String(i),
      kind: 'edge',
      d,
      dashed: style === 'return',
      head,
      label: text,
    });
    if (step.note) {
      const noteLines = wrapText(step.note, NOTE_TEXT_WIDTH, TEXT.detail, measure);
      const w = Math.ceil(widest(noteLines, TEXT.detail, measure)) + 16;
      const h = noteLines.length * LINE_HEIGHT.detail + 8;
      const middle = self ? x1 + 8 + w / 2 : (x1 + x2) / 2;
      notes.push({ key: String(i), x: middle - w / 2, y, w, h, lines: noteLines });
      y += h + 6;
    }
    y += 10;
  }
  const bottom = y;
  actors.forEach((a, i) =>
    lines.unshift({
      key: `life:${a.key}`,
      kind: 'lifeline',
      d: `M${fmt(laneX[i]!)},${fmt(boxes[i]!.h)} V${fmt(bottom)}`,
      dashed: true,
    }),
  );
  extra.push({ x: 0, y: bottom });
  for (const line of lines) {
    if (!line.key.startsWith('life:') && line.d.includes('H')) {
      const right = Math.max(...[...line.d.matchAll(/[MH](-?[\d.]+)/g)].map((m) => Number(m[1])));
      extra.push({ x: right, y: bottom });
    }
  }
  return buildScene({ frames: [], boxes, lines, notes }, extra);
}

// ── 3. Schema ────────────────────────────────────────────────────────────────

const TABLE_HEAD = 30;
const TABLE_ROW = 23;
const TABLE_MIN = 116;
const BADGE_ROOM = 24;

export function layoutSchema(spec: SchemaDiagramSpec, options: DiagramOptions = {}): DiagramScene {
  const measure = options.measure ?? estimate;
  const tables = [...new Map(spec.tables.map((t) => [t.key, t])).values()];
  const rowY = (i: number) => TABLE_HEAD + TABLE_ROW * i + TABLE_ROW / 2;
  const boxes = tables.map((t): DiagramBox => {
    const label = wrapText(t.label, BOX_TEXT_WIDTH, TEXT.label, measure, 'semibold');
    const head = TABLE_HEAD + (label.length - 1) * LINE_HEIGHT.label;
    const shift = head - TABLE_HEAD;
    const rowsWidth = Math.max(
      0,
      ...t.fields.map(
        (f) =>
          BADGE_ROOM +
          measure(f.name, TEXT.mono, 'mono') +
          (f.type ? 14 + measure(f.type, TEXT.mono - 1, 'mono') : 0),
      ),
    );
    return {
      key: t.key,
      shape: 'table',
      x: 0,
      y: 0,
      w: Math.ceil(
        Math.max(TABLE_MIN, rowsWidth + 20, widest(label, TEXT.label, measure, 'semibold') + 24),
      ),
      h: head + Math.max(1, t.fields.length) * TABLE_ROW + 4,
      label,
      detail: [],
      rows: t.fields.map((f, i) => ({
        name: f.name,
        ...(f.type ? { type: f.type } : {}),
        ...(f.key || f.references ? { key: f.key ?? ('foreign' as const) } : {}),
        y: rowY(i) + shift,
      })),
    };
  });
  const boxOf = new Map(boxes.map((b) => [b.key, b]));
  const edges = tables.flatMap((t) =>
    t.fields.flatMap((f, i): GraphEdge[] => {
      const target = f.references !== undefined ? boxOf.get(f.references) : undefined;
      if (!target) return [];
      const primary = target.rows?.find((r) => r.key === 'primary');
      const from = boxOf.get(t.key)!;
      return [
        {
          key: `${t.key}.${i}`,
          from: t.key,
          to: target.key,
          fromAt: from.rows![i]!.y,
          toAt: primary?.y ?? TABLE_HEAD / 2,
          flip: true,
        },
      ];
    }),
  );
  const layout = graphLayout(
    boxes.map((b) => ({ key: b.key, w: b.w, h: b.h })),
    edges,
    { mode: 'layered', direction: 'right' },
  );
  for (const box of boxes) Object.assign(box, layout.positions.get(box.key));
  const lines = edges.flatMap((e): DiagramLine[] => {
    const route = layout.routes.get(e.key);
    return route
      ? [
          {
            key: e.key,
            kind: 'edge',
            d: route.d,
            dashed: false,
            head: { ...route.head, open: false },
          },
        ]
      : [];
  });
  return buildScene(
    { frames: [], boxes, lines, notes: [] },
    [...layout.routes.values()].flatMap((r) => r.points),
  );
}

// ── 4. State ─────────────────────────────────────────────────────────────────

const STATE_PAD = { start: { x: 24, y: 10 }, normal: { x: 14, y: 10 }, end: { x: 20, y: 11 } };
const NOW_ROOM = 15;
const STATE_LOOP = 28;

function stateLoop(
  box: DiagramBox,
  direction: 'right' | 'down',
  dashed: boolean,
  text: DiagramText | undefined,
): { line: DiagramLine; points: { x: number; y: number }[] } {
  const right = direction === 'right';
  const at = (along: number, out: number) =>
    right
      ? { x: box.x + box.w / 2 + along, y: box.y - out }
      : { x: box.x - out, y: box.y + box.h / 2 + along };
  const start = at(-10, 0);
  const c1 = at(-22, 26);
  const c2 = at(22, 26);
  const end = at(10, HEAD);
  const tip = at(10, 0);
  if (text) Object.assign(text, at(0, 22 + (right ? text.h : text.w) / 2));
  return {
    line: {
      key: `loop:${box.key}`,
      kind: 'edge',
      d: `M${fmt(start.x)},${fmt(start.y)} C${fmt(c1.x)},${fmt(c1.y)} ${fmt(c2.x)},${fmt(c2.y)} ${fmt(end.x)},${fmt(end.y)}`,
      dashed,
      head: { ...tip, angle: right ? 90 : 0, open: false },
      ...(text ? { label: text } : {}),
    },
    points: [start, c1, c2, end],
  };
}

export function layoutState(spec: StateDiagramSpec, options: DiagramOptions = {}): DiagramScene {
  const measure = options.measure ?? estimate;
  const direction = spec.direction ?? 'right';
  const unique = [...new Map(spec.states.map((s) => [s.key, s])).values()];
  const boxes = unique.map((s): DiagramBox => {
    const kind = s.kind ?? 'normal';
    return {
      ...textBox(s, 'state', STATE_PAD[kind], measure, {
        ...(s.current ? { textTop: NOW_ROOM } : {}),
      }),
      state: kind,
      ...(s.current ? { current: true } : {}),
    };
  });
  const loops = new Map(
    spec.moves.flatMap((move) => (move.from === move.to ? [[move.from, move] as const] : [])),
  );
  const loopTexts = new Map(
    [...loops].map(([key, move]) => [
      key,
      move.label ? lineText(move.label, measure, 110) : undefined,
    ]),
  );
  const reserve = new Map(
    [...loopTexts].map(([key, text]) => [
      key,
      STATE_LOOP + (text ? (direction === 'right' ? text.h : text.w) : 0),
    ]),
  );
  return graphScene(
    boxes,
    spec.moves
      .filter((move) => move.from !== move.to)
      .map((move) => ({
        from: move.from,
        to: move.to,
        label: move.label,
        dashed: move.style === 'dashed',
      })),
    { mode: 'layered', direction },
    measure,
    {
      reserve,
      drawn: (placed) => {
        const lines: DiagramLine[] = [];
        const points: { x: number; y: number }[] = [];
        for (const [key, move] of loops) {
          const box = placed.find((b) => b.key === key);
          if (!box) continue;
          const text = loopTexts.get(key);
          const loop = stateLoop(box, direction, move.style === 'dashed', text);
          lines.push(loop.line);
          points.push(...loop.points);
        }
        return { lines, points };
      },
    },
  );
}

// ── 5. Systems ───────────────────────────────────────────────────────────────

const ICON_ROOM = 26;

export function layoutSystems(
  spec: SystemsDiagramSpec,
  options: DiagramOptions = {},
): DiagramScene {
  const measure = options.measure ?? estimate;
  const unique = [...new Map(spec.systems.map((s) => [s.key, s])).values()];
  return graphScene(
    unique.map((s) => ({
      ...textBox(s, 'system', { x: 14, y: 10 }, measure, { min: 88, textTop: ICON_ROOM }),
      system: s.kind,
    })),
    spec.connections.map((c) => ({
      from: c.from,
      to: c.to,
      label: c.label,
      dashed: c.style === 'dashed',
      ends: c.direction ?? 'one-way',
    })),
    { mode: 'layered', direction: spec.direction ?? 'right' },
    measure,
    {
      groups: (spec.zones ?? []).map((z) => ({ key: z.key, label: z.label, members: z.systems })),
    },
  );
}

// ── 6. Tree (Decision Tree) ──────────────────────────────────────────────────

export function layoutTree(spec: TreeDiagramSpec, options: DiagramOptions = {}): DiagramScene {
  const measure = options.measure ?? estimate;
  const unique = [...new Map(spec.nodes.map((n) => [n.key, n])).values()];
  return graphScene(
    unique.map((n): DiagramBox => {
      if (n.kind === 'question') return textBox(n, 'decision', FLOW_PAD.decision!, measure);
      const tone = n.tone ?? 'neutral';
      return {
        ...textBox(n, 'outcome', { x: 14, y: 10 }, measure, {
          ...(tone === 'neutral' ? {} : { textLeft: 20 }),
        }),
        tone,
      };
    }),
    spec.branches.map((b) => ({ from: b.from, to: b.to, label: b.label })),
    { mode: 'tree', direction: spec.direction ?? 'right' },
    measure,
  );
}

// ── 7. Ideas (Idea Map) ──────────────────────────────────────────────────────

export const IDEA_CENTRE_KEY = '\0centre';
const SERIES = 6;

export function layoutIdeas(spec: IdeasDiagramSpec, options: DiagramOptions = {}): DiagramScene {
  const measure = options.measure ?? estimate;
  const ideas = [...new Map(spec.ideas.map((n) => [n.key, n])).values()];
  const parentOf = new Map(ideas.map((n) => [n.key, n.parent]));
  const up = (key: string) => {
    const parent = parentOf.get(key);
    return parent !== undefined && parentOf.has(parent) ? parent : undefined;
  };
  const trace = (key: string) => {
    let level = 1;
    let branch = key;
    const seen = new Set([key]);
    for (let parent = up(key); parent !== undefined && !seen.has(parent); parent = up(parent)) {
      seen.add(parent);
      level += 1;
      branch = parent;
    }
    return { level, branch };
  };
  const branches = ideas.filter((n) => trace(n.key).branch === n.key).map((n) => n.key);
  const seriesOf = (key: string) => (branches.indexOf(trace(key).branch) % SERIES) + 1;
  const mode: GraphMode =
    spec.layout === 'tree' ? { mode: 'tree', direction: 'right' } : { mode: 'radial' };
  const textWidth = spec.layout === 'tree' ? 120 : BOX_TEXT_WIDTH;
  const centre = textBox(
    { key: IDEA_CENTRE_KEY, label: spec.centre.label },
    'idea',
    { x: 18, y: 12 },
    measure,
    { textWidth, labelStyle: 'semibold' },
  );
  return graphScene(
    [
      { ...centre, level: 0 },
      ...ideas.map((n) => {
        const { level } = trace(n.key);
        return {
          ...textBox(n, 'idea', { x: 12, y: 8 }, measure, {
            min: 60,
            textWidth,
            labelStyle: level === 1 ? 'medium' : 'regular',
          }),
          level,
          series: seriesOf(n.key),
        };
      }),
    ],
    ideas.map((n) => ({
      from: up(n.key) ?? IDEA_CENTRE_KEY,
      to: n.key,
      ends: 'none' as const,
      series: seriesOf(n.key),
    })),
    mode,
    measure,
  );
}

// ── 8. Screens (Screen Flow) ─────────────────────────────────────────────────

const SCREEN_FRAMES = {
  phone: {
    full: { w: 132, h: 260 },
    empty: { w: 104, h: 148 },
    edge: { x: 5, top: 14, bottom: 12 },
  },
  desktop: {
    full: { w: 248, h: 168 },
    empty: { w: 176, h: 108 },
    edge: { x: 2, top: 20, bottom: 2 },
  },
} as const;
const SCREEN_TEXT_GAP = 8;

function screenBox(
  screen: ScreensDiagramSpec['screens'][number],
  measure: TextMeasure,
): DiagramBox {
  const frame = screen.frame ?? 'phone';
  const { full, empty, edge } = SCREEN_FRAMES[frame];
  const size = screen.figure ? full : empty;
  const box = textBox(screen, 'screen', { x: 0, y: 2 }, measure, {
    min: size.w,
    textWidth: size.w,
    textTop: size.h + SCREEN_TEXT_GAP,
  });
  return {
    ...box,
    w: size.w,
    screen: {
      frame,
      ...size,
      shot: {
        x: edge.x,
        y: edge.top,
        w: size.w - edge.x * 2,
        h: size.h - edge.top - edge.bottom,
      },
      ...(screen.figure ? { figure: screen.figure } : {}),
    },
  };
}

export function layoutScreens(
  spec: ScreensDiagramSpec,
  options: DiagramOptions = {},
): DiagramScene {
  const measure = options.measure ?? estimate;
  const direction = spec.direction ?? 'right';
  const unique = [...new Map(spec.screens.map((s) => [s.key, s])).values()];
  const boxes = unique.map((s) => screenBox(s, measure));
  if (direction === 'right') {
    for (const box of boxes) {
      box.h = Math.max(...boxes.filter((b) => b.screen!.h === box.screen!.h).map((b) => b.h));
    }
  }
  return graphScene(
    boxes,
    spec.arrows.map((a) => ({
      from: a.from,
      to: a.to,
      label: a.label,
      dashed: a.style === 'dashed',
    })),
    { mode: 'layered', direction },
    measure,
  );
}

// ── Unified entry point & click-to-focus reachability ────────────────────────

export function layoutDiagram(typed: TypedDiagramSpec, options: DiagramOptions = {}): DiagramScene {
  switch (typed.type) {
    case 'flow':
      return layoutFlow(typed.spec, options);
    case 'sequence':
      return layoutSequence(typed.spec, options);
    case 'schema':
      return layoutSchema(typed.spec, options);
    case 'state':
      return layoutState(typed.spec, options);
    case 'systems':
      return layoutSystems(typed.spec, options);
    case 'tree':
      return layoutTree(typed.spec, options);
    case 'ideas':
      return layoutIdeas(typed.spec, options);
    case 'screens':
      return layoutScreens(typed.spec, options);
  }
}

export type FocusEdge = {
  key: string;
  from: string;
  to: string;
  twoWay?: boolean;
};

/**
 * Extracts edges matching `DiagramScene.lines[].key` for click-to-focus path highlighting.
 */
export function diagramFocusEdges(typed: TypedDiagramSpec): FocusEdge[] {
  switch (typed.type) {
    case 'flow':
      return typed.spec.edges.map((e, i) => ({ key: String(i), from: e.from, to: e.to }));
    case 'sequence':
      return typed.spec.steps.map((s, i) => ({
        key: String(i),
        from: s.from,
        to: s.to,
        twoWay: true,
      }));
    case 'schema': {
      const tableKeys = new Set(typed.spec.tables.map((t) => t.key));
      return typed.spec.tables.flatMap((t) =>
        t.fields.flatMap((f, i): FocusEdge[] =>
          f.references !== undefined && tableKeys.has(f.references)
            ? [{ key: `${t.key}.${i}`, from: t.key, to: f.references }]
            : [],
        ),
      );
    }
    case 'state': {
      const nonLoops = typed.spec.moves.filter((m) => m.from !== m.to);
      const out: FocusEdge[] = nonLoops.map((m, i) => ({
        key: String(i),
        from: m.from,
        to: m.to,
      }));
      const seenLoops = new Set<string>();
      for (const m of typed.spec.moves) {
        if (m.from === m.to && !seenLoops.has(m.from)) {
          seenLoops.add(m.from);
          out.push({ key: `loop:${m.from}`, from: m.from, to: m.to });
        }
      }
      return out;
    }
    case 'systems':
      return typed.spec.connections.map((c, i) => ({
        key: String(i),
        from: c.from,
        to: c.to,
        twoWay: c.direction === 'both' || c.direction === 'none',
      }));
    case 'tree':
      return typed.spec.branches.map((b, i) => ({ key: String(i), from: b.from, to: b.to }));
    case 'ideas': {
      const ideaKeys = new Set(typed.spec.ideas.map((n) => n.key));
      return typed.spec.ideas.map((n, i) => ({
        key: String(i),
        from: n.parent !== undefined && ideaKeys.has(n.parent) ? n.parent : IDEA_CENTRE_KEY,
        to: n.key,
      }));
    }
    case 'screens':
      return typed.spec.arrows.map((a, i) => ({ key: String(i), from: a.from, to: a.to }));
  }
}

/**
 * Computes the upstream + downstream boxes and edges reachable from `selected`.
 * For `sequence` diagrams (`directOnly: true`), highlights only the selected actor's
 * direct steps and partner actors so clicking an actor isolates its interactions cleanly.
 */
export function focusSets(
  boxes: readonly string[],
  edges: readonly FocusEdge[],
  selected: string,
  directOnly = false,
): { boxes: Set<string>; edges: Set<string> } {
  const bright = { boxes: new Set<string>(), edges: new Set<string>() };
  const known = new Set(boxes);
  if (!known.has(selected)) return bright;

  if (directOnly) {
    bright.boxes.add(selected);
    for (const { key, from, to } of edges) {
      if (!known.has(from) || !known.has(to)) continue;
      if (from === selected || to === selected) {
        bright.edges.add(key);
        bright.boxes.add(from);
        bright.boxes.add(to);
      }
    }
    return bright;
  }

  type Step = { key: string; next: string };
  const forward = new Map(boxes.map((box) => [box, [] as Step[]]));
  const backward = new Map(boxes.map((box) => [box, [] as Step[]]));
  const add = (key: string, from: string, to: string) => {
    forward.get(from)!.push({ key, next: to });
    backward.get(to)!.push({ key, next: from });
  };
  for (const { key, from, to, twoWay } of edges) {
    if (!known.has(from) || !known.has(to)) continue;
    add(key, from, to);
    if (twoWay) add(key, to, from);
  }

  for (const direction of [forward, backward]) {
    const visited = new Set([selected]);
    const queue = [selected];
    for (const box of queue) {
      bright.boxes.add(box);
      for (const { key, next } of direction.get(box)!) {
        bright.edges.add(key);
        if (visited.has(next)) continue;
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return bright;
}
