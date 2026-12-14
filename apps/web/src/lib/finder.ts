import {
  inferFileLocationType,
  type SearchResult,
  type SearchResultKind,
  type WorkspaceData,
} from '@pharos/schema';
import { fileParent } from './askTargets';
import { ownerComments } from './counts';
import { reportSectionTitles } from './decisionDetails';
import { mapContextFor, placeOf } from './mapPlaces';
import { shortLocation } from './shortLocation';
import { formatShortDate, statusMeta } from './theme';

/**
 * The finder behind ⌘K: every project, and every task, decision, report, report section and file
 * of every project, in one list, searched by words, narrowed by chips, and copied as a plain-text reference an
 * agent can read in its own app. Pick mode (the sidebar's Copy reference button) copies the
 * same reference for what is clicked on screen.
 */

export type FinderKind = 'project' | 'task' | 'decision' | 'report' | 'section' | 'file';
export type FinderState = 'open' | 'done';

export const FINDER_KINDS: ReadonlyArray<{ kind: FinderKind; word: string; plural: string }> = [
  { kind: 'project', word: 'Project', plural: 'Projects' },
  { kind: 'task', word: 'Task', plural: 'Tasks' },
  { kind: 'decision', word: 'Decision', plural: 'Decisions' },
  { kind: 'report', word: 'Report', plural: 'Reports' },
  { kind: 'section', word: 'Section', plural: 'Sections' },
  { kind: 'file', word: 'File', plural: 'Files' },
];

export interface FinderEntry {
  /** "project:<id>", "task:<id>", "decision:<id>", "report:<id>", "file:<id>", "section:<reportId>#<title>". */
  key: string;
  kind: FinderKind;
  /** The project, task, decision, report or file id; a section carries its report's id. */
  id: string;
  /** A section's title. */
  section?: string;
  projectId: string;
  title: string;
  /** Where it sits, from the top project down; a project's starts with its section. The thing's own title is not in it. */
  path: string[];
  /** An archived project: shown faded, after everything else. */
  archived?: boolean;
  /** Done task or finished project, or a decision that is no longer open. Reports and files are neither. */
  state?: FinderState;
  /** The status word shown at the right of the row. */
  statusWord: string;
  /** Last change (ISO). */
  date: string;
  /** Optional highlighted prose or comment snippet returned by server full-text `/api/search`. */
  snippet?: string;
  /* Search fields, lower case, built once. */
  titleLower: string;
  titleWords: string[];
  idLower: string;
  other: string;
}

export interface FinderFilters {
  projectId?: string;
  kind?: FinderKind;
  state?: FinderState;
  thisWeek?: boolean;
}

export interface FinderIndex {
  entries: FinderEntry[];
  byKey: Map<string, FinderEntry>;
}

const WORD_SPLIT = /[^\p{L}\p{N}]+/u;

function words(text: string): string[] {
  return text.toLowerCase().split(WORD_SPLIT).filter(Boolean);
}

/** A task's status in plain words. */
export const TASK_STATUS_WORD = {
  done: 'done',
  in_progress: 'in progress',
  open: 'not started',
  blocked: 'blocked',
} as const;

export const DECISION_STATUS_WORD = {
  open: 'open',
  decided: 'answered',
  deferred: 'deferred',
  declined: 'declined',
} as const;

/** A project's status in plain words; an archived project says so. */
export function projectStatusWord(p: { status: Parameters<typeof statusMeta>[0]; archivedAt?: string }): string {
  return p.archivedAt ? 'archived' : statusMeta(p.status).label.toLowerCase();
}

/** The sidebar section a project sits in: its own section name, else its category. */
function projectSection(p: { sectionName?: string; category: string }): string {
  return p.sectionName?.trim() || p.category.trim() || 'Other';
}

/** The key of a report section entry. */
export function sectionKey(reportId: string, title: string): string {
  return `section:${reportId}#${title}`;
}

const sectionCache = new Map<string, string[]>();

/** A report's section titles, parsed once per report body. */
export function reportSections(html: string): string[] {
  const hit = sectionCache.get(html);
  if (hit) return hit;
  const titles = reportSectionTitles(html);
  if (sectionCache.size > 2000) sectionCache.clear();
  sectionCache.set(html, titles);
  return titles;
}

