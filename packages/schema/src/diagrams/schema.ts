import { z } from 'zod';

/**
 * Declarative diagram kit schemas for Pharos HTML reports.
 *
 * Agents embed compact JSON specs inside `<figure data-pharos-diagram="flow|sequence|schema|state|systems|tree|ideas|screens">`.
 * Pharos validates each block strictly on publish (`validateReportDiagrams`) and compiles it
 * deterministically at serve time (`compileReportDiagrams`) into responsive, dark-mode-aware,
 * click-to-focus inline SVG using Swiss `.pharos-editorial` tokens.
 */

export const DIAGRAM_TYPES = [
  'flow',
  'sequence',
  'schema',
  'state',
  'systems',
  'tree',
  'ideas',
  'screens',
] as const;

export type DiagramType = (typeof DIAGRAM_TYPES)[number];

const DIAGRAM_TYPE_SET = new Set<string>(DIAGRAM_TYPES);

export function isDiagramType(value: string): value is DiagramType {
  return DIAGRAM_TYPE_SET.has(value);
}

export const DIAGRAM_LIMITS = {
  /** Max boxes in a flow/state/systems/tree/ideas diagram or tables in a schema diagram. */
  nodes: 30,
  /** Max edges/moves/connections/arrows per diagram. */
  edges: 120,
  /** Max steps in a sequence diagram. */
  steps: 40,
  /** Max actors (columns) in a sequence diagram. */
  actors: 12,
  /** Max label characters. */
  labelChars: 80,
  /** Max description characters under a label. */
  descriptionChars: 200,
  /** Max note characters under a sequence step. */
  noteChars: 200,
  /** Max title characters on a diagram spec. */
  titleChars: 160,
  /** Max fields per table in a schema diagram. */
  fields: 40,
  /** Max screens in a screen flow. */
  screens: 12,
  /** Max levels below an idea map's centre. */
  ideaDepth: 3,
  /** Max groups or zones per diagram. */
  groups: 15,
  /** Max embedded data URI length for a screen figure. */
  figureSrcChars: 1_200_000,
  /** Max declarative diagrams in one HTML report. */
  maxDiagramsPerReport: 50,
} as const;

export const SYSTEM_KINDS = [
  'laptop',
  'desktop',
  'server',
  'cloud',
  'database',
  'queue',
  'browser',
  'phone',
  'person',
] as const;

export type SystemKind = (typeof SYSTEM_KINDS)[number];

const DiagramKeySchema = z.string().trim().min(1).max(60);
const DiagramLabelSchema = z.string().trim().min(1).max(DIAGRAM_LIMITS.labelChars);
const DiagramDescriptionSchema = z.string().trim().min(1).max(DIAGRAM_LIMITS.descriptionChars);
const DiagramTitleSchema = z.string().trim().min(1).max(DIAGRAM_LIMITS.titleChars);
const DiagramDirectionSchema = z.enum(['right', 'down']);
const LineStyleSchema = z.enum(['solid', 'dashed']);

/**
 * Only inline raster data URIs are permitted inside sandboxed reports (CSP `img-src data: blob:`).
 * External URLs and `image/svg+xml` are forbidden.
 */
const SAFE_SCREEN_IMAGE_DATA_URI_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;

// ── 1. Flow ──────────────────────────────────────────────────────────────────

export const FlowDiagramSpecSchema = z.strictObject({
  title: DiagramTitleSchema.optional(),
  nodes: z
    .array(
      z.strictObject({
        key: DiagramKeySchema,
        label: DiagramLabelSchema,
        description: DiagramDescriptionSchema.optional(),
        kind: z.enum(['process', 'decision', 'terminal', 'data']).optional(),
      }),
    )
    .min(1)
    .max(
      DIAGRAM_LIMITS.nodes,
      `a flow diagram has at most ${DIAGRAM_LIMITS.nodes} boxes; split it into two diagrams`,
    ),
  edges: z
    .array(
      z.strictObject({
        from: DiagramKeySchema,
        to: DiagramKeySchema,
        label: DiagramLabelSchema.optional(),
        style: LineStyleSchema.optional(),
      }),
    )
    .max(DIAGRAM_LIMITS.edges),
  direction: DiagramDirectionSchema.optional(),
  groups: z
    .array(
      z.strictObject({
        key: DiagramKeySchema,
        label: DiagramLabelSchema,
        nodes: z.array(DiagramKeySchema).min(1),
      }),
    )
    .max(DIAGRAM_LIMITS.groups)
    .optional(),
});

