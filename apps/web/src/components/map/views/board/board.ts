import type { Item } from '@pharos/schema';
import type { MapData } from '../../types';

/**
 * Boards made by agents. An agent publishes an ordinary report (the publish_document tool, kind
 * "board") whose HTML carries the board as a block of data:
 *
 *   <script type="application/pharos-board+json">
 *   { "title": "…", "nodes": [{ "id": "a", "ref": "task:itm_1" }, { "id": "g", "label": "…" }],
 *     "edges": [{ "from": "a", "to": "g", "label": "must finish first" }] }
 *   </script>
 *
 * The study's form (`<script type="application/json" id="pharos-board">`, refs as
 * `{ "type": "task", "id": "…" }`, `"shape": "goal"`) is read too. Everything here is pure: the
 * block is read, checked and laid out without touching the page.
 */

/** At most this many boxes and lines are drawn; the rest are left out (and the board says so). */
export const MAX_BOARD_NODES = 60;
export const MAX_BOARD_EDGES = 150;
/** A block longer than this is not read at all. */
export const MAX_BOARD_JSON_CHARS = 100_000;
/** Words on a box or a line are cut to this length. */
const MAX_LABEL_CHARS = 120;
/** Agent positions are kept inside this square. */
const MAX_COORD = 20_000;

export type BoardRefKind = 'task' | 'report' | 'decision' | 'file';
const REF_KINDS: readonly BoardRefKind[] = ['task', 'report', 'decision', 'file'];
/** Other words agents may write for a kind. */
const REF_ALIASES: Record<string, BoardRefKind> = { item: 'task', doc: 'report', document: 'report' };

export interface BoardRef {
  kind: BoardRefKind;
  id: string;
}

export interface BoardNode {
  id: string;
  label?: string;
  /** The agent's own word for a box without a ref ("goal" draws it stronger). */
  kind?: string;
  ref?: BoardRef;
  /** A ref written in a form that could not be read: drawn as broken. */
  badRef?: string;
  x?: number;
  y?: number;
  group?: string;
}

export type BoardEdgeStyle = 'plain' | 'strong' | 'dashed';

export interface BoardEdge {
  from: string;
  to: string;
  label?: string;
  style: BoardEdgeStyle;
}

export interface Board {
  title?: string;
  /** The agent's name, when the block gives it. */
  by?: string;
  direction: 'right' | 'down';
  nodes: BoardNode[];
  edges: BoardEdge[];
  /** What was left out or could not be read, in plain words (shown in a tooltip). */
  notes: string[];
}

export type BoardParse = { ok: true; board: Board } | { ok: false; reason: string };

const BLOCK_RE =
  /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;

/** Whether a script tag's attributes mark it as a board block. */
function isBoardTag(attrs: string): boolean {
  const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase();
  if (type === 'application/pharos-board+json') return true;
  const id = /\bid\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1];
  return type === 'application/json' && id === 'pharos-board';
}

/** The board block's text inside a report's HTML, or null when it has none. */
export function findBoardBlock(html: string): string | null {
  if (!html || !/pharos-board/i.test(html)) return null;
  for (const m of html.matchAll(BLOCK_RE)) {
    if (isBoardTag(m[1] ?? '')) return m[2] ?? '';
  }
  return null;
}