/** The project's name, after the names of the projects above it. */
export function projectTrail(data: Pick<WorkspaceData, 'projects'>, projectId: string): string[] {
  const byId = new Map(data.projects.map((p) => [p.id, p]));
  const out: string[] = [];
  const seen = new Set<string>();
  let p = byId.get(projectId);
  while (p && !seen.has(p.id)) {
    seen.add(p.id);
    out.unshift(p.name);
    p = p.parentProjectId ? byId.get(p.parentProjectId) : undefined;
  }
  return out;
}

const indexCache = new WeakMap<object, FinderIndex>();

/** Every findable thing of the workspace, built once per data object. */
export function buildFinderIndex(data: WorkspaceData): FinderIndex {
  const cached = indexCache.get(data);
  if (cached) return cached;
  const trails = new Map<string, string[]>();
  const trail = (projectId: string) => {
    let t = trails.get(projectId);
    if (!t) {
      t = projectTrail(data, projectId);
      trails.set(projectId, t);
    }
    return t;
  };
  const stageById = new Map(data.stages.map((s) => [s.id, s]));
  const entries: FinderEntry[] = [];
  const add = (
    e: Omit<FinderEntry, 'titleLower' | 'titleWords' | 'idLower' | 'other'>,
    otherParts: Array<string | undefined>,
  ) => {
    entries.push({
      ...e,
      titleLower: e.title.toLowerCase(),
      titleWords: words(e.title),
      idLower: e.id.toLowerCase(),
      other: [...otherParts, ...e.path].filter(Boolean).join('\n').toLowerCase(),
    });
  };

  for (const p of data.projects) {
    const parents = p.parentProjectId ? trail(p.parentProjectId) : [];
    add(
      {
        key: `project:${p.id}`,
        kind: 'project',
        id: p.id,
        projectId: p.id,
        title: p.name,
        path: [projectSection(p), ...parents],
        ...(p.archivedAt ? { archived: true } : {}),
        state: p.archivedAt || p.status === 'completed' ? 'done' : 'open',
        statusWord: projectStatusWord(p),
        date: p.updatedAt,
      },
      // The category is searched too when the section has its own name
      [p.goal, p.category],
    );
  }
  for (const i of data.items) {
    const stage = i.stageId ? stageById.get(i.stageId) : undefined;
    add(
      {
        key: `task:${i.id}`,
        kind: 'task',
        id: i.id,
        projectId: i.projectId,
        title: i.title,
        path: [...trail(i.projectId), ...(stage ? [stage.title] : [])],
        state: i.status === 'done' ? 'done' : 'open',
        statusWord: TASK_STATUS_WORD[i.status],
        date: i.updatedAt,
      },
      [i.summary, i.doneWhen, ...i.outcomes, i.assignee],
    );
  }
  for (const d of data.decisions) {
    add(
      {
        key: `decision:${d.id}`,
        kind: 'decision',
        id: d.id,
        projectId: d.projectId,
        title: d.title,
        path: trail(d.projectId),
        state: d.status === 'open' ? 'open' : 'done',
        statusWord: DECISION_STATUS_WORD[d.status],
        date: d.updatedAt,
      },
      [d.context, d.ownerNote, ...d.options.flatMap((o) => [o.label, o.summary, o.tradeoff])],
    );
  }
  for (const doc of data.documents) {
    const sections = doc.sectionTitles ?? reportSections(doc.html);
    const path = [...trail(doc.projectId), 'Library', doc.topic ?? doc.folder];
    add(
      {
        key: `report:${doc.id}`,
        kind: 'report',
        id: doc.id,
        projectId: doc.projectId,
        title: doc.title,
        path,
        statusWord: doc.kind,
        date: doc.updatedAt,
      },
      [doc.summary, doc.takeaway, ...sections],
    );
    for (const title of sections) {
      add(
        {
          key: sectionKey(doc.id, title),
          kind: 'section',
          id: doc.id,
          section: title,
          projectId: doc.projectId,
          title,
          path: [...path, doc.title],
          statusWord: 'section',
          date: doc.updatedAt,
        },
        [],
      );
    }
  }
  for (const f of data.files) {
    add(
      {
        key: `file:${f.id}`,
        kind: 'file',
        id: f.id,
        projectId: f.projectId,
        title: f.name,
        path: [...trail(f.projectId), 'Library', f.topic ?? f.folder],
        statusWord: f.fileType,
        date: f.updatedAt,
      },
      [f.summary, f.location],
    );
  }
  const index = { entries, byKey: new Map(entries.map((e) => [e.key, e])) };
  indexCache.set(data, index);
  return index;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const MONTH_MS = 30 * 24 * 60 * 60 * 1000;

/** Whether an entry passes the chips. */
export function passesFilters(e: FinderEntry, f: FinderFilters, now: number): boolean {
  if (f.projectId && e.projectId !== f.projectId) return false;
  if (f.kind && e.kind !== f.kind) return false;
  if (f.state && e.state !== f.state) return false;
  if (f.thisWeek) {
    const t = Date.parse(e.date);
    if (!Number.isFinite(t) || now - t > WEEK_MS) return false;
  }
  return true;
}

/** The query's words, lower case, without quotes. */
export function queryWords(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/^["'“”‘’]+|["'“”‘’,.;:!?]+$/g, ''))
    .filter(Boolean);
}

/** Small lifts that only order things of the same match: open first, then recent. */
function lift(e: FinderEntry, now: number): number {
  // A project is found by its name: a part-word hit does not climb over tasks on recency
  if (e.kind === 'project') return e.state === 'done' ? 0 : 1;
  const t = Date.parse(e.date);
  const age = Number.isFinite(t) ? Math.max(0, now - t) : MONTH_MS;
  return (e.state === 'done' ? 0 : 8) + 6 * Math.max(0, 1 - age / MONTH_MS);
}

/**
 * How well one entry matches every word; 0 when a word is missing. Per word: a whole title
 * word beats the start of a title word, which beats any other place (description, outcomes,
 * done-when, options, sections, file name and location, path words). An exact id is best.
 */
export function matchScore(e: FinderEntry, qWords: readonly string[]): number {
  let score = 0;
  for (const w of qWords) {
    if (e.idLower === w) score += 2000;
    else if (e.titleWords.includes(w)) score += 1000;
    else if (e.titleWords.some((t) => t.startsWith(w))) score += 300;
    else if (e.titleLower.includes(w)) score += 150;
    else if (e.idLower.includes(w)) score += 120;
    else if (e.other.includes(w)) score += 20;
    else return 0;
  }
  return score;
}

/** The bonus for a project whose whole name is what was typed. */
const EXACT_NAME = 10000;
/** A project named by whole words comes before other things matched by the same words (lifts reach 14). */
const NAME_WORDS = 20;

function projectBonus(e: FinderEntry, qWords: readonly string[], typed: string): number {
  if (e.kind !== 'project' || qWords.length === 0) return 0;
  if (e.titleWords.join(' ') === typed) return EXACT_NAME;
  return qWords.every((w) => e.titleWords.includes(w)) ? NAME_WORDS : 0;
}

/** Entries matching the words and chips, best first; archived projects last. With no words: newest first. */
export function searchFinder(
  index: FinderIndex,
  query: string,
  filters: FinderFilters = {},
  now: number = Date.now(),
): FinderEntry[] {
  const qWords = queryWords(query);
  const typed = words(query).join(' ');
  const scored: Array<{ e: FinderEntry; s: number }> = [];
  for (const e of index.entries) {
    if (!passesFilters(e, filters, now)) continue;
    const m = qWords.length > 0 ? matchScore(e, qWords) : 1;
    if (m === 0) continue;
    scored.push({ e, s: m + projectBonus(e, qWords, typed) + lift(e, now) });
  }
  scored.sort(
    (a, b) =>
      Number(Boolean(a.e.archived)) - Number(Boolean(b.e.archived)) ||
      b.s - a.s ||
      (a.e.date < b.e.date ? 1 : a.e.date > b.e.date ? -1 : 0),
  );
  return scored.map((x) => x.e);
}

const SERVER_TO_FINDER_KIND: Record<SearchResultKind, FinderKind> = {
  project: 'project',
  document: 'report',
  item: 'task',
  decision: 'decision',
  file: 'file',
};

const FINDER_TO_SERVER_KIND: Partial<Record<FinderKind, SearchResultKind>> = {
  project: 'project',
  report: 'document',
  task: 'item',
  decision: 'decision',
  file: 'file',
};

/** Maps a Finder kind chip to the corresponding `/api/search` kind parameter (`null` for `section`). */
export function finderKindToServerKind(kind: FinderKind | undefined): SearchResultKind | null {
  return kind ? (FINDER_TO_SERVER_KIND[kind] ?? null) : null;
}

/**
 * Merges server full-text `/api/search` results (which index full report HTML prose and
 * comments) with local metadata matches, enriching matched rows with snippets and appending
 * full-text-only matches while honoring all active `FinderFilters`.
 */
export function mergeServerSearchHits(
  localEntries: readonly FinderEntry[],
  serverResults: readonly SearchResult[],
  index: FinderIndex,
  filters: FinderFilters = {},
  now: number = Date.now(),
): FinderEntry[] {
  if (serverResults.length === 0) return [...localEntries];
  const snippetByKey = new Map<string, string>();
  const extraHits: FinderEntry[] = [];
  const localKeys = new Set(localEntries.map((e) => e.key));

  for (const hit of serverResults) {
    const finderKind = SERVER_TO_FINDER_KIND[hit.kind];
    if (!finderKind) continue;
    const key = `${finderKind}:${hit.id}`;
    const snippet = hit.snippet.trim();
    if (snippet && !snippetByKey.has(key)) {
      snippetByKey.set(key, snippet);
    }
    if (localKeys.has(key)) continue;
    const existing = index.byKey.get(key);
    if (!existing || !passesFilters(existing, filters, now)) continue;
    localKeys.add(key);
    extraHits.push(snippet ? { ...existing, snippet } : existing);
  }

  const enrichedLocal = localEntries.map((e) => {
    const snippet = snippetByKey.get(e.key);
    return snippet ? { ...e, snippet } : e;
  });

  if (extraHits.length === 0) return enrichedLocal;
  const activeLocal = enrichedLocal.filter((e) => !e.archived);
  const archivedLocal = enrichedLocal.filter((e) => e.archived);
  const activeExtra = extraHits.filter((e) => !e.archived);
  const archivedExtra = extraHits.filter((e) => e.archived);
  return [...activeLocal, ...activeExtra, ...archivedLocal, ...archivedExtra];
}

/** Words typed in the search field that become chips, with what they set. */
const CHIP_WORDS: Record<string, Partial<FinderFilters>> = {
  project: { kind: 'project' },
  projects: { kind: 'project' },
  task: { kind: 'task' },
  tasks: { kind: 'task' },
  decision: { kind: 'decision' },
  decisions: { kind: 'decision' },
  report: { kind: 'report' },
  reports: { kind: 'report' },
  section: { kind: 'section' },
  sections: { kind: 'section' },
  file: { kind: 'file' },
  files: { kind: 'file' },
  open: { state: 'open' },
  done: { state: 'done' },
};

/**
 * When the field ends in a space after a chip word ("decision ", "open ", "this week "), that
 * word leaves the field and becomes a chip.
 */
export function takeChipWord(
  value: string,
): { rest: string; patch: Partial<FinderFilters> } | null {
  if (!/\s$/.test(value)) return null;
  const trimmed = value.trimEnd();
  const week = /(^|\s)this\s+week$/i.exec(trimmed);
  if (week) return { rest: trimmed.slice(0, week.index).trimEnd(), patch: { thisWeek: true } };
  const m = /(^|\s)(\S+)$/.exec(trimmed);
  if (!m) return null;
  const patch = CHIP_WORDS[m[2]!.toLowerCase()];
  if (!patch) return null;
  const rest = trimmed.slice(0, trimmed.length - m[2]!.length).trimEnd();
  return { rest: rest ? `${rest} ` : '', patch };
}

/** The parts of a text that match the query's words, for highlighting. */
export function highlightParts(text: string, qWords: readonly string[]): Array<{ text: string; hit: boolean }> {
  const ws = qWords.filter((w) => w.length > 0);
  if (ws.length === 0) return [{ text, hit: false }];
  const lower = text.toLowerCase();
  const marks = new Array<boolean>(text.length).fill(false);
  for (const w of ws) {
    let at = lower.indexOf(w);
    while (at >= 0) {
      for (let i = at; i < at + w.length; i++) marks[i] = true;
      at = lower.indexOf(w, at + w.length);
    }
  }
  const out: Array<{ text: string; hit: boolean }> = [];
  for (let i = 0; i < text.length; i++) {
    const last = out[out.length - 1];
    if (last && last.hit === marks[i]) last.text += text[i];
    else out.push({ text: text[i]!, hit: marks[i]! });
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------
 * The reference: plain text that names one thing with its place, state and words.
 * ---------------------------------------------------------------------------------------------- */

const DESCRIPTION_MAX = 400;

/** Cuts a text to about 400 characters, at a word end, on one line. */
export function clipText(text: string, max = DESCRIPTION_MAX): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:]+$/, '')}…`;
}

/** The app address that opens the thing (the routes the app already has). */
export function referenceLink(
  data: WorkspaceData,
  entry: Pick<FinderEntry, 'kind' | 'id' | 'projectId'>,
  origin: string,
  section?: string,
): string {
  const project = `${origin}/projects/${encodeURIComponent(entry.projectId)}`;
  if (entry.kind === 'project') return project;
  if (entry.kind === 'task') return `${project}?task=${encodeURIComponent(entry.id)}`;
  if (entry.kind === 'decision') return `${project}?decision=${encodeURIComponent(entry.id)}`;
  if (entry.kind === 'report' || entry.kind === 'section') {
    const base = `${project}/docs/${encodeURIComponent(entry.id)}`;
    return section ? `${base}?section=${encodeURIComponent(section)}` : base;
  }
  // A file opens on the map where it sits; one that is not on the map, in the Library
  const ctx = mapContextFor(data, entry.projectId);
  const place = ctx ? placeOf({ kind: 'file', id: entry.id }, ctx) : null;
  return place?.stageId ? `${project}?find=file:${encodeURIComponent(entry.id)}` : `${project}/docs`;
}

const quote = (s: string) => `"${s.replace(/"/g, "'")}"`;
const joinLine = (parts: Array<string | false | undefined | null>) =>
  parts.filter(Boolean).join(' · ');

