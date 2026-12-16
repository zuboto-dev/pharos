import { textWidth, wrapText } from '../diagrams/layout.js';
import {
  QUADRANT_PLACES,
  computeSankeyColumns,
  resolveQuadrantHighlight,
  type BarChartSpec,
  type BarTableChartSpec,
  type ChartTone,
  type ChartType,
  type DumbbellChartSpec,
  type LineChartSpec,
  type PlanBarsChartSpec,
  type QuadrantChartSpec,
  type QuadrantPlace,
  type SankeyChartSpec,
  type SwimlaneChartSpec,
  type TypedChartSpec,
  type WaterfallChartSpec,
} from './schema.js';

/**
 * Pure, deterministic, zero-dependency chart layout engine for all 6 declarative
 * Pharos chart types: `waterfall`, `sankey`, `quadrant`, `swimlane`, `plan-bars`, `dumbbell`.
 *
 * Every layout returns explicit coordinates, bounding boxes (`labelBoxes`, `itemBoxes`) for
 * programmatic overlap/bounds verification, and precomputed click-to-focus reachability sets.
 */

export const CHART_MIN_SCALE = 0.72;

export type SemanticTone = ChartTone | 'total' | 'ok' | 'todo' | 'muted';

export interface BoundingBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface NumberFormatOpts {
  unit?: string;
  prefix?: string;
  suffix?: string;
}

// ── Text & formatting helpers ────────────────────────────────────────────────

export function measureChartText(text: string, size: number, bold = false): number {
  return textWidth(text, size, false) * (bold ? 1.07 : 1.02);
}

export function fitChartText(text: string, maxWidth: number, size: number, bold = false): string {
  const clean = text.trim();
  if (measureChartText(clean, size, bold) <= maxWidth) return clean;
  const ell = '…';
  const ellW = measureChartText(ell, size, bold);
  if (ellW >= maxWidth) return ell;
  let out = '';
  for (const ch of clean) {
    if (measureChartText(out + ch, size, bold) + ellW > maxWidth) break;
    out += ch;
  }
  return `${out.trimEnd()}${ell}`;
}

export function wrapChartLines(
  text: string,
  maxWidth: number,
  maxLines: number,
  size: number,
  bold = false,
): string[] {
  const safeMax = Math.max(24, maxWidth);
  const measure = (t: string, s: number) => measureChartText(t, s, bold);
  const wrapped = wrapText(text, safeMax, size, measure);
  if (wrapped.length <= maxLines) return wrapped;
  const kept = wrapped.slice(0, maxLines);
  const overflow = wrapped.slice(maxLines - 1).join(' ');
  kept[maxLines - 1] = fitChartText(overflow, safeMax, size, bold);
  return kept;
}

const CURRENCY_PREFIXES = new Set(['$', '€', '£', '¥', '₩']);

function resolveAffixes(opts: NumberFormatOpts): { prefix: string; suffix: string } {
  if (opts.prefix !== undefined || opts.suffix !== undefined) {
    return { prefix: opts.prefix ?? '', suffix: opts.suffix ?? '' };
  }
  const unit = opts.unit?.trim();
  if (!unit) return { prefix: '', suffix: '' };
  if (CURRENCY_PREFIXES.has(unit)) return { prefix: unit, suffix: '' };
  if (unit === '%') return { prefix: '', suffix: '%' };
  return { prefix: '', suffix: ` ${unit}` };
}

function formatPlainNumber(absVal: number): string {
  if (!Number.isFinite(absVal)) return '0';
  if (Math.abs(absVal) < 1e-12) return '0';
  const rounded =
    absVal >= 100
      ? Math.round(absVal * 10) / 10
      : absVal >= 10
        ? Math.round(absVal * 100) / 100
        : Math.round(absVal * 1000) / 1000;
  const isInt = Math.abs(rounded - Math.round(rounded)) < 1e-9;
  const str = isInt ? String(Math.round(rounded)) : String(rounded);
  const [intPart, decPart] = str.split('.');
  const withCommas = intPart!.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return decPart ? `${withCommas}.${decPart}` : withCommas;
}

function formatCompactNumber(absVal: number): string {
  if (!Number.isFinite(absVal) || Math.abs(absVal) < 1e-12) return '0';
  const trim = (n: number) => {
    const r = Math.round(n * 10) / 10;
    return Math.abs(r - Math.round(r)) < 1e-9 ? String(Math.round(r)) : String(r);
  };
  if (absVal >= 1_000_000_000) return `${trim(absVal / 1_000_000_000)}B`;
  if (absVal >= 1_000_000) return `${trim(absVal / 1_000_000)}M`;
  if (absVal >= 10_000) return `${trim(absVal / 1_000)}K`;
  return formatPlainNumber(absVal);
}

export function formatChartValue(value: number, opts: NumberFormatOpts = {}, compact = false): string {
  const clean = Math.abs(value) < 1e-12 ? 0 : value;
  const { prefix, suffix } = resolveAffixes(opts);
  const num = compact ? formatCompactNumber(Math.abs(clean)) : formatPlainNumber(Math.abs(clean));
  const sign = clean < 0 ? '−' : '';
  return `${sign}${prefix}${num}${suffix}`;
}

export function formatChartDelta(value: number, opts: NumberFormatOpts = {}, compact = false): string {
  const clean = Math.abs(value) < 1e-12 ? 0 : value;
  const { prefix, suffix } = resolveAffixes(opts);
  const num = compact ? formatCompactNumber(Math.abs(clean)) : formatPlainNumber(Math.abs(clean));
  if (clean === 0) return `${prefix}0${suffix}`;
  const sign = clean > 0 ? '+' : '−';
  return `${sign}${prefix}${num}${suffix}`;
}

export interface NiceScale {
  min: number;
  max: number;
  step: number;
  ticks: number[];
}

/** Deterministic nice-number scale with 0-safe fallback and finite guarantees. */
export function niceLinearScale(
  rawMin: number,
  rawMax: number,
  targetTicks = 5,
  includeZero = false,
): NiceScale {
  let lo = Number.isFinite(rawMin) ? rawMin : 0;
  let hi = Number.isFinite(rawMax) ? rawMax : 1;
  if (includeZero) {
    lo = Math.min(0, lo);
    hi = Math.max(0, hi);
  }
  if (lo === hi) {
    if (lo === 0) {
      lo = 0;
      hi = 10;
    } else if (lo > 0) {
      lo = includeZero ? 0 : lo * 0.8;
      hi = hi * 1.2;
    } else {
      lo = lo * 1.2;
      hi = includeZero ? 0 : hi * 0.8;
    }
  }
  const span = Math.abs(hi - lo);
  const roughStep = span / Math.max(2, targetTicks - 1);
  const pow10 = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const frac = roughStep / pow10;
  const niceFrac = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 2.5 ? 2.5 : frac <= 5 ? 5 : 10;
  const step = niceFrac * pow10;
  const min = Math.floor(lo / step) * step;
  const max = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  const count = Math.min(20, Math.round((max - min) / step));
  for (let i = 0; i <= count; i++) {
    const v = min + i * step;
    const cleaned = Math.abs(v) < step * 1e-9 ? 0 : Math.round(v * 1e9) / 1e9;
    ticks.push(cleaned);
  }
  return { min, max: min + count * step, step, ticks };
}

// ── Date helpers (plan-bars) ─────────────────────────────────────────────────

const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

function utcDay(year: number, monthZeroBased: number, day: number): number {
  const dt = new Date(0);
  dt.setUTCFullYear(year, monthZeroBased, day);
  dt.setUTCHours(0, 0, 0, 0);
  return Math.floor(dt.getTime() / 86_400_000);
}

export function parseIsoDay(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return utcDay(y!, m! - 1, d!);
}

export function formatIsoDay(dayNum: number, includeYear = false): string {
  const dt = new Date(dayNum * 86_400_000);
  const mon = MONTH_SHORT[dt.getUTCMonth()]!;
  const day = dt.getUTCDate();
  if (includeYear) {
    const yr = String(dt.getUTCFullYear()).padStart(4, '0').slice(-2);
    return `${mon} ${day} '${yr}`;
  }
  return `${mon} ${day}`;
}

// ── Graph reachability helper (Sankey, Swimlane, Plan-Bars) ──────────────────

function computeDirectedReachability(
  nodeCount: number,
  edges: ReadonlyArray<{ from: number; to: number }>,
  startIndex: number,
): { items: number[]; links: number[] } {
  const outAdj: Array<Array<{ to: number; edgeIdx: number }>> = Array.from(
    { length: nodeCount },
    () => [],
  );
  const inAdj: Array<Array<{ from: number; edgeIdx: number }>> = Array.from(
    { length: nodeCount },
    () => [],
  );
  edges.forEach((e, idx) => {
    outAdj[e.from]?.push({ to: e.to, edgeIdx: idx });
    inAdj[e.to]?.push({ from: e.from, edgeIdx: idx });
  });

  const keptNodes = new Set<number>([startIndex]);
  const keptEdges = new Set<number>();

  // Walk downstream
  const fwd = [startIndex];
  const seenFwd = new Set<number>([startIndex]);
  while (fwd.length > 0) {
    const cur = fwd.pop()!;
    for (const next of outAdj[cur] ?? []) {
      keptEdges.add(next.edgeIdx);
      keptNodes.add(next.to);
      if (!seenFwd.has(next.to)) {
        seenFwd.add(next.to);
        fwd.push(next.to);
      }
    }
  }

  // Walk upstream
  const bwd = [startIndex];
  const seenBwd = new Set<number>([startIndex]);
  while (bwd.length > 0) {
    const cur = bwd.pop()!;
    for (const prev of inAdj[cur] ?? []) {
      keptEdges.add(prev.edgeIdx);
      keptNodes.add(prev.from);
      if (!seenBwd.has(prev.from)) {
        seenBwd.add(prev.from);
        bwd.push(prev.from);
      }
    }
  }

  return {
    items: [...keptNodes].sort((a, b) => a - b),
    links: [...keptEdges].sort((a, b) => a - b),
  };
}

// ── 1. Waterfall Scene ───────────────────────────────────────────────────────

export interface WaterfallBar {
  index: number;
  key: string;
  label: string;
  labelLines: string[];
  kind: 'start' | 'delta' | 'subtotal' | 'total';
  value: number;
  from: number;
  to: number;
  tone: SemanticTone;
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  valueText: string;
  valueY: number;
  exactValueText: string;
  runningText: string;
  note?: string;
  reachLinks: number[];
}

export interface WaterfallConnector {
  index: number;
  x1: number;
  x2: number;
  y: number;
}

export interface WaterfallScene {
  type: 'waterfall';
  width: number;
  height: number;
  minWidth: number;
  plot: { left: number; right: number; top: number; bottom: number };
  zeroY: number;
  yTicks: Array<{ value: number; y: number; label: string }>;
  bars: WaterfallBar[];
  connectors: WaterfallConnector[];
  xLabelBaseY: number;
  keyItems: Array<{ label: string; tone: SemanticTone }>;
  itemBoxes: BoundingBox[];
  labelBoxes: BoundingBox[];
}

export function layoutWaterfall(spec: WaterfallChartSpec): WaterfallScene {
  const fmtOpts: NumberFormatOpts = {
    unit: spec.unit,
    prefix: spec.prefix,
    suffix: spec.suffix,
  };
  const better = spec.better ?? 'up';
  const posTone: SemanticTone = better === 'up' ? 'accent' : 'danger';
  const negTone: SemanticTone = better === 'up' ? 'danger' : 'accent';

  type RawCol = {
    key: string;
    label: string;
    kind: 'start' | 'delta' | 'subtotal' | 'total';
    value: number;
    from: number;
    to: number;
    note?: string;
  };

  const cols: RawCol[] = [];
  let running = 0;

  if (spec.start) {
    running = spec.start.value;
    cols.push({
      key: 'start',
      label: spec.start.label,
      kind: 'start',
      value: running,
      from: 0,
      to: running,
      note: spec.start.note,
    });
  }

  spec.steps.forEach((step, i) => {
    const kind = step.kind ?? 'delta';
    if (kind === 'delta') {
      const delta = step.value ?? 0;
      cols.push({
        key: `s${i}`,
        label: step.label,
        kind: 'delta',
        value: delta,
        from: running,
        to: running + delta,
        note: step.note,
      });
      running += delta;
    } else {
      cols.push({
        key: `s${i}`,
        label: step.label,
        kind,
        value: running,
        from: 0,
        to: running,
        note: step.note,
      });
    }
  });

  const lastIsTotal = cols.length > 0 && cols[cols.length - 1]!.kind === 'total';
  if (spec.showTotal !== false && !lastIsTotal) {
    cols.push({
      key: 'total',
      label: spec.totalLabel ?? 'Total',
      kind: 'total',
      value: running,
      from: 0,
      to: running,
    });
  }

  const allVals = cols.flatMap((c) => [c.from, c.to]);
  const scale = niceLinearScale(Math.min(0, ...allVals), Math.max(0, ...allVals), 5, true);
  const yTickLabels = scale.ticks.map((v) => formatChartValue(v, fmtOpts, false));
  const useCompactTicks = yTickLabels.some((t) => measureChartText(t, 11) > 84);
  const finalYTickLabels = useCompactTicks
    ? scale.ticks.map((v) => formatChartValue(v, fmtOpts, true))
    : yTickLabels;
  const leftMargin = Math.max(56, Math.ceil(Math.max(...finalYTickLabels.map((t) => measureChartText(t, 11)))) + 18);
  const rightPad = 18;

  // Determine column pitch & whether value labels need compact notation
  const basePitch = Math.max(66, (780 - leftMargin - rightPad) / cols.length);
  const exactLabels = cols.map((c) =>
    c.kind === 'delta' ? formatChartDelta(c.value, fmtOpts, false) : formatChartValue(c.value, fmtOpts, false),
  );
  const compactLabels = cols.map((c) =>
    c.kind === 'delta' ? formatChartDelta(c.value, fmtOpts, true) : formatChartValue(c.value, fmtOpts, true),
  );
  const exactMaxW = Math.max(...exactLabels.map((t) => measureChartText(t, 11.5, true)));
  const useCompactValues = exactMaxW > basePitch - 8;
  const shownValues = useCompactValues ? compactLabels : exactLabels;
  const shownMaxW = Math.max(...shownValues.map((t) => measureChartText(t, 11.5, true)));

  const minPitch = Math.max(66, Math.ceil(shownMaxW) + 14);
  const width = Math.max(760, Math.ceil(leftMargin + cols.length * minPitch + rightPad));
  const plotLeft = leftMargin;
  const plotRight = width - rightPad;
  const pitch = (plotRight - plotLeft) / cols.length;
  const barW = Math.min(54, Math.max(22, pitch * 0.54));

  const wrappedLabels = cols.map((c) => wrapChartLines(c.label, Math.max(48, pitch - 10), 3, 11.5));
  const maxLabelLines = Math.max(1, ...wrappedLabels.map((l) => l.length));

  const hasDownward = cols.some((c) => (c.kind === 'delta' ? c.value < 0 : c.to < 0));
  const topPad = 50; // inline key at y=14 + headroom for bar value labels above plotTop
  const plotHeight = 250;
  const plotTop = topPad;
  const plotBottom = plotTop + plotHeight;
  const bottomValueExtra = hasDownward ? 20 : 0;
  const xLabelBaseY = plotBottom + 16 + bottomValueExtra;
  const height = xLabelBaseY + maxLabelLines * 15 + 6;

  const yAt = (v: number) => {
    const ratio = (v - scale.min) / (scale.max - scale.min || 1);
    return plotBottom - ratio * (plotBottom - plotTop);
  };
  const zeroY = yAt(0);

  const yTicks = scale.ticks.map((value, i) => ({
    value,
    y: yAt(value),
    label: finalYTickLabels[i]!,
  }));

  const connectors: WaterfallConnector[] = [];
  const bars: WaterfallBar[] = [];
  const itemBoxes: BoundingBox[] = [];
  const labelBoxes: BoundingBox[] = [];

  cols.forEach((col, i) => {
    const cx = plotLeft + (i + 0.5) * pitch;
    const yTop = yAt(Math.max(col.from, col.to));
    const yBot = yAt(Math.min(col.from, col.to));
    const rawH = yBot - yTop;
    const h = Math.max(3, rawH);
    const y = rawH < 3 ? yTop - (3 - rawH) / 2 : yTop;
    const x = cx - barW / 2;

    const tone: SemanticTone =
      col.kind === 'delta' ? (col.value >= 0 ? posTone : negTone) : 'total';

    const valueText = shownValues[i]!;
    const placeBelow = (col.kind === 'delta' && col.value < 0) || (col.kind !== 'delta' && col.to < 0);
    const valueY = placeBelow ? y + h + 14 : y - 7;

    const reachLinks: number[] = [];
    if (i > 0) reachLinks.push(i - 1);
    if (i + 1 < cols.length) reachLinks.push(i);

    bars.push({
      index: i,
      key: col.key,
      label: col.label,
      labelLines: wrappedLabels[i]!,
      kind: col.kind,
      value: col.value,
      from: col.from,
      to: col.to,
      tone,
      x,
      y,
      w: barW,
      h,
      cx,
      valueText,
      valueY,
      exactValueText: exactLabels[i]!,
      runningText: formatChartValue(col.to, fmtOpts, false),
      note: col.note,
      reachLinks,
    });

    itemBoxes.push({ id: `bar:${col.key}`, x, y, w: barW, h });

    const vw = measureChartText(valueText, 11.5, true);
    labelBoxes.push({
      id: `val:${col.key}`,
      x: cx - vw / 2,
      y: valueY - 11,
      w: vw,
      h: 13,
    });

    const xlw = Math.max(...wrappedLabels[i]!.map((line) => measureChartText(line, 11.5)));
    labelBoxes.push({
      id: `xlab:${col.key}`,
      x: cx - xlw / 2,
      y: xLabelBaseY - 11,
      w: xlw,
      h: wrappedLabels[i]!.length * 15,
    });

    if (i + 1 < cols.length) {
      const nextCx = plotLeft + (i + 1.5) * pitch;
      connectors.push({
        index: i,
        x1: cx + barW / 2,
        x2: nextCx - barW / 2,
        y: yAt(col.to),
      });
    }
  });

  const hasPlus = cols.some((c) => c.kind === 'delta' && c.value >= 0);
  const hasMinus = cols.some((c) => c.kind === 'delta' && c.value < 0);
  const keyItems: Array<{ label: string; tone: SemanticTone }> = [];
  if (hasPlus) keyItems.push({ label: better === 'up' ? 'Increase' : 'Cost increase', tone: posTone });
  if (hasMinus) keyItems.push({ label: better === 'up' ? 'Decrease' : 'Savings', tone: negTone });
  keyItems.push({ label: 'Start / total', tone: 'total' });

  return {
    type: 'waterfall',
    width,
    height,
    minWidth: Math.ceil(width * CHART_MIN_SCALE),
    plot: { left: plotLeft, right: plotRight, top: plotTop, bottom: plotBottom },
    zeroY,
    yTicks,
    bars,
    connectors,
    xLabelBaseY,
    keyItems,
    itemBoxes,
    labelBoxes,
  };
}

