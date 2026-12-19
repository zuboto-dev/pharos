import { parseAgentIdentity, parseRecipientTargets } from '@pharos/schema';
import { personKind } from '../../../../lib/people';
import type { MapData, MapDecision, MapItem } from '../../types';

/**
 * The People view's data and places, worked out from the project's own tasks, notes and
 * decisions. Archived tasks (and the notes on them) are left out here, whatever the List view's
 * archive toggle says.
 *
 *   hub      the owner (always) and everyone named on a task: assignee, who claimed it, who
 *            created it, and the author or addressee of a note on it. One hub per agent family
 *            ("Claude Opus" and "claude" are one), one per other name; "all" is no one.
 *   holds    a task belongs to its assignee; without one, to whoever claimed it.
 *   counts   in progress, open (blocked counted with open), done.
 *   asked    tasks the owner created that a hub holds.
 *   waiting  a note with an addressee and not resolved, counted by direction (author → addressee).
 */

export const OWNER = 'owner';

export interface Hub {
  key: string;
  /** Shown name: "You" for the owner. */
  name: string;
  /** A stored name, for the person mark. */
  raw: string;
  agent: boolean;
  /** Tasks it holds that are not done: in progress first, then blocked, then open. */
  notDone: MapItem[];
  inProgress: number;
  open: number;
  done: number;
  /** Tasks the owner created that this hub holds. */
  askedByOwner: number;
}

export interface WaitingTask {
  item: MapItem;
  count: number;
  /** The first waiting note, which the panel scrolls to. */
  firstNoteId: string;
}

/** Notes waiting from one hub to another. */
export interface NoteFlow {
  from: string;
  to: string;
  count: number;
  tasks: WaitingTask[];
}

export interface PeopleModel {
  hubs: Hub[];
  flows: NoteFlow[];
  openDecisions: MapDecision[];
  decisionsAsked: number;
  answeredByOwner: number;
}

const FAMILY_NAME: Record<string, string> = { claude: 'Claude', gemini: 'Gemini', codex: 'Codex' };

/** The hub a stored name belongs to; null for no one ("all", empty). */
export function hubKeyOf(name: string | undefined): string | null {
  const n = (name ?? '').trim();
  if (!n) return null;
  const low = n.toLowerCase();
  if (low === 'all' || low === 'everyone') return null;
  const parsed = parseAgentIdentity(n);
  if (parsed.orchestrator) return parsed.baseHandle;
  const kind = personKind(n);
  if (kind === 'owner') return OWNER;
  if (kind === 'claude' || kind === 'gemini' || kind === 'codex') return kind;
  return low;
}

const STATUS_ORDER: Record<MapItem['status'], number> = { in_progress: 0, blocked: 1, open: 2, done: 3 };
export const byStatus = (a: MapItem, b: MapItem) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status];

export function holderOf(item: MapItem): string | null {
  return hubKeyOf(item.assignee) ?? hubKeyOf(item.claimedBy);
}

