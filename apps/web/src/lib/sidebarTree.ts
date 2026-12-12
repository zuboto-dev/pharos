import type { Project, SidebarReorderEntry } from '@pharos/schema';

/**
 * The sidebar's project tree: a Pinned block, then sections, then the archived projects.
 *
 * A section is a project's own section name when it has one, else its category, so projects
 * keep the grouping they had before sections existed. Sub-projects sit under their parent, one
 * level. The server keeps the order in each project's sortOrder; projects without one keep the
 * order they arrive in.
 */

export interface TreeEntry {
  project: Project;
  children: Project[];
}

export interface TreeSection {
  name: string;
  entries: TreeEntry[];
  /** Every project in the section, sub-projects included. */
  count: number;
  /** Made by the owner (a project carries the name, or it was just made and is still empty). */
  named: boolean;
}

export interface SidebarTree {
  pinned: TreeEntry[];
  sections: TreeSection[];
  archived: Project[];
}

export function sectionOf(project: Project): string {
  return project.sectionName?.trim() || project.category.trim() || 'Other';
}

/** Projects in sidebar order: by sortOrder, ties (and projects without one) in arrival order. */
export function sortedProjects(projects: readonly Project[]): Project[] {
  return projects
    .map((p, i) => ({ p, i }))
    .sort((a, b) => (a.p.sortOrder ?? a.i) - (b.p.sortOrder ?? b.i) || a.i - b.i)
    .map((x) => x.p);
}

export function liveProjects(projects: readonly Project[]): Project[] {
  return projects.filter((p) => !p.archivedAt);
}

/** A section gets a header when the owner made it or when it holds two or more projects. */
export function showsSectionHeader(section: TreeSection): boolean {
  return section.named || section.count >= 2;
}

export function buildSidebarTree(
  projects: readonly Project[],
  emptySections: readonly string[] = [],
): SidebarTree {
  const sorted = sortedProjects(projects);
  const live = sorted.filter((p) => !p.archivedAt);
  const archived = sorted.filter((p) => p.archivedAt);
  const byId = new Map(live.map((p) => [p.id, p]));
  const parentIn = (p: Project) =>
    p.parentProjectId && p.parentProjectId !== p.id && byId.has(p.parentProjectId)
      ? p.parentProjectId
      : null;

  const childrenOf = new Map<string, Project[]>();
  const pinnedLeaves: Project[] = [];
  for (const p of live) {
    const parent = parentIn(p);
    if (!parent) continue;
    if (p.pinned && !byId.get(parent)!.pinned) {
      pinnedLeaves.push(p);
      continue;
    }
    const list = childrenOf.get(parent);
    if (list) list.push(p);
    else childrenOf.set(parent, [p]);
  }

  const pinned: TreeEntry[] = [];
  const sections = new Map<string, TreeSection>();
  for (const p of live) {
    if (parentIn(p)) continue;
    const entry = { project: p, children: childrenOf.get(p.id) ?? [] };
    if (p.pinned) {
      pinned.push(entry);
      continue;
    }
    const name = sectionOf(p);
    let section = sections.get(name);
    if (!section) {
      section = { name, entries: [], count: 0, named: false };
      sections.set(name, section);
    }
    section.entries.push(entry);
    section.count += 1 + entry.children.length;
    if (p.sectionName?.trim() === name) section.named = true;
  }
  // A pinned sub-project of an unpinned parent: in the Pinned block, in sidebar order
  for (const p of pinnedLeaves) pinned.push({ project: p, children: [] });
  const order = new Map(sorted.map((p, i) => [p.id, i]));
  pinned.sort((a, b) => order.get(a.project.id)! - order.get(b.project.id)!);

  for (const name of emptySections) {
    if (!sections.has(name)) sections.set(name, { name, entries: [], count: 0, named: true });
  }
  return { pinned, sections: [...sections.values()], archived };
}

/* ------------------------------------------------------------------------------------------------
 * Moving things: the tree as plain containers, changed, then turned into reorder entries.
 * ---------------------------------------------------------------------------------------------- */

interface Node {
  id: string;
  /** The parent the project keeps (a pinned sub-project, or one whose parent is archived). */
  parentId: string | null;
  /** Shown under a parent that is in the tree: placed at the top level, it leaves that parent. */
  nested: boolean;
  children: string[];
}
interface Model {
  pinned: Node[];
  sections: Array<{ name: string; nodes: Node[] }>;
}

function toModel(tree: SidebarTree): Model {
  const live = new Set<string>();
  for (const e of [...tree.pinned, ...tree.sections.flatMap((s) => s.entries)]) {
    live.add(e.project.id);
    for (const c of e.children) live.add(c.id);
  }
  const node = (e: TreeEntry): Node => {
    const parentId = e.project.parentProjectId ?? null;
    return {
      id: e.project.id,
      parentId,
      nested: Boolean(parentId && live.has(parentId)),
      children: e.children.map((c) => c.id),
    };
  };
  return {
    pinned: tree.pinned.map(node),
    sections: tree.sections.map((s) => ({ name: s.name, nodes: s.entries.map(node) })),
  };
}