export type FlowDiagramSpec = z.infer<typeof FlowDiagramSpecSchema>;

// ── 2. Sequence ──────────────────────────────────────────────────────────────

export const SequenceDiagramSpecSchema = z.strictObject({
  title: DiagramTitleSchema.optional(),
  actors: z
    .array(
      z.strictObject({
        key: DiagramKeySchema,
        label: DiagramLabelSchema,
      }),
    )
    .min(1)
    .max(DIAGRAM_LIMITS.actors, `a sequence diagram has at most ${DIAGRAM_LIMITS.actors} actors`),
  steps: z
    .array(
      z.strictObject({
        from: DiagramKeySchema,
        to: DiagramKeySchema,
        label: DiagramLabelSchema,
        style: z.enum(['call', 'return', 'async']).optional(),
        note: z.string().trim().min(1).max(DIAGRAM_LIMITS.noteChars).optional(),
      }),
    )
    .max(
      DIAGRAM_LIMITS.steps,
      `a sequence diagram has at most ${DIAGRAM_LIMITS.steps} steps; split it into two diagrams`,
    ),
});

export type SequenceDiagramSpec = z.infer<typeof SequenceDiagramSpecSchema>;

// ── 3. Schema ────────────────────────────────────────────────────────────────

export const SchemaDiagramSpecSchema = z.strictObject({
  title: DiagramTitleSchema.optional(),
  tables: z
    .array(
      z.strictObject({
        key: DiagramKeySchema,
        label: DiagramLabelSchema,
        fields: z
          .array(
            z.strictObject({
              name: z.string().trim().min(1).max(60),
              type: z.string().trim().min(1).max(40).optional(),
              key: z.enum(['primary', 'foreign']).optional(),
              references: DiagramKeySchema.optional(),
            }),
          )
          .max(DIAGRAM_LIMITS.fields),
      }),
    )
    .min(1)
    .max(
      DIAGRAM_LIMITS.nodes,
      `a schema diagram has at most ${DIAGRAM_LIMITS.nodes} tables; split it into two diagrams`,
    ),
});

export type SchemaDiagramSpec = z.infer<typeof SchemaDiagramSpecSchema>;

// ── 4. State ─────────────────────────────────────────────────────────────────

