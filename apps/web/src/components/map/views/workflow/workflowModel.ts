import { computeConnections, parseAgentIdentity, parseRecipientTargets } from '@pharos/schema';
import { isTaskStuck } from '../../../../lib/counts';
import { personKind } from '../../../../lib/people';
import { isMergeDecision, isMergeReport } from '../../availability';
import type { MapData, MapDecision, MapDocument, MapItem } from '../../types';

/**
 * The Workflow view's data: the eleven steps a piece of software work takes, from the owner's
 * note to the task marked done, each with its count and its things worked out from the project's
 * own data (the counting rules of the map-views study). Archived tasks and reports are left out
 * here, whatever the List view's archive toggle says. Two steps happen in Git only (the branch, the
 * join into main): Pharos has no record of them, so they carry no count and no things.
 *
 *   1  You write a note or answer   decisions the owner answered in person
 *   2  To-do list                   notes on tasks, addressed to an agent, not resolved
 *   3  Agent reads                  open tasks for an agent that wait on nothing
 *   4  Takes a task                 tasks in progress
 *   5  Branch                       no record
 *   6  Report                       merge reports ("Ready to merge", "Merge review", "Merged")
 *   7  Wording check                reports the wording check flagged
 *   8  Asks to merge                decisions whose title starts with "Merge"
 *   9  You answer                   those still waiting on the owner
 *  10  Joins main                   no record
 *  11  Done                         tasks done
 */

export type StepKind = 'person' | 'agent' | 'program';

export interface TaskRow {
  item: MapItem;
  /** Step 2: how many notes to an agent wait on this task, and the first one (the panel goes to it). */
  notes?: number;
  firstNoteId?: string;
}

export interface WorkflowStep {
  n: number;
  /** Short name, for the strip of steps and the crumb in the bar. */
  short: string;
  /** What happens, in a sentence. */
  title: string;
  kind: StepKind;
  /** Who does it: "You · person", "Pharos · program (no AI)", "Claude, Gemini · agent (AI)". */
  who: string;
  /** Null: Pharos has no record of this step. */
  count: number | null;
  countText: string | null;
  decisions: MapDecision[];
  reports: MapDocument[];
  tasks: TaskRow[];
}

export interface WorkflowModel {
  steps: WorkflowStep[];
  /** Open decisions that do not ask to merge: they wait on the owner too. */
  otherWaiting: MapDecision[];
}

const FAMILY_NAME: Record<string, string> = { claude: 'Claude', gemini: 'Gemini', codex: 'Codex' };

