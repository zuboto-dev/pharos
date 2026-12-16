import { z } from 'zod';

/**
 * Declarative chart kit schemas for Pharos HTML reports (Phase B).
 *
 * Agents embed compact JSON specs inside `<figure data-pharos-chart="waterfall|sankey|quadrant|swimlane|plan-bars|dumbbell">`.
 * Pharos validates each block strictly on publish (`validateReportCharts`) with O(1) array-size
 * guards and compiles it deterministically at serve time (`compileReportCharts`) into responsive,
 * dark-mode-aware, click-to-focus inline SVG using Swiss `.pharos-editorial` tokens.
 */

export const CHART_TYPES = [
  'waterfall',
  'sankey',
  'quadrant',
  'swimlane',
  'plan-bars',
  'dumbbell',
  'bar',
  'line',
  'bar-table',
] as const;

export type ChartType = (typeof CHART_TYPES)[number];

const CHART_TYPE_SET = new Set<string>(CHART_TYPES);

export function isChartType(value: string): value is ChartType {
  return CHART_TYPE_SET.has(value);
}

export const CHART_LIMITS = {
  /** Max steps in a waterfall chart (excluding start and final total). */
  waterfallSteps: 24,
  /** Max nodes in a sankey chart. */
  sankeyNodes: 36,
  /** Max flows in a sankey chart. */
  sankeyFlows: 80,
  /** Max stages (columns) in a sankey chart. */
  sankeyColumns: 6,
  /** Max items in a quadrant chart. */
  quadrantItems: 24,
  /** Max lanes in a swimlane chart. */
  swimLanes: 8,
  /** Max steps in a swimlane chart. */
  swimSteps: 30,
  /** Max handoff arrows in a swimlane chart. */
  swimArrows: 60,
  /** Max items in a plan-bars chart. */
  planItems: 40,
  /** Max lanes in a plan-bars chart. */
  planLanes: 12,
  /** Max vertical gate lines in a plan-bars chart. */
  planGates: 6,
  /** Max rows in a dumbbell chart. */
  dumbbellItems: 30,
  /** Max items in a single-series bar chart. */
  barItems: 24,
  /** Max categories in a multi-series bar chart. */
  barCategories: 16,
  /** Max series in a bar chart. */
  barSeries: 4,
  /** Max X points in a line chart. */
  linePoints: 36,
  /** Max series in a line chart. */
  lineSeries: 4,
  /** Max rows in a bar-table chart. */
  barTableRows: 24,
  /** Max extra columns in a bar-table chart. */
  barTableExtraColumns: 3,
  /** Max label characters. */
  labelChars: 80,
  /** Max note characters. */
  noteChars: 200,
  /** Max title characters. */
  titleChars: 160,
  /** Max unit/prefix/suffix characters. */
  unitChars: 24,
  /** Max wait/handoff label characters. */
  waitChars: 32,
  /** Max source citations attached to a single chart. */
  maxSources: 12,
  /** Max declarative charts in one HTML report. */
  maxChartsPerReport: 50,
} as const;

export const CHART_TONES = ['neutral', 'accent', 'warn', 'danger'] as const;
export type ChartTone = (typeof CHART_TONES)[number];

export const QUADRANT_PLACES = ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'] as const;
export type QuadrantPlace = (typeof QUADRANT_PLACES)[number];

/** Safe numeric magnitude ceiling (1e15) so sums, spans, and SVG coordinates never overflow to Infinity/NaN. */
export const MAX_CHART_NUMBER = 1e15;
/** Minimum positive Sankey flow magnitude so `280 / maxColSum` stays finite without floating-point overflow. */
export const MIN_SANKEY_FLOW_VALUE = 1e-9;

const ChartKeySchema = z.string().trim().min(1).max(60);
const ChartLabelSchema = z.string().trim().min(1).max(CHART_LIMITS.labelChars);
const ChartNoteSchema = z.string().trim().min(1).max(CHART_LIMITS.noteChars);
const ChartTitleSchema = z.string().trim().min(1).max(CHART_LIMITS.titleChars);
const ChartUnitSchema = z.string().trim().min(1).max(CHART_LIMITS.unitChars);
const ChartWaitSchema = z.string().trim().min(1).max(CHART_LIMITS.waitChars);
const ChartDateSchema = z.string().trim().min(1).max(20);
const ChartToneSchema = z.enum(CHART_TONES);

export const ChartSourceRefSchema = z.strictObject({
  /** Optional Pharos attached file ID (auto-linked into report sources and clickable in the Sources panel). */
  fileId: z.string().trim().min(1).max(120).optional(),
  label: ChartLabelSchema,
  note: ChartNoteSchema.optional(),
});
export type ChartSourceRef = z.infer<typeof ChartSourceRefSchema>;

const ChartSourcesSchema = z
  .array(ChartSourceRefSchema)
  .max(
    CHART_LIMITS.maxSources,
    `a chart supports at most ${CHART_LIMITS.maxSources} source citations`,
  );
const FiniteNumberSchema = z
  .number()
  .finite()
  .min(-MAX_CHART_NUMBER, `number must be >= -${MAX_CHART_NUMBER}`)
  .max(MAX_CHART_NUMBER, `number must be <= ${MAX_CHART_NUMBER}`);

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Strict calendar date validation (`YYYY-MM-DD`, years 0001–9999, rejecting impossible dates like 2026-02-30). */
export function isValidIsoDate(raw: string): boolean {
  const m = ISO_DATE_RE.exec(raw.trim());
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(0);
  dt.setUTCFullYear(year, month - 1, day);
  dt.setUTCHours(0, 0, 0, 0);
  return (
    dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day
  );
}

// ── 1. Waterfall ─────────────────────────────────────────────────────────────