/** The node as placed at the top level of a section. */
function topLevel(node: Node): Node {
  return node.nested ? { ...node, parentId: null, nested: false } : node;
}

/** Takes a project out of the model; returns it as a node (with its sub-projects if top level). */
function takeOut(model: Model, id: string): Node | null {
  const lists = [model.pinned, ...model.sections.map((s) => s.nodes)];
  for (const list of lists) {
    const i = list.findIndex((n) => n.id === id);
    if (i >= 0) return list.splice(i, 1)[0]!;
    for (const n of list) {
      const j = n.children.indexOf(id);
      if (j >= 0) {
        n.children.splice(j, 1);
        return { id, parentId: n.id, nested: true, children: [] };
      }
    }
  }
  return null;
}

export type DropTarget =
  | { kind: 'before' | 'after'; refId: string }
  | { kind: 'section'; section: string }
  | { kind: 'pinned' }
  | { kind: 'inside'; parentId: string };

/** Where a project goes; null when the move is not allowed (for example nesting two levels). */
function placeInModel(model: Model, node: Node, target: DropTarget): boolean {
  if (target.kind === 'pinned') {
    model.pinned.push(node);
    return true;
  }
  if (target.kind === 'section') {
    let section = model.sections.find((s) => s.name === target.section);
    if (!section) {
      section = { name: target.section, nodes: [] };
      model.sections.push(section);
    }
    section.nodes.push(topLevel(node));
    return true;
  }
  if (target.kind === 'inside') {
    if (node.children.length > 0 || node.id === target.parentId) return false;
    for (const list of [model.pinned, ...model.sections.map((s) => s.nodes)]) {
      const parent = list.find((n) => n.id === target.parentId);
      if (parent && !parent.nested && parent.parentId === null) {
        parent.children.push(node.id);
        return true;
      }
    }
    return false;
  }
  const lists: Array<{ list: Node[]; pinned: boolean }> = [
    { list: model.pinned, pinned: true },
    ...model.sections.map((s) => ({ list: s.nodes, pinned: false })),
  ];
  for (const { list, pinned } of lists) {
    const i = list.findIndex((n) => n.id === target.refId);
    if (i >= 0) {
      const at = target.kind === 'before' ? i : i + 1;
      list.splice(at, 0, pinned ? node : topLevel(node));
      return true;
    }
    for (const n of list) {
      const j = n.children.indexOf(target.refId);
      if (j < 0) continue;
      if (node.children.length > 0) return false;
      n.children.splice(target.kind === 'before' ? j : j + 1, 0, node.id);
      return true;
    }
  }
  return false;
}

interface Slot {
  id: string;
  pinned: boolean;
  parentProjectId: string | null;
  section: string | null;
}

function flatten(model: Model, archived: readonly Project[]): Slot[] {
  const slots: Slot[] = [];
  for (const n of model.pinned) {
    slots.push({ id: n.id, pinned: true, parentProjectId: n.parentId, section: null });
    for (const c of n.children)
      slots.push({ id: c, pinned: false, parentProjectId: n.id, section: null });
  }
  for (const s of model.sections) {
    for (const n of s.nodes) {
      slots.push({ id: n.id, pinned: false, parentProjectId: n.parentId, section: s.name });
      for (const c of n.children)
        slots.push({ id: c, pinned: false, parentProjectId: n.id, section: null });
    }
  }
  for (const p of archived)
    slots.push({
      id: p.id,
      pinned: false,
      parentProjectId: p.parentProjectId ?? null,
      section: null,
    });
  return slots;
}

export interface ReorderPlan {
  /** What to send to POST /api/projects/reorder. */
  updates: SidebarReorderEntry[];
  /** The same projects as they were: sending these back is the Undo. */
  previous: SidebarReorderEntry[];
}

function entryOf(p: Project, index: number): SidebarReorderEntry {
  return {
    projectId: p.id,
    sortOrder: p.sortOrder ?? index,
    sectionName: p.sectionName ?? null,
    parentProjectId: p.parentProjectId ?? null,
    pinned: Boolean(p.pinned),
  };
}

function planFrom(
  projects: readonly Project[],
  slots: Slot[],
  keepOwnSection: ReadonlySet<string> = new Set(),
): ReorderPlan | null {
  const sorted = sortedProjects(projects);
  const byId = new Map(sorted.map((p) => [p.id, p]));
  const oldIndex = new Map(sorted.map((p, i) => [p.id, i]));
  const updates: SidebarReorderEntry[] = [];
  const previous: SidebarReorderEntry[] = [];
  slots.forEach((slot, index) => {
    const p = byId.get(slot.id);
    if (!p) return;
    // Keep the project's own section name unless it lands in another section
    const sectionName =
      slot.section !== null && sectionOf(p) !== slot.section && !keepOwnSection.has(p.id)
        ? slot.section
        : (p.sectionName ?? null);
    const next: SidebarReorderEntry = {
      projectId: p.id,
      sortOrder: index,
      sectionName,
      parentProjectId: slot.parentProjectId,
      pinned: slot.pinned,
    };
    const before = entryOf(p, oldIndex.get(p.id)!);
    const same =
      p.sortOrder === index &&
      before.sectionName === next.sectionName &&
      before.parentProjectId === next.parentProjectId &&
      before.pinned === next.pinned;
    if (same) return;
    updates.push(next);
    previous.push(before);
  });
  return updates.length > 0 ? { updates, previous } : null;
}

