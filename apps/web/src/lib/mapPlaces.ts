import type {
  AttachedFile,
  Decision,
  Item,
  PharosDocument,
  Project,
  Stage,
  WorkspaceData,
} from '@pharos/schema';
import { isDecisionLinkedToTask, ownerComments } from './counts';

/**
 * Where things sit on the project map. One rule for the map's columns, its orange marks,
 * "show me where" from the waiting list, and the place text in that list.
 */

export interface MapContext {
  project: Pick<Project, 'currentStageId'>;
  /** Phases in map order. */
  stages: readonly Stage[];
  items: readonly Item[];
  documents: readonly PharosDocument[];
  decisions: readonly Decision[];
  files?: readonly AttachedFile[];
}

export interface StageRelated {
  docs: PharosDocument[];
  decisions: Decision[];
  files: AttachedFile[];
}

const relDocs = (i: Item) => i.relatedDocumentIds ?? [];
const evidence = (i: Item) => i.evidenceFileIds ?? [];

/** The phase each report, decision and file sits under on the map. */
export function stagePlacer(ctx: MapContext) {
  const stageById = new Map<string, Stage>(ctx.stages.map((s) => [s.id, s]));
  const fallbackStageId = ctx.project.currentStageId ?? ctx.stages[0]?.id ?? '';

  const pickStage = (
    matchedItems: Item[],
    isPrimary: (item: Item) => boolean,
    modeKind: 'doc' | 'file',
  ): string => {
    if (matchedItems.length === 0) return fallbackStageId;
    const scores = new Map<string, number>();
    for (const item of matchedItems) {
      if (!item.stageId || !stageById.has(item.stageId)) continue;
      const base =
        modeKind === 'doc'
          ? item.status === 'done'
            ? 0.5
            : isPrimary(item)
              ? 4
              : 1
          : (isPrimary(item) ? 3 : 1) + (item.status === 'done' ? 0 : 0.5);
      scores.set(item.stageId, (scores.get(item.stageId) ?? 0) + base);
    }
    let bestStageId = fallbackStageId;
    let bestScore = -1;
    let bestOrder = Number.POSITIVE_INFINITY;
    for (const [sid, rawScore] of scores.entries()) {
      const stg = stageById.get(sid);
      const score = rawScore + (stg?.status === 'active' ? 0.5 : 0);
      const order = stg?.order ?? 0;
      if (score > bestScore || (score === bestScore && order < bestOrder)) {
        bestScore = score;
        bestStageId = sid;
        bestOrder = order;
      }
    }
    return bestStageId;
  };

  const stageForDoc = (docId: string): string => {
    const matched = ctx.items.filter((i) => relDocs(i).includes(docId) && i.stageId);
    return pickStage(matched, (i) => relDocs(i)[0] === docId, 'doc');
  };
  const stageForDecision = (dec: Decision): string =>
    dec.stageId && stageById.has(dec.stageId)
      ? dec.stageId
      : dec.documentId
        ? stageForDoc(dec.documentId)
        : fallbackStageId;
  const stageForFile = (fileId: string): string => {
    const matched = ctx.items.filter((i) => evidence(i).includes(fileId) && i.stageId);
    return pickStage(matched, (i) => evidence(i)[0] === fileId, 'file');
  };
  /** A task's own phase, or the fallback phase when its phase is not on the map. */
  const stageForItem = (item: Item): string =>
    item.stageId && stageById.has(item.stageId) ? item.stageId : fallbackStageId;

  return {
    stageById,
    fallbackStageId,
    stageForDoc,
    stageForDecision,
    stageForFile,
    stageForItem,
  };
}

/** Reports, decisions and files grouped under the phase they sit under. */
export function groupOnStages(ctx: MapContext): Map<string, StageRelated> {
  const placer = stagePlacer(ctx);
  const map = new Map<string, StageRelated>();
  for (const s of ctx.stages) map.set(s.id, { docs: [], decisions: [], files: [] });
  for (const doc of ctx.documents) map.get(placer.stageForDoc(doc.id))?.docs.push(doc);
  for (const dec of ctx.decisions) map.get(placer.stageForDecision(dec))?.decisions.push(dec);
  for (const file of ctx.files ?? []) map.get(placer.stageForFile(file.id))?.files.push(file);
  return map;
}

/** What "show me where" points at: a task, a decision, a report or a file. */
export type FindKind = 'task' | 'decision' | 'report' | 'file';
export interface FindTarget {
  kind: FindKind;
  id: string;
}

/** The address value for "show me where": `<kind>:<id>`. */
export function findValue(target: FindTarget): string {
  return `${target.kind}:${target.id}`;
}

export function parseFind(value: string | null): FindTarget | null {
  if (!value) return null;
  const at = value.indexOf(':');
  if (at <= 0) return null;
  const kind = value.slice(0, at);
  const id = value.slice(at + 1);
  if (!id || !['task', 'decision', 'report', 'file'].includes(kind)) return null;
  return { kind: kind as FindKind, id };
}

/** Map node keys use the map's own words: stage, item, doc. */
export type MapLevel = 1 | 2 | 3;
export interface MapPlace {
  /** The phase it sits under ('' when the project has no phases). */
  stageId: string;
  /** Task cards that show it at the Tasks level, in map order (the first carries the mark). */
  taskIds: string[];
  /** Its own box at the Links level, if it has one: `doc:<id>`. */
  boxKey?: string;
}