export const WaterfallChartSpecSchema = z.strictObject({
  title: ChartTitleSchema.optional(),
  start: z
    .strictObject({
      label: ChartLabelSchema,
      value: FiniteNumberSchema,
      note: ChartNoteSchema.optional(),
    })
    .optional(),
  steps: z
    .array(
      z.strictObject({
        label: ChartLabelSchema,
        value: FiniteNumberSchema.optional(),
        kind: z.enum(['delta', 'subtotal', 'total']).optional(),
        note: ChartNoteSchema.optional(),
      }),
    )
    .min(1)
    .max(
      CHART_LIMITS.waterfallSteps,
      `a waterfall chart has at most ${CHART_LIMITS.waterfallSteps} steps; split it into two charts`,
    ),
  totalLabel: ChartLabelSchema.optional(),
  showTotal: z.boolean().optional(),
  better: z.enum(['up', 'down']).optional(),
  unit: ChartUnitSchema.optional(),
  prefix: ChartUnitSchema.optional(),
  suffix: ChartUnitSchema.optional(),
  sources: ChartSourcesSchema.optional(),
});

export type WaterfallChartSpec = z.infer<typeof WaterfallChartSpecSchema>;

// ── 2. Sankey ────────────────────────────────────────────────────────────────

export const SankeyChartSpecSchema = z.strictObject({
  title: ChartTitleSchema.optional(),
  nodes: z
    .array(
      z.strictObject({
        key: ChartKeySchema,
        label: ChartLabelSchema,
        column: z.number().int().min(0).max(CHART_LIMITS.sankeyColumns - 1).optional(),
        tone: ChartToneSchema.optional(),
        note: ChartNoteSchema.optional(),
      }),
    )
    .min(2)
    .max(
      CHART_LIMITS.sankeyNodes,
      `a sankey chart has at most ${CHART_LIMITS.sankeyNodes} nodes; group small categories`,
    ),
  flows: z
    .array(
      z.strictObject({
        from: ChartKeySchema,
        to: ChartKeySchema,
        value: FiniteNumberSchema.min(
          MIN_SANKEY_FLOW_VALUE,
          `flow value must be >= ${MIN_SANKEY_FLOW_VALUE}`,
        ),
        tone: ChartToneSchema.optional(),
        note: ChartNoteSchema.optional(),
      }),
    )
    .min(1)
    .max(
      CHART_LIMITS.sankeyFlows,
      `a sankey chart has at most ${CHART_LIMITS.sankeyFlows} flows; group small flows`,
    ),
  columns: z.array(ChartLabelSchema).max(CHART_LIMITS.sankeyColumns).optional(),
  unit: ChartUnitSchema.optional(),
  prefix: ChartUnitSchema.optional(),
  suffix: ChartUnitSchema.optional(),
  sources: ChartSourcesSchema.optional(),
});

export type SankeyChartSpec = z.infer<typeof SankeyChartSpecSchema>;

// ── 3. Quadrant ──────────────────────────────────────────────────────────────

const QuadrantAxisSchema = z.strictObject({
  label: ChartLabelSchema,
  low: ChartLabelSchema.optional(),
  high: ChartLabelSchema.optional(),
  min: FiniteNumberSchema.optional(),
  max: FiniteNumberSchema.optional(),
  mid: FiniteNumberSchema.optional(),
});

export const QuadrantChartSpecSchema = z.strictObject({
  title: ChartTitleSchema.optional(),
  xAxis: QuadrantAxisSchema,
  yAxis: QuadrantAxisSchema,
  quadrants: z.strictObject({
    topLeft: ChartLabelSchema,
    topRight: ChartLabelSchema,
    bottomLeft: ChartLabelSchema,
    bottomRight: ChartLabelSchema,
  }),
  highlight: ChartLabelSchema.optional(),
  items: z
    .array(
      z.strictObject({
        key: ChartKeySchema.optional(),
        label: ChartLabelSchema,
        x: FiniteNumberSchema,
        y: FiniteNumberSchema,
        emphasis: z.boolean().optional(),
        tone: ChartToneSchema.optional(),
        note: ChartNoteSchema.optional(),
      }),
    )
    .min(1)
    .max(
      CHART_LIMITS.quadrantItems,
      `a quadrant chart has at most ${CHART_LIMITS.quadrantItems} items; keep the ones that matter`,
    ),
  sources: ChartSourcesSchema.optional(),
});

export type QuadrantChartSpec = z.infer<typeof QuadrantChartSpecSchema>;

// ── 4. Swimlane ──────────────────────────────────────────────────────────────

export const SwimlaneChartSpecSchema = z.strictObject({
  title: ChartTitleSchema.optional(),
  lanes: z
    .array(
      z.strictObject({
        key: ChartKeySchema,
        label: ChartLabelSchema,
      }),
    )
    .min(1)
    .max(
      CHART_LIMITS.swimLanes,
      `a swimlane chart has at most ${CHART_LIMITS.swimLanes} lanes; group teams that work together`,
    ),
  steps: z
    .array(
      z.strictObject({
        key: ChartKeySchema,
        lane: ChartKeySchema,
        label: ChartLabelSchema,
        kind: z.enum(['step', 'milestone']).optional(),
        status: z.enum(['done', 'active', 'waiting', 'blocked']).optional(),
        wait: ChartWaitSchema.optional(),
        note: ChartNoteSchema.optional(),
      }),
    )
    .min(1)
    .max(
      CHART_LIMITS.swimSteps,
      `a swimlane chart has at most ${CHART_LIMITS.swimSteps} steps; split it into two charts`,
    ),
  handoffs: z
    .array(
      z.strictObject({
        from: ChartKeySchema,
        to: ChartKeySchema,
        label: ChartWaitSchema.optional(),
        style: z.enum(['solid', 'dashed']).optional(),
      }),
    )
    .max(CHART_LIMITS.swimArrows)
    .optional(),
  sources: ChartSourcesSchema.optional(),
});

export type SwimlaneChartSpec = z.infer<typeof SwimlaneChartSpecSchema>;

// ── 5. Plan Bars ─────────────────────────────────────────────────────────────