const text = (v: unknown, max = MAX_LABEL_CHARS): string | undefined => {
  if (typeof v !== 'string' && typeof v !== 'number') return undefined;
  const s = String(v).replace(/\s+/g, ' ').trim();
  if (!s) return undefined;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

const coord = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(MAX_COORD, Math.max(0, Math.round(v))) : undefined;

function readRef(raw: unknown): { ref?: BoardRef; bad?: string } {
  if (raw === undefined || raw === null || raw === '') return {};
  let kindWord: unknown;
  let id: unknown;
  if (typeof raw === 'string') {
    const at = raw.indexOf(':');
    if (at <= 0) return { bad: raw.slice(0, MAX_LABEL_CHARS) };
    kindWord = raw.slice(0, at);
    id = raw.slice(at + 1);
  } else if (typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    kindWord = o.type ?? o.kind;
    id = o.id;
  }
  const word = typeof kindWord === 'string' ? kindWord.trim().toLowerCase() : '';
  const kind = (REF_KINDS as readonly string[]).includes(word) ? (word as BoardRefKind) : REF_ALIASES[word];
  const cleanId = typeof id === 'string' ? id.trim() : '';
  if (!kind || !cleanId || cleanId.length > 200) {
    return { bad: typeof raw === 'string' ? raw.slice(0, MAX_LABEL_CHARS) : `${word || '?'}:${cleanId || '?'}` };
  }
  return { ref: { kind, id: cleanId } };
}

function readStyle(v: unknown): BoardEdgeStyle {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (s === 'dashed' || s === 'dotted' || s === 'maybe') return 'dashed';
  if (s === 'strong' || s === 'bold' || s === 'ink' || s === 'main') return 'strong';
  return 'plain';
}

/**
 * Reads and checks a board block. Never throws: bad JSON, a missing node list or a block over the
 * size cap gives `{ ok: false }`; boxes past the cap, lines to unknown boxes and repeated box ids
 * are left out and noted.
 */
export function parseBoardJson(source: string): BoardParse {
  if (source.length > MAX_BOARD_JSON_CHARS) return { ok: false, reason: 'The board is too large to draw.' };
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return { ok: false, reason: 'The board could not be read.' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'The board could not be read.' };
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.nodes)) return { ok: false, reason: 'The board has no boxes.' };

  const notes: string[] = [];
  const nodes: BoardNode[] = [];
  const seen = new Set<string>();
  let repeated = 0;
  let unreadable = 0;
  for (const n of o.nodes) {
    if (!n || typeof n !== 'object') {
      unreadable += 1;
      continue;
    }
    const r = n as Record<string, unknown>;
    const id = text(r.id, 80);
    if (!id) {
      unreadable += 1;
      continue;
    }
    if (seen.has(id)) {
      repeated += 1;
      continue;
    }
    if (nodes.length >= MAX_BOARD_NODES) continue;
    seen.add(id);
    const { ref, bad } = readRef(r.ref);
    nodes.push({
      id,
      label: text(r.label),
      kind: text(r.kind ?? r.shape, 40)?.toLowerCase(),
      ...(ref ? { ref } : {}),
      ...(bad ? { badRef: bad } : {}),
      x: coord(r.x),
      y: coord(r.y),
      group: text(r.group, 60),
    });
  }
  const total = o.nodes.length - repeated - unreadable;
  if (total > MAX_BOARD_NODES) notes.push(`Only the first ${MAX_BOARD_NODES} of ${total} boxes are drawn.`);
  if (repeated > 0) notes.push(`${repeated} box${repeated === 1 ? '' : 'es'} with a repeated name left out.`);
  if (unreadable > 0) notes.push(`${unreadable} box${unreadable === 1 ? '' : 'es'} could not be read.`);

  const edges: BoardEdge[] = [];
  let loose = 0;
  const rawEdges = Array.isArray(o.edges) ? o.edges : [];
  for (const e of rawEdges) {
    if (!e || typeof e !== 'object') {
      loose += 1;
      continue;
    }
    const r = e as Record<string, unknown>;
    const from = text(r.from, 80);
    const to = text(r.to, 80);
    if (!from || !to || !seen.has(from) || !seen.has(to) || from === to) {
      loose += 1;
      continue;
    }
    if (edges.length >= MAX_BOARD_EDGES) continue;
    edges.push({ from, to, label: text(r.label, 60), style: readStyle(r.style) });
  }
  if (rawEdges.length - loose > MAX_BOARD_EDGES) notes.push(`Only the first ${MAX_BOARD_EDGES} lines are drawn.`);
  if (loose > 0) notes.push(`${loose} line${loose === 1 ? '' : 's'} to a box that is not on the board left out.`);

  const layoutWord = typeof o.layout === 'string' ? o.layout.toLowerCase() : '';
  return {
    ok: true,
    board: {
      title: text(o.title),
      by: text(o.by ?? o.author, 60),
      direction: /top|down|vertical/.test(layoutWord) ? 'down' : 'right',
      nodes,
      edges,
      notes,
    },
  };
}