/** An agent's name (Claude, Gemini, Codex, orchestrator, or any known agent handle in the project). */
export function isAgentName(
  name: string | undefined,
  knownAgentHandles?: ReadonlySet<string>,
): boolean {
  const n = (name ?? '').trim();
  if (!n || /^(all|everyone|owner|you)$/i.test(n)) return false;
  const parsed = parseAgentIdentity(n);
  if (parsed.orchestrator) return true;
  if (knownAgentHandles && parsed.baseHandle && knownAgentHandles.has(parsed.baseHandle)) {
    return true;
  }
  const kind = personKind(n);
  return kind !== 'owner' && kind !== 'person';
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const STATUS_ORDER: Record<MapItem['status'], number> = { in_progress: 0, blocked: 1, open: 2, done: 3 };
const byTitle = (a: { title: string }, b: { title: string }) => a.title.localeCompare(b.title);
const newestFirst = (a: { updatedAt: string }, b: { updatedAt: string }) => b.updatedAt.localeCompare(a.updatedAt);
const uniq = <T extends { id: string }>(xs: T[]) => [...new Map(xs.map((x) => [x.id, x])).values()];

export function workflowModel(
  data: MapData,
  workspaceAgentHandles?: ReadonlySet<string>,
): WorkflowModel {
  const items = data.items.filter((i) => !i.archivedAt);
  const documents = data.documents.filter((d) => !d.archivedAt);
  const decisions = data.decisions;
  const byId = new Map(items.map((i) => [i.id, i]));
  const itemById = byId as ReadonlyMap<string, MapItem>;
  const docById = new Map(documents.map((d) => [d.id, d]));
  const decById = new Map(decisions.map((d) => [d.id, d]));
  const input = { stages: data.stages, items, documents, decisions, files: data.files };

  // Collect orchestrator/claimant handles in this project so custom orchestrators (e.g. atlas:claude#7)
  // keep agent recognition for addressed notes (@atlas) and deduplicated "who" labels.
  const knownAgentHandles = new Set<string>(workspaceAgentHandles ?? []);
  for (const i of items) {
    if (i.claimedBy && !/^(owner|you|all|everyone)$/i.test(i.claimedBy.trim())) {
      const h = parseAgentIdentity(i.claimedBy).baseHandle;
      if (h) knownAgentHandles.add(h);
    }
    for (const raw of [i.assignee, i.createdBy]) {
      if (!raw || !isAgentName(raw)) continue;
      const h = parseAgentIdentity(raw).baseHandle;
      if (h) knownAgentHandles.add(h);
    }
  }

  // The agents named on this project's tasks, for the "who" line (deduped case-insensitively by family/handle)
  const familyLabels = new Map<string, string>();
  for (const i of items) {
    for (const name of [i.assignee, i.claimedBy]) {
      if (!isAgentName(name, knownAgentHandles)) continue;
      const parsed = parseAgentIdentity(name!);
      const kind = personKind(name!);
      const key =
        parsed.orchestrator
          ? parsed.baseHandle
          : kind === 'claude' || kind === 'gemini' || kind === 'codex'
            ? kind
            : parsed.baseHandle;
      const shown =
        parsed.orchestrator
          ? parsed.groupDisplayName
          : (FAMILY_NAME[kind] ?? parsed.groupDisplayName);
      if (!key) continue;
      const existing = familyLabels.get(key);
      if (!existing || (existing === existing.toLowerCase() && shown !== shown.toLowerCase())) {
        familyLabels.set(key, shown);
      }
    }
  }
  const families = [...familyLabels.values()];
  const agentWho = families.length > 0 ? `${families.join(', ')} · agent (AI)` : 'Agent (AI)';
  const who: Record<StepKind | 'git', string> = {
    person: 'You · person',
    agent: agentWho,
    program: 'Pharos · program (no AI)',
    git: 'Git · program (no AI)',
  };

  /** The reports and tasks behind decisions, or the decisions and tasks behind reports. */
  const linked = (targets: { kind: 'decision' | 'report'; id: string }[]) => {
    const reports: MapDocument[] = [];
    const tasks: MapItem[] = [];
    const decs: MapDecision[] = [];
    for (const t of targets) {
      const c = computeConnections(input, t);
      for (const r of c.reports) if (docById.has(r.id)) reports.push(docById.get(r.id)!);
      for (const x of c.tasks) if (byId.has(x.id)) tasks.push(byId.get(x.id)!);
      for (const d of c.decisions) if (decById.has(d.id)) decs.push(decById.get(d.id)!);
    }
    return { reports: uniq(reports), tasks: uniq(tasks).sort(byTask), decisions: uniq(decs) };
  };
  const byTask = (a: MapItem, b: MapItem) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || byTitle(a, b);
  const rows = (xs: MapItem[]) => xs.map((item) => ({ item }));
  const decisionOrder = (a: MapDecision, b: MapDecision) =>
    Number(b.status === 'open') - Number(a.status === 'open') || newestFirst(a, b);

  // 1: answered by the owner in person
  const answered = decisions.filter((d) => d.decidedBy === 'owner').sort(newestFirst);
  // 2: notes on tasks addressed to an agent, not resolved
  const noteRows: TaskRow[] = [];
  let notes = 0;
  for (const i of items) {
    const waiting = (i.comments ?? []).filter(
      (c) =>
        !c.resolvedAt &&
        parseRecipientTargets(c.to).some((t) => isAgentName(t, knownAgentHandles)),
    );
    if (waiting.length === 0) continue;
    notes += waiting.length;
    noteRows.push({ item: i, notes: waiting.length, firstNoteId: waiting[0]!.id });
  }
  noteRows.sort((a, b) => b.notes! - a.notes! || byTitle(a.item, b.item));
  // 3: open, waits on nothing, for an agent
  const ready = items
    .filter((i) => i.status === 'open' && !isTaskStuck(i, itemById) && isAgentName(i.assignee, knownAgentHandles))
    .sort(byTitle);
  // 4: in progress
  const inProgress = items.filter((i) => i.status === 'in_progress').sort(byTitle);
  // 6: merge reports, with the decisions they back and the tasks that point to them
  const mergeReports = documents.filter(isMergeReport).sort(newestFirst);
  const fromReports = linked(mergeReports.map((d) => ({ kind: 'report', id: d.id })));
  // 7: flagged by the wording check
  const flagged = documents.filter((d) => (d.qualityWarnings ?? []).length > 0).sort(newestFirst);
  // 8 and 9: merge questions, and those still waiting, with their reports and tasks
  const mergeDecisions = decisions.filter(isMergeDecision).sort(decisionOrder);
  const fromDecisions = linked(mergeDecisions.map((d) => ({ kind: 'decision', id: d.id })));
  const mergeWaiting = mergeDecisions.filter((d) => d.status === 'open');
  const fromWaiting = linked(mergeWaiting.map((d) => ({ kind: 'decision', id: d.id })));
  // 11: done, the latest first
  const done = items
    .filter((i) => i.status === 'done')
    .sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? '') || byTitle(a, b));

  const none = { decisions: [], reports: [], tasks: [] };
  const step = (
    n: number,
    short: string,
    title: string,
    kind: StepKind,
    whoLine: string,
    count: number | null,
    countText: string | null,
    things: Pick<WorkflowStep, 'decisions' | 'reports' | 'tasks'>,
  ): WorkflowStep => ({ n, short, title, kind, who: whoLine, count, countText, ...things });

  const steps: WorkflowStep[] = [
    step(1, 'You write a note', 'You write a note or answer a decision', 'person', who.person, answered.length,
      `${answered.length} answered by you`, { ...none, decisions: answered }),
    step(2, 'To-do list', "Puts it on the agent's to-do list", 'program', who.program, notes,
      `${plural(notes, 'note', 'notes')} to an agent`, { ...none, tasks: noteRows }),
    step(3, 'Agent reads', 'Reads its to-do list and the project', 'agent', who.agent, ready.length,
      `${plural(ready.length, 'ready task', 'ready tasks')}`, { ...none, tasks: rows(ready) }),
    step(4, 'Takes a task', 'Takes one task', 'agent', who.agent, inProgress.length,
      `${inProgress.length} in progress`, { ...none, tasks: rows(inProgress) }),
    step(5, 'Branch', 'Keeps the work on its own branch', 'program', who.git, null, null, none),
    step(6, 'Report', 'Posts progress and a report', 'agent', who.agent, mergeReports.length,
      `${plural(mergeReports.length, 'merge report', 'merge reports')}`,
      { decisions: fromReports.decisions.sort(decisionOrder), reports: mergeReports, tasks: rows(fromReports.tasks) }),
    step(7, 'Wording check', "Checks the report's wording", 'program', who.program, flagged.length,
      `${plural(flagged.length, 'report', 'reports')} flagged`, { ...none, reports: flagged }),
    step(8, 'Asks to merge', 'Asks you to merge', 'agent', who.agent, mergeDecisions.length,
      `${plural(mergeDecisions.length, 'decision', 'decisions')}`,
      { decisions: mergeDecisions, reports: fromDecisions.reports, tasks: rows(fromDecisions.tasks) }),
    step(9, 'You answer', 'Reads the report and answers', 'person', who.person, mergeWaiting.length,
      `${plural(mergeWaiting.length, 'merge waits', 'merges wait')} on you`,
      { decisions: mergeWaiting, reports: fromWaiting.reports, tasks: rows(fromWaiting.tasks) }),
    step(10, 'Joins main', 'Joins the branch into main', 'program', who.git, null, null, none),
    step(11, 'Done', 'Marks the task done, with results', 'agent', who.agent, done.length,
      `${done.length} done`, { ...none, tasks: rows(done) }),
  ];

  return {
    steps,
    otherWaiting: decisions.filter((d) => d.status === 'open' && !isMergeDecision(d)).sort(newestFirst),
  };
}