export const PlanBarsChartSpecSchema = z.strictObject({
  title: ChartTitleSchema.optional(),
  lanes: z.array(ChartLabelSchema).max(CHART_LIMITS.planLanes).optional(),
  today: ChartDateSchema.optional(),
  gates: z
    .array(
      z.strictObject({
        date: ChartDateSchema,
        label: ChartWaitSchema,
      }),
    )
    .max(CHART_LIMITS.planGates)
    .optional(),
  items: z
    .array(
      z.strictObject({
        key: ChartKeySchema,
        label: ChartLabelSchema,
        lane: ChartLabelSchema.optional(),
        start: ChartDateSchema.optional(),
        end: ChartDateSchema.optional(),
        date: ChartDateSchema.optional(),
        status: z.enum(['todo', 'doing', 'blocked', 'done', 'late']).optional(),
        dependsOn: z.array(ChartKeySchema).max(CHART_LIMITS.planItems).optional(),
        note: ChartNoteSchema.optional(),
      }),
    )
    .min(1)
    .max(
      CHART_LIMITS.planItems,
      `a plan-bars chart has at most ${CHART_LIMITS.planItems} items; split the schedule or show stages`,
    ),
  sources: ChartSourcesSchema.optional(),
});

export type PlanBarsChartSpec = z.infer<typeof PlanBarsChartSpecSchema>;

// ── 6. Dumbbell ──────────────────────────────────────────────────────────────

export const DumbbellChartSpecSchema = z.strictObject({
  title: ChartTitleSchema.optional(),
  firstLabel: ChartLabelSchema.optional(),
  secondLabel: ChartLabelSchema.optional(),
  better: z.enum(['up', 'down']).optional(),
  sort: z.enum(['gap', 'input']).optional(),
  unit: ChartUnitSchema.optional(),
  prefix: ChartUnitSchema.optional(),
  suffix: ChartUnitSchema.optional(),
  items: z
    .array(
      z.strictObject({
        key: ChartKeySchema.optional(),
        label: ChartLabelSchema,
        first: FiniteNumberSchema,
        second: FiniteNumberSchema,
        note: ChartNoteSchema.optional(),
      }),
    )
    .min(1)
    .max(
      CHART_LIMITS.dumbbellItems,
      `a dumbbell chart has at most ${CHART_LIMITS.dumbbellItems} rows; show the top shifts`,
    ),
  sources: ChartSourcesSchema.optional(),
});

export type DumbbellChartSpec = z.infer<typeof DumbbellChartSpecSchema>;

// ── Shared target/threshold line ─────────────────────────────────────────────

const ChartTargetLineSchema = z.strictObject({
  value: FiniteNumberSchema,
  label: ChartLabelSchema.optional(),
  tone: ChartToneSchema.optional(),
});

// ── 7. Bar (vertical/horizontal, single or multi-series grouped/stacked) ─────

export const BarChartSpecSchema = z.strictObject({
  title: ChartTitleSchema.optional(),
  orientation: z.enum(['vertical', 'horizontal']).optional(),
  mode: z.enum(['grouped', 'stacked']).optional(),
  unit: ChartUnitSchema.optional(),
  prefix: ChartUnitSchema.optional(),
  suffix: ChartUnitSchema.optional(),
  target: ChartTargetLineSchema.optional(),
  items: z
    .array(
      z.strictObject({
        key: ChartKeySchema.optional(),
        label: ChartLabelSchema,
        value: FiniteNumberSchema,
        tone: ChartToneSchema.optional(),
        note: ChartNoteSchema.optional(),
      }),
    )
    .min(1)
    .max(
      CHART_LIMITS.barItems,
      `a bar chart has at most ${CHART_LIMITS.barItems} items; group the long tail`,
    )
    .optional(),
  categories: z
    .array(ChartLabelSchema)
    .min(1)
    .max(
      CHART_LIMITS.barCategories,
      `a multi-series bar chart has at most ${CHART_LIMITS.barCategories} categories`,
    )
    .optional(),
  series: z
    .array(
      z.strictObject({
        key: ChartKeySchema.optional(),
        label: ChartLabelSchema,
        tone: ChartToneSchema.optional(),
        values: z.array(FiniteNumberSchema).min(1).max(CHART_LIMITS.barCategories),
      }),
    )
    .min(1)
    .max(
      CHART_LIMITS.barSeries,
      `a bar chart supports at most ${CHART_LIMITS.barSeries} series to keep comparisons readable`,
    )
    .optional(),
  sources: ChartSourcesSchema.optional(),
});

export type BarChartSpec = z.infer<typeof BarChartSpecSchema>;

// ── 8. Line (single or multi-series with direct end-of-line labels) ──────────

export const LineChartSpecSchema = z.strictObject({
  title: ChartTitleSchema.optional(),
  xLabels: z
    .array(ChartLabelSchema)
    .min(2, 'a line chart needs at least 2 points along the X-axis')
    .max(
      CHART_LIMITS.linePoints,
      `a line chart supports at most ${CHART_LIMITS.linePoints} X-axis points; aggregate to coarser buckets`,
    ),
  series: z
    .array(
      z.strictObject({
        key: ChartKeySchema.optional(),
        label: ChartLabelSchema,
        tone: ChartToneSchema.optional(),
        style: z.enum(['solid', 'dashed']).optional(),
        values: z.array(FiniteNumberSchema.nullable()).min(2).max(CHART_LIMITS.linePoints),
        note: ChartNoteSchema.optional(),
      }),
    )
    .min(1)
    .max(
      CHART_LIMITS.lineSeries,
      `a line chart supports at most ${CHART_LIMITS.lineSeries} series to avoid spaghetti plots`,
    ),
  area: z.boolean().optional(),
  yMin: FiniteNumberSchema.optional(),
  yMax: FiniteNumberSchema.optional(),
  target: ChartTargetLineSchema.optional(),
  unit: ChartUnitSchema.optional(),
  prefix: ChartUnitSchema.optional(),
  suffix: ChartUnitSchema.optional(),
  sources: ChartSourcesSchema.optional(),
});

export type LineChartSpec = z.infer<typeof LineChartSpecSchema>;

// ── 9. Bar Table (ranked Swiss executive table with inline proportional bars) ─