/**
 * The reference for one thing, e.g.
 *   Pharos · Product › Pharos › Project "Northstar Launch"
 *   Status: on track · Updated Dec 9
 *   Goal: …
 *   Pharos id: prj_launch · Link: http://…/projects/prj_launch
 * or
 *   Pharos · Pharos Product › Gaps from the v1 review › Task "Remove the one-click reset"
 *   Status: done · Assignee: Gemini · Updated Dec 9
 *   Description: …
 *   Done when: …
 *   Pharos id: itm_gap_02 · Link: http://…/projects/prj_prod?task=itm_gap_02
 */
export function referenceText(
  data: WorkspaceData,
  entry: Pick<FinderEntry, 'kind' | 'id' | 'projectId'> & { section?: string },
  origin: string,
  section?: string,
): string {
  const chosenSection = section ?? entry.section;
  const trail = projectTrail(data, entry.projectId);
  const lines: string[] = [];
  const link = referenceLink(data, entry, origin, chosenSection);
  const idLine = (id: string) => `Pharos id: ${id} · Link: ${link}`;

  if (entry.kind === 'project') {
    const p = data.projects.find((x) => x.id === entry.id);
    if (!p) return '';
    const parents = p.parentProjectId ? projectTrail(data, p.parentProjectId) : [];
    lines.push(`Pharos · ${[projectSection(p), ...parents, `Project ${quote(p.name)}`].join(' › ')}`);
    lines.push(
      joinLine([
        `Status: ${statusMeta(p.status).label.toLowerCase()}`,
        p.archivedAt && `Archived ${formatShortDate(p.archivedAt)}`,
        `Updated ${formatShortDate(p.updatedAt)}`,
      ]),
    );
    lines.push(`Goal: ${clipText(p.goal)}`);
    lines.push(idLine(p.id));
    return lines.join('\n');
  }

  if (entry.kind === 'task') {
    const i = data.items.find((x) => x.id === entry.id);
    if (!i) return '';
    const stage = data.stages.find((s) => s.id === i.stageId);
    lines.push(`Pharos · ${[...trail, ...(stage ? [stage.title] : []), `Task ${quote(i.title)}`].join(' › ')}`);
    lines.push(
      joinLine([
        `Status: ${TASK_STATUS_WORD[i.status]}`,
        i.assignee && `Assignee: ${i.assignee}`,
        i.dueDate && `Due ${formatShortDate(i.dueDate)}`,
        `Updated ${formatShortDate(i.updatedAt)}`,
      ]),
    );
    lines.push(`Description: ${clipText(i.summary)}`);
    if (i.doneWhen?.trim()) lines.push(`Done when: ${clipText(i.doneWhen)}`);
    lines.push(idLine(i.id));
    return lines.join('\n');
  }

  if (entry.kind === 'decision') {
    const d = data.decisions.find((x) => x.id === entry.id);
    if (!d) return '';
    lines.push(`Pharos · ${[...trail, `Decision ${quote(d.title)}`].join(' › ')}`);
    lines.push(
      joinLine([
        `Status: ${DECISION_STATUS_WORD[d.status]}`,
        d.dueDate && `Due ${formatShortDate(d.dueDate)}`,
        `Updated ${formatShortDate(d.updatedAt)}`,
      ]),
    );
    lines.push(`Description: ${clipText(d.context)}`);
    const options = d.options.map((o, idx) => {
      const marks = [
        o.id === d.chosenOptionId ? 'chosen' : '',
        o.recommended ? 'recommended' : '',
      ].filter(Boolean);
      return `${idx + 1}. ${o.label}${marks.length ? ` (${marks.join(', ')})` : ''}`;
    });
    lines.push(`Options: ${options.join('; ')}`);
    if (d.ownerNote?.trim()) lines.push(`Answer note: ${clipText(d.ownerNote, 200)}`);
    lines.push(idLine(d.id));
    return lines.join('\n');
  }

  if (entry.kind === 'report' || entry.kind === 'section') {
    const doc = data.documents.find((x) => x.id === entry.id);
    if (!doc) return '';
    lines.push(
      `Pharos · ${[
        ...trail,
        'Library',
        doc.topic ?? doc.folder,
        `Report ${quote(doc.title)}`,
        ...(chosenSection ? [`Section ${quote(chosenSection)}`] : []),
      ].join(' › ')}`,
    );
    lines.push(
      joinLine([`Kind: ${doc.kind}`, `Certainty: ${doc.certainty}`, `Updated ${formatShortDate(doc.updatedAt)}`]),
    );
    lines.push(`Takeaway: ${clipText(doc.takeaway)}`);
    lines.push(idLine(doc.id));
    return lines.join('\n');
  }

  const f = data.files.find((x) => x.id === entry.id);
  if (!f) return '';
  lines.push(`Pharos · ${[...trail, 'Library', f.topic ?? f.folder, `File ${quote(f.name)}`].join(' › ')}`);
  lines.push(joinLine([`Type: ${f.fileType}`, f.sizeLabel, `Updated ${formatShortDate(f.updatedAt)}`]));
  lines.push(`Description: ${clipText(f.summary)}`);
  const parent = fileParent(data, f);
  const where = f.location?.trim()
    ? shortLocation(f.location, f.locationType ?? inferFileLocationType(f.location, f.hasContent), f.name)
    : '';
  const placeLine = joinLine([
    where && `Location: ${where}`,
    parent && `Part of: ${parent.kind === 'document' ? 'Report' : 'Task'} ${quote(parent.title)}`,
  ]);
  if (placeLine) lines.push(placeLine);
  lines.push(idLine(f.id));
  return lines.join('\n');
}