/** The board in a report's HTML: null when the report carries no board block. */
export function parseBoard(html: string): BoardParse | null {
  const block = findBoardBlock(html);
  return block === null ? null : parseBoardJson(block);
}

/** Parses a board from pre-extracted `boardJson` (slim mode) or falls back to `html`. */
export function parseBoardFromDocument(doc: {
  html?: string;
  boardJson?: string;
}): BoardParse | null {
  if (doc.boardJson !== undefined && doc.boardJson.length > 0) {
    return parseBoardJson(doc.boardJson);
  }
  return parseBoard(doc.html ?? '');
}

/* ------------------------------------------------------------------------------------------------
 * Boards of a project
 * ---------------------------------------------------------------------------------------------- */

export interface BoardEntry {
  /** The report's id; the view is `board:<id>`. */
  id: string;
  title: string;
  by?: string;
  updatedAt: string;
}

/** A report that is a board: kind "board", server-flagged `hasBoard`, or any report carrying a board block. */
export function isBoardReport(doc: {
  kind: string;
  html?: string;
  hasBoard?: boolean;
  boardJson?: string;
}): boolean {
  return (
    doc.kind === 'board' ||
    Boolean(doc.hasBoard) ||
    Boolean(doc.boardJson) ||
    findBoardBlock(doc.html ?? '') !== null
  );
}