export const BarTableChartSpecSchema = z.strictObject({
  title: ChartTitleSchema.optional(),
  labelHeading: ChartLabelSchema.optional(),
  valueHeading: ChartLabelSchema.optional(),
  extraColumns: z
    .array(ChartLabelSchema)
    .max(
      CHART_LIMITS.barTableExtraColumns,
      `a bar-table chart supports at most ${CHART_LIMITS.barTableExtraColumns} extra columns`,
    )
    .optional(),
  sort: z.enum(['desc', 'asc', 'input']).optional(),
  unit: ChartUnitSchema.optional(),
  prefix: ChartUnitSchema.optional(),
  suffix: ChartUnitSchema.optional(),
  max: FiniteNumberSchema.optional(),
  rows: z
    .array(
      z.strictObject({
        key: ChartKeySchema.optional(),
        label: ChartLabelSchema,
        value: FiniteNumberSchema,
        tone: ChartToneSchema.optional(),
        extra: z.array(ChartLabelSchema).max(CHART_LIMITS.barTableExtraColumns).optional(),
        note: ChartNoteSchema.optional(),
      }),
    )
    .min(1)
    .max(
      CHART_LIMITS.barTableRows,
      `a bar-table chart has at most ${CHART_LIMITS.barTableRows} rows; show the top items`,
    ),
  sources: ChartSourcesSchema.optional(),
});

export type BarTableChartSpec = z.infer<typeof BarTableChartSpecSchema>;

// ── Discriminated union ──────────────────────────────────────────────────────

export type ChartSpecByType = {
  waterfall: WaterfallChartSpec;
  sankey: SankeyChartSpec;
  quadrant: QuadrantChartSpec;
  swimlane: SwimlaneChartSpec;
  'plan-bars': PlanBarsChartSpec;
  dumbbell: DumbbellChartSpec;
  bar: BarChartSpec;
  line: LineChartSpec;
  'bar-table': BarTableChartSpec;
};

export type TypedChartSpec = {
  [K in ChartType]: { type: K; spec: ChartSpecByType[K] };
}[ChartType];

export type ChartProblem = {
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
): ChartProblem[] {
  const seen = new Set<string>();
  const out: ChartProblem[] = [];
  items.forEach((item, i) => {
    if (seen.has(item.key)) {
      out.push({ path: `${list}[${i}].key`, message: `Two ${what} have the key "${item.key}"` });
    } else {
      seen.add(item.key);
    }
  });
  return out;
}

/** Longest-path DAG column assignment for Sankey. Returns null if the graph contains a cycle. */
export function computeSankeyColumns(
  nodes: readonly { key: string; column?: number }[],
  flows: readonly { from: string; to: string }[],
): Map<string, number> | null {
  const col = new Map<string, number>();
  for (const n of nodes) col.set(n.key, n.column ?? 0);
  const maxPasses = nodes.length + 1;
  for (let pass = 0; pass <= maxPasses; pass++) {
    let moved = false;
    for (const { from, to } of flows) {
      if (!col.has(from) || !col.has(to)) continue;
      const next = col.get(from)! + 1;
      if (next > col.get(to)!) {
        col.set(to, next);
        moved = true;
      }
    }
    if (!moved) return col;
  }
  return null;
}

export function resolveQuadrantHighlight(
  spec: QuadrantChartSpec,
): QuadrantPlace | null {
  if (!spec.highlight) return null;
  if ((QUADRANT_PLACES as readonly string[]).includes(spec.highlight)) {
    return spec.highlight as QuadrantPlace;
  }
  for (const place of QUADRANT_PLACES) {
    if (spec.quadrants[place] === spec.highlight) return place;
  }
  return null;
}