/* ------------------------------------------------------------------------------------------------
 * A block picked inside a report (the report frame's 'pharos:picked' message).
 * ---------------------------------------------------------------------------------------------- */

/** The kinds of block the report frame can name. */
export const REPORT_PICK_KINDS = [
  'section',
  'figure',
  'chart',
  'table',
  'list item',
  'paragraph',
  'heading',
  'quote',
  'code',
  'picture',
  'table row',
  'table cell',
  'table column',
  'stat',
  'button',
  'callout',
  'term',
  'file',
  'caption',
  'link',
  'text',
  'filter bar',
  'checklist',
  'checklist item',
  'file list',
  'list',
  'card',
  'block',
] as const;

/** What the one detail line is called, by kind: the chart point, the cell, the term's meaning. */
const PICK_DETAIL_LABEL: Partial<Record<(typeof REPORT_PICK_KINDS)[number], string>> = {
  chart: 'Point',
  'table cell': 'Cell',
  term: 'Meaning',
  file: 'File id',
  link: 'Goes to',
  'filter bar': 'Controls',
};

export interface ReportPick {
  /** The headings above the block, outermost first (h1 › h2 › h3). */
  headings: string[];
  kind: (typeof REPORT_PICK_KINDS)[number];
  /** The block's words, one line per block inside it, about 600 characters. */
  text: string;
  /** One detail: the hovered chart point, the cell, the term's meaning, the file id. */
  detail?: string;
  /** The id of the block or of the section around it, for a link that lands on it. */
  anchor?: string;
  /** The section the reader page knows it by (its contents list), for ?section=. */
  section?: string;
}