/** Moves one project (with its sub-projects) to a new place. Null when nothing changes or not allowed. */
export function planProjectMove(
  projects: readonly Project[],
  projectId: string,
  target: DropTarget,
  emptySections: readonly string[] = [],
): ReorderPlan | null {
  if ((target.kind === 'before' || target.kind === 'after') && target.refId === projectId)
    return null;
  const tree = buildSidebarTree(projects, emptySections);
  const model = toModel(tree);
  const node = takeOut(model, projectId);
  if (!node) return null;
  if (!placeInModel(model, node, target)) return null;

  // Dropped among projects that stand alone without a header (one project in its category): the
  // project keeps its own section, so a plain reorder never makes a header nobody asked for. It
  // takes the new section only when that one has a header, or when its own section has others.
  const keep = new Set<string>();
  const project = projects.find((p) => p.id === projectId);
  const landed = model.sections.find((s) => s.nodes.some((n) => n.id === projectId));
  if (project && landed && target.kind !== 'section') {
    const before = tree.sections.find((s) => s.name === landed.name);
    const own = sectionOf(project);
    const ownHasOthers = tree.sections
      .find((s) => s.name === own)
      ?.entries.some((e) => e.project.id !== projectId);
    if (before && !showsSectionHeader(before) && !ownHasOthers) keep.add(projectId);
  }
  return planFrom(projects, flatten(model, tree.archived), keep);
}

/** Moves a whole section before or after another one. */
export function planSectionMove(
  projects: readonly Project[],
  section: string,
  target: { kind: 'before' | 'after'; section: string },
  emptySections: readonly string[] = [],
): ReorderPlan | null {
  if (section === target.section) return null;
  const tree = buildSidebarTree(projects, emptySections);
  const model = toModel(tree);
  const from = model.sections.findIndex((s) => s.name === section);
  if (from < 0) return null;
  const [moving] = model.sections.splice(from, 1);
  const to = model.sections.findIndex((s) => s.name === target.section);
  if (to < 0) return null;
  model.sections.splice(target.kind === 'before' ? to : to + 1, 0, moving!);
  return planFrom(projects, flatten(model, tree.archived));
}

/** Renames a section: every project in it carries the new name. */
export function planSectionRename(
  projects: readonly Project[],
  from: string,
  to: string,
  emptySections: readonly string[] = [],
): ReorderPlan | null {
  const name = to.trim();
  if (!name || name === from) return null;
  const tree = buildSidebarTree(projects, emptySections);
  const model = toModel(tree);
  const section = model.sections.find((s) => s.name === from);
  if (!section) return null;
  section.name = name;
  // Every top-level project of the section lands in a section of another name, so each takes it
  return planFrom(projects, flatten(model, tree.archived));
}

/** Applies reorder entries to the projects as shown (the same change the server makes). */
export function applyReorder(
  projects: readonly Project[],
  entries: readonly SidebarReorderEntry[],
): Project[] {
  const byId = new Map(entries.map((e) => [e.projectId, e]));
  return projects.map((p) => {
    const e = byId.get(p.id);
    if (!e) return p;
    const next: Project = { ...p, sortOrder: e.sortOrder };
    if (e.sectionName !== undefined) {
      if (e.sectionName === null) delete next.sectionName;
      else next.sectionName = e.sectionName;
    }
    if (e.parentProjectId !== undefined) next.parentProjectId = e.parentProjectId;
    if (e.pinned !== undefined) next.pinned = e.pinned;
    return next;
  });
}

/** Siblings of a project, in order: the projects a Move up or Move down steps over. */
export function siblingsOf(tree: SidebarTree, projectId: string): string[] {
  const lists: TreeEntry[][] = [tree.pinned, ...tree.sections.map((s) => s.entries)];
  for (const list of lists) {
    if (list.some((e) => e.project.id === projectId)) return list.map((e) => e.project.id);
    for (const e of list) {
      if (e.children.some((c) => c.id === projectId)) return e.children.map((c) => c.id);
    }
  }
  return [];
}

/**
 * The project a drop just after a group lands before: the first project of the next section when
 * that section has no header (projects that stand alone). Null when the group is last or another
 * group follows it, so the space after the group takes no drop.
 */
export function afterGroupRef(tree: SidebarTree, section: string): string | null {
  const i = tree.sections.findIndex((s) => s.name === section);
  const next = i >= 0 ? tree.sections[i + 1] : undefined;
  if (!next || showsSectionHeader(next)) return null;
  return next.entries[0]?.project.id ?? null;
}