export function findChartProblems(typed: TypedChartSpec): ChartProblem[] {
  switch (typed.type) {
    case 'waterfall': {
      const spec = typed.spec;
      const out: ChartProblem[] = [];
      let running = spec.start?.value ?? 0;
      spec.steps.forEach((step, i) => {
        const kind = step.kind ?? 'delta';
        if (kind === 'delta') {
          if (step.value === undefined) {
            out.push({
              path: `steps[${i}].value`,
              message: `Step "${step.label}" is a delta step and requires a numeric value`,
            });
          } else {
            running += step.value;
          }
        } else if (step.value !== undefined) {
          const tol = Math.max(1e-6, Math.abs(running) * 1e-4);
          if (Math.abs(step.value - running) > tol) {
            out.push({
              path: `steps[${i}].value`,
              message: `${kind === 'subtotal' ? 'Subtotal' : 'Total'} "${step.label}" has value ${step.value}, but running sum is ${Math.round(running * 1000) / 1000}; omit value to compute it automatically`,
            });
          }
        }
      });
      return out;
    }

    case 'sankey': {
      const spec = typed.spec;
      const out: ChartProblem[] = [];
      out.push(...duplicateKeyProblems(spec.nodes, 'nodes', 'nodes'));
      const keys = spec.nodes.map((n) => n.key);
      const has = new Set(keys);
      const seenPairs = new Set<string>();
      const used = new Set<string>();
      const explicitCol = new Map(
        spec.nodes.filter((n) => n.column !== undefined).map((n) => [n.key, n.column!]),
      );

      spec.flows.forEach((flow, i) => {
        for (const end of ['from', 'to'] as const) {
          if (!has.has(flow[end])) {
            out.push({
              path: `flows[${i}].${end}`,
              message: `Flow "${end}" names "${flow[end]}", which is not a node in this sankey (its nodes: ${knownKeys(keys)})`,
            });
          }
        }
        if (flow.from === flow.to) {
          out.push({
            path: `flows[${i}]`,
            message: `Node "${flow.from}" cannot flow into itself`,
          });
        }
        const pair = JSON.stringify([flow.from, flow.to]);
        if (seenPairs.has(pair)) {
          out.push({
            path: `flows[${i}]`,
            message: `Duplicate flow from "${flow.from}" to "${flow.to}"; combine them into one flow`,
          });
        }
        seenPairs.add(pair);
        used.add(flow.from);
        used.add(flow.to);

        const cFrom = explicitCol.get(flow.from);
        const cTo = explicitCol.get(flow.to);
        if (cFrom !== undefined && cTo !== undefined && cFrom >= cTo) {
          out.push({
            path: `flows[${i}]`,
            message: `Flow from "${flow.from}" (column ${cFrom}) to "${flow.to}" (column ${cTo}) must move to a later column`,
          });
        }
      });

      spec.nodes.forEach((n, i) => {
        if (!used.has(n.key)) {
          out.push({
            path: `nodes[${i}]`,
            message: `Node "${n.key}" has no incoming or outgoing flow`,
          });
        }
      });

      const validFlows = spec.flows.filter(
        (f) => f.from !== f.to && has.has(f.from) && has.has(f.to),
      );
      const cols = computeSankeyColumns(spec.nodes, validFlows);
      if (!cols) {
        out.push({
          path: 'flows',
          message:
            'Sankey flows form a cycle; sankey charts only flow forward (use a state or flow diagram for loops)',
        });
        return out;
      }

      // Reject explicit node.column assignments that incoming flows would push into a later column
      spec.nodes.forEach((n, i) => {
        if (n.column !== undefined && cols.get(n.key) !== n.column) {
          out.push({
            path: `nodes[${i}].column`,
            message: `Node "${n.key}" specifies column ${n.column}, but incoming flows require at least column ${cols.get(n.key)}; increase column or omit it to auto-place`,
          });
        }
      });

      const depth = Math.max(0, ...cols.values()) + 1;
      if (depth > CHART_LIMITS.sankeyColumns) {
        out.push({
          path: 'flows',
          message: `Sankey has ${depth} stages (maximum ${CHART_LIMITS.sankeyColumns}); combine intermediate steps`,
        });
      }
      if (spec.columns && spec.columns.length !== depth) {
        out.push({
          path: 'columns',
          message: `${spec.columns.length} column headings provided for ${depth} stages; provide one per stage or omit columns`,
        });
      }
      return out;
    }

    case 'quadrant': {
      const spec = typed.spec;
      const out: ChartProblem[] = [];
      const xMin = spec.xAxis.min ?? 0;
      const xMax = spec.xAxis.max ?? 100;
      const yMin = spec.yAxis.min ?? 0;
      const yMax = spec.yAxis.max ?? 100;

      if (xMin >= xMax) {
        out.push({
          path: 'xAxis.max',
          message: `xAxis max (${xMax}) must be greater than min (${xMin})`,
        });
      }
      if (yMin >= yMax) {
        out.push({
          path: 'yAxis.max',
          message: `yAxis max (${yMax}) must be greater than min (${yMin})`,
        });
      }
      if (spec.xAxis.mid !== undefined && (spec.xAxis.mid <= xMin || spec.xAxis.mid >= xMax)) {
        out.push({
          path: 'xAxis.mid',
          message: `xAxis mid (${spec.xAxis.mid}) must lie strictly between ${xMin} and ${xMax}`,
        });
      }
      if (spec.yAxis.mid !== undefined && (spec.yAxis.mid <= yMin || spec.yAxis.mid >= yMax)) {
        out.push({
          path: 'yAxis.mid',
          message: `yAxis mid (${spec.yAxis.mid}) must lie strictly between ${yMin} and ${yMax}`,
        });
      }

      if (spec.highlight !== undefined && resolveQuadrantHighlight(spec) === null) {
        const names = QUADRANT_PLACES.map((p) => spec.quadrants[p]);
        out.push({
          path: 'highlight',
          message: `highlight "${spec.highlight}" is not a quadrant name or key (valid: ${QUADRANT_PLACES.join(', ')} or ${names.join(', ')})`,
        });
      }

      const keyed = spec.items
        .map((item, i) => (item.key ? { key: item.key, i } : null))
        .filter((v): v is { key: string; i: number } => v !== null);
      const seenKeys = new Set<string>();
      for (const entry of keyed) {
        if (seenKeys.has(entry.key)) {
          out.push({
            path: `items[${entry.i}].key`,
            message: `Two items have the key "${entry.key}"`,
          });
        }
        seenKeys.add(entry.key);
      }

      spec.items.forEach((item, i) => {
        if (xMin < xMax && (item.x < xMin || item.x > xMax)) {
          out.push({
            path: `items[${i}].x`,
            message: `Item "${item.label}" has x=${item.x}, outside xAxis range [${xMin}, ${xMax}]`,
          });
        }
        if (yMin < yMax && (item.y < yMin || item.y > yMax)) {
          out.push({
            path: `items[${i}].y`,
            message: `Item "${item.label}" has y=${item.y}, outside yAxis range [${yMin}, ${yMax}]`,
          });
        }
      });

      return out;
    }

    case 'swimlane': {
      const spec = typed.spec;
      const out: ChartProblem[] = [];
      out.push(
        ...duplicateKeyProblems(spec.lanes, 'lanes', 'lanes'),
        ...duplicateKeyProblems(spec.steps, 'steps', 'steps'),
      );
      const laneKeys = spec.lanes.map((l) => l.key);
      const laneSet = new Set(laneKeys);
      const stepKeys = spec.steps.map((s) => s.key);
      const stepSet = new Set(stepKeys);

      spec.steps.forEach((step, i) => {
        if (!laneSet.has(step.lane)) {
          out.push({
            path: `steps[${i}].lane`,
            message: `Step "${step.key}" names lane "${step.lane}", which is not in this swimlane (its lanes: ${knownKeys(laneKeys)})`,
          });
        }
      });

      (spec.handoffs ?? []).forEach((h, i) => {
        for (const end of ['from', 'to'] as const) {
          if (!stepSet.has(h[end])) {
            out.push({
              path: `handoffs[${i}].${end}`,
              message: `Handoff "${end}" names "${h[end]}", which is not a step in this swimlane (its steps: ${knownKeys(stepKeys)})`,
            });
          }
        }
        if (h.from === h.to) {
          out.push({
            path: `handoffs[${i}]`,
            message: `Handoff cannot point from "${h.from}" to itself`,
          });
        }
      });
      return out;
    }

    case 'plan-bars': {
      const spec = typed.spec;
      const out: ChartProblem[] = [];
      out.push(...duplicateKeyProblems(spec.items, 'items', 'items'));

      const laneSet = new Set<string>();
      (spec.lanes ?? []).forEach((lane, i) => {
        if (laneSet.has(lane)) {
          out.push({ path: `lanes[${i}]`, message: `Two lanes are called "${lane}"` });
        }
        laneSet.add(lane);
      });

      if (spec.today !== undefined && !isValidIsoDate(spec.today)) {
        out.push({
          path: 'today',
          message: `"${spec.today}" is not a valid calendar date (expected YYYY-MM-DD with year 0001–9999)`,
        });
      }

      (spec.gates ?? []).forEach((gate, i) => {
        if (!isValidIsoDate(gate.date)) {
          out.push({
            path: `gates[${i}].date`,
            message: `Gate "${gate.label}" has invalid date "${gate.date}" (expected YYYY-MM-DD with year 0001–9999)`,
          });
        }
      });

      const itemKeys = spec.items.map((item) => item.key);
      const itemSet = new Set(itemKeys);

      spec.items.forEach((item, i) => {
        const at = `items[${i}]`;
        for (const field of ['start', 'end', 'date'] as const) {
          const val = item[field];
          if (val !== undefined && !isValidIsoDate(val)) {
            out.push({
              path: `${at}.${field}`,
              message: `Item "${item.key}" has invalid ${field} "${val}" (expected YYYY-MM-DD with year 0001–9999)`,
            });
          }
        }

        if (item.date && (item.start || item.end)) {
          out.push({
            path: at,
            message: `Item "${item.key}" has both date and start/end; use date for a milestone or start+end for a bar`,
          });
        } else if (!item.date && !(item.start && item.end)) {
          out.push({
            path: at,
            message: `Item "${item.key}" must specify either start and end (bar) or date (milestone)`,
          });
        }

        if (
          item.start &&
          item.end &&
          isValidIsoDate(item.start) &&
          isValidIsoDate(item.end) &&
          item.start > item.end
        ) {
          out.push({
            path: `${at}.end`,
            message: `Item "${item.key}" ends ${item.end}, before its start ${item.start}`,
          });
        }

        if (spec.lanes && spec.lanes.length > 0 && item.lane && !laneSet.has(item.lane)) {
          out.push({
            path: `${at}.lane`,
            message: `Item "${item.key}" names lane "${item.lane}", which is not listed in lanes (its lanes: ${knownKeys(spec.lanes)})`,
          });
        }

        (item.dependsOn ?? []).forEach((dep, d) => {
          if (dep === item.key) {
            out.push({
              path: `${at}.dependsOn[${d}]`,
              message: `Item "${item.key}" cannot depend on itself`,
            });
          } else if (!itemSet.has(dep)) {
            out.push({
              path: `${at}.dependsOn[${d}]`,
              message: `Item "${item.key}" depends on "${dep}", which is not an item in this plan (its items: ${knownKeys(itemKeys)})`,
            });
          }
        });
      });

      // Detect circular dependsOn loops via Kahn's topological sort (over unique item keys)
      const uniqueKeys = [...itemSet];
      const inDegree = new Map<string, number>(uniqueKeys.map((k) => [k, 0]));
      const dependents = new Map<string, string[]>(uniqueKeys.map((k) => [k, []]));
      const seenItemDeps = new Map<string, Set<string>>();
      for (const item of spec.items) {
        let seen = seenItemDeps.get(item.key);
        if (!seen) {
          seen = new Set<string>();
          seenItemDeps.set(item.key, seen);
        }
        for (const dep of item.dependsOn ?? []) {
          if (dep === item.key || !itemSet.has(dep) || seen.has(dep)) continue;
          seen.add(dep);
          dependents.get(dep)!.push(item.key);
          inDegree.set(item.key, (inDegree.get(item.key) ?? 0) + 1);
        }
      }
      const queue = uniqueKeys.filter((k) => (inDegree.get(k) ?? 0) === 0);
      let visited = 0;
      while (queue.length > 0) {
        const cur = queue.shift()!;
        visited += 1;
        for (const next of dependents.get(cur) ?? []) {
          const rem = (inDegree.get(next) ?? 0) - 1;
          inDegree.set(next, rem);
          if (rem === 0) queue.push(next);
        }
      }
      if (visited < uniqueKeys.length) {
        const cyclic = uniqueKeys.filter((k) => (inDegree.get(k) ?? 0) > 0);
        out.push({
          path: 'items',
          message: `Plan dependencies form a cycle involving ${knownKeys(cyclic)}; remove the circular dependsOn link`,
        });
      }

      return out;
    }

    case 'dumbbell': {
      const spec = typed.spec;
      const out: ChartProblem[] = [];
      const seenKeys = new Set<string>();
      spec.items.forEach((item, i) => {
        if (!item.key) return;
        if (seenKeys.has(item.key)) {
          out.push({
            path: `items[${i}].key`,
            message: `Two items have the key "${item.key}"`,
          });
        }
        seenKeys.add(item.key);
      });
      return out;
    }

    case 'bar': {
      const spec = typed.spec;
      const out: ChartProblem[] = [];
      const hasItems = Boolean(spec.items && spec.items.length > 0);
      const hasMulti = Boolean(spec.categories || spec.series);
      if (!hasItems && !hasMulti) {
        out.push({
          path: '',
          message: 'A bar chart must provide either `items` or both `categories` and `series`.',
        });
        return out;
      }
      if (hasItems && hasMulti) {
        out.push({
          path: '',
          message: 'Provide either `items` (single-series) or `categories` + `series` (multi-series), not both.',
        });
        return out;
      }
      if (spec.items) {
        const seenKeys = new Set<string>();
        spec.items.forEach((item, i) => {
          if (!item.key) return;
          if (seenKeys.has(item.key)) {
            out.push({ path: `items[${i}].key`, message: `Two items have the key "${item.key}"` });
          }
          seenKeys.add(item.key);
        });
      } else {
        if (!spec.categories || !spec.series) {
          out.push({
            path: '',
            message: 'Multi-series bar charts require both `categories` and `series`.',
          });
          return out;
        }
        const seenKeys = new Set<string>();
        spec.series.forEach((s, i) => {
          if (s.key) {
            if (seenKeys.has(s.key)) {
              out.push({ path: `series[${i}].key`, message: `Two series have the key "${s.key}"` });
            }
            seenKeys.add(s.key);
          }
          if (s.values.length !== spec.categories!.length) {
            out.push({
              path: `series[${i}].values`,
              message: `Series "${s.label}" has ${s.values.length} values but categories has ${spec.categories!.length} entries.`,
            });
          }
        });
      }
      return out;
    }

    case 'line': {
      const spec = typed.spec;
      const out: ChartProblem[] = [];
      if (spec.yMin !== undefined && spec.yMax !== undefined && spec.yMin >= spec.yMax) {
        out.push({
          path: 'yMin',
          message: `yMin (${spec.yMin}) must be less than yMax (${spec.yMax}).`,
        });
      }
      const seenKeys = new Set<string>();
      spec.series.forEach((s, i) => {
        if (s.key) {
          if (seenKeys.has(s.key)) {
            out.push({ path: `series[${i}].key`, message: `Two series have the key "${s.key}"` });
          }
          seenKeys.add(s.key);
        }
        if (s.values.length !== spec.xLabels.length) {
          out.push({
            path: `series[${i}].values`,
            message: `Series "${s.label}" has ${s.values.length} points but xLabels has ${spec.xLabels.length} labels.`,
          });
        }
        if (!s.values.some((v) => v !== null)) {
          out.push({
            path: `series[${i}].values`,
            message: `Series "${s.label}" must contain at least one non-null numeric value.`,
          });
        }
      });
      return out;
    }

    case 'bar-table': {
      const spec = typed.spec;
      const out: ChartProblem[] = [];
      if (spec.max !== undefined && spec.max <= 0) {
        out.push({
          path: 'max',
          message: `max (${spec.max}) must be > 0.`,
        });
      }
      const extraCount = spec.extraColumns?.length ?? 0;
      const seenKeys = new Set<string>();
      spec.rows.forEach((row, i) => {
        if (row.key) {
          if (seenKeys.has(row.key)) {
            out.push({ path: `rows[${i}].key`, message: `Two rows have the key "${row.key}"` });
          }
          seenKeys.add(row.key);
        }
        if (row.extra && row.extra.length > extraCount) {
          out.push({
            path: `rows[${i}].extra`,
            message: `Row "${row.label}" supplies ${row.extra.length} extra values but extraColumns defines ${extraCount}.`,
          });
        }
      });
      return out;
    }
  }
}