const ANCHOR_RE = /^[A-Za-z][\w:.-]{0,119}$/;
/** The longest excerpt, in characters, and in lines. */
export const EXCERPT_MAX = 600;
const EXCERPT_LINES = 40;
const flatText = (v: unknown, max: number) =>
  typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';

/**
 * A picked block's words as lines: spaces inside a line collapse, empty lines and control characters
 * go, and the whole is cut at a line end near 600 characters with "…".
 */
export function excerptText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const lines = raw
    .slice(0, 6000)
    .split(/\r?\n/)
    .map((l) => {
      const clean = l.replace(/[\u0000-\u001f\u007f]/g, ' ');
      // A nested list item keeps its indent (two spaces a level, up to four levels)
      const words = clean.replace(/\s+/g, ' ').trim();
      const lead = words.startsWith('- ') ? (/^ */.exec(clean)?.[0] ?? '').slice(0, 8) : '';
      return words ? lead + words : '';
    })
    .filter(Boolean);
  const out: string[] = [];
  let total = 0;
  for (const line of lines) {
    if (out.length >= EXCERPT_LINES || total + line.length > EXCERPT_MAX) {
      out.push(out.length ? '…' : clipText(line, EXCERPT_MAX));
      break;
    }
    out.push(line);
    total += line.length + 1;
  }
  return out.join('\n');
}