// ── 2. Sankey Scene ──────────────────────────────────────────────────────────

export interface SankeyNodeLayout {
  index: number;
  key: string;
  label: string;
  labelLines: string[];
  valueText: string;
  column: number;
  inSum: number;
  outSum: number;
  value: number;
  tone: ChartTone;
  x: number;
  y: number;
  w: number;
  h: number;
  labelX: number;
  labelAnchor: 'start' | 'end';
  labelTopY: number;
  note?: string;
  reachItems: number[];
  reachLinks: number[];
}

export interface SankeyRibbonLayout {
  index: number;
  fromIndex: number;
  toIndex: number;
  fromLabel: string;
  toLabel: string;
  value: number;
  valueText: string;
  sharePercent: number;
  tone: ChartTone;
  d: string;
  note?: string;
  reachItems: number[];
  reachLinks: number[];
}

export interface SankeyScene {
  type: 'sankey';
  width: number;
  height: number;
  minWidth: number;
  columnHeadings: Array<{ x: number; y: number; text: string; anchor: 'start' | 'middle' | 'end' }>;
  nodes: SankeyNodeLayout[];
  ribbons: SankeyRibbonLayout[];
  itemBoxes: BoundingBox[];
  labelBoxes: BoundingBox[];
}

export function layoutSankey(spec: SankeyChartSpec): SankeyScene {
  const fmtOpts: NumberFormatOpts = {
    unit: spec.unit,
    prefix: spec.prefix,
    suffix: spec.suffix,
  };
  const colMap = computeSankeyColumns(spec.nodes, spec.flows) ?? new Map<string, number>();
  const nodeIndexByKey = new Map(spec.nodes.map((n, i) => [n.key, i]));

  const inSums = new Array<number>(spec.nodes.length).fill(0);
  const outSums = new Array<number>(spec.nodes.length).fill(0);
  const edgeIndices: Array<{ from: number; to: number; value: number; tone?: ChartTone; note?: string }> = [];

  for (const flow of spec.flows) {
    const fi = nodeIndexByKey.get(flow.from)!;
    const ti = nodeIndexByKey.get(flow.to)!;
    outSums[fi]! += flow.value;
    inSums[ti]! += flow.value;
    edgeIndices.push({ from: fi, to: ti, value: flow.value, tone: flow.tone, note: flow.note });
  }

  const nodeCols = spec.nodes.map((n) => colMap.get(n.key) ?? 0);
  const colCount = Math.max(2, Math.max(...nodeCols) + 1);
  const nodeValues = spec.nodes.map((_, i) => Math.max(inSums[i]!, outSums[i]!, 1e-9));

  // Resolve restrained tones: honor explicit tones, else accent only the single largest col-0 source
  const hasExplicitTone =
    spec.nodes.some((n) => n.tone !== undefined) || spec.flows.some((f) => f.tone !== undefined);
  let largestSourceIdx = -1;
  let largestSourceVal = -1;
  spec.nodes.forEach((_, i) => {
    if (nodeCols[i] === 0 && nodeValues[i]! > largestSourceVal) {
      largestSourceVal = nodeValues[i]!;
      largestSourceIdx = i;
    }
  });

  const nodeTones: ChartTone[] = spec.nodes.map((n, i) => {
    if (n.tone) return n.tone;
    if (!hasExplicitTone && i === largestSourceIdx) return 'accent';
    return 'neutral';
  });

  const nodeW = 14;
  const maxLabelRoom = 148;
  const nodeLines = spec.nodes.map((n) => wrapChartLines(n.label, maxLabelRoom, 2, 12, true));
  const valueTexts = nodeValues.map((v) => formatChartValue(v, fmtOpts, false));

  const maxSideWidth = (colIdx: number) => {
    let widest = 0;
    spec.nodes.forEach((_, i) => {
      if (nodeCols[i] !== colIdx) return;
      for (const line of nodeLines[i]!) {
        widest = Math.max(widest, measureChartText(line, 12, true));
      }
      widest = Math.max(widest, measureChartText(valueTexts[i]!, 11));
    });
    return Math.ceil(widest);
  };

  const leftMargin = Math.max(88, Math.min(maxLabelRoom + 24, maxSideWidth(0) + 18));
  const rightMargin = Math.max(88, Math.min(maxLabelRoom + 24, maxSideWidth(colCount - 1) + 18));

  let middleMaxW = 0;
  for (let c = 1; c < colCount - 1; c++) {
    middleMaxW = Math.max(middleMaxW, maxSideWidth(c));
  }
  const minStep = Math.max(160, middleMaxW + nodeW + 46);
  const rawWidth = leftMargin + (colCount - 1) * minStep + nodeW + rightMargin;
  const width = Math.max(760, Math.ceil(rawWidth));
  const step = (width - leftMargin - rightMargin - nodeW) / (colCount - 1);

  const topPad = spec.columns?.length ? 36 : 16;
  const bottomPad = 16;
  const nodeGap = 16;
  const lineH = 14.5;

  const colGroups = Array.from({ length: colCount }, (_, c) =>
    spec.nodes.flatMap((_, i) => (nodeCols[i] === c ? [i] : [])),
  );
  const maxColSum = Math.max(
    1e-9,
    ...colGroups.map((group) => group.reduce((acc, i) => acc + nodeValues[i]!, 0)),
  );
  const perUnit = 280 / maxColSum;

  const barH = (i: number) => Math.max(6, nodeValues[i]! * perUnit);
  const textBlockH = (i: number) => (nodeLines[i]!.length + 1) * lineH + 4;
  const roomOf = (i: number) => Math.max(barH(i), textBlockH(i));
  const colTotalH = (group: readonly number[]) =>
    group.length === 0 ? 0 : group.reduce((acc, i) => acc + roomOf(i) + nodeGap, -nodeGap);

  const bodyH = Math.max(160, ...colGroups.map(colTotalH));
  const midY = new Array<number>(spec.nodes.length).fill(0);

  const placeColumn = (group: readonly number[]) => {
    let y = topPad + (bodyH - colTotalH(group)) / 2;
    for (const i of group) {
      midY[i] = y + roomOf(i) / 2;
      y += roomOf(i) + nodeGap;
    }
  };
  colGroups.forEach(placeColumn);

  // 6-sweep weighted barycenter ordering to reduce crossings
  const barycenter = (i: number, forward: boolean): number => {
    let num = 0;
    let den = 0;
    for (const e of edgeIndices) {
      if (forward && e.to === i) {
        num += midY[e.from]! * e.value;
        den += e.value;
      } else if (!forward && e.from === i) {
        num += midY[e.to]! * e.value;
        den += e.value;
      }
    }
    return den > 0 ? num / den : midY[i]!;
  };

  for (let sweep = 0; sweep < 6; sweep++) {
    const forward = sweep % 2 === 0;
    const order = forward ? colGroups : [...colGroups].reverse();
    for (const group of order) {
      const target = new Map(group.map((i) => [i, barycenter(i, forward)]));
      group.sort((a, b) => target.get(a)! - target.get(b)! || a - b);
      placeColumn(group);
    }
  }

  const nodeX = (c: number) => leftMargin + c * step;
  const nodeY = spec.nodes.map((_, i) => midY[i]! - barH(i) / 2);

  // Compute stacked ribbon offsets along each node bar
  const leaveY = new Map<number, number>();
  const leaveH = new Map<number, number>();
  const arriveY = new Map<number, number>();
  const arriveH = new Map<number, number>();

  spec.nodes.forEach((_, i) => {
    const h = barH(i);
    const outEdges = edgeIndices
      .map((e, idx) => ({ e, idx }))
      .filter(({ e }) => e.from === i)
      .sort((a, b) => midY[a.e.to]! - midY[b.e.to]! || a.idx - b.idx);
    const totalOutPx = outEdges.reduce((acc, { e }) => acc + e.value * perUnit, 0);
    const outScale = totalOutPx > h ? h / totalOutPx : 1;
    let curY = nodeY[i]! + (h - totalOutPx * outScale) / 2;
    for (const { e, idx } of outEdges) {
      const rh = Math.max(1.5, e.value * perUnit * outScale);
      leaveY.set(idx, curY);
      leaveH.set(idx, rh);
      curY += rh;
    }

    const inEdges = edgeIndices
      .map((e, idx) => ({ e, idx }))
      .filter(({ e }) => e.to === i)
      .sort((a, b) => midY[a.e.from]! - midY[b.e.from]! || a.idx - b.idx);
    const totalInPx = inEdges.reduce((acc, { e }) => acc + e.value * perUnit, 0);
    const inScale = totalInPx > h ? h / totalInPx : 1;
    curY = nodeY[i]! + (h - totalInPx * inScale) / 2;
    for (const { e, idx } of inEdges) {
      const rh = Math.max(1.5, e.value * perUnit * inScale);
      arriveY.set(idx, curY);
      arriveH.set(idx, rh);
      curY += rh;
    }
  });

  const ribbons: SankeyRibbonLayout[] = edgeIndices.map((e, idx) => {
    const x0 = nodeX(nodeCols[e.from]!) + nodeW;
    const x1 = nodeX(nodeCols[e.to]!);
    const y0 = leaveY.get(idx)!;
    const h0 = leaveH.get(idx)!;
    const y1 = arriveY.get(idx)!;
    const h1 = arriveH.get(idx)!;
    const bend = (x1 - x0) * 0.48;
    const d = [
      `M${round1(x0)},${round1(y0)}`,
      `C${round1(x0 + bend)},${round1(y0)} ${round1(x1 - bend)},${round1(y1)} ${round1(x1)},${round1(y1)}`,
      `L${round1(x1)},${round1(y1 + h1)}`,
      `C${round1(x1 - bend)},${round1(y1 + h1)} ${round1(x0 + bend)},${round1(y0 + h0)} ${round1(x0)},${round1(y0 + h0)}`,
      'Z',
    ].join(' ');
    const srcTotal = outSums[e.from]! || e.value;
    const sharePercent = Math.round((e.value / srcTotal) * 100);
    const resolvedTone =
      e.tone ??
      (nodeTones[e.from] !== 'neutral' ? nodeTones[e.from]! : nodeTones[e.to]!);
    return {
      index: idx,
      fromIndex: e.from,
      toIndex: e.to,
      fromLabel: spec.nodes[e.from]!.label,
      toLabel: spec.nodes[e.to]!.label,
      value: e.value,
      valueText: formatChartValue(e.value, fmtOpts, false),
      sharePercent,
      tone: resolvedTone,
      d,
      note: e.note,
      reachItems: [e.from, e.to].sort((a, b) => a - b),
      reachLinks: [idx],
    };
  });

  const itemBoxes: BoundingBox[] = [];
  const labelBoxes: BoundingBox[] = [];

  const nodes: SankeyNodeLayout[] = spec.nodes.map((n, i) => {
    const col = nodeCols[i]!;
    const x = nodeX(col);
    const y = nodeY[i]!;
    const h = barH(i);
    const isFirst = col === 0;
    const labelAnchor: 'start' | 'end' = isFirst ? 'end' : 'start';
    const labelX = isFirst ? x - 8 : x + nodeW + 8;
    const totalLines = nodeLines[i]!.length + 1;
    const blockH = totalLines * lineH;
    const labelTopY = midY[i]! - blockH / 2 + 11.5;

    const reach = computeDirectedReachability(spec.nodes.length, edgeIndices, i);

    itemBoxes.push({ id: `node:${n.key}`, x, y, w: nodeW, h });

    const widestLine = Math.max(
      ...nodeLines[i]!.map((l) => measureChartText(l, 12, true)),
      measureChartText(valueTexts[i]!, 11),
    );
    labelBoxes.push({
      id: `nlab:${n.key}`,
      x: labelAnchor === 'end' ? labelX - widestLine : labelX,
      y: midY[i]! - blockH / 2,
      w: widestLine,
      h: blockH,
    });

    return {
      index: i,
      key: n.key,
      label: n.label,
      labelLines: nodeLines[i]!,
      valueText: valueTexts[i]!,
      column: col,
      inSum: inSums[i]!,
      outSum: outSums[i]!,
      value: nodeValues[i]!,
      tone: nodeTones[i]!,
      x,
      y,
      w: nodeW,
      h,
      labelX,
      labelAnchor,
      labelTopY,
      note: n.note,
      reachItems: reach.items,
      reachLinks: reach.links,
    };
  });

  const columnHeadings = (spec.columns ?? []).map((text, c) => {
    const anchor: 'start' | 'middle' | 'end' =
      c === 0 ? 'end' : c === colCount - 1 ? 'start' : 'start';
    const x = c === 0 ? nodeX(c) + nodeW : nodeX(c);
    const maxW =
      c === 0
        ? leftMargin + nodeW - 6
        : c === colCount - 1
          ? rightMargin + nodeW - 6
          : Math.max(96, step - 16);
    return {
      x,
      y: 18,
      text: fitChartText(text, maxW, 11.5, true),
      anchor,
    };
  });

  const height = Math.ceil(topPad + bodyH + bottomPad);

  return {
    type: 'sankey',
    width,
    height,
    minWidth: Math.ceil(width * CHART_MIN_SCALE),
    columnHeadings,
    nodes,
    ribbons,
    itemBoxes,
    labelBoxes,
  };
}

