import { formatChartDelta, formatChartValue, type NumberFormatOpts } from './layout.js';
import { type ChartSourceRef, type TypedChartSpec } from './schema.js';

/**
 * Canonical tabular + provenance projection derived deterministically from a validated
 * declarative chart spec. Shares exact numeric formatting, quadrant axis defaults, waterfall
 * running totals, and dumbbell sort order with `layout.ts` so every visual and data table
 * agree down to the last decimal and row.
 */
export interface ChartTableColumn {
  label: string;
  align: 'left' | 'right';
}

export interface ChartTableData {
  columns: ChartTableColumn[];
  rows: string[][];
  sources: ChartSourceRef[];
}

export function formatChartTableNumber(
  value: number,
  opts?: NumberFormatOpts & { signed?: boolean },
): string {
  return opts?.signed ? formatChartDelta(value, opts, false) : formatChartValue(value, opts, false);
}

function pruneEmptyNoteColumn(columns: ChartTableColumn[], rows: string[][]): {
  columns: ChartTableColumn[];
  rows: string[][];
} {
  if (columns.length === 0) return { columns, rows };
  const lastIdx = columns.length - 1;
  if (columns[lastIdx]?.label !== 'Note') return { columns, rows };
  const anyNote = rows.some((r) => (r[lastIdx] ?? '').trim().length > 0);
  if (anyNote) return { columns, rows };
  return {
    columns: columns.slice(0, lastIdx),
    rows: rows.map((r) => r.slice(0, lastIdx)),
  };
}