/**
 * Reads a 'pharos:picked' message. A report is written by an agent, so every field is checked
 * and cut to size; anything else is refused.
 */
export function parseReportPick(raw: unknown): ReportPick | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  if (m['type'] !== 'pharos:picked') return null;
  const kind = REPORT_PICK_KINDS.find((k) => k === m['kind']);
  if (!kind) return null;
  const headings = Array.isArray(m['headings'])
    ? (m['headings'] as unknown[]).slice(0, 6).map((h) => flatText(h, 120)).filter(Boolean)
    : [];
  const anchor = flatText(m['anchor'], 120);
  const section = flatText(m['section'], 80);
  const detail = flatText(m['detail'], 300);
  return {
    headings,
    kind,
    text: excerptText(m['text']),
    ...(detail ? { detail } : {}),
    ...(ANCHOR_RE.test(anchor) ? { anchor } : {}),
    ...(section ? { section } : {}),
  };
}

/**
 * The reference for one block of a report, e.g.
 *   Pharos · Permits › Library › Readiness › Report "Escrow" › Section "Timing" › paragraph
 *   Excerpt: Deposit #3 is filed after …
 *   Pharos id: doc_prm_escrow · Link: http://…/projects/prj_permit/docs/doc_prm_escrow?section=Timing#timing
 */