// ── 3. Quadrant Scene ────────────────────────────────────────────────────────

export interface QuadrantPointLayout {
  index: number;
  key: string;
  label: string;
  xVal: number;
  yVal: number;
  x: number;
  y: number;
  r: number;
  tone: ChartTone;
  emphasis: boolean;
  quadrantName: string;
  note?: string;
  /** Placed directly beside the point unless `numbered` mode is active. */
  text?: { x: number; y: number; anchor: 'start' | 'middle' | 'end'; leader?: [number, number, number, number] };
  /** 1-based badge number when dense fallback key is active. */
  badgeNumber?: number;
}

export interface QuadrantScene {
  type: 'quadrant';
  width: number;
  height: number;
  minWidth: number;
  plot: { left: number; right: number; top: number; bottom: number; midX: number; midY: number };
  highlight: QuadrantPlace | null;
  quadrantLabels: Array<{ place: QuadrantPlace; x: number; y: number; anchor: 'start' | 'end'; text: string; highlighted: boolean }>;
  xAxis: { label: string; low: string; high: string };
  yAxis: { label: string; low: string; high: string };
  points: QuadrantPointLayout[];
  numberedKey: Array<{ number: number; label: string; x: number; y: number; tone: ChartTone }>;
  itemBoxes: BoundingBox[];
  labelBoxes: BoundingBox[];
}