export function extractChartTableData(typed: TypedChartSpec): ChartTableData {
  const sources: ChartSourceRef[] = typed.spec.sources ? [...typed.spec.sources] : [];

  switch (typed.type) {
    case 'waterfall': {
      const { spec } = typed;
      const fmtOpts: NumberFormatOpts = {
        ...(spec.prefix ? { prefix: spec.prefix } : {}),
        ...(spec.suffix ? { suffix: spec.suffix } : {}),
        ...(spec.unit ? { unit: spec.unit } : {}),
      };
      const columns: ChartTableColumn[] = [
        { label: 'Step', align: 'left' },
        { label: 'Kind', align: 'left' },
        { label: 'Change', align: 'right' },
        { label: 'Total', align: 'right' },
        { label: 'Note', align: 'left' },
      ];
      const rows: string[][] = [];
      let running = 0;
      if (spec.start) {
        running = spec.start.value;
        rows.push([
          spec.start.label,
          'Start',
          '—',
          formatChartValue(running, fmtOpts, false),
          spec.start.note ?? '',
        ]);
      }
      for (const step of spec.steps) {
        const kind = step.kind ?? 'delta';
        if (kind === 'delta') {
          const val = step.value ?? 0;
          running += val;
          rows.push([
            step.label,
            'Delta',
            formatChartDelta(val, fmtOpts, false),
            formatChartValue(running, fmtOpts, false),
            step.note ?? '',
          ]);
        } else {
          // Match layoutWaterfall: subtotal/total displays running total without mutating running
          rows.push([
            step.label,
            kind === 'total' ? 'Total' : 'Subtotal',
            '—',
            formatChartValue(running, fmtOpts, false),
            step.note ?? '',
          ]);
        }
      }
      const lastKind = spec.steps[spec.steps.length - 1]?.kind ?? 'delta';
      if (spec.showTotal !== false && lastKind !== 'total') {
        rows.push([
          spec.totalLabel ?? 'Total',
          'Total',
          '—',
          formatChartValue(running, fmtOpts, false),
          '',
        ]);
      }
      const pruned = pruneEmptyNoteColumn(columns, rows);
      return { ...pruned, sources };
    }

    case 'sankey': {
      const { spec } = typed;
      const fmtOpts: NumberFormatOpts = {
        ...(spec.prefix ? { prefix: spec.prefix } : {}),
        ...(spec.suffix ? { suffix: spec.suffix } : {}),
        ...(spec.unit ? { unit: spec.unit } : {}),
      };
      const labelByKey = new Map(spec.nodes.map((n) => [n.key, n.label]));
      const columns: ChartTableColumn[] = [
        { label: 'From', align: 'left' },
        { label: 'To', align: 'left' },
        { label: 'Flow', align: 'right' },
        { label: 'Note', align: 'left' },
      ];
      const rows = spec.flows.map((flow) => [
        labelByKey.get(flow.from) ?? flow.from,
        labelByKey.get(flow.to) ?? flow.to,
        formatChartValue(flow.value, fmtOpts, false),
        flow.note ?? '',
      ]);
      const pruned = pruneEmptyNoteColumn(columns, rows);
      return { ...pruned, sources };
    }

    case 'quadrant': {
      const { spec } = typed;
      // Match layoutQuadrant defaults exactly (0..100 with midpoint (min+max)/2)
      const xMin = spec.xAxis.min ?? 0;
      const xMax = spec.xAxis.max ?? 100;
      const yMin = spec.yAxis.min ?? 0;
      const yMax = spec.yAxis.max ?? 100;
      const xMid = spec.xAxis.mid ?? (xMin + xMax) / 2;
      const yMid = spec.yAxis.mid ?? (yMin + yMax) / 2;
      const columns: ChartTableColumn[] = [
        { label: 'Item', align: 'left' },
        { label: spec.xAxis.label, align: 'right' },
        { label: spec.yAxis.label, align: 'right' },
        { label: 'Quadrant', align: 'left' },
        { label: 'Note', align: 'left' },
      ];
      const rows = spec.items.map((item) => {
        const right = item.x >= xMid;
        const top = item.y >= yMid;
        const quadrantLabel = top
          ? right
            ? spec.quadrants.topRight
            : spec.quadrants.topLeft
          : right
            ? spec.quadrants.bottomRight
            : spec.quadrants.bottomLeft;
        return [
          item.label,
          formatChartValue(item.x, {}, false),
          formatChartValue(item.y, {}, false),
          quadrantLabel,
          item.note ?? '',
        ];
      });
      const pruned = pruneEmptyNoteColumn(columns, rows);
      return { ...pruned, sources };
    }

    case 'swimlane': {
      const { spec } = typed;
      const laneByKey = new Map(spec.lanes.map((l) => [l.key, l.label]));
      const columns: ChartTableColumn[] = [
        { label: 'Step', align: 'left' },
        { label: 'Lane', align: 'left' },
        { label: 'Status', align: 'left' },
        { label: 'Wait', align: 'left' },
        { label: 'Note', align: 'left' },
      ];
      const rows = spec.steps.map((step) => [
        step.label,
        laneByKey.get(step.lane) ?? step.lane,
        step.status ?? '—',
        step.wait ?? '—',
        step.note ?? '',
      ]);
      const pruned = pruneEmptyNoteColumn(columns, rows);
      return { ...pruned, sources };
    }

    case 'plan-bars': {
      const { spec } = typed;
      const labelByKey = new Map(spec.items.map((it) => [it.key, it.label]));
      const columns: ChartTableColumn[] = [
        { label: 'Item', align: 'left' },
        { label: 'Lane', align: 'left' },
        { label: 'Schedule', align: 'left' },
        { label: 'Status', align: 'left' },
        { label: 'Depends on', align: 'left' },
        { label: 'Note', align: 'left' },
      ];
      const rows = spec.items.map((item) => {
        const schedule = item.date
          ? item.date
          : item.start && item.end
            ? `${item.start} → ${item.end}`
            : (item.start ?? item.end ?? '—');
        const deps =
          item.dependsOn && item.dependsOn.length > 0
            ? item.dependsOn.map((k) => labelByKey.get(k) ?? k).join(', ')
            : '—';
        return [
          item.label,
          item.lane ?? '—',
          schedule,
          item.status ?? '—',
          deps,
          item.note ?? '',
        ];
      });
      const pruned = pruneEmptyNoteColumn(columns, rows);
      return { ...pruned, sources };
    }

    case 'dumbbell': {
      const { spec } = typed;
      const fmtOpts: NumberFormatOpts = {
        ...(spec.prefix ? { prefix: spec.prefix } : {}),
        ...(spec.suffix ? { suffix: spec.suffix } : {}),
        ...(spec.unit ? { unit: spec.unit } : {}),
      };
      // Match layoutDumbbell defaults: sort defaults to 'gap' with stable index tie-breaker
      const indexed = spec.items.map((item, origIdx) => ({ item, origIdx }));
      if ((spec.sort ?? 'gap') === 'gap') {
        indexed.sort(
          (a, b) =>
            Math.abs(b.item.second - b.item.first) - Math.abs(a.item.second - a.item.first) ||
            a.origIdx - b.origIdx,
        );
      }
      const columns: ChartTableColumn[] = [
        { label: 'Item', align: 'left' },
        { label: spec.firstLabel ?? 'Before', align: 'right' },
        { label: spec.secondLabel ?? 'After', align: 'right' },
        { label: 'Shift', align: 'right' },
        { label: 'Note', align: 'left' },
      ];
      const rows = indexed.map(({ item }) => {
        const diff = item.second - item.first;
        return [
          item.label,
          formatChartValue(item.first, fmtOpts, false),
          formatChartValue(item.second, fmtOpts, false),
          formatChartDelta(diff, fmtOpts, false),
          item.note ?? '',
        ];
      });
      const pruned = pruneEmptyNoteColumn(columns, rows);
      return { ...pruned, sources };
    }

    case 'bar': {
      const { spec } = typed;
      const fmtOpts: NumberFormatOpts = {
        ...(spec.prefix ? { prefix: spec.prefix } : {}),
        ...(spec.suffix ? { suffix: spec.suffix } : {}),
        ...(spec.unit ? { unit: spec.unit } : {}),
      };
      if (spec.items) {
        const columns: ChartTableColumn[] = [
          { label: 'Item', align: 'left' },
          { label: 'Value', align: 'right' },
          { label: 'Note', align: 'left' },
        ];
        const rows = spec.items.map((item) => [
          item.label,
          formatChartValue(item.value, fmtOpts, false),
          item.note ?? '',
        ]);
        const pruned = pruneEmptyNoteColumn(columns, rows);
        return { ...pruned, sources };
      }
      const categories = spec.categories ?? [];
      const series = spec.series ?? [];
      const isStacked = spec.mode === 'stacked' && series.length > 1;
      const columns: ChartTableColumn[] = [
        { label: 'Category', align: 'left' },
        ...series.map((s): ChartTableColumn => ({ label: s.label, align: 'right' })),
        ...(isStacked ? [{ label: 'Total', align: 'right' as const }] : []),
      ];
      const rows = categories.map((cat, ci) => {
        const vals = series.map((s) => s.values[ci] ?? 0);
        const cells = vals.map((v) => formatChartValue(v, fmtOpts, false));
        if (isStacked) {
          const sum = vals.reduce((acc, v) => acc + v, 0);
          cells.push(formatChartValue(sum, fmtOpts, false));
        }
        return [cat, ...cells];
      });
      return { columns, rows, sources };
    }

    case 'line': {
      const { spec } = typed;
      const fmtOpts: NumberFormatOpts = {
        ...(spec.prefix ? { prefix: spec.prefix } : {}),
        ...(spec.suffix ? { suffix: spec.suffix } : {}),
        ...(spec.unit ? { unit: spec.unit } : {}),
      };
      const columns: ChartTableColumn[] = [
        { label: 'Period', align: 'left' },
        ...spec.series.map((s): ChartTableColumn => ({ label: s.label, align: 'right' })),
      ];
      const rows = spec.xLabels.map((xLabel, xi) => [
        xLabel,
        ...spec.series.map((s) => {
          const v = s.values[xi];
          return v === null || v === undefined ? '—' : formatChartValue(v, fmtOpts, false);
        }),
      ]);
      return { columns, rows, sources };
    }

    case 'bar-table': {
      const { spec } = typed;
      const fmtOpts: NumberFormatOpts = {
        ...(spec.prefix ? { prefix: spec.prefix } : {}),
        ...(spec.suffix ? { suffix: spec.suffix } : {}),
        ...(spec.unit ? { unit: spec.unit } : {}),
      };
      const indexed = spec.rows.map((row, origIdx) => ({ row, origIdx }));
      const sortMode = spec.sort ?? 'input';
      if (sortMode === 'desc') {
        indexed.sort((a, b) => b.row.value - a.row.value || a.origIdx - b.origIdx);
      } else if (sortMode === 'asc') {
        indexed.sort((a, b) => a.row.value - b.row.value || a.origIdx - b.origIdx);
      }
      const extraCols = spec.extraColumns ?? [];
      const columns: ChartTableColumn[] = [
        { label: spec.labelHeading ?? 'Item', align: 'left' },
        { label: spec.valueHeading ?? 'Value', align: 'right' },
        ...extraCols.map((h): ChartTableColumn => ({ label: h, align: 'right' })),
        { label: 'Note', align: 'left' },
      ];
      const rows = indexed.map(({ row }) => [
        row.label,
        formatChartValue(row.value, fmtOpts, false),
        ...extraCols.map((_, ci) => row.extra?.[ci] ?? '—'),
        row.note ?? '',
      ]);
      const pruned = pruneEmptyNoteColumn(columns, rows);
      return { ...pruned, sources };
    }
  }
}