/** The things of a step under one finder key each ("task:…", "report:…", "decision:…"). */
export function stepKeys(s: WorkflowStep): string[] {
  return [
    ...s.decisions.map((d) => `decision:${d.id}`),
    ...s.reports.map((d) => `report:${d.id}`),
    ...s.tasks.map((t) => `task:${t.item.id}`),
  ];
}

/* ------------------------------------------------------------------------------------------------
 * Places on the plane.
 * ---------------------------------------------------------------------------------------------- */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Sizes of the drawing, in plane pixels. */
export const WF = {
  boxW: 180,
  boxH: 124,
  gapX: 36,
  headH: 28,
  /** Between the two lines of steps: the turn down and the "Ask for changes" loop. */
  gapY: 112,
  /** Below the second line: the wording loop and its label, then the legend. */
  loopDrop: 28,
  legendGap: 72,
  /** Opened step. */
  chipW: 116,
  chipH: 28,
  chipGap: 8,
  openBoxW: 220,
  pileX: 260,
  pileW: 300,
  pileGap: 24,
  rowH: 28,
  rowGap: 4,
  /** Rows shown in a pile before "+ N more" (which shows the rest). */
  rowsMax: 12,
} as const;

export interface Wire {
  key: string;
  d: string;
  /** Loops back (dashed): asking for changes, fixing the wording. */
  back?: boolean;
  label?: string;
  labelAt?: { x: number; y: number };
}

export interface OverviewLayout {
  width: number;
  height: number;
  headings: { key: string; text: string; box: Box }[];
  boxes: Map<number, Box>;
  wires: Wire[];
  legendY: number;
}