function boxesOverlap(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function layoutQuadrant(spec: QuadrantChartSpec): QuadrantScene {
  const xMin = spec.xAxis.min ?? 0;
  const xMax = spec.xAxis.max ?? 100;
  const xMid = spec.xAxis.mid ?? (xMin + xMax) / 2;
  const yMin = spec.yAxis.min ?? 0;
  const yMax = spec.yAxis.max ?? 100;
  const yMid = spec.yAxis.mid ?? (yMin + yMax) / 2;

  const xLow = spec.xAxis.low ?? 'Low';
  const xHigh = spec.xAxis.high ?? 'High';
  const yLow = spec.yAxis.low ?? 'Low';
  const yHigh = spec.yAxis.high ?? 'High';
  const highlight = resolveQuadrantHighlight(spec);

  const yEndW = Math.max(measureChartText(yLow, 11), measureChartText(yHigh, 11));
  const leftMargin = Math.max(76, Math.min(126, Math.ceil(yEndW) + 38));
  const rightMargin = 20;
  const topMargin = 16;
  const bottomAxisPad = 56;
  const width = 760;
  const plotLeft = leftMargin;
  const plotRight = width - rightMargin;
  const plotTop = topMargin;
  const plotH = spec.items.length > 14 ? 430 : 380;
  const plotBottom = plotTop + plotH;

  const inset = 18;
  const mapX = (v: number) => plotLeft + inset + ((v - xMin) / (xMax - xMin)) * (plotRight - plotLeft - 2 * inset);
  const mapY = (v: number) => plotBottom - inset - ((v - yMin) / (yMax - yMin)) * (plotBottom - plotTop - 2 * inset);
  const midX = mapX(xMid);
  const midY = mapY(yMid);

  const qMaxW = Math.max(80, Math.min(midX - plotLeft, plotRight - midX) - 18);
  const quadrantLabels = QUADRANT_PLACES.map((place) => {
    const isLeft = place === 'topLeft' || place === 'bottomLeft';
    const isTop = place === 'topLeft' || place === 'topRight';
    const text = fitChartText(spec.quadrants[place], qMaxW, 11.5, true);
    const x = isLeft ? plotLeft + 10 : plotRight - 10;
    const y = isTop ? plotTop + 18 : plotBottom - 10;
    return {
      place,
      x,
      y,
      anchor: (isLeft ? 'start' : 'end') as 'start' | 'end',
      text,
      highlighted: highlight === place,
    };
  });

  // Register quadrant corner label boxes as fixed obstacles
  const fixedObstacles: BoundingBox[] = quadrantLabels.map((q) => {
    const w = measureChartText(q.text, 11.5, true) + 6;
    return {
      id: `q:${q.place}`,
      x: q.anchor === 'start' ? q.x - 3 : q.x - w + 3,
      y: q.y - 13,
      w,
      h: 18,
    };
  });

  // Raw coordinates + gentle deterministic nudge ONLY if two dots overlap physically
  const rawPts = spec.items.map((item, i) => {
    const qPlace: QuadrantPlace = `${item.y >= yMid ? 'top' : 'bottom'}${item.x >= xMid ? 'Right' : 'Left'}`;
    const tone: ChartTone = item.tone ?? (item.emphasis ? 'accent' : highlight === qPlace ? 'accent' : 'neutral');
    return {
      index: i,
      key: item.key ?? `p${i}`,
      label: item.label,
      xVal: item.x,
      yVal: item.y,
      x: mapX(item.x),
      y: mapY(item.y),
      r: item.emphasis ? 6.5 : 5.5,
      tone,
      emphasis: Boolean(item.emphasis),
      quadrantName: spec.quadrants[qPlace],
      note: item.note,
    };
  });

  // Try direct collision-free label placement first
  const placedPoints: QuadrantPointLayout[] = rawPts.map((p) => ({ ...p }));
  const dotObstacles: BoundingBox[] = placedPoints.map((p) => ({
    id: `dot:${p.key}`,
    x: p.x - p.r - 3,
    y: p.y - p.r - 3,
    w: (p.r + 3) * 2,
    h: (p.r + 3) * 2,
  }));

  // Sort placement priority: emphasized first, then fewest free neighbors (cramped first)
  const order = placedPoints
    .map((p, idx) => {
      const neighbors = placedPoints.filter(
        (o, j) => j !== idx && Math.hypot(o.x - p.x, o.y - p.y) < 70,
      ).length;
      return { idx, emp: p.emphasis ? 1 : 0, neighbors };
    })
    .sort((a, b) => b.emp - a.emp || b.neighbors - a.neighbors || a.idx - b.idx);

  const labelBoxesDirect: BoundingBox[] = [];
  const allTaken: BoundingBox[] = [...fixedObstacles, ...dotObstacles];
  let directOk = true;
  const labelH = 15;

  for (const { idx } of order) {
    const p = placedPoints[idx]!;
    const lw = Math.ceil(measureChartText(p.label, 11.5, p.emphasis)) + 4;
    const gap = p.r + 6;
    const candidates: Array<{
      tx: number;
      ty: number;
      anchor: 'start' | 'middle' | 'end';
      boxX: number;
      boxY: number;
      leader?: [number, number, number, number];
    }> = [
      // 8 direct cardinal/diagonal placements
      { tx: p.x + gap, ty: p.y + 4, anchor: 'start', boxX: p.x + gap, boxY: p.y - 7.5 },
      { tx: p.x - gap, ty: p.y + 4, anchor: 'end', boxX: p.x - gap - lw, boxY: p.y - 7.5 },
      { tx: p.x, ty: p.y - gap - 2, anchor: 'middle', boxX: p.x - lw / 2, boxY: p.y - gap - 13 },
      { tx: p.x, ty: p.y + gap + 10, anchor: 'middle', boxX: p.x - lw / 2, boxY: p.y + gap - 1 },
      { tx: p.x + gap, ty: p.y - gap, anchor: 'start', boxX: p.x + gap, boxY: p.y - gap - 11 },
      { tx: p.x - gap, ty: p.y - gap, anchor: 'end', boxX: p.x - gap - lw, boxY: p.y - gap - 11 },
      { tx: p.x + gap, ty: p.y + gap + 9, anchor: 'start', boxX: p.x + gap, boxY: p.y + gap - 2 },
      { tx: p.x - gap, ty: p.y + gap + 9, anchor: 'end', boxX: p.x - gap - lw, boxY: p.y + gap - 2 },
      // 6 extended leader-line placements
      { tx: p.x + 26, ty: p.y - 18, anchor: 'start', boxX: p.x + 26, boxY: p.y - 29, leader: [p.x, p.y, p.x + 24, p.y - 21] },
      { tx: p.x - 26, ty: p.y - 18, anchor: 'end', boxX: p.x - 26 - lw, boxY: p.y - 29, leader: [p.x, p.y, p.x - 24, p.y - 21] },
      { tx: p.x + 26, ty: p.y + 24, anchor: 'start', boxX: p.x + 26, boxY: p.y + 13, leader: [p.x, p.y, p.x + 24, p.y + 20] },
      { tx: p.x - 26, ty: p.y + 24, anchor: 'end', boxX: p.x - 26 - lw, boxY: p.y + 13, leader: [p.x, p.y, p.x - 24, p.y + 20] },
      { tx: p.x, ty: p.y - 30, anchor: 'middle', boxX: p.x - lw / 2, boxY: p.y - 41, leader: [p.x, p.y, p.x, p.y - 28] },
      { tx: p.x, ty: p.y + 34, anchor: 'middle', boxX: p.x - lw / 2, boxY: p.y + 23, leader: [p.x, p.y, p.x, p.y + 25] },
    ];

    const fitsBox = (c: (typeof candidates)[number], stayInQuadrant: boolean): boolean => {
      const box = { x: c.boxX, y: c.boxY, w: lw, h: labelH };
      const qLeft = stayInQuadrant && p.x >= midX ? midX + 4 : plotLeft + 4;
      const qRight = stayInQuadrant && p.x < midX ? midX - 4 : plotRight - 4;
      const qTop = stayInQuadrant && p.y >= midY ? midY + 4 : plotTop + 4;
      const qBottom = stayInQuadrant && p.y < midY ? midY - 4 : plotBottom - 4;
      if (
        box.x < qLeft ||
        box.x + box.w > qRight ||
        box.y < qTop ||
        box.y + box.h > qBottom
      ) {
        return false;
      }
      return !allTaken.some((ob) => boxesOverlap(box, ob));
    };

    const chosen =
      candidates.find((c) => fitsBox(c, true)) ?? candidates.find((c) => fitsBox(c, false));

    if (!chosen) {
      directOk = false;
      break;
    }

    const box: BoundingBox = {
      id: `qlab:${p.key}`,
      x: chosen.boxX,
      y: chosen.boxY,
      w: lw,
      h: labelH,
    };
    allTaken.push(box);
    labelBoxesDirect.push(box);
    p.text = {
      x: chosen.tx,
      y: chosen.ty,
      anchor: chosen.anchor,
      ...(chosen.leader ? { leader: chosen.leader } : {}),
    };
  }

  let numberedKey: QuadrantScene['numberedKey'] = [];
  let height = plotBottom + bottomAxisPad;
  const finalLabelBoxes: BoundingBox[] = [];

  if (directOk) {
    finalLabelBoxes.push(...labelBoxesDirect);
  } else {
    // Clean numbered-badge fallback: separate badges deterministically & place numbered key below X-axis
    const badgeR = 9.5;
    const minDist = badgeR * 2 + 2;
    const minX = plotLeft + badgeR + 3;
    const maxX = plotRight - badgeR - 3;
    const minY = plotTop + badgeR + 22;
    const maxY = plotBottom - badgeR - 22;

    const placedBadges: Array<{ x: number; y: number }> = [];
    placedPoints.forEach((p, i) => {
      p.text = undefined;
      p.badgeNumber = i + 1;
      p.r = badgeR;
      let bx = Math.min(maxX, Math.max(minX, p.x));
      let by = Math.min(maxY, Math.max(minY, p.y));
      for (let step = 0; step < 64; step++) {
        const hit = placedBadges.find((o) => Math.hypot(o.x - bx, o.y - by) < minDist);
        if (!hit) break;
        const ring = Math.floor(step / 8) + 1;
        const angle = (step % 8) * (Math.PI / 4) + (i % 2 ? Math.PI / 8 : 0);
        bx = Math.min(maxX, Math.max(minX, hit.x + Math.cos(angle) * minDist * ring * 0.72));
        by = Math.min(maxY, Math.max(minY, hit.y + Math.sin(angle) * minDist * ring * 0.72));
      }
      p.x = bx;
      p.y = by;
      placedBadges.push({ x: bx, y: by });
    });

    const cols = 3;
    const keyColW = (plotRight - plotLeft) / cols;
    const keyStartY = plotBottom + bottomAxisPad + 12;
    const keyRowH = 19;
    numberedKey = placedPoints.map((p, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const kx = plotLeft + col * keyColW;
      const ky = keyStartY + row * keyRowH;
      const label = fitChartText(p.label, keyColW - 28, 11.5);
      finalLabelBoxes.push({
        id: `qkey:${p.key}`,
        x: kx,
        y: ky - 11,
        w: Math.min(keyColW - 6, measureChartText(`${i + 1}. ${label}`, 11.5) + 8),
        h: 15,
      });
      return { number: i + 1, label, x: kx, y: ky, tone: p.tone };
    });
    const rows = Math.ceil(placedPoints.length / cols);
    height = keyStartY + rows * keyRowH + 8;
  }

  const itemBoxes: BoundingBox[] = placedPoints.map((p) => ({
    id: `pt:${p.key}`,
    x: p.x - p.r,
    y: p.y - p.r,
    w: p.r * 2,
    h: p.r * 2,
  }));

  return {
    type: 'quadrant',
    width,
    height,
    minWidth: Math.ceil(width * CHART_MIN_SCALE),
    plot: { left: plotLeft, right: plotRight, top: plotTop, bottom: plotBottom, midX, midY },
    highlight,
    quadrantLabels,
    xAxis: { label: spec.xAxis.label, low: xLow, high: xHigh },
    yAxis: { label: spec.yAxis.label, low: yLow, high: yHigh },
    points: placedPoints,
    numberedKey,
    itemBoxes,
    labelBoxes: finalLabelBoxes,
  };
}

// ── 4. Swimlane Scene ────────────────────────────────────────────────────────

export interface SwimlaneLaneLayout {
  index: number;
  key: string;
  label: string;
  labelLines: string[];
  y: number;
  h: number;
  cy: number;
}

export interface SwimlaneStepLayout {
  index: number;
  key: string;
  laneIndex: number;
  laneLabel: string;
  label: string;
  labelLines: string[];
  kind: 'step' | 'milestone';
  status?: 'done' | 'active' | 'waiting' | 'blocked';
  wait?: string;
  note?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  reachItems: number[];
  reachLinks: number[];
}

export interface SwimlaneHandoffLayout {
  index: number;
  fromIndex: number;
  toIndex: number;
  d: string;
  dashed: boolean;
  head: { x: number; y: number; angle: number };
  label?: { text: string; isWait: boolean; x: number; y: number; w: number; h: number };
}

export interface SwimlaneScene {
  type: 'swimlane';
  width: number;
  height: number;
  minWidth: number;
  laneHeaderW: number;
  lanes: SwimlaneLaneLayout[];
  steps: SwimlaneStepLayout[];
  handoffs: SwimlaneHandoffLayout[];
  itemBoxes: BoundingBox[];
  labelBoxes: BoundingBox[];
}

export function layoutSwimlane(spec: SwimlaneChartSpec): SwimlaneScene {
  const laneIndexByKey = new Map(spec.lanes.map((l, i) => [l.key, i]));
  const stepIndexByKey = new Map(spec.steps.map((s, i) => [s.key, i]));

  const rawHandoffs: Array<{ from: number; to: number; label?: string; dashed: boolean }> =
    spec.handoffs !== undefined
      ? spec.handoffs.map((h) => ({
          from: stepIndexByKey.get(h.from)!,
          to: stepIndexByKey.get(h.to)!,
          label: h.label,
          dashed: h.style === 'dashed',
        }))
      : spec.steps.slice(1).map((_, i) => ({ from: i, to: i + 1, dashed: false }));

  // Column assignment: respects per-lane sequence + forward handoffs; parallel steps align cleanly
  const cols = new Array<number>(spec.steps.length).fill(0);
  const lastInLane = new Map<number, number>();
  spec.steps.forEach((step, i) => {
    const laneIdx = laneIndexByKey.get(step.lane)!;
    let col = 0;
    const prev = lastInLane.get(laneIdx);
    if (prev !== undefined) col = cols[prev]! + 1;
    for (const h of rawHandoffs) {
      if (h.to === i && h.from < i) col = Math.max(col, cols[h.from]! + 1);
    }
    cols[i] = col;
    lastInLane.set(laneIdx, i);
  });
  const colCount = Math.max(1, Math.max(...cols) + 1);

  // Resolve handoff badge text (combine explicit handoff label + target step wait on first forward incoming arrow)
  const waitAssigned = new Set<number>();
  const handoffTexts = rawHandoffs.map((h) => {
    const stepWait =
      h.from < h.to && !waitAssigned.has(h.to) ? spec.steps[h.to]!.wait : undefined;
    if (stepWait) waitAssigned.add(h.to);
    const text = [h.label, stepWait].filter(Boolean).join(' · ');
    return { text, isWait: Boolean(stepWait) };
  });

  const laneLabelW = Math.min(
    146,
    Math.max(
      96,
      Math.ceil(Math.max(...spec.lanes.map((l) => measureChartText(l.label, 12, true)))) + 22,
    ),
  );
  const laneLabelLines = spec.lanes.map((l) => wrapChartLines(l.label, laneLabelW - 18, 2, 12, true));

  // Only same-lane handoffs need horizontal room inside the column gap; cross-lane badges sit on dividers.
  const widestSameLaneBadge = Math.max(
    0,
    ...rawHandoffs.map((h, idx) => {
      const sameLane = spec.steps[h.from]!.lane === spec.steps[h.to]!.lane;
      const txt = handoffTexts[idx]!.text;
      return sameLane && txt ? Math.ceil(measureChartText(txt, 10.5, true)) + 16 : 0;
    }),
  );
  const colGap = Math.max(30, Math.min(82, widestSameLaneBadge > 0 ? widestSameLaneBadge + 14 : 34));
  const boxW = colCount <= 4 ? 148 : colCount <= 6 ? 124 : 104;
  const pitch = boxW + colGap;
  const padRight = 18;
  const naturalW = Math.ceil(laneLabelW + colCount * pitch + padRight);
  const width = Math.max(760, Math.min(950, naturalW) >= naturalW ? Math.max(760, naturalW) : naturalW);
  const effectivePitch = (width - laneLabelW - padRight) / colCount;
  const effectiveBoxW = Math.min(164, Math.max(88, effectivePitch - colGap));

  const stepLines = spec.steps.map((s) => {
    const padX = s.kind === 'milestone' ? 6 : s.status ? 24 : 14;
    return wrapChartLines(s.label, effectiveBoxW - padX, 3, 11.5, s.kind === 'milestone');
  });

  const stepHeights = spec.steps.map((s, i) => {
    const lines = stepLines[i]!.length;
    if (s.kind === 'milestone') return 28 + lines * 14.5;
    return Math.max(38, lines * 15 + 16);
  });

  const topPad = 14;
  const bottomPad = 14;
  const lanes: SwimlaneLaneLayout[] = [];
  let curY = topPad;

  spec.lanes.forEach((lane, laneIdx) => {
    const laneStepHeights = spec.steps
      .map((s, i) => (laneIndexByKey.get(s.lane) === laneIdx ? stepHeights[i]! : 0))
      .filter((h) => h > 0);
    const hasMilestone = spec.steps.some(
      (s) => laneIndexByKey.get(s.lane) === laneIdx && s.kind === 'milestone',
    );
    const labelH = laneLabelLines[laneIdx]!.length * 16 + 24;
    const baseH = (laneStepHeights.length ? Math.max(...laneStepHeights) : 40) + (hasMilestone ? 42 : 34);
    const h = Math.max(74, labelH, baseH);
    lanes.push({
      index: laneIdx,
      key: lane.key,
      label: lane.label,
      labelLines: laneLabelLines[laneIdx]!,
      y: curY,
      h,
      cy: curY + h / 2,
    });
    curY += h;
  });

  const height = Math.ceil(curY + bottomPad);

  const itemBoxes: BoundingBox[] = [];
  const labelBoxes: BoundingBox[] = [];

  const steps: SwimlaneStepLayout[] = spec.steps.map((step, i) => {
    const laneIndex = laneIndexByKey.get(step.lane)!;
    const lane = lanes[laneIndex]!;
    const cx = laneLabelW + (cols[i]! + 0.5) * effectivePitch;
    const h = stepHeights[i]!;
    const w = effectiveBoxW;
    const x = cx - w / 2;
    const y = lane.cy - h / 2;
    const reach = computeDirectedReachability(spec.steps.length, rawHandoffs, i);

    itemBoxes.push({ id: `step:${step.key}`, x, y, w, h });
    labelBoxes.push({ id: `slab:${step.key}`, x: x + 2, y: y + 2, w: w - 4, h: h - 4 });

    return {
      index: i,
      key: step.key,
      laneIndex,
      laneLabel: lane.label,
      label: step.label,
      labelLines: stepLines[i]!,
      kind: step.kind ?? 'step',
      status: step.status,
      wait: step.wait,
      note: step.note,
      x,
      y,
      w,
      h,
      cx,
      cy: lane.cy,
      reachItems: reach.items,
      reachLinks: reach.links,
    };
  });

  // Route handoffs cleanly without cutting through step boxes
  const placedHandoffLabels: BoundingBox[] = [];
  const handoffs: SwimlaneHandoffLayout[] = rawHandoffs.map((h, idx) => {
    const from = steps[h.from]!;
    const to = steps[h.to]!;
    const fromCol = cols[h.from]!;
    const toCol = cols[h.to]!;
    const sameLane = from.laneIndex === to.laneIndex;

    const fromRight = from.kind === 'milestone' ? from.cx + 11 : from.x + from.w;
    const toLeft = to.kind === 'milestone' ? to.cx - 11 : to.x;
    const fromY = from.cy;
    const toY = to.cy;

    let pts: Array<[number, number]>;
    let labelAnchor: [number, number];

    if (sameLane && toCol === fromCol + 1) {
      pts = [
        [fromRight, fromY],
        [toLeft, toY],
      ];
      labelAnchor = [(fromRight + toLeft) / 2, fromY - 12];
    } else if (sameLane) {
      // Skip-column or back-edge in same lane: route cleanly along lane top gutter
      const lane = lanes[from.laneIndex]!;
      const gutterY = toCol < fromCol ? lane.y + lane.h - 8 : lane.y + 8;
      const sx = from.cx;
      const sy = toCol < fromCol ? from.y + from.h : from.y;
      const ex = to.cx;
      const ey = toCol < fromCol ? to.y + to.h : to.y;
      pts = [
        [sx, sy],
        [sx, gutterY],
        [ex, gutterY],
        [ex, ey],
      ];
      labelAnchor = [(sx + ex) / 2, gutterY + (toCol < fromCol ? -1 : 1)];
    } else if (toCol === fromCol) {
      // Vertical handoff in same column
      const down = to.laneIndex > from.laneIndex;
      const sy = down ? from.y + from.h : from.y;
      const ey = down ? to.y : to.y + to.h;
      pts = [
        [from.cx, sy],
        [to.cx, ey],
      ];
      labelAnchor = [from.cx, (sy + ey) / 2];
    } else if (toCol > fromCol) {
      // Cross-lane forward handoff: turn vertically inside gap before target column
      const gapX = toLeft - Math.min(24, (effectivePitch - effectiveBoxW) / 2);
      pts = [
        [fromRight, fromY],
        [gapX, fromY],
        [gapX, toY],
        [toLeft, toY],
      ];
      // Place badge on the lane boundary between source and target lanes
      const dividerIdx = Math.min(from.laneIndex, to.laneIndex);
      const dividerY = lanes[dividerIdx]!.y + lanes[dividerIdx]!.h;
      labelAnchor = [gapX, dividerY];
    } else {
      // Cross-lane backward handoff
      const down = to.laneIndex > from.laneIndex;
      const gutterX = fromRight + 12;
      const dividerIdx = Math.min(from.laneIndex, to.laneIndex);
      const dividerY = lanes[dividerIdx]!.y + lanes[dividerIdx]!.h;
      const entryX = toLeft - 14;
      pts = [
        [fromRight, fromY],
        [gutterX, fromY],
        [gutterX, dividerY],
        [entryX, dividerY],
        [entryX, toY],
        [toLeft, toY],
      ];
      labelAnchor = [(gutterX + entryX) / 2, dividerY + (down ? 0 : 0)];
    }

    const d = pts
      .map(([px, py], k) => `${k === 0 ? 'M' : 'L'}${round1(px)},${round1(py)}`)
      .join(' ');
    const last = pts[pts.length - 1]!;
    const prev = pts[pts.length - 2]!;
    const angle = (Math.atan2(last[1] - prev[1], last[0] - prev[0]) * 180) / Math.PI;

    let label: SwimlaneHandoffLayout['label'];
    const info = handoffTexts[idx]!;
    if (info.text) {
      const lw = Math.ceil(measureChartText(info.text, 10.5, true)) + 12;
      const lh = 17;
      let lx = Math.min(width - lw / 2 - 4, Math.max(laneLabelW + lw / 2 + 4, labelAnchor[0]));
      let ly = Math.min(height - lh / 2 - 4, Math.max(lh / 2 + 4, labelAnchor[1]));
      // Nudge if colliding with any step box or earlier handoff badge
      const testBox = (cx: number, cy: number) => ({ x: cx - lw / 2, y: cy - lh / 2, w: lw, h: lh });
      const collides = (cx: number, cy: number) => {
        const b = testBox(cx, cy);
        return (
          itemBoxes.some((ib) => boxesOverlap(b, ib)) ||
          placedHandoffLabels.some((hb) => boxesOverlap(b, hb))
        );
      };
      if (collides(lx, ly)) {
        for (const [dx, dy] of [
          [0, -18],
          [0, 18],
          [18, 0],
          [-18, 0],
          [0, -32],
          [0, 32],
        ] as const) {
          const nx = Math.min(width - lw / 2 - 4, Math.max(laneLabelW + lw / 2 + 4, lx + dx));
          const ny = Math.min(height - lh / 2 - 4, Math.max(lh / 2 + 4, ly + dy));
          if (!collides(nx, ny)) {
            lx = nx;
            ly = ny;
            break;
          }
        }
      }
      placedHandoffLabels.push({ id: `hlab:${idx}`, ...testBox(lx, ly) });
      label = { text: info.text, isWait: info.isWait, x: lx, y: ly, w: lw, h: lh };
    }

    return {
      index: idx,
      fromIndex: h.from,
      toIndex: h.to,
      d,
      dashed: h.dashed,
      head: { x: last[0], y: last[1], angle },
      ...(label ? { label } : {}),
    };
  });

  return {
    type: 'swimlane',
    width,
    height,
    minWidth: Math.min(width, Math.max(540, Math.ceil(width * 0.62))),
    laneHeaderW: laneLabelW,
    lanes,
    steps,
    handoffs,
    itemBoxes,
    labelBoxes,
  };
}

// ── 5. Plan Bars Scene ───────────────────────────────────────────────────────

export interface PlanBarItemLayout {
  index: number;
  key: string;
  label: string;
  fittedLabel: string;
  lane: string | null;
  isMilestone: boolean;
  status: 'todo' | 'doing' | 'blocked' | 'done' | 'late';
  tone: SemanticTone;
  x0: number;
  x1: number;
  y: number;
  barH: number;
  durationText: string;
  durationX: number;
  durationAnchor: 'start' | 'end';
  whenText: string;
  note?: string;
  reachItems: number[];
  reachLinks: number[];
}

export interface PlanDependencyLayout {
  index: number;
  fromIndex: number;
  toIndex: number;
  d: string;
  head: { x: number; y: number; angle: number };
}

export interface PlanMarkerLayout {
  kind: 'today' | 'gate';
  label: string;
  x: number;
  labelX: number;
  labelY: number;
  dateText: string;
}

export interface PlanBarsScene {
  type: 'plan-bars';
  width: number;
  height: number;
  minWidth: number;
  plot: { left: number; right: number; top: number; bottom: number };
  ticks: Array<{ x: number; label: string }>;
  markers: PlanMarkerLayout[];
  laneHeaders: Array<{ label: string; y: number }>;
  items: PlanBarItemLayout[];
  dependencies: PlanDependencyLayout[];
  itemBoxes: BoundingBox[];
  labelBoxes: BoundingBox[];
}

function buildDateTicks(minDay: number, maxDay: number, plotLeft: number, plotRight: number): Array<{ day: number; label: string }> {
  const span = Math.max(1, maxDay - minDay);
  const crossYear =
    new Date(minDay * 86_400_000).getUTCFullYear() !==
    new Date(maxDay * 86_400_000).getUTCFullYear();
  const maxTicks = Math.max(3, Math.floor((plotRight - plotLeft) / 86));

  const ticks: Array<{ day: number; label: string }> = [];
  if (span <= 70) {
    const stepDays = Math.max(1, Math.ceil(span / maxTicks));
    const niceStep =
      stepDays <= 1 ? 1 : stepDays <= 2 ? 2 : stepDays <= 4 ? 3 : stepDays <= 7 ? 7 : 14;
    for (let d = minDay; d <= maxDay; d += niceStep) {
      ticks.push({ day: d, label: formatIsoDay(d, crossYear) });
    }
  } else {
    // Monthly ticks starting from 1st of month
    const startDt = new Date(minDay * 86_400_000);
    let yr = startDt.getUTCFullYear();
    let mo = startDt.getUTCMonth();
    const totalMonths = Math.max(1, Math.ceil(span / 30));
    const monthStep = totalMonths <= maxTicks ? 1 : totalMonths <= maxTicks * 2 ? 2 : 3;
    let safety = 0;
    while (safety++ < 60) {
      const day = utcDay(yr, mo, 1);
      if (day > maxDay) break;
      if (day >= minDay) {
        const monLabel = `${MONTH_SHORT[mo]!}${crossYear ? ` '${String(yr).padStart(4, '0').slice(-2)}` : ''}`;
        ticks.push({ day, label: monLabel });
      }
      mo += monthStep;
      while (mo >= 12) {
        mo -= 12;
        yr += 1;
      }
    }
    if (ticks.length < 2) {
      ticks.push({ day: minDay, label: formatIsoDay(minDay, crossYear) });
      ticks.push({ day: maxDay, label: formatIsoDay(maxDay, crossYear) });
    }
  }
  return ticks;
}

const PLAN_STATUS_TONE: Record<'todo' | 'doing' | 'blocked' | 'done' | 'late', SemanticTone> = {
  done: 'ok',
  doing: 'accent',
  blocked: 'warn',
  late: 'danger',
  todo: 'todo',
};

export function layoutPlanBars(spec: PlanBarsChartSpec): PlanBarsScene {
  const width = 840;
  const widestLabel = Math.max(...spec.items.map((i) => measureChartText(i.label, 12)));
  const leftW = Math.min(228, Math.max(124, Math.ceil(widestLabel) + 18));
  const rightPad = 76;
  const plotLeft = leftW;
  const plotRight = width - rightPad;

  // Compute day domain
  const dayPoints: number[] = [];
  for (const item of spec.items) {
    if (item.date) {
      const d = parseIsoDay(item.date);
      dayPoints.push(d, d + 1);
    } else {
      dayPoints.push(parseIsoDay(item.start!), parseIsoDay(item.end!) + 1);
    }
  }
  if (spec.today) dayPoints.push(parseIsoDay(spec.today) + 0.5);
  for (const gate of spec.gates ?? []) dayPoints.push(parseIsoDay(gate.date) + 0.5);

  const rawMin = Math.min(...dayPoints);
  const rawMax = Math.max(...dayPoints);
  const rawSpan = Math.max(1, rawMax - rawMin);
  const padDays = Math.max(1, Math.ceil(rawSpan * 0.04));
  const minDay = Math.floor(rawMin - padDays);
  const maxDay = Math.ceil(rawMax + padDays);
  const spanDays = Math.max(2, maxDay - minDay);
  const xAt = (day: number) => plotLeft + ((day - minDay) / spanDays) * (plotRight - plotLeft);

  // Order items into lane groups
  const discoveredLanes = [...new Set(spec.items.flatMap((i) => (i.lane ? [i.lane] : [])))];
  const orderedLanes = spec.lanes
    ? [...spec.lanes.filter((l) => discoveredLanes.includes(l)), ...discoveredLanes.filter((l) => !spec.lanes!.includes(l))]
    : discoveredLanes;

  const groups: Array<{ lane: string | null; items: typeof spec.items }> = [
    { lane: null, items: spec.items.filter((i) => !i.lane) },
    ...orderedLanes.map((lane) => ({ lane, items: spec.items.filter((i) => i.lane === lane) })),
  ].filter((g) => g.items.length > 0);

  const hasMarkers = Boolean(spec.today) || (spec.gates?.length ?? 0) > 0;
  const plotTop = hasMarkers ? 48 : 28;
  const laneHeaderH = 28;
  const rowH = 32;
  const barH = 16;

  // Assign vertical row centers in rendered order
  const laneHeaders: Array<{ label: string; y: number }> = [];
  const orderedItems: typeof spec.items = [];
  const rowYByKey = new Map<string, number>();

  let curY = plotTop + 4;
  for (const group of groups) {
    if (group.lane !== null) {
      laneHeaders.push({ label: group.lane, y: curY });
      curY += laneHeaderH;
    }
    for (const item of group.items) {
      orderedItems.push(item);
      rowYByKey.set(item.key, curY + rowH / 2);
      curY += rowH;
    }
  }
  const plotBottom = curY + 8;
  const height = Math.ceil(plotBottom + 10);

  // Build dependency edges indexed by rendered order
  const indexByKey = new Map(orderedItems.map((it, idx) => [it.key, idx]));
  const depEdges: Array<{ from: number; to: number }> = [];
  orderedItems.forEach((item, toIdx) => {
    for (const depKey of item.dependsOn ?? []) {
      const fromIdx = indexByKey.get(depKey);
      if (fromIdx !== undefined) depEdges.push({ from: fromIdx, to: toIdx });
    }
  });

  // Ticks filtered so no two tick labels collide
  const rawTicks = buildDateTicks(minDay, maxDay, plotLeft, plotRight);
  const ticks: Array<{ x: number; label: string }> = [];
  let lastTickRight = plotLeft - 4;
  for (const t of rawTicks) {
    const tx = xAt(t.day);
    const w = measureChartText(t.label, 11);
    const left = tx - w / 2;
    const right = tx + w / 2;
    if (left >= lastTickRight + 10 && right <= width - 6) {
      ticks.push({ x: tx, label: t.label });
      lastTickRight = right;
    }
  }

  // Markers (Today + Gates) with non-overlapping top labels
  const rawMarkers: Array<{ kind: 'today' | 'gate'; label: string; day: number; dateText: string }> = [];
  if (spec.today) {
    const d = parseIsoDay(spec.today);
    rawMarkers.push({ kind: 'today', label: 'Today', day: d + 0.5, dateText: formatIsoDay(d) });
  }
  for (const gate of spec.gates ?? []) {
    const d = parseIsoDay(gate.date);
    rawMarkers.push({ kind: 'gate', label: gate.label, day: d + 0.5, dateText: formatIsoDay(d) });
  }
  rawMarkers.sort((a, b) => a.day - b.day);

  const markers: PlanMarkerLayout[] = [];
  let lastMarkerRight = plotLeft - 8;
  for (const m of rawMarkers) {
    const mx = xAt(m.day);
    const w = measureChartText(m.label, 10.5, true);
    let labelX = Math.min(width - w / 2 - 6, Math.max(plotLeft + w / 2 + 2, mx));
    let labelY = 14;
    if (labelX - w / 2 < lastMarkerRight + 8) {
      const shifted = lastMarkerRight + 8 + w / 2;
      if (shifted + w / 2 <= width - 6) {
        labelX = shifted;
      } else {
        labelY = 25;
      }
    }
    if (labelY === 14) lastMarkerRight = labelX + w / 2;
    markers.push({
      kind: m.kind,
      label: m.label,
      x: mx,
      labelX,
      labelY,
      dateText: m.dateText,
    });
  }

  const itemBoxes: BoundingBox[] = [];
  const labelBoxes: BoundingBox[] = [];
  const crossYear =
    new Date(minDay * 86_400_000).getUTCFullYear() !==
    new Date(maxDay * 86_400_000).getUTCFullYear();

  const items: PlanBarItemLayout[] = orderedItems.map((item, idx) => {
    const cy = rowYByKey.get(item.key)!;
    const isMilestone = Boolean(item.date);
    const status = item.status ?? 'todo';
    const tone = PLAN_STATUS_TONE[status];

    let x0: number;
    let x1: number;
    let durationText: string;
    let whenText: string;
    if (isMilestone) {
      const d = parseIsoDay(item.date!);
      x0 = xAt(d + 0.5);
      x1 = x0;
      durationText = formatIsoDay(d, crossYear);
      whenText = item.date!;
    } else {
      const s = parseIsoDay(item.start!);
      const e = parseIsoDay(item.end!);
      x0 = xAt(s);
      x1 = Math.max(x0 + 6, xAt(e + 1));
      const days = e - s + 1;
      durationText = `${days}d`;
      whenText = `${item.start!} → ${item.end!} (${days}d)`;
    }

    const durW = measureChartText(durationText, 11);
    const rightStart = (isMilestone ? x1 + 11 : x1 + 7);
    let durationX = rightStart;
    let durationAnchor: 'start' | 'end' = 'start';
    if (rightStart + durW > width - 6) {
      durationX = isMilestone ? x0 - 11 : x0 - 7;
      durationAnchor = 'end';
    }

    const fittedLabel = fitChartText(item.label, leftW - 14, 12);
    const reach = computeDirectedReachability(orderedItems.length, depEdges, idx);

    itemBoxes.push({
      id: `plan:${item.key}`,
      x: isMilestone ? x0 - 7 : x0,
      y: cy - barH / 2,
      w: isMilestone ? 14 : Math.max(6, x1 - x0),
      h: barH,
    });
    labelBoxes.push({
      id: `plab:${item.key}`,
      x: 2,
      y: cy - 8,
      w: Math.min(leftW - 14, measureChartText(fittedLabel, 12)),
      h: 15,
    });
    labelBoxes.push({
      id: `pdur:${item.key}`,
      x: durationAnchor === 'start' ? durationX : durationX - durW,
      y: cy - 7,
      w: durW,
      h: 14,
    });

    return {
      index: idx,
      key: item.key,
      label: item.label,
      fittedLabel,
      lane: item.lane ?? null,
      isMilestone,
      status,
      tone,
      x0,
      x1,
      y: cy,
      barH,
      durationText,
      durationX,
      durationAnchor,
      whenText,
      note: item.note,
      reachItems: reach.items,
      reachLinks: reach.links,
    };
  });

  // Orthogonal dependency connectors
  const dependencies: PlanDependencyLayout[] = depEdges.map((edge, idx) => {
    const from = items[edge.from]!;
    const to = items[edge.to]!;
    const x1 = from.isMilestone ? from.x1 + 8 : from.x1;
    const y1 = from.y;
    const x2 = to.isMilestone ? to.x0 - 8 : to.x0;
    const y2 = to.y;
    const dirY = y2 >= y1 ? 1 : -1;

    let pts: Array<[number, number]>;
    if (!from.isMilestone && x2 >= x1 + 12 && y2 !== y1 && from.x1 - from.x0 >= 14) {
      // Exit cleanly from the bottom/top edge near the bar's end so the line never crosses the duration label
      const exitX = from.x1 - 6;
      const exitY = y1 + dirY * (from.barH / 2);
      pts = [
        [exitX, exitY],
        [exitX, y2],
        [x2, y2],
      ];
    } else if (x2 >= x1 + 12) {
      const turnX = x2 - 7;
      pts = [
        [x1, y1],
        [turnX, y1],
        [turnX, y2],
        [x2, y2],
      ];
    } else {
      const gutterY = y2 - dirY * (rowH / 2 - 2);
      const jogRight = x1 + 6;
      const jogLeft = Math.max(plotLeft + 2, x2 - 8);
      pts = [
        [x1, y1],
        [jogRight, y1],
        [jogRight, gutterY],
        [jogLeft, gutterY],
        [jogLeft, y2],
        [x2, y2],
      ];
    }

    const d = pts
      .map(([px, py], k) => `${k === 0 ? 'M' : 'L'}${round1(px)},${round1(py)}`)
      .join(' ');
    const last = pts[pts.length - 1]!;
    const prev = pts[pts.length - 2]!;
    const angle = (Math.atan2(last[1] - prev[1], last[0] - prev[0]) * 180) / Math.PI;
    return {
      index: idx,
      fromIndex: edge.from,
      toIndex: edge.to,
      d,
      head: { x: last[0], y: last[1], angle },
    };
  });

  return {
    type: 'plan-bars',
    width,
    height,
    minWidth: Math.ceil(width * CHART_MIN_SCALE),
    plot: { left: plotLeft, right: plotRight, top: plotTop, bottom: plotBottom },
    ticks,
    markers,
    laneHeaders,
    items,
    dependencies,
    itemBoxes,
    labelBoxes,
  };
}

// ── 6. Dumbbell Scene ────────────────────────────────────────────────────────

export interface DumbbellRowLayout {
  index: number;
  key: string;
  label: string;
  labelLines: string[];
  first: number;
  second: number;
  delta: number;
  firstText: string;
  secondText: string;
  rangeText: string;
  deltaText: string;
  tone: SemanticTone;
  y: number;
  x1: number;
  x2: number;
  r: number;
  note?: string;
}

export interface DumbbellScene {
  type: 'dumbbell';
  width: number;
  height: number;
  minWidth: number;
  firstLabel: string;
  secondLabel: string;
  better?: 'up' | 'down';
  plot: { left: number; right: number; top: number; bottom: number };
  rangeColX: number;
  deltaColX: number;
  ticks: Array<{ x: number; label: string }>;
  rows: DumbbellRowLayout[];
  itemBoxes: BoundingBox[];
  labelBoxes: BoundingBox[];
}

export function layoutDumbbell(spec: DumbbellChartSpec): DumbbellScene {
  const fmtOpts: NumberFormatOpts = {
    unit: spec.unit,
    prefix: spec.prefix,
    suffix: spec.suffix,
  };
  const firstLabel = spec.firstLabel ?? 'Before';
  const secondLabel = spec.secondLabel ?? 'After';
  const sortMode = spec.sort ?? 'gap';

  const indexed = spec.items.map((item, origIdx) => ({ item, origIdx }));
  if (sortMode === 'gap') {
    indexed.sort(
      (a, b) =>
        Math.abs(b.item.second - b.item.first) - Math.abs(a.item.second - a.item.first) ||
        a.origIdx - b.origIdx,
    );
  }

  const labelMaxW = 210;
  const wrappedLabels = indexed.map(({ item }) => wrapChartLines(item.label, labelMaxW, 2, 12, true));
  const labelColW = Math.min(
    labelMaxW + 16,
    Math.max(
      110,
      Math.ceil(Math.max(...wrappedLabels.flat().map((l) => measureChartText(l, 12, true)))) + 18,
    ),
  );

  const rangeTexts = indexed.map(
    ({ item }) =>
      `${formatChartValue(item.first, fmtOpts)} → ${formatChartValue(item.second, fmtOpts)}`,
  );
  const deltaTexts = indexed.map(({ item }) =>
    formatChartDelta(item.second - item.first, fmtOpts),
  );

  const rangeW = Math.ceil(Math.max(...rangeTexts.map((t) => measureChartText(t, 11.5)))) + 12;
  const deltaW = Math.ceil(Math.max(...deltaTexts.map((t) => measureChartText(t, 11.5, true)))) + 12;
  const rightAreaW = rangeW + deltaW + 14;
  const minTrackW = 280;
  const width = Math.max(760, Math.ceil(labelColW + minTrackW + rightAreaW + 16));

  const plotLeft = labelColW + 6;
  const plotRight = width - rightAreaW - 8;
  const rangeColX = width - deltaW - 14;
  const deltaColX = width - 4;

  const allVals = indexed.flatMap(({ item }) => [item.first, item.second]);
  const scale = niceLinearScale(Math.min(...allVals), Math.max(...allVals), 5, false);

  const trackInset = 10;
  const xAt = (v: number) => {
    const ratio = (v - scale.min) / (scale.max - scale.min || 1);
    return plotLeft + trackInset + ratio * (plotRight - plotLeft - 2 * trackInset);
  };

  const topPad = 36;
  const bottomPad = 34;
  const rows: DumbbellRowLayout[] = [];
  const itemBoxes: BoundingBox[] = [];
  const labelBoxes: BoundingBox[] = [];

  let curY = topPad + 6;
  indexed.forEach(({ item }, i) => {
    const lines = wrappedLabels[i]!;
    const rowH = lines.length > 1 ? 42 : 34;
    const cy = curY + rowH / 2;
    const delta = item.second - item.first;
    let tone: SemanticTone = 'accent';
    if (spec.better) {
      if (Math.abs(delta) < 1e-12) tone = 'neutral';
      else tone = delta > 0 === (spec.better === 'up') ? 'accent' : 'danger';
    }

    const x1 = xAt(item.first);
    const x2 = xAt(item.second);
    const key = item.key ?? `r${i}`;
    const r = 5.5;

    rows.push({
      index: i,
      key,
      label: item.label,
      labelLines: lines,
      first: item.first,
      second: item.second,
      delta,
      firstText: formatChartValue(item.first, fmtOpts),
      secondText: formatChartValue(item.second, fmtOpts),
      rangeText: rangeTexts[i]!,
      deltaText: deltaTexts[i]!,
      tone,
      y: cy,
      x1,
      x2,
      r,
      note: item.note,
    });

    itemBoxes.push({
      id: `db:${key}`,
      x: Math.min(x1, x2) - r,
      y: cy - r,
      w: Math.abs(x2 - x1) + r * 2,
      h: r * 2,
    });

    const lw = Math.max(...lines.map((l) => measureChartText(l, 12, true)));
    labelBoxes.push({
      id: `dblab:${key}`,
      x: 2,
      y: cy - (lines.length * 15) / 2,
      w: lw,
      h: lines.length * 15,
    });
    const rw = measureChartText(rangeTexts[i]!, 11.5);
    labelBoxes.push({
      id: `dbrange:${key}`,
      x: rangeColX - rw,
      y: cy - 7,
      w: rw,
      h: 14,
    });
    const dw = measureChartText(deltaTexts[i]!, 11.5, true);
    labelBoxes.push({
      id: `dbdelta:${key}`,
      x: deltaColX - dw,
      y: cy - 7,
      w: dw,
      h: 14,
    });

    curY += rowH;
  });

  const plotBottom = curY + 6;
  const height = Math.ceil(plotBottom + bottomPad);

  const ticks: Array<{ x: number; label: string }> = [];
  let lastTickRight = plotLeft - 8;
  for (const v of scale.ticks) {
    const tx = xAt(v);
    const label = formatChartValue(v, fmtOpts, false);
    const w = measureChartText(label, 11);
    if (tx - w / 2 >= lastTickRight + 8 && tx + w / 2 <= plotRight + 8) {
      ticks.push({ x: tx, label });
      lastTickRight = tx + w / 2;
    }
  }

  return {
    type: 'dumbbell',
    width,
    height,
    minWidth: Math.ceil(width * CHART_MIN_SCALE),
    firstLabel,
    secondLabel,
    better: spec.better,
    plot: { left: plotLeft, right: plotRight, top: topPad, bottom: plotBottom },
    rangeColX,
    deltaColX,
    ticks,
    rows,
    itemBoxes,
    labelBoxes,
  };
}

// ── 7. Bar layout ────────────────────────────────────────────────────────────

const SERIES_DEFAULT_TONES: readonly SemanticTone[] = ['accent', 'neutral', 'warn', 'muted'];

export interface BarRectItem {
  index: number;
  seriesIndex: number;
  categoryIndex: number;
  key: string;
  categoryLabel: string;
  seriesLabel?: string;
  value: number;
  valueText: string;
  tone: SemanticTone;
  x: number;
  y: number;
  w: number;
  h: number;
  valLabel?: { x: number; y: number; anchor: 'start' | 'middle' | 'end'; text: string };
  note?: string;
}

export interface BarCategoryLabel {
  categoryIndex: number;
  x: number;
  y: number;
  anchor: 'start' | 'middle' | 'end';
  lines: string[];
}

export interface BarTotalLabel {
  categoryIndex: number;
  x: number;
  y: number;
  anchor: 'start' | 'middle' | 'end';
  text: string;
}

export interface BarScene {
  type: 'bar';
  orientation: 'vertical' | 'horizontal';
  mode: 'grouped' | 'stacked';
  width: number;
  height: number;
  minWidth: number;
  plot: { left: number; right: number; top: number; bottom: number };
  zeroPos: number;
  ticks: Array<{ pos: number; label: string }>;
  keyItems: Array<{ label: string; tone: SemanticTone; seriesIndex: number }>;
  categories: BarCategoryLabel[];
  bars: BarRectItem[];
  stackTotals: BarTotalLabel[];
  target?: { pos: number; label: string; tone: SemanticTone; labelX: number; labelY: number; anchor: 'start' | 'end' };
  itemBoxes: BoundingBox[];
  labelBoxes: BoundingBox[];
}

function boxesOverlapPadded(a: BoundingBox, b: BoundingBox, pad = 2): boolean {
  return !(
    a.x + a.w + pad <= b.x ||
    b.x + b.w + pad <= a.x ||
    a.y + a.h + pad <= b.y ||
    b.y + b.h + pad <= a.y
  );
}

export function layoutBar(spec: BarChartSpec): BarScene {
  const fmtOpts: NumberFormatOpts = {
    unit: spec.unit,
    prefix: spec.prefix,
    suffix: spec.suffix,
  };
  const orientation = spec.orientation ?? 'vertical';
  const isSingleItems = Boolean(spec.items && spec.items.length > 0);
  const categories = isSingleItems ? spec.items!.map((it) => it.label) : (spec.categories ?? []);
  const rawSeries = isSingleItems
    ? [
        {
          key: 's0',
          label: '',
          tone: 'accent' as SemanticTone,
          values: spec.items!.map((it) => it.value),
          tones: spec.items!.map((it) => (it.tone ?? 'accent') as SemanticTone),
          notes: spec.items!.map((it) => it.note),
          keys: spec.items!.map((it, idx) => it.key ?? `i${idx}`),
        },
      ]
    : (spec.series ?? []).map((s, si) => ({
        key: s.key ?? `s${si}`,
        label: s.label,
        tone: (s.tone ?? SERIES_DEFAULT_TONES[si % SERIES_DEFAULT_TONES.length]!) as SemanticTone,
        values: s.values,
        tones: null as SemanticTone[] | null,
        notes: null as Array<string | undefined> | null,
        keys: null as string[] | null,
      }));

  const mode: 'grouped' | 'stacked' =
    !isSingleItems && rawSeries.length > 1 && spec.mode === 'stacked' ? 'stacked' : 'grouped';
  const keyItems =
    !isSingleItems && rawSeries.length > 1
      ? rawSeries.map((s, si) => ({ label: s.label, tone: s.tone, seriesIndex: si }))
      : [];

  // Value domain (always includes 0 and optional target)
  const domainVals: number[] = [0];
  if (spec.target) domainVals.push(spec.target.value);
  if (mode === 'stacked') {
    for (let ci = 0; ci < categories.length; ci++) {
      let pos = 0;
      let neg = 0;
      for (const s of rawSeries) {
        const v = s.values[ci] ?? 0;
        if (v >= 0) pos += v;
        else neg += v;
      }
      domainVals.push(pos, neg);
    }
  } else {
    for (const s of rawSeries) {
      for (const v of s.values) domainVals.push(v);
    }
  }

  const scale = niceLinearScale(Math.min(...domainVals), Math.max(...domainVals), 5, true);
  const hasNeg = scale.min < 0;
  const itemBoxes: BoundingBox[] = [];
  const labelBoxes: BoundingBox[] = [];
  const bars: BarRectItem[] = [];
  const catLabels: BarCategoryLabel[] = [];
  const stackTotals: BarTotalLabel[] = [];

  if (orientation === 'horizontal') {
    const width = 760;
    const labelMaxW = 190;
    const wrappedCats = categories.map((c) => wrapChartLines(c, labelMaxW, 2, 12, false));
    const maxCatW = Math.max(
      ...wrappedCats.flat().map((line) => measureChartText(line, 12, false)),
      60,
    );
    const labelColW = Math.min(labelMaxW + 18, Math.max(96, Math.ceil(maxCatW) + 18));

    const allFormattedVals = domainVals.map((v) => formatChartValue(v, fmtOpts, false));
    const maxValW = Math.max(...allFormattedVals.map((t) => measureChartText(t, 11.5, true)), 36);
    const negPad = hasNeg ? Math.min(82, Math.ceil(maxValW) + 12) : 0;
    const rightMargin = Math.min(104, Math.ceil(maxValW) + 18);
    const plotLeft = labelColW + negPad;
    const plotRight = Math.max(plotLeft + 220, width - rightMargin);
    const topPad = (keyItems.length > 0 ? 34 : 18) + (spec.target ? 16 : 0);
    const bottomPad = 30;

    const xAt = (v: number) =>
      plotLeft + ((v - scale.min) / (scale.max - scale.min)) * (plotRight - plotLeft);
    const zeroPos = round1(xAt(0));

    let curY = topPad + 4;
    let barIdx = 0;

    for (let ci = 0; ci < categories.length; ci++) {
      const lines = wrappedCats[ci]!;
      const labelBlockH = lines.length * 15;
      const subBarH =
        mode === 'grouped' && rawSeries.length > 1
          ? Math.max(10, Math.min(16, Math.floor(42 / rawSeries.length)))
          : 22;
      const groupH =
        mode === 'grouped' && rawSeries.length > 1
          ? rawSeries.length * (subBarH + 3) - 3
          : subBarH;
      const rowH = Math.max(labelBlockH + 10, groupH + 14);
      const rowMidY = curY + rowH / 2;

      catLabels.push({
        categoryIndex: ci,
        x: round1(labelColW - 10),
        y: round1(rowMidY),
        anchor: 'end',
        lines,
      });
      const lw = Math.max(...lines.map((l) => measureChartText(l, 12, false)));
      labelBoxes.push({
        id: `bar-cat:${ci}`,
        x: round1(labelColW - 10 - lw),
        y: round1(rowMidY - labelBlockH / 2),
        w: round1(lw),
        h: labelBlockH,
      });

      if (mode === 'stacked') {
        let posAcc = 0;
        let negAcc = 0;
        const barY = round1(rowMidY - subBarH / 2);
        for (let si = 0; si < rawSeries.length; si++) {
          const s = rawSeries[si]!;
          const val = s.values[ci] ?? 0;
          const from = val >= 0 ? posAcc : negAcc;
          const to = from + val;
          if (val >= 0) posAcc = to;
          else negAcc = to;
          const x1 = round1(xAt(Math.min(from, to)));
          const x2 = round1(xAt(Math.max(from, to)));
          const w = Math.max(1.5, round1(x2 - x1));
          bars.push({
            index: barIdx++,
            seriesIndex: si,
            categoryIndex: ci,
            key: `${s.key}:${ci}`,
            categoryLabel: categories[ci]!,
            seriesLabel: s.label || undefined,
            value: val,
            valueText: formatChartValue(val, fmtOpts, false),
            tone: s.tone,
            x: x1,
            y: barY,
            w,
            h: subBarH,
          });
          itemBoxes.push({ id: `bar:${si}:${ci}`, x: x1, y: barY, w, h: subBarH });
        }
        const netSum = posAcc + negAcc;
        const sumText = formatChartValue(netSum, fmtOpts, false);
        const endVal = posAcc > 0 ? posAcc : negAcc;
        const anchor: 'start' | 'end' = endVal >= 0 ? 'start' : 'end';
        const tx = round1(endVal >= 0 ? xAt(posAcc) + 6 : xAt(negAcc) - 6);
        const tw = measureChartText(sumText, 11.5, true);
        const boxX = anchor === 'start' ? tx : tx - tw;
        if (boxX >= labelColW + 2 && boxX + tw <= width - 2) {
          stackTotals.push({
            categoryIndex: ci,
            x: tx,
            y: round1(rowMidY + 4),
            anchor,
            text: sumText,
          });
          labelBoxes.push({
            id: `bar-sum:${ci}`,
            x: round1(boxX),
            y: round1(rowMidY - 7),
            w: round1(tw),
            h: 14,
          });
        }
      } else {
        const groupTop = rowMidY - groupH / 2;
        for (let si = 0; si < rawSeries.length; si++) {
          const s = rawSeries[si]!;
          const val = s.values[ci] ?? 0;
          const tone = s.tones ? s.tones[ci]! : s.tone;
          const note = s.notes ? s.notes[ci] : undefined;
          const key = s.keys ? s.keys[ci]! : `${s.key}:${ci}`;
          const barY = round1(groupTop + si * (subBarH + 3));
          const x1 = round1(xAt(Math.min(0, val)));
          const x2 = round1(xAt(Math.max(0, val)));
          const w = Math.max(1.5, round1(x2 - x1));
          const fullText = formatChartValue(val, fmtOpts, false);
          const compactText = formatChartValue(val, fmtOpts, true);
          const anchor: 'start' | 'end' = val >= 0 ? 'start' : 'end';
          const tx = round1(val >= 0 ? x2 + 6 : x1 - 6);
          const chosenText =
            (anchor === 'start'
              ? tx + measureChartText(fullText, 11.5, true) <= width - 4
              : tx - measureChartText(fullText, 11.5, true) >= labelColW + 2)
              ? fullText
              : compactText;
          const tw = measureChartText(chosenText, 11.5, true);
          const box: BoundingBox = {
            id: `bar-val:${si}:${ci}`,
            x: round1(anchor === 'start' ? tx : tx - tw),
            y: round1(barY + subBarH / 2 - 6.5),
            w: round1(tw),
            h: 13,
          };
          const fits =
            box.x >= labelColW + 2 &&
            box.x + box.w <= width - 2 &&
            !labelBoxes.some((b) => boxesOverlapPadded(b, box, 1));
          if (fits) labelBoxes.push(box);
          bars.push({
            index: barIdx++,
            seriesIndex: si,
            categoryIndex: ci,
            key,
            categoryLabel: categories[ci]!,
            seriesLabel: s.label || undefined,
            value: val,
            valueText: fullText,
            tone,
            x: x1,
            y: barY,
            w,
            h: subBarH,
            ...(fits
              ? { valLabel: { x: tx, y: round1(barY + subBarH / 2 + 4), anchor, text: chosenText } }
              : {}),
            note,
          });
          itemBoxes.push({ id: `bar:${si}:${ci}`, x: x1, y: barY, w, h: subBarH });
        }
      }
      curY += rowH;
    }

    const plotBottom = Math.ceil(curY + 4);
    const height = plotBottom + bottomPad;

    const ticks: Array<{ pos: number; label: string }> = [];
    let lastRight = plotLeft - 12;
    for (const v of scale.ticks) {
      const tx = round1(xAt(v));
      const label = formatChartValue(v, fmtOpts, false);
      const tw = measureChartText(label, 11);
      if (tx - tw / 2 >= lastRight + 8 && tx + tw / 2 <= plotRight + 10) {
        ticks.push({ pos: tx, label });
        labelBoxes.push({
          id: `bar-tick:${ticks.length}`,
          x: round1(tx - tw / 2),
          y: plotBottom + 8,
          w: round1(tw),
          h: 13,
        });
        lastRight = tx + tw / 2;
      }
    }

    let target: BarScene['target'];
    if (spec.target) {
      const tPos = round1(xAt(spec.target.value));
      const tLabel = spec.target.label
        ? `${spec.target.label} (${formatChartValue(spec.target.value, fmtOpts, false)})`
        : formatChartValue(spec.target.value, fmtOpts, false);
      const tw = measureChartText(tLabel, 10.5, true);
      const anchor: 'start' | 'end' = tPos + tw + 6 <= plotRight ? 'start' : 'end';
      const labelX = round1(anchor === 'start' ? tPos + 4 : tPos - 4);
      const labelY = round1(topPad - 4);
      target = {
        pos: tPos,
        label: tLabel,
        tone: (spec.target.tone ?? 'warn') as SemanticTone,
        labelX,
        labelY,
        anchor,
      };
      labelBoxes.push({
        id: 'bar-target',
        x: round1(anchor === 'start' ? labelX : labelX - tw),
        y: round1(labelY - 11),
        w: round1(tw),
        h: 12,
      });
    }

    return {
      type: 'bar',
      orientation,
      mode,
      width,
      height,
      minWidth: Math.ceil(width * CHART_MIN_SCALE),
      plot: { left: plotLeft, right: plotRight, top: topPad, bottom: plotBottom },
      zeroPos,
      ticks,
      keyItems,
      categories: catLabels,
      bars,
      stackTotals,
      target,
      itemBoxes,
      labelBoxes,
    };
  }

  // Vertical bar layout
  const yTickLabels = scale.ticks.map((v) => formatChartValue(v, fmtOpts, false));
  const maxYTickW = Math.max(...yTickLabels.map((t) => measureChartText(t, 11)), 32);
  const leftMargin = Math.min(108, Math.max(54, Math.ceil(maxYTickW) + 18));
  const rightMargin = 20;
  const minSlotW = mode === 'grouped' && rawSeries.length > 1 ? Math.max(58, rawSeries.length * 24 + 22) : 56;
  const width = Math.max(660, Math.min(920, leftMargin + categories.length * minSlotW + rightMargin));
  const plotLeft = leftMargin;
  const plotRight = width - rightMargin;
  const topPad = (keyItems.length > 0 ? 34 : 18) + 20;
  const plotH = 236;
  const plotTop = topPad;
  const plotBottom = plotTop + plotH;

  const slotW = (plotRight - plotLeft) / Math.max(1, categories.length);
  const catMaxW = Math.max(40, slotW - 10);
  const wrappedCats = categories.map((c) => wrapChartLines(c, catMaxW, 2, 11.5, false));
  const maxCatLines = Math.max(...wrappedCats.map((l) => l.length), 1);
  const bottomHeadroom = hasNeg ? 18 : 0;
  const height = Math.ceil(plotBottom + bottomHeadroom + maxCatLines * 14 + 24);

  const yAt = (v: number) =>
    plotBottom - ((v - scale.min) / (scale.max - scale.min)) * (plotBottom - plotTop);
  const zeroPos = round1(yAt(0));

  const ticks = scale.ticks.map((v, ti) => {
    const ty = round1(yAt(v));
    const label = yTickLabels[ti]!;
    const tw = measureChartText(label, 11);
    labelBoxes.push({
      id: `bar-ytick:${ti}`,
      x: round1(plotLeft - 8 - tw),
      y: round1(ty - 6),
      w: round1(tw),
      h: 12,
    });
    return { pos: ty, label };
  });

  let barIdx = 0;
  for (let ci = 0; ci < categories.length; ci++) {
    const slotCenter = plotLeft + slotW * (ci + 0.5);
    const lines = wrappedCats[ci]!;
    const catBaseY = round1(plotBottom + bottomHeadroom + 15);
    catLabels.push({
      categoryIndex: ci,
      x: round1(slotCenter),
      y: catBaseY,
      anchor: 'middle',
      lines,
    });
    const lw = Math.max(...lines.map((l) => measureChartText(l, 11.5, false)));
    labelBoxes.push({
      id: `bar-cat:${ci}`,
      x: round1(slotCenter - lw / 2),
      y: round1(catBaseY - 11),
      w: round1(lw),
      h: lines.length * 14,
    });

    if (mode === 'stacked') {
      const barW = Math.min(46, Math.max(18, Math.floor(slotW * 0.58)));
      const barX = round1(slotCenter - barW / 2);
      let posAcc = 0;
      let negAcc = 0;
      for (let si = 0; si < rawSeries.length; si++) {
        const s = rawSeries[si]!;
        const val = s.values[ci] ?? 0;
        const from = val >= 0 ? posAcc : negAcc;
        const to = from + val;
        if (val >= 0) posAcc = to;
        else negAcc = to;
        const y1 = round1(yAt(Math.max(from, to)));
        const y2 = round1(yAt(Math.min(from, to)));
        const h = Math.max(1.5, round1(y2 - y1));
        bars.push({
          index: barIdx++,
          seriesIndex: si,
          categoryIndex: ci,
          key: `${s.key}:${ci}`,
          categoryLabel: categories[ci]!,
          seriesLabel: s.label || undefined,
          value: val,
          valueText: formatChartValue(val, fmtOpts, false),
          tone: s.tone,
          x: barX,
          y: y1,
          w: barW,
          h,
        });
        itemBoxes.push({ id: `bar:${si}:${ci}`, x: barX, y: y1, w: barW, h });
      }
      const netSum = posAcc + negAcc;
      const sumText = formatChartValue(netSum, fmtOpts, slotW < 64);
      const tw = measureChartText(sumText, 11, true);
      const ty = round1(posAcc >= Math.abs(negAcc) ? yAt(posAcc) - 6 : yAt(negAcc) + 13);
      const box: BoundingBox = {
        id: `bar-sum:${ci}`,
        x: round1(slotCenter - tw / 2),
        y: round1(ty - 10),
        w: round1(tw),
        h: 12,
      };
      if (
        box.x >= plotLeft &&
        box.x + box.w <= width - 2 &&
        box.y >= 4 &&
        !labelBoxes.some((b) => boxesOverlapPadded(b, box, 1))
      ) {
        stackTotals.push({ categoryIndex: ci, x: round1(slotCenter), y: ty, anchor: 'middle', text: sumText });
        labelBoxes.push(box);
      }
    } else {
      const innerGap = rawSeries.length > 1 ? 3 : 0;
      const groupMaxW = Math.min(slotW * 0.74, rawSeries.length === 1 ? 48 : rawSeries.length * 30);
      const barW = Math.max(
        10,
        Math.floor((groupMaxW - innerGap * (rawSeries.length - 1)) / rawSeries.length),
      );
      const groupW = barW * rawSeries.length + innerGap * (rawSeries.length - 1);
      const groupLeft = slotCenter - groupW / 2;

      for (let si = 0; si < rawSeries.length; si++) {
        const s = rawSeries[si]!;
        const val = s.values[ci] ?? 0;
        const tone = s.tones ? s.tones[ci]! : s.tone;
        const note = s.notes ? s.notes[ci] : undefined;
        const key = s.keys ? s.keys[ci]! : `${s.key}:${ci}`;
        const barX = round1(groupLeft + si * (barW + innerGap));
        const y1 = round1(yAt(Math.max(0, val)));
        const y2 = round1(yAt(Math.min(0, val)));
        const h = Math.max(1.5, round1(y2 - y1));
        const fullText = formatChartValue(val, fmtOpts, false);
        const compactText = formatChartValue(val, fmtOpts, true);
        const chosenText = measureChartText(fullText, 11, true) <= barW + 14 ? fullText : compactText;
        const tw = measureChartText(chosenText, 11, true);
        const cx = round1(barX + barW / 2);
        const ty = round1(val >= 0 ? y1 - 6 : y2 + 13);
        const box: BoundingBox = {
          id: `bar-val:${si}:${ci}`,
          x: round1(cx - tw / 2),
          y: round1(ty - 10),
          w: round1(tw),
          h: 12,
        };
        const fits =
          box.x >= plotLeft &&
          box.x + box.w <= width - 2 &&
          box.y >= 4 &&
          box.y + box.h <= plotBottom + bottomHeadroom &&
          !labelBoxes.some((b) => boxesOverlapPadded(b, box, 2));
        if (fits) labelBoxes.push(box);

        bars.push({
          index: barIdx++,
          seriesIndex: si,
          categoryIndex: ci,
          key,
          categoryLabel: categories[ci]!,
          seriesLabel: s.label || undefined,
          value: val,
          valueText: fullText,
          tone,
          x: barX,
          y: y1,
          w: barW,
          h,
          ...(fits ? { valLabel: { x: cx, y: ty, anchor: 'middle', text: chosenText } } : {}),
          note,
        });
        itemBoxes.push({ id: `bar:${si}:${ci}`, x: barX, y: y1, w: barW, h });
      }
    }
  }

  let target: BarScene['target'];
  if (spec.target) {
    const tPos = round1(yAt(spec.target.value));
    const tLabel = spec.target.label
      ? `${spec.target.label} (${formatChartValue(spec.target.value, fmtOpts, false)})`
      : formatChartValue(spec.target.value, fmtOpts, false);
    const tw = measureChartText(tLabel, 10.5, true);
    const labelX = round1(plotRight - 2);
    const candidateY = round1(tPos - 5);
    const box: BoundingBox = {
      id: 'bar-target',
      x: round1(labelX - tw),
      y: round1(candidateY - 10),
      w: round1(tw),
      h: 12,
    };
    const labelY = labelBoxes.some((b) => boxesOverlapPadded(b, box, 1)) ? round1(tPos + 13) : candidateY;
    target = {
      pos: tPos,
      label: tLabel,
      tone: (spec.target.tone ?? 'warn') as SemanticTone,
      labelX,
      labelY,
      anchor: 'end',
    };
    labelBoxes.push({
      id: 'bar-target',
      x: round1(labelX - tw),
      y: round1(labelY - 10),
      w: round1(tw),
      h: 12,
    });
  }

  return {
    type: 'bar',
    orientation,
    mode,
    width,
    height,
    minWidth: Math.ceil(width * CHART_MIN_SCALE),
    plot: { left: plotLeft, right: plotRight, top: plotTop, bottom: plotBottom },
    zeroPos,
    ticks,
    keyItems,
    categories: catLabels,
    bars,
    stackTotals,
    target,
    itemBoxes,
    labelBoxes,
  };
}

// ── 8. Line layout ───────────────────────────────────────────────────────────

export interface LinePoint {
  index: number;
  xLabel: string;
  value: number;
  valueText: string;
  x: number;
  y: number;
}

export interface LineSeriesScene {
  index: number;
  key: string;
  label: string;
  tone: SemanticTone;
  dashed: boolean;
  segments: LinePoint[][];
  points: LinePoint[];
  areaPath?: string;
  endLabel: {
    x: number;
    y: number;
    anchorY: number;
    pointX: number;
    text: string;
    valueText: string;
  };
  note?: string;
}

export interface LineScene {
  type: 'line';
  width: number;
  height: number;
  minWidth: number;
  plot: { left: number; right: number; top: number; bottom: number };
  showDots: boolean;
  zeroY: number | null;
  yTicks: Array<{ y: number; label: string }>;
  xTicks: Array<{ x: number; labelX: number; label: string }>;
  series: LineSeriesScene[];
  target?: { y: number; label: string; tone: SemanticTone; labelX: number; labelY: number };
  itemBoxes: BoundingBox[];
  labelBoxes: BoundingBox[];
}

export function layoutLine(spec: LineChartSpec): LineScene {
  const fmtOpts: NumberFormatOpts = {
    unit: spec.unit,
    prefix: spec.prefix,
    suffix: spec.suffix,
  };
  const width = 760;
  const plotH = 256;
  const topPad = 24;
  const bottomPad = 36;

  const allVals: number[] = [];
  for (const s of spec.series) {
    for (const v of s.values) {
      if (v !== null) allVals.push(v);
    }
  }
  if (spec.target) allVals.push(spec.target.value);

  const dataMin = Math.min(...allVals);
  const dataMax = Math.max(...allVals);
  const includeZero = spec.yMin === undefined && dataMin >= 0 && dataMin <= dataMax * 0.25;
  let rawMin = spec.yMin !== undefined ? Math.min(spec.yMin, dataMin) : includeZero ? 0 : dataMin;
  let rawMax = spec.yMax !== undefined ? Math.max(spec.yMax, dataMax) : dataMax;
  if (rawMin >= rawMax) {
    rawMax = rawMin + Math.max(1, Math.abs(rawMin) * 0.1);
  }
  const scale = niceLinearScale(rawMin, rawMax, 5, false);
  const domMin = spec.yMin !== undefined ? Math.min(rawMin, scale.min) : scale.min;
  const domMax = spec.yMax !== undefined ? Math.max(rawMax, scale.max) : scale.max;
  const span = Math.max(1e-9, domMax - domMin);

  const yTickLabels = scale.ticks.map((v) => formatChartValue(v, fmtOpts, false));
  const maxYTickW = Math.max(...yTickLabels.map((t) => measureChartText(t, 11)), 34);
  const leftMargin = Math.min(112, Math.max(54, Math.ceil(maxYTickW) + 18));

  // Direct end-of-line label column on the right (zero detached legend box)
  const endLabelMaxW = 166;
  const endTexts = spec.series.map((s) => {
    let lastVal: number | null = null;
    for (let i = s.values.length - 1; i >= 0; i--) {
      if (s.values[i] !== null) {
        lastVal = s.values[i]!;
        break;
      }
    }
    const vText = lastVal !== null ? formatChartValue(lastVal, fmtOpts, true) : '';
    const full = vText ? `${s.label} · ${vText}` : s.label;
    return {
      text: fitChartText(full, endLabelMaxW, 11.5, true),
      valueText: vText,
    };
  });
  const maxEndW = Math.max(...endTexts.map((e) => measureChartText(e.text, 11.5, true)), 64);
  const rightMargin = Math.min(endLabelMaxW + 20, Math.max(88, Math.ceil(maxEndW) + 20));

  const plotLeft = leftMargin;
  const plotRight = Math.max(plotLeft + 260, width - rightMargin);
  const plotTop = topPad;
  const plotBottom = plotTop + plotH;
  const height = plotBottom + bottomPad;

  const padX = 12;
  const xCount = spec.xLabels.length;
  const xAt = (idx: number) =>
    xCount <= 1
      ? (plotLeft + plotRight) / 2
      : plotLeft + padX + (idx / (xCount - 1)) * (plotRight - plotLeft - padX * 2);
  const yAt = (v: number) => plotBottom - ((v - domMin) / span) * (plotBottom - plotTop);

  const itemBoxes: BoundingBox[] = [];
  const labelBoxes: BoundingBox[] = [];

  const yTicks = scale.ticks
    .filter((v) => v >= domMin - 1e-9 && v <= domMax + 1e-9)
    .map((v, ti) => {
      const ty = round1(yAt(v));
      const label = formatChartValue(v, fmtOpts, false);
      const tw = measureChartText(label, 11);
      labelBoxes.push({
        id: `line-ytick:${ti}`,
        x: round1(plotLeft - 8 - tw),
        y: round1(ty - 6),
        w: round1(tw),
        h: 12,
      });
      return { y: ty, label };
    });

  // Thinned non-overlapping X-axis tick labels (tick mark stays at exact data x; only labelX clamps inside plot bounds)
  const xTicks: Array<{ x: number; labelX: number; label: string }> = [];
  let lastXRight = plotLeft - 8;
  for (let i = 0; i < xCount; i++) {
    const rawX = round1(xAt(i));
    const label = fitChartText(spec.xLabels[i]!, 86, 11, false);
    const tw = measureChartText(label, 11);
    const labelX = round1(Math.max(plotLeft + tw / 2, Math.min(plotRight - tw / 2, rawX)));
    const isLast = i === xCount - 1;
    if (isLast && xTicks.length > 0 && labelX - tw / 2 < lastXRight + 8) {
      // Drop previous tick if needed so the final X-axis endpoint stays visible cleanly
      const prev = xTicks[xTicks.length - 1]!;
      const prevTw = measureChartText(prev.label, 11);
      if (xTicks.length > 1) {
        xTicks.pop();
        labelBoxes.pop();
        const prev2 = xTicks[xTicks.length - 1]!;
        lastXRight = prev2.labelX + measureChartText(prev2.label, 11) / 2;
      } else if (prev.labelX + prevTw / 2 + 8 > labelX - tw / 2) {
        continue;
      }
    }
    if (labelX - tw / 2 >= lastXRight + 4 && labelX + tw / 2 <= plotRight + 2) {
      xTicks.push({ x: rawX, labelX, label });
      labelBoxes.push({
        id: `line-xtick:${i}`,
        x: round1(labelX - tw / 2),
        y: plotBottom + 8,
        w: round1(tw),
        h: 13,
      });
      lastXRight = labelX + tw / 2;
    }
  }

  const zeroY = domMin <= 0 && domMax >= 0 ? round1(yAt(0)) : null;
  const showDots = xCount <= 16;
  const baselineY = round1(Math.min(plotBottom, Math.max(plotTop, yAt(Math.max(domMin, 0)))));

  const builtSeries: LineSeriesScene[] = spec.series.map((s, si) => {
    const tone = (s.tone ?? SERIES_DEFAULT_TONES[si % SERIES_DEFAULT_TONES.length]!) as SemanticTone;
    const dashed = s.style === 'dashed' || (s.style === undefined && si >= 2);
    const segments: LinePoint[][] = [];
    const points: LinePoint[] = [];
    let currentSeg: LinePoint[] = [];

    for (let i = 0; i < xCount; i++) {
      const val = s.values[i];
      if (val === null || val === undefined) {
        if (currentSeg.length > 0) {
          segments.push(currentSeg);
          currentSeg = [];
        }
        continue;
      }
      const pt: LinePoint = {
        index: i,
        xLabel: spec.xLabels[i]!,
        value: val,
        valueText: formatChartValue(val, fmtOpts, false),
        x: round1(xAt(i)),
        y: round1(yAt(val)),
      };
      currentSeg.push(pt);
      points.push(pt);
      itemBoxes.push({
        id: `line-pt:${si}:${i}`,
        x: round1(pt.x - 4),
        y: round1(pt.y - 4),
        w: 8,
        h: 8,
      });
    }
    if (currentSeg.length > 0) segments.push(currentSeg);

    const lastPt = points[points.length - 1]!;
    let areaPath: string | undefined;
    if (spec.area && spec.series.length === 1 && segments.length === 1 && points.length >= 2) {
      const first = points[0]!;
      const last = points[points.length - 1]!;
      const lineCoords = points.map((p) => `${p.x},${p.y}`).join(' L');
      areaPath = `M${first.x},${baselineY} L${lineCoords} L${last.x},${baselineY} Z`;
    }

    return {
      index: si,
      key: s.key ?? `s${si}`,
      label: s.label,
      tone,
      dashed,
      segments,
      points,
      areaPath,
      endLabel: {
        x: round1(plotRight + 10),
        y: lastPt.y,
        anchorY: lastPt.y,
        pointX: lastPt.x,
        text: endTexts[si]!.text,
        valueText: endTexts[si]!.valueText,
      },
      note: s.note,
    };
  });

  // Deterministic vertical push-apart relaxation so direct end-of-line labels NEVER overlap
  const sortedEnds = [...builtSeries].sort((a, b) => a.endLabel.y - b.endLabel.y || a.index - b.index);
  const minEndGap = 16;
  const minEndY = plotTop + 7;
  const maxEndY = plotBottom - 7;
  for (let i = 0; i < sortedEnds.length; i++) {
    const cur = sortedEnds[i]!.endLabel;
    cur.y = Math.max(minEndY, Math.min(maxEndY, cur.y));
    if (i > 0) {
      const prev = sortedEnds[i - 1]!.endLabel;
      if (cur.y < prev.y + minEndGap) cur.y = prev.y + minEndGap;
    }
  }
  for (let i = sortedEnds.length - 1; i >= 0; i--) {
    const cur = sortedEnds[i]!.endLabel;
    if (cur.y > maxEndY) cur.y = maxEndY;
    if (i < sortedEnds.length - 1) {
      const next = sortedEnds[i + 1]!.endLabel;
      if (cur.y > next.y - minEndGap) cur.y = next.y - minEndGap;
    }
    cur.y = round1(Math.max(minEndY, Math.min(maxEndY, cur.y)));
  }

  for (const s of builtSeries) {
    const tw = measureChartText(s.endLabel.text, 11.5, true);
    labelBoxes.push({
      id: `line-end:${s.index}`,
      x: s.endLabel.x,
      y: round1(s.endLabel.y - 6.5),
      w: round1(tw),
      h: 13,
    });
  }

  let target: LineScene['target'];
  if (spec.target) {
    const ty = round1(yAt(spec.target.value));
    const tLabel = spec.target.label
      ? `${spec.target.label} (${formatChartValue(spec.target.value, fmtOpts, false)})`
      : formatChartValue(spec.target.value, fmtOpts, false);
    const tw = measureChartText(tLabel, 10.5, true);
    const labelX = round1(plotLeft + 6);
    const labelY = ty - 14 >= plotTop ? round1(ty - 5) : round1(ty + 13);
    target = {
      y: ty,
      label: tLabel,
      tone: (spec.target.tone ?? 'warn') as SemanticTone,
      labelX,
      labelY,
    };
    labelBoxes.push({
      id: 'line-target',
      x: labelX,
      y: round1(labelY - 10),
      w: round1(tw),
      h: 12,
    });
  }

  return {
    type: 'line',
    width,
    height,
    minWidth: Math.ceil(width * CHART_MIN_SCALE),
    plot: { left: plotLeft, right: plotRight, top: plotTop, bottom: plotBottom },
    showDots,
    zeroY,
    yTicks,
    xTicks,
    series: builtSeries,
    target,
    itemBoxes,
    labelBoxes,
  };
}

// ── 9. Bar Table layout ──────────────────────────────────────────────────────

export interface BarTableRowScene {
  index: number;
  key: string;
  label: string;
  labelLines: string[];
  value: number;
  valueText: string;
  fullValueText: string;
  tone: SemanticTone;
  y: number;
  rowTop: number;
  rowH: number;
  barX: number;
  barY: number;
  barW: number;
  barH: number;
  extraTexts: string[];
  note?: string;
}

export interface BarTableScene {
  type: 'bar-table';
  width: number;
  height: number;
  minWidth: number;
  headerY: number;
  headerRuleY: number;
  labelHeading: string;
  valueHeading: string;
  extraColumns: Array<{ label: string; colX: number }>;
  barLeft: number;
  barRight: number;
  zeroX: number | null;
  valColX: number;
  rows: BarTableRowScene[];
  itemBoxes: BoundingBox[];
  labelBoxes: BoundingBox[];
}

export function layoutBarTable(spec: BarTableChartSpec): BarTableScene {
  const fmtOpts: NumberFormatOpts = {
    unit: spec.unit,
    prefix: spec.prefix,
    suffix: spec.suffix,
  };
  const width = 760;
  const sortMode = spec.sort ?? 'input';
  const indexed = spec.rows.map((row, origIdx) => ({ row, origIdx }));
  if (sortMode === 'desc') {
    indexed.sort((a, b) => b.row.value - a.row.value || a.origIdx - b.origIdx);
  } else if (sortMode === 'asc') {
    indexed.sort((a, b) => a.row.value - b.row.value || a.origIdx - b.origIdx);
  }

  const labelHeading = fitChartText(spec.labelHeading ?? 'Item', 160, 11, true);
  const rawExtraCols = spec.extraColumns ?? [];

  // Budget right-hand extra columns first, then primary value column, then label + proportional bar track
  const extraColWidths = rawExtraCols.map((heading, ci) => {
    const maxCellW = Math.max(
      measureChartText(heading, 11, true),
      ...indexed.map(({ row }) => measureChartText(row.extra?.[ci] ?? '—', 11.5, false)),
    );
    return Math.min(96, Math.max(54, Math.ceil(maxCellW) + 14));
  });
  const totalExtraW = extraColWidths.reduce((acc, w) => acc + w, 0);

  const rawValTexts = indexed.map(({ row }) => formatChartValue(row.value, fmtOpts, false));
  const useCompactValues = rawValTexts.some((t) => measureChartText(t, 11.5, true) > 104);
  const baseValTexts = useCompactValues
    ? indexed.map(({ row }) => formatChartValue(row.value, fmtOpts, true))
    : rawValTexts;
  const rawValueHeading = spec.valueHeading ?? 'Value';
  const maxValW = Math.max(
    measureChartText(rawValueHeading, 11, true),
    ...baseValTexts.map((t) => measureChartText(t, 11.5, true)),
    44,
  );
  const valColW = Math.min(128, Math.max(48, Math.ceil(maxValW) + 16));
  const valTextMaxW = valColW - 10;
  const valueHeading = fitChartText(rawValueHeading, valTextMaxW, 11, true);
  const valTexts = indexed.map(({ row }, i) => {
    const candidate = baseValTexts[i]!;
    if (measureChartText(candidate, 11.5, true) <= valTextMaxW) return candidate;
    const compactFull = formatChartValue(row.value, fmtOpts, true);
    if (measureChartText(compactFull, 11.5, true) <= valTextMaxW) return compactFull;
    // Preserve the numeric portion when a long prefix/suffix overflows the value column
    const bareCompact = formatChartValue(row.value, {}, true);
    if (measureChartText(bareCompact, 11.5, true) <= valTextMaxW) return bareCompact;
    return fitChartText(bareCompact, valTextMaxW, 11.5, true);
  });

  // Compute exact column X anchors right -> left so value/extra text can never overlap the bar track
  const rightMostX = width - 4;
  const extraColumns: Array<{ label: string; colX: number; maxW: number }> = [];
  let cursorRight = rightMostX;
  for (let ci = rawExtraCols.length - 1; ci >= 0; ci--) {
    const colW = extraColWidths[ci]!;
    extraColumns.unshift({
      label: fitChartText(rawExtraCols[ci]!, colW - 8, 11, true),
      colX: round1(cursorRight),
      maxW: colW - 8,
    });
    cursorRight -= colW;
  }
  const valColX = round1(cursorRight);
  const barRight = round1(valColX - valColW);

  const minBarTrackW = 110;
  const maxLabelColW = Math.max(100, barRight - minBarTrackW - 8);
  const labelMaxW = Math.min(200, Math.max(84, maxLabelColW - 14));
  const wrappedLabels = indexed.map(({ row }) => wrapChartLines(row.label, labelMaxW, 2, 12, false));
  const maxLabelW = Math.max(
    measureChartText(labelHeading, 11, true),
    ...wrappedLabels.flat().map((l) => measureChartText(l, 12, false)),
    76,
  );
  const labelColW = Math.min(maxLabelColW, Math.ceil(maxLabelW) + 16);
  const barLeft = round1(labelColW + 8);

  const values = indexed.map(({ row }) => row.value);
  const minVal = Math.min(0, ...values);
  const maxVal = Math.max(0, spec.max ?? 0, ...values);
  const hasNeg = minVal < 0;
  const hasPos = maxVal > 0;
  const domMin = hasNeg ? minVal : 0;
  const domMax = maxVal === domMin ? domMin + 1 : maxVal;
  const trackSpan = barRight - barLeft;
  const zeroX: number | null = !hasNeg
    ? null
    : hasPos
      ? round1(
          Math.max(
            barLeft + 2,
            Math.min(barRight - 2, barLeft + (-domMin / (domMax - domMin)) * trackSpan),
          ),
        )
      : barRight;
  const originX = zeroX ?? barLeft;
  const xAt = (v: number): number => {
    if (!hasNeg) {
      return barLeft + (v / domMax) * trackSpan;
    }
    if (v < 0) {
      return originX - (Math.abs(v) / Math.abs(domMin)) * (originX - barLeft);
    }
    if (v > 0 && hasPos) {
      return originX + (v / domMax) * (barRight - originX);
    }
    return originX;
  };

  const headerY = 18;
  const headerRuleY = 27;
  const itemBoxes: BoundingBox[] = [];
  const labelBoxes: BoundingBox[] = [];

  // Record header label bounding boxes
  labelBoxes.push({
    id: 'bt-head-label',
    x: 2,
    y: headerY - 10,
    w: round1(measureChartText(labelHeading, 11, true)),
    h: 12,
  });
  const vhW = measureChartText(valueHeading, 11, true);
  labelBoxes.push({
    id: 'bt-head-val',
    x: round1(valColX - vhW),
    y: headerY - 10,
    w: round1(vhW),
    h: 12,
  });
  extraColumns.forEach((col, ci) => {
    const w = measureChartText(col.label, 11, true);
    labelBoxes.push({
      id: `bt-head-ex:${ci}`,
      x: round1(col.colX - w),
      y: headerY - 10,
      w: round1(w),
      h: 12,
    });
  });

  const rows: BarTableRowScene[] = [];
  let curY = headerRuleY + 4;
  const barH = 12;

  indexed.forEach(({ row }, i) => {
    const lines = wrappedLabels[i]!;
    const rowH = Math.max(lines.length * 15 + 14, 34);
    const midY = round1(curY + rowH / 2);
    const barY = round1(midY - barH / 2);
    const clampedVal = Math.max(domMin, Math.min(domMax, row.value));
    const xv = xAt(clampedVal);
    let barX: number;
    let barW: number;
    if (row.value < 0) {
      // Anchor negative bars at their right edge (originX) so min-width bars never cross zero
      barW = Math.min(round1(originX - barLeft), Math.max(2, round1(originX - xv)));
      barX = round1(originX - barW);
    } else if (row.value > 0) {
      barW = Math.min(round1(barRight - originX), Math.max(2, round1(xv - originX)));
      barX = round1(originX);
    } else {
      barW = 1.5;
      barX = round1(Math.max(barLeft, Math.min(barRight - barW, originX - barW / 2)));
    }
    const tone: SemanticTone = (row.tone ?? (row.value < 0 ? 'warn' : 'accent')) as SemanticTone;
    const key = row.key ?? `r${i}`;
    const valueText = valTexts[i]!;
    const fullValueText = rawValTexts[i]!;
    const extraTexts = extraColumns.map((col, ci) =>
      fitChartText(row.extra?.[ci] ?? '—', col.maxW, 11.5, false),
    );

    rows.push({
      index: i,
      key,
      label: row.label,
      labelLines: lines,
      value: row.value,
      valueText,
      fullValueText,
      tone,
      y: midY,
      rowTop: round1(curY),
      rowH,
      barX,
      barY,
      barW,
      barH,
      extraTexts,
      note: row.note,
    });

    itemBoxes.push({ id: `bt-bar:${key}`, x: barX, y: barY, w: barW, h: barH });

    const lw = Math.max(...lines.map((l) => measureChartText(l, 12, false)));
    labelBoxes.push({
      id: `bt-lab:${key}`,
      x: 2,
      y: round1(midY - (lines.length * 15) / 2),
      w: round1(lw),
      h: lines.length * 15,
    });
    const vw = measureChartText(valueText, 11.5, true);
    labelBoxes.push({
      id: `bt-val:${key}`,
      x: round1(valColX - vw),
      y: round1(midY - 6.5),
      w: round1(vw),
      h: 13,
    });
    extraTexts.forEach((txt, ci) => {
      const ew = measureChartText(txt, 11.5, false);
      labelBoxes.push({
        id: `bt-ex:${key}:${ci}`,
        x: round1(extraColumns[ci]!.colX - ew),
        y: round1(midY - 6.5),
        w: round1(ew),
        h: 13,
      });
    });

    curY += rowH;
  });

  const height = Math.ceil(curY + 8);
  return {
    type: 'bar-table',
    width,
    height,
    minWidth: Math.ceil(width * CHART_MIN_SCALE),
    headerY,
    headerRuleY,
    labelHeading,
    valueHeading,
    extraColumns: extraColumns.map(({ label, colX }) => ({ label, colX })),
    barLeft,
    barRight,
    zeroX,
    valColX,
    rows,
    itemBoxes,
    labelBoxes,
  };
}

// ── Unified scene type & dispatcher ──────────────────────────────────────────

export type ChartScene =
  | WaterfallScene
  | SankeyScene
  | QuadrantScene
  | SwimlaneScene
  | PlanBarsScene
  | DumbbellScene
  | BarScene
  | LineScene
  | BarTableScene;

export function layoutChart(typed: TypedChartSpec): ChartScene {
  switch (typed.type) {
    case 'waterfall':
      return layoutWaterfall(typed.spec);
    case 'sankey':
      return layoutSankey(typed.spec);
    case 'quadrant':
      return layoutQuadrant(typed.spec);
    case 'swimlane':
      return layoutSwimlane(typed.spec);
    case 'plan-bars':
      return layoutPlanBars(typed.spec);
    case 'dumbbell':
      return layoutDumbbell(typed.spec);
    case 'bar':
      return layoutBar(typed.spec);
    case 'line':
      return layoutLine(typed.spec);
    case 'bar-table':
      return layoutBarTable(typed.spec);
  }
}

export function chartTypeLabel(type: ChartType): string {
  switch (type) {
    case 'waterfall':
      return 'Waterfall chart';
    case 'sankey':
      return 'Sankey flow chart';
    case 'quadrant':
      return 'Quadrant chart';
    case 'swimlane':
      return 'Swimlane timeline';
    case 'plan-bars':
      return 'Schedule plan bars';
    case 'dumbbell':
      return 'Dumbbell comparison chart';
    case 'bar':
      return 'Bar chart';
    case 'line':
      return 'Line trend chart';
    case 'bar-table':
      return 'Ranked bar table';
  }
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}