export function reportPickText(
  data: WorkspaceData,
  docId: string,
  pick: ReportPick,
  origin: string,
): string {
  const doc = data.documents.find((x) => x.id === docId);
  if (!doc) return '';
  const trail = projectTrail(data, doc.projectId);
  // The report's own title is often its first heading: named once
  const headings =
    pick.headings[0] && pick.headings[0].toLowerCase() === doc.title.trim().toLowerCase()
      ? pick.headings.slice(1)
      : pick.headings;
  const link =
    referenceLink(data, { kind: 'report', id: doc.id, projectId: doc.projectId }, origin, pick.section) +
    (pick.anchor ? `#${encodeURIComponent(pick.anchor)}` : '');
  const lines = [
    `Pharos · ${[
      ...trail,
      'Library',
      doc.topic ?? doc.folder,
      `Report ${quote(doc.title)}`,
      ...headings.map((h) => `Section ${quote(clipText(h, 60))}`),
      pick.kind,
    ].join(' › ')}`,
  ];
  // One line stays on the Excerpt line; more go below it, indented, so the block's shape survives a paste
  const excerpt = pick.text.split('\n');
  if (excerpt.length > 1) lines.push('Excerpt:', ...excerpt.map((l) => `  ${l}`));
  else if (pick.text) lines.push(`Excerpt: ${pick.text}`);
  if (pick.detail) lines.push(`${PICK_DETAIL_LABEL[pick.kind] ?? 'Detail'}: ${pick.detail}`);
  lines.push(`Pharos id: ${doc.id} · Link: ${link}`);
  return lines.join('\n');
}