/** Steps 1-5 on the first line ("Work reaches an agent"), 6-11 on the second ("Work comes back to you"). */
export function computeOverviewLayout(): OverviewLayout {
  const { boxW, boxH, gapX, headH, gapY, loopDrop, legendGap } = WF;
  const step = boxW + gapX;
  const y1 = headH;
  const y2 = y1 + boxH + gapY + headH;
  const boxes = new Map<number, Box>();
  for (let k = 0; k < 5; k++) boxes.set(k + 1, { x: k * step, y: y1, w: boxW, h: boxH });
  for (let k = 0; k < 6; k++) boxes.set(k + 6, { x: k * step, y: y2, w: boxW, h: boxH });
  const width = 6 * step - gapX;
  const b = (n: number) => boxes.get(n)!;
  const mid = (r: Box) => r.y + r.h / 2;
  const cx = (r: Box) => r.x + r.w / 2;

  const wires: Wire[] = [];
  for (const [from, to] of [
    [1, 2], [2, 3], [3, 4], [4, 5], [6, 7], [7, 8], [8, 9], [9, 10], [10, 11],
  ] as const) {
    wires.push({ key: `${from}>${to}`, d: `M${b(from).x + boxW},${mid(b(from))} H${b(to).x - 2}` });
  }
  // 5 → 6: down, back to the left, down into the second line
  const turnY = y1 + boxH + gapY / 3;
  // It comes down at the right of the second line's heading, clear of its words
  const downX = b(6).x + boxW - gapX;
  wires.push({ key: '5>6', d: `M${cx(b(5))},${y1 + boxH} V${turnY} H${downX} V${y2 - 2}` });
  // 9 → 5: the owner asks for changes, the work goes back to its branch
  const askY = y1 + boxH + (gapY * 2) / 3;
  const askX = b(5).x + boxW + gapX / 2;
  wires.push({
    key: '9>5',
    back: true,
    d: `M${cx(b(9))},${y2} V${askY} H${askX} V${mid(b(5))} H${b(5).x + boxW + 2}`,
    label: 'Ask for changes',
    labelAt: { x: (cx(b(9)) + askX) / 2, y: askY },
  });
  // 7 → 6: the wording is fixed and the report posted again
  const fixY = y2 + boxH + loopDrop;
  wires.push({
    key: '7>6',
    back: true,
    d: `M${cx(b(7))},${y2 + boxH} V${fixY} H${cx(b(6))} V${y2 + boxH + 2}`,
    label: 'fix the wording · at most 2 rounds',
    labelAt: { x: (cx(b(6)) + cx(b(7))) / 2, y: fixY },
  });

  const legendY = y2 + boxH + legendGap;
  return {
    width,
    height: legendY + headH,
    headings: [
      { key: 'reaches', text: 'Work reaches an agent', box: { x: 0, y: 0, w: width, h: headH } },
      { key: 'back', text: 'Work comes back to you', box: { x: 0, y: y2 - headH, w: width, h: headH } },
    ],
    boxes,
    wires,
    legendY,
  };
}

export type PileKind = 'decisions' | 'reports' | 'tasks';

export interface PileLayout {
  kind: PileKind;
  x: number;
  y: number;
  total: number;
  /** Rows drawn (a folded pile stops at `WF.rowsMax`). */
  shown: number;
  /** "+ N more" under the rows, when folded. */
  more: number;
  height: number;
}

export interface OpenLayout {
  width: number;
  height: number;
  chips: Map<number, Box>;
  box: Box;
  piles: PileLayout[];
}

/** An opened step: the strip of all steps on top, the step's box on the left, a pile per kind of thing. */
export function computeOpenLayout(s: WorkflowStep, unfolded: ReadonlySet<PileKind>): OpenLayout {
  const { chipW, chipH, chipGap, openBoxW, boxH, pileX, pileW, pileGap, rowH, rowGap, rowsMax, headH } = WF;
  const chips = new Map<number, Box>();
  for (let k = 0; k < 11; k++) chips.set(k + 1, { x: k * (chipW + chipGap), y: 0, w: chipW, h: chipH });
  const top = chipH + headH;
  const counts: Record<PileKind, number> = { decisions: s.decisions.length, reports: s.reports.length, tasks: s.tasks.length };
  const piles: PileLayout[] = [];
  for (const kind of ['decisions', 'reports', 'tasks'] as const) {
    const total = counts[kind];
    if (total === 0) continue;
    const shown = unfolded.has(kind) ? total : Math.min(total, rowsMax);
    const more = total - shown;
    const height = headH + shown * (rowH + rowGap) + (more > 0 ? rowH : 0);
    piles.push({ kind, x: pileX + piles.length * (pileW + pileGap), y: top, total, shown, more, height });
  }
  const stripW = 11 * (chipW + chipGap) - chipGap;
  const width = Math.max(stripW, piles.length > 0 ? piles[piles.length - 1]!.x + pileW : openBoxW);
  const height = top + Math.max(boxH, ...piles.map((p) => p.height));
  return { width, height, chips, box: { x: 0, y: top + headH, w: openBoxW, h: boxH }, piles };
}