export function peopleModel(
  data: Pick<MapData, 'items' | 'decisions'>,
  workspaceAgentHandles?: ReadonlySet<string>,
): PeopleModel {
  const items = data.items.filter((i) => !i.archivedAt);
  const raws = new Map<string, string>([[OWNER, OWNER]]);
  const agentKeys = new Set<string>(workspaceAgentHandles ?? []);
  const note = (name: string | undefined, forceAgent = false) => {
    const key = hubKeyOf(name);
    if (!key) return;
    const trimmed = name!.trim();
    const parsed = parseAgentIdentity(trimmed);
    const kind = personKind(trimmed, forceAgent || agentKeys.has(key) ? 'agent' : undefined);
    if (key !== OWNER && (forceAgent || parsed.orchestrator || (kind !== 'owner' && kind !== 'person'))) {
      agentKeys.add(key);
    }
    const label = parsed.orchestrator ? parsed.groupDisplayName : parsed.groupDisplayName || trimmed;
    const existing = raws.get(key);
    if (!existing || (existing === existing.toLowerCase() && label !== label.toLowerCase())) {
      raws.set(key, label);
    }
  };
  for (const i of items) {
    note(i.assignee);
    note(i.claimedBy, true);
    note(i.createdBy);
    for (const c of i.comments ?? []) {
      note(c.author);
      for (const target of parseRecipientTargets(c.to)) {
        note(target);
      }
    }
  }

  const hubs: Hub[] = [...raws.entries()].map(([key, raw]) => {
    const held = items.filter((i) => holderOf(i) === key);
    const kind = personKind(raw);
    return {
      key,
      raw,
      name: key === OWNER ? 'You' : (FAMILY_NAME[key] ?? raw),
      agent: key !== OWNER && (agentKeys.has(key) || (kind !== 'owner' && kind !== 'person')),
      notDone: held.filter((i) => i.status !== 'done').sort(byStatus),
      inProgress: held.filter((i) => i.status === 'in_progress').length,
      open: held.filter((i) => i.status === 'open' || i.status === 'blocked').length,
      done: held.filter((i) => i.status === 'done').length,
      askedByOwner: held.filter((i) => hubKeyOf(i.createdBy) === OWNER).length,
    };
  });
  const size = (h: Hub) => h.notDone.length + h.done;
  hubs.sort((a, b) => (a.key === OWNER ? -1 : b.key === OWNER ? 1 : size(b) - size(a) || a.name.localeCompare(b.name)));

  const flowsByKey = new Map<string, NoteFlow>();
  for (const i of items) {
    for (const c of i.comments ?? []) {
      if (c.resolvedAt) continue;
      const from = hubKeyOf(c.author);
      if (!from) continue;
      const seenTargets = new Set<string>();
      for (const target of parseRecipientTargets(c.to)) {
        const to = hubKeyOf(target);
        if (!to || from === to || seenTargets.has(to)) continue;
        seenTargets.add(to);
        const k = `${from}>${to}`;
        let flow = flowsByKey.get(k);
        if (!flow) flowsByKey.set(k, (flow = { from, to, count: 0, tasks: [] }));
        flow.count += 1;
        const t = flow.tasks.find((x) => x.item.id === i.id);
        if (t) t.count += 1;
        else flow.tasks.push({ item: i, count: 1, firstNoteId: c.id });
      }
    }
  }
  const flows = [...flowsByKey.values()].sort((a, b) => b.count - a.count || a.from.localeCompare(b.from));
  for (const f of flows) f.tasks.sort((a, b) => a.item.title.localeCompare(b.item.title));

  return {
    hubs,
    flows,
    openDecisions: data.decisions.filter((d) => d.status === 'open'),
    decisionsAsked: data.decisions.length,
    answeredByOwner: data.decisions.filter((d) => d.decidedBy === 'owner').length,
  };
}

// ---------------------------------------------------------------------------------------------
// Places on the plane
// ---------------------------------------------------------------------------------------------

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const HUB_W = 250;
export const HUB_H = 120;
export const ROW_H = 24;
const ROW_STEP = 27;
const HEAD_H = 20;
const CENTER_W = 420;
const COL_GAP = 96;
const WIRE_DROP = 96;
const ROWS_MAX = 10;
const OWNER_ROWS_MAX = 8;
const LEGEND_GAP = 28;

export interface RowPlace {
  /** `task:<hub>:<id>` in a hub's list, `note:<from>><to>:<id>` in a flow. */
  key: string;
  item: MapItem;
  box: Box;
  /** "2 notes" in a flow, the phase otherwise (filled in by the view). */
  count?: number;
  firstNoteId?: string;
  /** A note waiting on the owner points here. */
  waitsOnOwner?: number;
}

export interface Heading {
  key: string;
  text: string;
  box: Box;
  flow?: NoteFlow;
}

export interface Wire {
  key: string;
  kind: 'asked' | 'notes' | 'owner';
  d: string;
  label?: string;
  labelAt?: { x: number; y: number };
}

export interface PeopleLayout {
  width: number;
  height: number;
  hubs: Array<{ hub: Hub; box: Box; side: 'center' | 'left' | 'right' }>;
  rows: RowPlace[];
  headings: Heading[];
  /** "+ 3 more" under a list that was cut. */
  more: Array<{ key: string; text: string; box: Box }>;
  wires: Wire[];
  legendY: number;
}

const curve = (x1: number, y1: number, x2: number, y2: number) => {
  const mx = (x1 + x2) / 2;
  return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
};
/** Down from a hub's side to the top of another. */
const drop = (x1: number, y1: number, x2: number, y2: number) => `M${x1},${y1} C${x2},${y1} ${x2},${y1} ${x2},${y2}`;