/** A group widened to on an app screen (a pile, a phase, a list): its name and the things in it. */
export interface ScreenGroupPick {
  /** What the screen calls it, e.g. "Not done: 4" or "Phase 2: Build". */
  name: string;
  /** The finder keys of the cards and rows inside it, in screen order. */
  keys: string[];
  projectId?: string;
}

/**
 * The reference for a group picked on an app screen, e.g.
 *   Pharos · Permits › Not done: 3
 *   Holds:
 *     - Task "File deposit #3"
 *     - Decision "Pick a lender"
 *   Link: http://…/projects/prj_permit
 */
export function screenGroupText(
  data: WorkspaceData,
  index: FinderIndex,
  group: ScreenGroupPick,
  origin: string,
  pathname: string,
): string {
  const entries = [...new Set(group.keys)]
    .map((k) => index.byKey.get(k))
    .filter((e): e is FinderEntry => Boolean(e));
  const projectId = group.projectId ?? entries[0]?.projectId;
  const trail = projectId ? projectTrail(data, projectId) : [];
  const word = (e: FinderEntry) => FINDER_KINDS.find((k) => k.kind === e.kind)?.word ?? e.kind;
  const lines = [`Pharos · ${[...trail, clipText(group.name, 80)].join(' › ')}`];
  if (entries.length) {
    const shown = entries.slice(0, 12);
    lines.push('Holds:', ...shown.map((e) => `  - ${word(e)} ${quote(clipText(e.title, 80))}`));
    if (entries.length > shown.length) lines.push(`  … ${entries.length - shown.length} more`);
  }
  lines.push(`Link: ${origin}${pathname}`);
  return lines.join('\n');
}

/* ------------------------------------------------------------------------------------------------
 * What the finder shows before anything is typed.
 * ---------------------------------------------------------------------------------------------- */

export const RECENT_KEY = 'pharos-v2-finder-recent';
const RECENT_MAX = 10;

export function readRecent(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string').slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** Puts a thing first in the recent list (the last 10 opened). */
export function rememberOpened(key: string): void {
  try {
    const next = [key, ...readRecent().filter((k) => k !== key)].slice(0, RECENT_MAX);
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Storage refused: the list stays as it was
  }
}

/** Keys of the things waiting on the owner: open decisions, then things with comments for them. */
export function waitingKeys(data: WorkspaceData): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  const push = (k: string) => {
    if (!seen.has(k)) {
      seen.add(k);
      keys.push(k);
    }
  };
  for (const d of [...data.decisions].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))) {
    if (d.status === 'open') push(`decision:${d.id}`);
  }
  for (const c of ownerComments(data)) {
    push(`${c.kind === 'task' ? 'task' : c.kind}:${c.targetId}`);
  }
  return keys;
}

export interface FinderGroup {
  label: string;
  entries: FinderEntry[];
}

/** The lists shown with an empty field: on this screen, recent, waiting on you. */
export function startGroups(
  index: FinderIndex,
  opts: { onScreen: string[]; recent: string[]; waiting: string[]; filters: FinderFilters; now?: number },
): FinderGroup[] {
  const now = opts.now ?? Date.now();
  const used = new Set<string>();
  const pick = (keys: string[]) => {
    const out: FinderEntry[] = [];
    for (const k of keys) {
      const e = index.byKey.get(k);
      if (!e || used.has(k) || !passesFilters(e, opts.filters, now)) continue;
      used.add(k);
      out.push(e);
    }
    return out;
  };
  return [
    { label: 'On this screen', entries: pick(opts.onScreen) },
    { label: 'Recent', entries: pick(opts.recent) },
    { label: 'Waiting on you', entries: pick(opts.waiting) },
  ].filter((g) => g.entries.length > 0);
}