// ── Fast-fail O(1) array guards + alias normalization + parseChartSpec ───────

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

const SCHEMA_BY_TYPE: { [K in ChartType]: z.ZodType<ChartSpecByType[K]> } = {
  waterfall: WaterfallChartSpecSchema,
  sankey: SankeyChartSpecSchema,
  quadrant: QuadrantChartSpecSchema,
  swimlane: SwimlaneChartSpecSchema,
  'plan-bars': PlanBarsChartSpecSchema,
  dumbbell: DumbbellChartSpecSchema,
  bar: BarChartSpecSchema,
  line: LineChartSpecSchema,
  'bar-table': BarTableChartSpecSchema,
};

export type ParseChartSpecResult =
  | { ok: true; value: TypedChartSpec }
  | { ok: false; errors: string[] };

const MAX_RETURNED_ERRORS = 25;

function capErrors(errors: string[]): string[] {
  if (errors.length <= MAX_RETURNED_ERRORS) return errors;
  const extra = errors.length - MAX_RETURNED_ERRORS;
  return [...errors.slice(0, MAX_RETURNED_ERRORS), `... and ${extra} more validation issues.`];
}

const ARRAY_LIMITS_BY_TYPE: Record<
  ChartType,
  ReadonlyArray<{ key: string; max: number; label: string }>