export function computePeopleLayout(model: PeopleModel): PeopleLayout {
  const owner = model.hubs.find((h) => h.key === OWNER)!;
  const others = model.hubs.filter((h) => h.key !== OWNER);
  const left = others.filter((_, n) => n % 2 === 0);
  const right = others.filter((_, n) => n % 2 === 1);
  const leftW = left.length * (HUB_W + COL_GAP);
  const cx = leftW; // the centre column's left edge
  const width = leftW + CENTER_W + right.length * (HUB_W + COL_GAP);

  const rows: RowPlace[] = [];
  const headings: Heading[] = [];
  const more: PeopleLayout['more'] = [];
  const wires: Wire[] = [];
  const placed: PeopleLayout['hubs'] = [];
  const hubBox = new Map<string, Box>();

  // The owner: on top in the middle, its own tasks below, then any task a note waits on it for
  const ownerBox = { x: cx + (CENTER_W - HUB_W) / 2, y: 0, w: HUB_W, h: HUB_H };
  placed.push({ hub: owner, box: ownerBox, side: 'center' });
  hubBox.set(OWNER, ownerBox);
  const toOwner = model.flows.filter((f) => f.to === OWNER);
  const waitingOnOwner = new Map<string, number>();
  for (const f of toOwner) for (const t of f.tasks) waitingOnOwner.set(t.item.id, (waitingOnOwner.get(t.item.id) ?? 0) + t.count);
  const ownerList = [...owner.notDone];
  for (const f of toOwner)
    for (const t of f.tasks) if (!ownerList.some((i) => i.id === t.item.id)) ownerList.push(t.item);
  // Tasks a note waits on are never cut off
  const ownerShown = ownerList.filter((i, n) => n < OWNER_ROWS_MAX || waitingOnOwner.has(i.id));
  let y = ownerBox.y + HUB_H + 12;
  for (const item of ownerShown) {
    rows.push({ key: `task:${OWNER}:${item.id}`, item, box: { x: ownerBox.x, y, w: HUB_W, h: ROW_H }, waitsOnOwner: waitingOnOwner.get(item.id) });
    y += ROW_STEP;
  }
  if (ownerList.length > ownerShown.length) {
    more.push({ key: 'more:owner', text: `+ ${ownerList.length - ownerShown.length} more not done`, box: { x: ownerBox.x, y, w: HUB_W, h: ROW_H } });
    y += ROW_STEP;
  }
  const top = Math.max(ownerBox.y + HUB_H + WIRE_DROP, y + 24);

  // The others in columns, left and right of the middle, nearest first
  let bottom = y;
  const column = (hub: Hub, x: number, side: 'left' | 'right') => {
    const box = { x, y: top, w: HUB_W, h: HUB_H };
    placed.push({ hub, box, side });
    hubBox.set(hub.key, box);
    let ry = top + HUB_H + 12;
    if (hub.notDone.length > 0) {
      headings.push({ key: `holds:${hub.key}`, text: 'Holds, not done', box: { x, y: ry, w: HUB_W, h: HEAD_H } });
      ry += HEAD_H;
    }
    for (const item of hub.notDone.slice(0, ROWS_MAX)) {
      rows.push({ key: `task:${hub.key}:${item.id}`, item, box: { x, y: ry, w: HUB_W, h: ROW_H } });
      ry += ROW_STEP;
    }
    if (hub.notDone.length > ROWS_MAX) {
      more.push({ key: `more:${hub.key}`, text: `+ ${hub.notDone.length - ROWS_MAX} more not done`, box: { x, y: ry, w: HUB_W, h: ROW_H } });
      ry += ROW_STEP;
    }
    bottom = Math.max(bottom, ry);
  };
  left.forEach((hub, n) => column(hub, cx - (n + 1) * (HUB_W + COL_GAP), 'left'));
  right.forEach((hub, n) => column(hub, cx + CENTER_W + COL_GAP + n * (HUB_W + COL_GAP), 'right'));

  // Notes waiting between two others: one list per direction in the middle
  let fy = top;
  const nameOf = (key: string) => model.hubs.find((h) => h.key === key)?.name ?? key;
  for (const flow of model.flows.filter((f) => f.from !== OWNER && f.to !== OWNER)) {
    const head = { x: cx, y: fy, w: CENTER_W, h: HEAD_H };
    headings.push({
      key: `flow:${flow.from}>${flow.to}`,
      text: `Notes from ${nameOf(flow.from)} waiting for ${nameOf(flow.to)}`,
      box: head,
      flow,
    });
    let ry = fy + HEAD_H;
    for (const t of flow.tasks.slice(0, ROWS_MAX)) {
      rows.push({
        key: `note:${flow.from}>${flow.to}:${t.item.id}`,
        item: t.item,
        box: { x: cx, y: ry, w: CENTER_W, h: ROW_H },
        count: t.count,
        firstNoteId: t.firstNoteId,
      });
      ry += ROW_STEP;
    }
    if (flow.tasks.length > ROWS_MAX) {
      more.push({ key: `more:${flow.from}>${flow.to}`, text: `+ ${flow.tasks.length - ROWS_MAX} more tasks`, box: { x: cx, y: ry, w: CENTER_W, h: ROW_H } });
      ry += ROW_STEP;
    }
    const mid = (fy + ry) / 2;
    const fromBox = hubBox.get(flow.from);
    const toBox = hubBox.get(flow.to);
    if (fromBox && toBox) {
      const edge = (b: Box) => (b.x < cx ? { hub: b.x + b.w, list: cx } : { hub: b.x, list: cx + CENTER_W });
      const a = edge(fromBox);
      const b = edge(toBox);
      // The count sits on the writer's side
      wires.push({
        key: `in:${flow.from}>${flow.to}`,
        kind: 'notes',
        d: curve(a.hub, fromBox.y + HUB_H / 2, a.list, mid),
        label: `${flow.count} waiting`,
        labelAt: { x: (a.hub + a.list) / 2, y: (fromBox.y + HUB_H / 2 + mid) / 2 },
      });
      wires.push({ key: `out:${flow.from}>${flow.to}`, kind: 'notes', d: curve(b.list, mid, b.hub, toBox.y + HUB_H / 2) });
    }
    fy = ry + 24;
  }
  bottom = Math.max(bottom, fy);

  // The owner's lines: what it asked of each, and its own notes waiting on each
  for (const p of placed) {
    if (p.hub.key === OWNER) continue;
    const fromOwner = model.flows.find((f) => f.from === OWNER && f.to === p.hub.key);
    const asked = p.hub.askedByOwner;
    if (!asked && !fromOwner) continue;
    const onLeft = p.side === 'left';
    const x1 = onLeft ? ownerBox.x : ownerBox.x + HUB_W;
    const y1 = ownerBox.y + HUB_H / 2;
    const x2 = p.box.x + HUB_W / 2;
    const parts = [asked ? `you asked for ${asked} of its tasks` : '', fromOwner ? `${fromOwner.count} of your notes wait on it` : '']
      .filter(Boolean)
      .join(' · ');
    wires.push({
      key: `asked:${p.hub.key}`,
      kind: 'asked',
      d: drop(x1, y1, x2, p.box.y),
      label: parts,
      labelAt: { x: (x1 + x2) / 2, y: (y1 + p.box.y) / 2 },
    });
  }

  // Notes waiting on the owner: from their writer to the task they are on
  for (const flow of toOwner) {
    const fromBox = hubBox.get(flow.from);
    if (!fromBox) continue;
    flow.tasks.forEach((t, n) => {
      const row = rows.find((r) => r.key === `task:${OWNER}:${t.item.id}`);
      if (!row) return;
      const fromLeft = fromBox.x < ownerBox.x;
      const x1 = fromLeft ? fromBox.x + HUB_W : fromBox.x;
      const y1 = fromBox.y + 22;
      const x2 = fromLeft ? row.box.x : row.box.x + row.box.w;
      const y2 = row.box.y + ROW_H / 2;
      wires.push({
        key: `owner:${flow.from}:${t.item.id}`,
        kind: 'owner',
        d: curve(x1, y1, x2, y2),
        label: n === 0 ? `${flow.count} ${flow.count === 1 ? 'note waits' : 'notes wait'} on you` : undefined,
        labelAt: n === 0 ? { x: (x1 + x2) / 2, y: (y1 + y2) / 2 + 10 } : undefined,
      });
    });
  }

  const legendY = bottom + LEGEND_GAP;
  return { width: Math.max(width, CENTER_W), height: legendY + HEAD_H, hubs: placed, rows, headings, more, wires, legendY };
}