/** The project's boards, newest first (archived ones left out). */
export function listBoards(data: Pick<MapData, 'documents'>): BoardEntry[] {
  const out: BoardEntry[] = [];
  for (const d of data.documents) {
    if (d.archivedAt || !isBoardReport(d)) continue;
    const parsed = parseBoardFromDocument(d);
    const by = parsed?.ok ? parsed.board.by : undefined;
    out.push({ id: d.id, title: d.title, ...(by ? { by } : {}), updatedAt: d.updatedAt });
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/* ------------------------------------------------------------------------------------------------
 * Live state: each box reads the thing it points to now
 * ---------------------------------------------------------------------------------------------- */

/** How a box is drawn. */
export type BoardTone =
  | 'done'
  | 'open'
  | 'progress'
  | 'blocked'
  /** A task waiting on unfinished work, or a decision waiting on the owner. */
  | 'waiting'
  | 'report'
  | 'file'
  /** A ref to nothing in this project. */
  | 'broken'
  /** The agent's own box: plain words, it opens nothing. */
  | 'label'
  | 'goal';

export interface ResolvedNode {
  node: BoardNode;
  tone: BoardTone;
  title: string;
  /** The muted second line: what kind of thing and its state. */
  sub?: string;
  /** The tooltip. */
  tip: string;
  /** What a click opens; absent for a label or a broken ref. */
  open?: BoardRef;
  /** `task:<id>` etc., for Copy reference. */
  pick?: string;
}

const KIND_WORD: Record<BoardRefKind, string> = { task: 'task', report: 'report', decision: 'decision', file: 'file' };

const TONE_WORD: Partial<Record<BoardTone, string>> = {
  done: 'done',
  open: 'not done',
  progress: 'in progress',
  blocked: 'blocked',
};

function taskTone(item: Item, byId: ReadonlyMap<string, Item>): BoardTone {
  if (item.status === 'done') return 'done';
  if (item.status === 'blocked' || item.kind === 'blocker') return 'blocked';
  const waits = (item.dependsOnItemIds ?? []).some((id) => {
    const other = byId.get(id);
    return other && other.status !== 'done';
  });
  if (waits) return 'waiting';
  if (item.status === 'in_progress') return 'progress';
  return 'open';
}

export type BoardSource = Pick<MapData, 'items' | 'documents' | 'decisions' | 'files'> & {
  /** Phase names by stage id, for the second line of a task. */
  stageNames?: ReadonlyMap<string, string>;
};

/** Every box with the live state of what it points to. */
export function resolveBoard(board: Board, src: BoardSource): ResolvedNode[] {
  const items = new Map<string, Item>(src.items.map((i) => [i.id, i]));
  const docs = new Map(src.documents.map((d) => [d.id, d]));
  const decisions = new Map(src.decisions.map((d) => [d.id, d]));
  const files = new Map(src.files.map((f) => [f.id, f]));
  return board.nodes.map((node): ResolvedNode => {
    if (node.badRef !== undefined) {
      return {
        node,
        tone: 'broken',
        title: node.label ?? 'Unreadable link',
        sub: 'link not read',
        tip: `${node.label ? `${node.label}: ` : ''}this box points to "${node.badRef}", which Pharos cannot read`,
      };
    }
    const ref = node.ref;
    if (!ref) {
      const goal = node.kind === 'goal';
      const title = node.label ?? node.id;
      return { node, tone: goal ? 'goal' : 'label', title, tip: `${title} · the agent's own box; it opens nothing` };
    }
    const missing = (): ResolvedNode => ({
      node,
      tone: 'broken',
      title: node.label ?? `Missing ${KIND_WORD[ref.kind]}`,
      sub: `${KIND_WORD[ref.kind]} not found`,
      tip: `This box points to a ${KIND_WORD[ref.kind]} that is not in this project (${ref.id})`,
    });
    const pick = `${ref.kind}:${ref.id}`;
    if (ref.kind === 'task') {
      const item = items.get(ref.id);
      if (!item) return missing();
      const tone = taskTone(item, items);
      const word = tone === 'waiting' ? 'waits on unfinished work' : TONE_WORD[tone]!;
      const stage = item.stageId ? src.stageNames?.get(item.stageId) : undefined;
      const sub = ['task', stage, word].filter(Boolean).join(' · ');
      return { node, tone, title: item.title, sub, tip: `${item.title} · ${word} · click to open`, open: ref, pick };
    }
    if (ref.kind === 'decision') {
      const dec = decisions.get(ref.id);
      if (!dec) return missing();
      const waiting = dec.status === 'open';
      const word = waiting ? 'waits on you' : dec.status === 'decided' ? 'answered' : dec.status;
      return {
        node,
        tone: waiting ? 'waiting' : 'done',
        title: dec.title,
        sub: `decision · ${word}`,
        tip: `${dec.title} · ${word} · click to open`,
        open: ref,
        pick,
      };
    }
    if (ref.kind === 'report') {
      const doc = docs.get(ref.id);
      if (!doc) return missing();
      return {
        node,
        tone: 'report',
        title: doc.title,
        sub: `report · ${doc.folder}`,
        tip: `${doc.title} · click to open`,
        open: ref,
        pick,
      };
    }
    const file = files.get(ref.id);
    if (!file) return missing();
    return { node, tone: 'file', title: file.name, sub: 'file', tip: `${file.name} · click to open`, open: ref, pick };
  });
}

/* ------------------------------------------------------------------------------------------------
 * Layout: the agent's x/y when given; otherwise a layered layout (columns by the longest path in)
 * ---------------------------------------------------------------------------------------------- */

export const BOARD_NODE_W = 240;
export const BOARD_NODE_H = 44;
/** Column and row steps of the layered layout. */
export const BOARD_COL_STEP = 300;
export const BOARD_ROW_STEP = 76;
/** Room above the boxes for the board's heading line. */
export const BOARD_TOP = 40;
/** Room around the drawing. */
const EDGE_ROOM = 24;

export interface BoardBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BoardLayout {
  width: number;
  height: number;
  boxes: Map<string, BoardBox>;
}

/**
 * Columns by the longest path from a box with no line in (lines that close a loop are ignored),
 * rows inside a column by the average row of the boxes they come from, then by group. Boxes the
 * agent placed keep their place; the rest are laid out below them, so nothing overlaps.
 */
export function layoutBoard(board: Board): BoardLayout {
  const boxes = new Map<string, BoardBox>();
  const placed = board.nodes.filter((n) => n.x !== undefined && n.y !== undefined);
  const free = board.nodes.filter((n) => n.x === undefined || n.y === undefined);

  let fixedBottom = 0;
  for (const n of placed) {
    boxes.set(n.id, { x: n.x!, y: BOARD_TOP + n.y!, w: BOARD_NODE_W, h: BOARD_NODE_H });
    fixedBottom = Math.max(fixedBottom, BOARD_TOP + n.y! + BOARD_NODE_H);
  }

  if (free.length > 0) {
    const ids = new Set(free.map((n) => n.id));
    const order = new Map(free.map((n, i) => [n.id, i]));
    const outs = new Map<string, string[]>();
    for (const e of board.edges) {
      if (!ids.has(e.from) || !ids.has(e.to)) continue;
      const l = outs.get(e.from);
      if (l) l.push(e.to);
      else outs.set(e.from, [e.to]);
    }
    // Lines that close a loop: found by a walk in the agent's order, left out of the ranking
    const state = new Map<string, 1 | 2>();
    const back = new Set<string>();
    const walk = (start: string) => {
      const stack: Array<{ id: string; i: number }> = [{ id: start, i: 0 }];
      state.set(start, 1);
      while (stack.length > 0) {
        const top = stack[stack.length - 1]!;
        const next = (outs.get(top.id) ?? [])[top.i];
        if (next === undefined) {
          state.set(top.id, 2);
          stack.pop();
          continue;
        }
        top.i += 1;
        const s = state.get(next);
        if (s === 1) back.add(`${top.id}>${next}`);
        else if (s === undefined) {
          state.set(next, 1);
          stack.push({ id: next, i: 0 });
        }
      }
    };
    for (const n of free) if (!state.has(n.id)) walk(n.id);

    const ins = new Map<string, string[]>();
    for (const [from, tos] of outs) {
      for (const to of tos) {
        if (back.has(`${from}>${to}`)) continue;
        const l = ins.get(to);
        if (l) l.push(from);
        else ins.set(to, [from]);
      }
    }
    // Longest path in, by a topological pass (the loop-free lines only)
    const col = new Map<string, number>();
    const indeg = new Map(free.map((n) => [n.id, (ins.get(n.id) ?? []).length]));
    const queue = free.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
    for (const id of queue) col.set(id, 0);
    while (queue.length > 0) {
      const id = queue.shift()!;
      for (const to of outs.get(id) ?? []) {
        if (back.has(`${id}>${to}`)) continue;
        col.set(to, Math.max(col.get(to) ?? 0, (col.get(id) ?? 0) + 1));
        indeg.set(to, indeg.get(to)! - 1);
        if (indeg.get(to) === 0) queue.push(to);
      }
    }
    const columns: string[][] = [];
    for (const n of free) {
      const c = col.get(n.id) ?? 0;
      (columns[c] ??= []).push(n.id);
    }
    const row = new Map<string, number>();
    const group = new Map(free.map((n) => [n.id, n.group ?? '']));
    for (const ids2 of columns) {
      if (!ids2) continue;
      const weight = (id: string) => {
        const ps = (ins.get(id) ?? []).filter((p) => row.has(p));
        return ps.length > 0 ? ps.reduce((s, p) => s + row.get(p)!, 0) / ps.length : order.get(id)!;
      };
      ids2.sort(
        (a, b) => group.get(a)!.localeCompare(group.get(b)!) || weight(a) - weight(b) || order.get(a)! - order.get(b)!,
      );
      ids2.forEach((id, r) => row.set(id, r));
    }
    const top = placed.length > 0 ? fixedBottom + BOARD_ROW_STEP - BOARD_NODE_H : BOARD_TOP;
    const down = board.direction === 'down';
    columns.forEach((ids2, c) => {
      ids2?.forEach((id, r) => {
        const x = down ? r * BOARD_COL_STEP : c * BOARD_COL_STEP;
        const y = top + (down ? c : r) * BOARD_ROW_STEP;
        boxes.set(id, { x, y, w: BOARD_NODE_W, h: BOARD_NODE_H });
      });
    });
  }

  let width = 0;
  let height = 0;
  for (const b of boxes.values()) {
    width = Math.max(width, b.x + b.w);
    height = Math.max(height, b.y + b.h);
  }
  return { width: width + EDGE_ROOM, height: height + EDGE_ROOM, boxes };
}

/** Half the empty strip between two rows, and half the gap between two columns. */
const STRIP = (BOARD_ROW_STEP - BOARD_NODE_H) / 2;
const LANE = (BOARD_COL_STEP - BOARD_NODE_W) / 2;
const BEND = 6;

/** A line that skips a column runs along the strip between rows, so it never passes under a box. */
function skips(a: BoardBox, b: BoardBox, direction: 'right' | 'down'): boolean {
  return direction === 'right' && b.x - (a.x + a.w) > BOARD_COL_STEP - BOARD_NODE_W + 1;
}
function stripY(a: BoardBox, b: BoardBox): number {
  return a.y < b.y ? b.y - STRIP : b.y + b.h + STRIP;
}

/** A line from the side of one box to the side of the next, as a curve. */
export function boardEdgePath(a: BoardBox, b: BoardBox, direction: 'right' | 'down'): string {
  if (direction === 'down' && Math.abs(a.x - b.x) < a.w) {
    const x1 = a.x + a.w / 2;
    const y1 = b.y >= a.y ? a.y + a.h : a.y;
    const x2 = b.x + b.w / 2;
    const y2 = b.y >= a.y ? b.y - 2 : b.y + b.h + 2;
    const dy = Math.max(14, Math.abs(y2 - y1) / 2) * Math.sign(y2 - y1 || 1);
    return `M${x1},${y1} C${x1},${y1 + dy} ${x2},${y2 - dy} ${x2},${y2}`;
  }
  const forward = b.x >= a.x + a.w;
  const x1 = forward ? a.x + a.w : a.x;
  const y1 = a.y + a.h / 2;
  const x2 = forward ? b.x - 2 : b.x + b.w + 2;
  const y2 = b.y + b.h / 2;
  if (!forward) {
    // Backwards: out of the left side and into the right side, bowed below
    const bow = Math.max(a.h, Math.abs(x1 - x2) / 4);
    return `M${x1},${y1} C${x1 - bow},${y1 + bow} ${x2 + bow},${y2 + bow} ${x2},${y2}`;
  }
  if (skips(a, b, direction)) {
    const ys = stripY(a, b);
    const g1 = x1 + LANE;
    const g2 = b.x - LANE;
    const d1 = Math.sign(ys - y1) || 1;
    const d2 = Math.sign(y2 - ys) || 1;
    return [
      `M${x1},${y1}`,
      `H${g1 - BEND}`,
      `Q${g1},${y1} ${g1},${y1 + d1 * BEND}`,
      `V${ys - d1 * BEND}`,
      `Q${g1},${ys} ${g1 + BEND},${ys}`,
      `H${g2 - BEND}`,
      `Q${g2},${ys} ${g2},${ys + d2 * BEND}`,
      `V${y2 - d2 * BEND}`,
      `Q${g2},${y2} ${g2 + BEND},${y2}`,
      `H${x2}`,
    ].join(' ');
  }
  const dx = Math.max(14, Math.abs(x2 - x1) / 2);
  return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
}

/** Where a line's words sit: halfway along it (on the strip for a line that skips columns). */
export function boardEdgeMid(a: BoardBox, b: BoardBox, direction: 'right' | 'down' = 'right'): { x: number; y: number } {
  if (b.x >= a.x + a.w && skips(a, b, direction)) return { x: (a.x + a.w + b.x) / 2, y: stripY(a, b) };
  return { x: (a.x + a.w / 2 + b.x + b.w / 2) / 2, y: (a.y + a.h / 2 + b.y + b.h / 2) / 2 };
}