> = {
  waterfall: [{ key: 'steps', max: CHART_LIMITS.waterfallSteps, label: 'steps' }],
  sankey: [
    { key: 'nodes', max: CHART_LIMITS.sankeyNodes, label: 'nodes' },
    { key: 'flows', max: CHART_LIMITS.sankeyFlows, label: 'flows' },
    { key: 'columns', max: CHART_LIMITS.sankeyColumns, label: 'columns' },
  ],
  quadrant: [{ key: 'items', max: CHART_LIMITS.quadrantItems, label: 'items' }],
  swimlane: [
    { key: 'lanes', max: CHART_LIMITS.swimLanes, label: 'lanes' },
    { key: 'steps', max: CHART_LIMITS.swimSteps, label: 'steps' },
    { key: 'handoffs', max: CHART_LIMITS.swimArrows, label: 'handoffs' },
    { key: 'arrows', max: CHART_LIMITS.swimArrows, label: 'arrows' },
  ],
  'plan-bars': [
    { key: 'items', max: CHART_LIMITS.planItems, label: 'items' },
    { key: 'lanes', max: CHART_LIMITS.planLanes, label: 'lanes' },
    { key: 'gates', max: CHART_LIMITS.planGates, label: 'gates' },
  ],
  dumbbell: [{ key: 'items', max: CHART_LIMITS.dumbbellItems, label: 'items' }],
  bar: [
    { key: 'items', max: CHART_LIMITS.barItems, label: 'items' },
    { key: 'categories', max: CHART_LIMITS.barCategories, label: 'categories' },
    { key: 'series', max: CHART_LIMITS.barSeries, label: 'series' },
  ],
  line: [
    { key: 'xLabels', max: CHART_LIMITS.linePoints, label: 'X-axis points' },
    { key: 'labels', max: CHART_LIMITS.linePoints, label: 'X-axis points' },
    { key: 'series', max: CHART_LIMITS.lineSeries, label: 'series' },
  ],
  'bar-table': [
    { key: 'rows', max: CHART_LIMITS.barTableRows, label: 'rows' },
    { key: 'items', max: CHART_LIMITS.barTableRows, label: 'rows' },
    { key: 'extraColumns', max: CHART_LIMITS.barTableExtraColumns, label: 'extra columns' },
  ],
};