/** Tasks in map order: by phase, then as listed. */
function inMapOrder(ctx: MapContext, list: readonly Item[]): Item[] {
  const order = new Map(ctx.stages.map((s, i) => [s.id, i]));
  return list
    .map((item, idx) => ({ item, idx }))
    .sort(
      (a, b) =>
        (order.get(a.item.stageId ?? '') ?? 1e9) - (order.get(b.item.stageId ?? '') ?? 1e9) ||
        a.idx - b.idx,
    )
    .map((x) => x.item);
}

/** Where a task, decision or report sits on the map; null when it is not on it. */
export function placeOf(target: FindTarget, ctx: MapContext): MapPlace | null {
  const placer = stagePlacer(ctx);
  if (target.kind === 'task') {
    const item = ctx.items.find((i) => i.id === target.id);
    if (!item) return null;
    const onMap = Boolean(item.stageId && placer.stageById.has(item.stageId));
    return { stageId: placer.stageForItem(item), taskIds: onMap ? [item.id] : [] };
  }
  if (target.kind === 'decision') {
    const dec = ctx.decisions.find((d) => d.id === target.id);
    if (!dec) return null;
    const stageId = placer.stageForDecision(dec);
    const linked = inMapOrder(
      ctx,
      ctx.items.filter(
        (i) => i.stageId && placer.stageById.has(i.stageId) && isDecisionLinkedToTask(dec, i),
      ),
    );
    const inPhase = linked.filter((i) => i.stageId === stageId);
    return { stageId, taskIds: (inPhase.length > 0 ? inPhase : linked).map((i) => i.id) };
  }
  if (target.kind === 'file') {
    const file = (ctx.files ?? []).find((f) => f.id === target.id);
    if (!file) return null;
    return { stageId: placer.stageForFile(file.id), taskIds: [], boxKey: `file:${file.id}` };
  }
  const doc = ctx.documents.find((d) => d.id === target.id);
  if (!doc) return null;
  return { stageId: placer.stageForDoc(doc.id), taskIds: [], boxKey: `doc:${doc.id}` };
}

/** The one card at this level that carries the orange mark for it. */
export function markKeyAt(place: MapPlace, level: MapLevel): string {
  if (level === 3 && place.boxKey) return place.boxKey;
  if (level >= 2 && place.taskIds[0]) return `item:${place.taskIds[0]}`;
  return `stage:${place.stageId}`;
}

/**
 * The lowest level that shows it and the cards to outline there: its own box (Links), else
 * its task cards (Tasks), else its phase (Phases).
 */
export function locateTargets(place: MapPlace): { level: MapLevel; keys: string[] } {
  if (place.boxKey) return { level: 3, keys: [place.boxKey] };
  if (place.taskIds.length > 0) return { level: 2, keys: place.taskIds.map((id) => `item:${id}`) };
  return { level: 1, keys: [`stage:${place.stageId}`] };
}

/** One thing waiting on the owner, with where it sits on the map. */
export interface WaitingThing {
  /** `decision:<id>` or `comment:<id>`: the same keys as the header list rows. */
  key: string;
  kind: 'decision' | 'comment';
  title: string;
  /** Words for the map mark's tooltip. */
  tip: string;
  /** What "show me where" points at. */
  find: FindTarget;
  place: MapPlace | null;
  /** Phase name, then task (or report) name, for the list. */
  phaseTitle?: string;
  thingTitle?: string;
}

function firstLine(text: string): string {
  return text.split(/\r?\n/).find((l) => l.trim())?.trim() ?? text;
}

/** The project's map context from the whole workspace. */
export function mapContextFor(data: WorkspaceData, projectId: string): MapContext | null {
  const project = data.projects.find((p) => p.id === projectId);
  if (!project) return null;
  return {
    project,
    stages: data.stages.filter((s) => s.projectId === projectId).sort((a, b) => a.order - b.order),
    items: data.items.filter((i) => i.projectId === projectId),
    documents: data.documents.filter((d) => d.projectId === projectId),
    decisions: data.decisions.filter((d) => d.projectId === projectId),
    files: data.files.filter((f) => f.projectId === projectId),
  };
}

/**
 * Everything waiting on the owner in one project, in the header list's order (decisions, then
 * comments) and with the same rules as the header number.
 */
export function waitingThings(data: WorkspaceData, projectId: string): WaitingThing[] {
  const ctx = mapContextFor(data, projectId);
  if (!ctx) return [];
  const stageTitle = (id: string | undefined) => ctx.stages.find((s) => s.id === id)?.title;
  const itemTitle = (id: string | undefined) => ctx.items.find((i) => i.id === id)?.title;
  const describe = (find: FindTarget) => {
    const place = placeOf(find, ctx);
    const thingTitle = place?.taskIds[0]
      ? itemTitle(place.taskIds[0])
      : find.kind === 'report'
        ? ctx.documents.find((d) => d.id === find.id)?.title
        : undefined;
    return { place, phaseTitle: stageTitle(place?.stageId), thingTitle };
  };

  const out: WaitingThing[] = [];
  for (const d of ctx.decisions.filter((x) => x.status === 'open')) {
    const find: FindTarget = { kind: 'decision', id: d.id };
    out.push({
      key: `decision:${d.id}`,
      kind: 'decision',
      title: d.title,
      tip: `Decision waiting on you: ${d.title}`,
      find,
      ...describe(find),
    });
  }
  for (const c of ownerComments(data, projectId)) {
    const find: FindTarget = {
      kind: c.kind === 'report' ? 'report' : c.kind,
      id: c.targetId,
    };
    out.push({
      key: `comment:${c.id}`,
      kind: 'comment',
      title: `${c.author}: ${firstLine(c.body)}`,
      tip: `Comment from ${c.author}`,
      find,
      ...describe(find),
    });
  }
  return out;
}