export const StateDiagramSpecSchema = z.strictObject({
  title: DiagramTitleSchema.optional(),
  states: z
    .array(
      z.strictObject({
        key: DiagramKeySchema,
        label: DiagramLabelSchema,
        description: DiagramDescriptionSchema.optional(),
        kind: z.enum(['start', 'normal', 'end']).optional(),
        current: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(
      DIAGRAM_LIMITS.nodes,
      `a state diagram has at most ${DIAGRAM_LIMITS.nodes} states; split it into two diagrams`,
    ),
  moves: z
    .array(
      z.strictObject({
        from: DiagramKeySchema,
        to: DiagramKeySchema,
        label: DiagramLabelSchema.optional(),
        style: LineStyleSchema.optional(),
      }),
    )
    .max(DIAGRAM_LIMITS.edges),
  direction: DiagramDirectionSchema.optional(),
});

export type StateDiagramSpec = z.infer<typeof StateDiagramSpecSchema>;

// ── 5. Systems ───────────────────────────────────────────────────────────────

export const SystemsDiagramSpecSchema = z.strictObject({
  title: DiagramTitleSchema.optional(),
  systems: z
    .array(
      z.strictObject({
        key: DiagramKeySchema,
        label: DiagramLabelSchema,
        description: DiagramDescriptionSchema.optional(),
        kind: z.enum(SYSTEM_KINDS),
      }),
    )
    .min(1)
    .max(
      DIAGRAM_LIMITS.nodes,
      `a systems map has at most ${DIAGRAM_LIMITS.nodes} systems; split it into two diagrams`,
    ),
  connections: z
    .array(
      z.strictObject({
        from: DiagramKeySchema,
        to: DiagramKeySchema,
        label: DiagramLabelSchema.optional(),
        direction: z.enum(['one-way', 'both', 'none']).optional(),
        style: LineStyleSchema.optional(),
      }),
    )
    .max(DIAGRAM_LIMITS.edges),
  zones: z
    .array(
      z.strictObject({
        key: DiagramKeySchema,
        label: DiagramLabelSchema,
        systems: z.array(DiagramKeySchema).min(1),
      }),
    )
    .max(DIAGRAM_LIMITS.groups)
    .optional(),
  direction: DiagramDirectionSchema.optional(),
});

export type SystemsDiagramSpec = z.infer<typeof SystemsDiagramSpecSchema>;

// ── 6. Tree (Decision Tree) ──────────────────────────────────────────────────

export const TreeDiagramSpecSchema = z.strictObject({
  title: DiagramTitleSchema.optional(),
  nodes: z
    .array(
      z.strictObject({
        key: DiagramKeySchema,
        label: DiagramLabelSchema,
        description: DiagramDescriptionSchema.optional(),
        kind: z.enum(['question', 'outcome']),
        tone: z.enum(['good', 'bad', 'neutral']).optional(),
      }),
    )
    .min(1)
    .max(
      DIAGRAM_LIMITS.nodes,
      `a decision tree has at most ${DIAGRAM_LIMITS.nodes} nodes; split it into two diagrams`,
    ),
  branches: z
    .array(
      z.strictObject({
        from: DiagramKeySchema,
        to: DiagramKeySchema,
        label: DiagramLabelSchema,
      }),
    )
    .max(DIAGRAM_LIMITS.edges),
  direction: DiagramDirectionSchema.optional(),
});

export type TreeDiagramSpec = z.infer<typeof TreeDiagramSpecSchema>;

// ── 7. Ideas (Idea Map) ──────────────────────────────────────────────────────

export const IdeasDiagramSpecSchema = z.strictObject({
  title: DiagramTitleSchema.optional(),
  centre: z.strictObject({
    label: DiagramLabelSchema,
  }),
  ideas: z
    .array(
      z.strictObject({
        key: DiagramKeySchema,
        label: DiagramLabelSchema,
        parent: DiagramKeySchema.optional(),
      }),
    )
    .max(
      DIAGRAM_LIMITS.nodes,
      `an idea map has at most ${DIAGRAM_LIMITS.nodes} ideas; split it into two diagrams`,
    ),
  layout: z.enum(['radial', 'tree']).optional(),
});

export type IdeasDiagramSpec = z.infer<typeof IdeasDiagramSpecSchema>;

// ── 8. Screens (Screen Flow) ─────────────────────────────────────────────────

export const ScreensDiagramSpecSchema = z.strictObject({
  title: DiagramTitleSchema.optional(),
  screens: z
    .array(
      z.strictObject({
        key: DiagramKeySchema,
        label: DiagramLabelSchema,
        description: DiagramDescriptionSchema.optional(),
        frame: z.enum(['phone', 'desktop']).optional(),
        figure: z
          .strictObject({
            src: z.string().trim().min(1).max(DIAGRAM_LIMITS.figureSrcChars),
            alt: z.string().trim().min(1).max(300),
          })
          .optional(),
      }),
    )
    .min(1)
    .max(
      DIAGRAM_LIMITS.screens,
      `a screen flow has at most ${DIAGRAM_LIMITS.screens} screens; split it into two diagrams`,
    ),
  arrows: z
    .array(
      z.strictObject({
        from: DiagramKeySchema,
        to: DiagramKeySchema,
        label: DiagramLabelSchema.optional(),
        style: LineStyleSchema.optional(),
      }),
    )
    .max(DIAGRAM_LIMITS.edges),
  direction: DiagramDirectionSchema.optional(),
});

export type ScreensDiagramSpec = z.infer<typeof ScreensDiagramSpecSchema>;

// ── Discriminated union for layout/rendering ─────────────────────────────────

export type DiagramSpecByType = {
  flow: FlowDiagramSpec;
  sequence: SequenceDiagramSpec;
  schema: SchemaDiagramSpec;
  state: StateDiagramSpec;
  systems: SystemsDiagramSpec;
  tree: TreeDiagramSpec;
  ideas: IdeasDiagramSpec;
  screens: ScreensDiagramSpec;
};

export type TypedDiagramSpec = {
  [K in DiagramType]: { type: K; spec: DiagramSpecByType[K] };
}[DiagramType];

export type DiagramProblem = {
  path: string;
  message: string;
};

// ── Semantic validation helpers ──────────────────────────────────────────────

function knownKeys(keys: readonly string[]): string {
  return `${keys.slice(0, 12).join(', ')}${keys.length > 12 ? ', ...' : ''}`;
}

function duplicateKeyProblems(
  items: readonly { key: string }[],
  list: string,
  what: string,
): DiagramProblem[] {
  const seen = new Set<string>();
  const out: DiagramProblem[] = [];
  items.forEach((item, i) => {
    if (seen.has(item.key)) {
      out.push({ path: `${list}[${i}].key`, message: `Two ${what} have the key "${item.key}"` });
    } else {
      seen.add(item.key);
    }
  });
  return out;
}

function graphProblems(
  items: readonly { key: string }[],
  lines: readonly { from: string; to: string }[],
  names: {
    list: string;
    lines: string;
    item: string;
    items?: string;
    line: string;
    picture: string;
    max: number;
  },
): DiagramProblem[] {
  const plural = names.items ?? `${names.item}s`;
  const out: DiagramProblem[] = [];
  if (items.length > names.max) {
    out.push({
      path: names.list,
      message: `${items.length} ${plural}: ${names.picture} has at most ${names.max}; split it into two diagrams`,
    });
  }
  out.push(...duplicateKeyProblems(items, names.list, plural));
  const keys = items.map((n) => n.key);
  const has = new Set(keys);
  lines.forEach((line, i) => {
    for (const end of ['from', 'to'] as const) {
      if (!has.has(line[end])) {
        out.push({
          path: `${names.lines}[${i}].${end}`,
          message: `${names.line}'s "${end}" names "${line[end]}", which is not a ${names.item} in this diagram (its ${plural}: ${knownKeys(keys)})`,
        });
      }
    }
  });
  return out;
}

function unreachable(
  keys: readonly string[],
  roots: readonly string[],
  children: ReadonlyMap<string, readonly string[]>,
): string[] {
  const seen = new Set<string>();
  const stack = [...roots];
  while (stack.length) {
    const key = stack.pop()!;
    if (seen.has(key)) continue;
    seen.add(key);
    stack.push(...(children.get(key) ?? []));
  }
  return keys.filter((key) => !seen.has(key));
}

export function findDiagramProblems(typed: TypedDiagramSpec): DiagramProblem[] {
  switch (typed.type) {
    case 'flow': {
      const spec = typed.spec;
      const out = graphProblems(spec.nodes, spec.edges, {
        list: 'nodes',
        lines: 'edges',
        item: 'box',
        items: 'boxes',
        line: 'An arrow',
        picture: 'a flow diagram',
        max: DIAGRAM_LIMITS.nodes,
      });
      const groups = spec.groups ?? [];
      out.push(...duplicateKeyProblems(groups, 'groups', 'groups'));
      const keys = spec.nodes.map((n) => n.key);
      const has = new Set(keys);
      const grouped = new Map<string, string>();
      groups.forEach((group, i) => {
        group.nodes.forEach((key, k) => {
          if (!has.has(key)) {
            out.push({
              path: `groups[${i}].nodes[${k}]`,
              message: `Group "${group.label}" names "${key}", which is not a box in this diagram (its boxes: ${knownKeys(keys)})`,
            });
          }
          const other = grouped.get(key);
          if (other !== undefined && other !== group.key) {
            out.push({
              path: `groups[${i}].nodes[${k}]`,
              message: `Box "${key}" is in two groups ("${other}" and "${group.key}"); a box sits in one`,
            });
          }
          grouped.set(key, group.key);
        });
      });
      return out;
    }

    case 'sequence': {
      const spec = typed.spec;
      const out: DiagramProblem[] = [];
      if (spec.steps.length > DIAGRAM_LIMITS.steps) {
        out.push({
          path: 'steps',
          message: `${spec.steps.length} steps: a sequence has at most ${DIAGRAM_LIMITS.steps}; split it into two diagrams`,
        });
      }
      if (spec.actors.length > DIAGRAM_LIMITS.actors) {
        out.push({
          path: 'actors',
          message: `${spec.actors.length} actors: a sequence has at most ${DIAGRAM_LIMITS.actors}`,
        });
      }
      out.push(...duplicateKeyProblems(spec.actors, 'actors', 'actors'));
      const keys = spec.actors.map((a) => a.key);
      const has = new Set(keys);
      spec.steps.forEach((step, i) => {
        for (const end of ['from', 'to'] as const) {
          if (!has.has(step[end])) {
            out.push({
              path: `steps[${i}].${end}`,
              message: `A step's "${end}" names "${step[end]}", which is not an actor in this diagram (its actors: ${knownKeys(keys)})`,
            });
          }
        }
      });
      return out;
    }

    case 'schema': {
      const spec = typed.spec;
      const out: DiagramProblem[] = [];
      if (spec.tables.length > DIAGRAM_LIMITS.nodes) {
        out.push({
          path: 'tables',
          message: `${spec.tables.length} tables: a schema diagram has at most ${DIAGRAM_LIMITS.nodes}; split it into two diagrams`,
        });
      }
      out.push(...duplicateKeyProblems(spec.tables, 'tables', 'tables'));
      const keys = spec.tables.map((t) => t.key);
      const has = new Set(keys);
      spec.tables.forEach((table, i) => {
        table.fields.forEach((field, k) => {
          if (field.references !== undefined && !has.has(field.references)) {
            out.push({
              path: `tables[${i}].fields[${k}].references`,
              message: `Field "${table.label}.${field.name}" references "${field.references}", which is not a table in this diagram (its tables: ${knownKeys(keys)})`,
            });
          }
        });
      });
      return out;
    }

    case 'state': {
      const spec = typed.spec;
      const out = graphProblems(spec.states, spec.moves, {
        list: 'states',
        lines: 'moves',
        item: 'state',
        line: 'A move',
        picture: 'a state diagram',
        max: DIAGRAM_LIMITS.nodes,
      });
      const current = spec.states.flatMap((s, i) => (s.current ? [i] : []));
      for (const i of current.slice(1)) {
        out.push({
          path: `states[${i}].current`,
          message: `Two states are marked current ("${spec.states[current[0]!]!.key}" and "${spec.states[i]!.key}"); mark the one it is in now`,
        });
      }
      const kindOf = new Map(spec.states.map((s) => [s.key, s.kind]));
      const looped = new Set<string>();
      spec.moves.forEach((move, i) => {
        if (kindOf.get(move.from) === 'end') {
          out.push({
            path: `moves[${i}].from`,
            message: `"${move.from}" is an end state, so no move leaves it: make it a normal state, or drop the move`,
          });
        }
        if (move.from !== move.to) return;
        if (looped.has(move.from)) {
          out.push({
            path: `moves[${i}]`,
            message: `"${move.from}" has two moves back to itself; put both in one label`,
          });
        }
        looped.add(move.from);
      });
      return out;
    }

    case 'systems': {
      const spec = typed.spec;
      const out = graphProblems(spec.systems, spec.connections, {
        list: 'systems',
        lines: 'connections',
        item: 'system',
        line: 'A connection',
        picture: 'a systems map',
        max: DIAGRAM_LIMITS.nodes,
      });
      const zones = spec.zones ?? [];
      out.push(...duplicateKeyProblems(zones, 'zones', 'zones'));
      const keys = spec.systems.map((s) => s.key);
      const has = new Set(keys);
      const zoned = new Map<string, string>();
      zones.forEach((zone, i) => {
        zone.systems.forEach((key, k) => {
          if (!has.has(key)) {
            out.push({
              path: `zones[${i}].systems[${k}]`,
              message: `Zone "${zone.label}" names "${key}", which is not a system in this diagram (its systems: ${knownKeys(keys)})`,
            });
          }
          const other = zoned.get(key);
          if (other !== undefined && other !== zone.key) {
            out.push({
              path: `zones[${i}].systems[${k}]`,
              message: `System "${key}" is in two zones ("${other}" and "${zone.key}"); a system sits in one`,
            });
          }
          zoned.set(key, zone.key);
        });
      });
      return out;
    }

    case 'tree': {
      const spec = typed.spec;
      const out = graphProblems(spec.nodes, spec.branches, {
        list: 'nodes',
        lines: 'branches',
        item: 'node',
        line: 'A branch',
        picture: 'a decision tree',
        max: DIAGRAM_LIMITS.nodes,
      });
      const byKey = new Map(spec.nodes.map((n) => [n.key, n]));
      const children = new Map<string, string[]>();
      const into = new Set<string>();
      spec.branches.forEach((branch, i) => {
        if (byKey.get(branch.from)?.kind === 'outcome') {
          out.push({
            path: `branches[${i}].from`,
            message: `"${branch.from}" is an outcome, so no branch leaves it: make it a question, or drop the branch`,
          });
        }
        if (into.has(branch.to)) {
          out.push({
            path: `branches[${i}].to`,
            message: `Two branches reach "${branch.to}"; in a tree each node has one way in, so give the second its own outcome`,
          });
        }
        into.add(branch.to);
        children.set(branch.from, [...(children.get(branch.from) ?? []), branch.to]);
      });
      spec.nodes.forEach((n, i) => {
        if (n.kind === 'question' && !children.has(n.key)) {
          out.push({
            path: `nodes[${i}]`,
            message: `Question "${n.key}" has no answers: add a branch from it, or make it an outcome`,
          });
        }
        if (n.kind === 'question' && n.tone) {
          out.push({
            path: `nodes[${i}].tone`,
            message: `Question "${n.key}" has a tone; only an outcome is good, bad or neutral`,
          });
        }
      });
      const keys = spec.nodes.map((n) => n.key);
      const roots = keys.filter((key) => !into.has(key));
      if (roots.length > 1) {
        out.push({
          path: 'nodes',
          message: `${roots.length} nodes have no branch into them (${knownKeys(roots)}); a decision tree starts at one question`,
        });
      }
      const lost = unreachable(keys, roots, children);
      if (lost.length) {
        out.push({
          path: 'branches',
          message: `Branches go round in a loop through ${knownKeys(lost)}; a decision tree only goes forward`,
        });
      }
      return out;
    }

    case 'ideas': {
      const spec = typed.spec;
      const out: DiagramProblem[] = [];
      if (spec.ideas.length > DIAGRAM_LIMITS.nodes) {
        out.push({
          path: 'ideas',
          message: `${spec.ideas.length} ideas: an idea map has at most ${DIAGRAM_LIMITS.nodes}; split it into two diagrams`,
        });
      }
      out.push(...duplicateKeyProblems(spec.ideas, 'ideas', 'ideas'));
      const keys = spec.ideas.map((n) => n.key);
      const parentOf = new Map(spec.ideas.map((n) => [n.key, n.parent]));
      spec.ideas.forEach((idea, i) => {
        if (idea.parent === undefined) return;
        if (!parentOf.has(idea.parent)) {
          out.push({
            path: `ideas[${i}].parent`,
            message: `Idea "${idea.key}" has the parent "${idea.parent}", which is not an idea in this diagram (its ideas: ${knownKeys(keys)}); leave parent out for a branch of the centre`,
          });
          return;
        }
        let depth = 1;
        let at: string | undefined = idea.key;
        const seen = new Set<string>();
        while (at !== undefined && !seen.has(at)) {
          seen.add(at);
          at = parentOf.get(at);
          if (at !== undefined) depth += 1;
        }
        if (at !== undefined) {
          out.push({
            path: `ideas[${i}].parent`,
            message: `Idea "${idea.key}" goes round in a loop of parents; every idea leads back to the centre`,
          });
        } else if (depth > DIAGRAM_LIMITS.ideaDepth) {
          out.push({
            path: `ideas[${i}].parent`,
            message: `Idea "${idea.key}" is ${depth} levels from the centre; an idea map goes ${DIAGRAM_LIMITS.ideaDepth} levels deep, so give the rest a map of their own`,
          });
        }
      });
      return out;
    }

    case 'screens': {
      const spec = typed.spec;
      const out = graphProblems(spec.screens, spec.arrows, {
        list: 'screens',
        lines: 'arrows',
        item: 'screen',
        line: 'An arrow',
        picture: 'a screen flow',
        max: DIAGRAM_LIMITS.screens,
      });
      spec.screens.forEach((screen, i) => {
        if (screen.figure && !SAFE_SCREEN_IMAGE_DATA_URI_RE.test(screen.figure.src)) {
          out.push({
            path: `screens[${i}].figure.src`,
            message: `Screen "${screen.key}" figure.src must be an inline data:image/(png|jpeg|webp|gif);base64,... URI (external URLs and SVG data URIs are not allowed)`,
          });
        }
      });
      return out;
    }
  }
}

function formatZodPath(path: readonly PropertyKey[]): string {
  let out = '';
  for (const part of path) {
    if (typeof part === 'number') {
      out += `[${part}]`;
    } else {
      const key = String(part);
      out += out ? `.${key}` : key;
    }
  }
  return out;
}

const SCHEMA_BY_TYPE: { [K in DiagramType]: z.ZodType<DiagramSpecByType[K]> } = {
  flow: FlowDiagramSpecSchema,
  sequence: SequenceDiagramSpecSchema,
  schema: SchemaDiagramSpecSchema,
  state: StateDiagramSpecSchema,
  systems: SystemsDiagramSpecSchema,
  tree: TreeDiagramSpecSchema,
  ideas: IdeasDiagramSpecSchema,
  screens: ScreensDiagramSpecSchema,
};

export type ParseDiagramSpecResult =
  { ok: true; value: TypedDiagramSpec } | { ok: false; errors: string[] };

const MAX_RETURNED_ERRORS = 25;

function capErrors(errors: string[]): string[] {
  if (errors.length <= MAX_RETURNED_ERRORS) return errors;
  const extra = errors.length - MAX_RETURNED_ERRORS;
  return [...errors.slice(0, MAX_RETURNED_ERRORS), `... and ${extra} more validation issues.`];
}

const ARRAY_LIMIT_KEY: Record<DiagramType, { key: string; max: number; label: string }> = {
  flow: { key: 'nodes', max: DIAGRAM_LIMITS.nodes, label: 'boxes' },
  sequence: { key: 'steps', max: DIAGRAM_LIMITS.steps, label: 'steps' },
  schema: { key: 'tables', max: DIAGRAM_LIMITS.nodes, label: 'tables' },
  state: { key: 'states', max: DIAGRAM_LIMITS.nodes, label: 'states' },
  systems: { key: 'systems', max: DIAGRAM_LIMITS.nodes, label: 'systems' },
  tree: { key: 'nodes', max: DIAGRAM_LIMITS.nodes, label: 'nodes' },
  ideas: { key: 'ideas', max: DIAGRAM_LIMITS.nodes, label: 'ideas' },
  screens: { key: 'screens', max: DIAGRAM_LIMITS.screens, label: 'screens' },
};

const SECONDARY_ARRAY_LIMITS: Partial<
  Record<DiagramType, ReadonlyArray<{ key: string; max: number; label: string }>>
> = {
  flow: [
    { key: 'edges', max: DIAGRAM_LIMITS.edges, label: 'edges' },
    { key: 'groups', max: DIAGRAM_LIMITS.groups, label: 'groups' },
  ],
  sequence: [{ key: 'actors', max: DIAGRAM_LIMITS.actors, label: 'actors' }],
  state: [{ key: 'moves', max: DIAGRAM_LIMITS.edges, label: 'moves' }],
  systems: [
    { key: 'connections', max: DIAGRAM_LIMITS.edges, label: 'connections' },
    { key: 'zones', max: DIAGRAM_LIMITS.groups, label: 'zones' },
  ],
  tree: [{ key: 'branches', max: DIAGRAM_LIMITS.edges, label: 'branches' }],
  screens: [{ key: 'arrows', max: DIAGRAM_LIMITS.edges, label: 'arrows' }],
};

/**
 * Validates an untrusted JSON value against one of the 8 declarative diagram schemas
 * plus all semantic graph integrity checks, returning agent-actionable error messages.
 */
export function parseDiagramSpec(type: DiagramType, raw: unknown): ParseDiagramSpecResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['Diagram spec must be a JSON object.'] };
  }

  // Fast O(1) array-length guard before running Zod item-by-item validation so
  // huge payloads (e.g. 20,000 items) fail immediately instead of blocking the event loop.
  const obj = raw as Record<string, unknown>;
  const limit = ARRAY_LIMIT_KEY[type];
  const primaryList = obj[limit.key];
  if (Array.isArray(primaryList) && primaryList.length > limit.max) {
    return {
      ok: false,
      errors: [
        `${limit.key}: ${primaryList.length} ${limit.label} exceeds maximum ${limit.max}; split into multiple diagrams.`,
      ],
    };
  }
  for (const sec of SECONDARY_ARRAY_LIMITS[type] ?? []) {
    const list = obj[sec.key];
    if (Array.isArray(list) && list.length > sec.max) {
      return {
        ok: false,
        errors: [
          `${sec.key}: ${list.length} ${sec.label} exceeds maximum ${sec.max}; split into multiple diagrams.`,
        ],
      };
    }
  }

  // Allow US spelling `center` as a friendly alias for `centre` on `ideas` diagrams
  // when `centre` is omitted, so smaller models never fail on spelling.
  let candidate: unknown = raw;
  if (type === 'ideas') {
    if (obj.centre === undefined && obj.center !== undefined) {
      const { center, ...rest } = obj;
      candidate = { ...rest, centre: center };
    }
  }

  const parsed = SCHEMA_BY_TYPE[type].safeParse(candidate);
  if (!parsed.success) {
    const errors = parsed.error.issues.map((issue) => {
      const path = formatZodPath(issue.path);
      return path ? `${path}: ${issue.message}` : issue.message;
    });
    return { ok: false, errors: capErrors(errors) };
  }

  const typed = { type, spec: parsed.data } as TypedDiagramSpec;
  const problems = findDiagramProblems(typed);
  if (problems.length > 0) {
    return {
      ok: false,
      errors: capErrors(problems.map((p) => (p.path ? `${p.path}: ${p.message}` : p.message))),
    };
  }

  return { ok: true, value: typed };
}