/**
 * Normalizes friendly small-model aliases before strict Zod validation:
 * - `quadrant`: `tint` -> `highlight`
 * - `swimlane`: `arrows` -> `handoffs`
 * - `dumbbell`: `beforeLabel`/`afterLabel` -> `firstLabel`/`secondLabel`, and item `before`/`after` -> `first`/`second`
 */
function normalizeFriendlyAliases(type: ChartType, obj: Record<string, unknown>): unknown {
  if (type === 'quadrant' && obj.highlight === undefined && obj.tint !== undefined) {
    const { tint, ...rest } = obj;
    return { ...rest, highlight: tint };
  }
  if (type === 'swimlane' && obj.handoffs === undefined && obj.arrows !== undefined) {
    const { arrows, ...rest } = obj;
    return { ...rest, handoffs: arrows };
  }
  if (type === 'dumbbell') {
    const next: Record<string, unknown> = { ...obj };
    if (next.firstLabel === undefined && next.beforeLabel !== undefined) {
      next.firstLabel = next.beforeLabel;
      delete next.beforeLabel;
    }
    if (next.secondLabel === undefined && next.afterLabel !== undefined) {
      next.secondLabel = next.afterLabel;
      delete next.afterLabel;
    }
    if (Array.isArray(next.items)) {
      next.items = next.items.map((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
        const item = { ...(entry as Record<string, unknown>) };
        if (item.first === undefined && item.before !== undefined) {
          item.first = item.before;
          delete item.before;
        }
        if (item.second === undefined && item.after !== undefined) {
          item.second = item.after;
          delete item.after;
        }
        return item;
      });
    }
    return next;
  }
  if (type === 'line' && obj.xLabels === undefined && obj.labels !== undefined) {
    const { labels, ...rest } = obj;
    return { ...rest, xLabels: labels };
  }
  if (type === 'bar-table' && obj.rows === undefined && obj.items !== undefined) {
    const { items, ...rest } = obj;
    return { ...rest, rows: items };
  }
  return obj;
}

/**
 * Validates an untrusted JSON value against one of the 6 declarative chart schemas
 * plus all semantic integrity checks, failing in O(1) on oversized arrays.
 */
export function parseChartSpec(type: ChartType, raw: unknown): ParseChartSpecResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['Chart spec must be a JSON object.'] };
  }

  // O(1) array-length guard BEFORE Zod item-by-item iteration so adversarial 20k-item
  // payloads fail immediately (< 1ms) instead of blocking the event loop.
  const obj = raw as Record<string, unknown>;
  for (const limit of ARRAY_LIMITS_BY_TYPE[type]) {
    const list = obj[limit.key];
    if (Array.isArray(list) && list.length > limit.max) {
      return {
        ok: false,
        errors: [
          `${limit.key}: ${list.length} ${limit.label} exceeds maximum ${limit.max}; split into multiple charts.`,
        ],
      };
    }
  }

  // Also guard nested plan-bars items[].dependsOn and bar/line series[].values in O(n) before Zod
  if (type === 'plan-bars' && Array.isArray(obj.items)) {
    for (let i = 0; i < obj.items.length; i++) {
      const it = obj.items[i] as Record<string, unknown> | null | undefined;
      if (it && typeof it === 'object' && Array.isArray(it.dependsOn) && it.dependsOn.length > CHART_LIMITS.planItems) {
        return {
          ok: false,
          errors: [
            `items[${i}].dependsOn: ${it.dependsOn.length} dependencies exceeds maximum ${CHART_LIMITS.planItems}.`,
          ],
        };
      }
    }
  }
  if ((type === 'bar' || type === 'line') && Array.isArray(obj.series)) {
    const maxLen = type === 'bar' ? CHART_LIMITS.barCategories : CHART_LIMITS.linePoints;
    for (let i = 0; i < obj.series.length; i++) {
      const s = obj.series[i] as Record<string, unknown> | null | undefined;
      if (s && typeof s === 'object' && Array.isArray(s.values) && s.values.length > maxLen) {
        return {
          ok: false,
          errors: [
            `series[${i}].values: ${s.values.length} points exceeds maximum ${maxLen}.`,
          ],
        };
      }
    }
  }

  if (type === 'bar-table') {
    const rawRows = Array.isArray(obj.rows) ? obj.rows : Array.isArray(obj.items) ? obj.items : null;
    if (rawRows) {
      for (let i = 0; i < rawRows.length; i++) {
        const r = rawRows[i] as Record<string, unknown> | null | undefined;
        if (
          r &&
          typeof r === 'object' &&
          Array.isArray(r.extra) &&
          r.extra.length > CHART_LIMITS.barTableExtraColumns
        ) {
          return {
            ok: false,
            errors: [
              `rows[${i}].extra: ${r.extra.length} values exceeds maximum ${CHART_LIMITS.barTableExtraColumns}.`,
            ],
          };
        }
      }
    }
  }

  const candidate = normalizeFriendlyAliases(type, obj);
  const parsed = SCHEMA_BY_TYPE[type].safeParse(candidate);
  if (!parsed.success) {
    const errors = parsed.error.issues.map((issue) => {
      const path = formatZodPath(issue.path);
      return path ? `${path}: ${issue.message}` : issue.message;
    });
    return { ok: false, errors: capErrors(errors) };
  }

  const typed = { type, spec: parsed.data } as TypedChartSpec;
  const problems = findChartProblems(typed);
  if (problems.length > 0) {
    return {
      ok: false,
      errors: capErrors(problems.map((p) => (p.path ? `${p.path}: ${p.message}` : p.message))),
    };
  }

  return { ok: true, value: typed };
}
