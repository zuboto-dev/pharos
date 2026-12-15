import {
  instantToCalendarTime,
  parseCalendarDateTime,
  resolveCalendarTimeZone,
} from '@pharos/schema';
import type { MapData, MapDecision, MapDocument, MapItem } from '../../types';

/**
 * The Timeline view's data and places, worked out from the project's own dates. Every time is
 * shown in the viewer's local time zone (resolved by Intl, never a hardcoded city or fixed
 * offset), so days and hours stay right across daylight saving. A date without an hour
 * ("2026-12-18") already names a calendar day and is used as it is.
 *
 *   lane      one per stage, in order; then "No stage" (tasks without a stage, reports, and
 *             decisions without a stage).
 *   done      a done task sits at its done time; a done date with no hour is a bar across the day.
 *   due       a task not done with a due date sits on that day; an open decision with a due date too.
 *   report    a report sits at its last change; a decision without a due date too.
 *   target    a stage's target date is a diamond in its lane and a mark on the axis.
 *   undated   a task not done and with no due date goes to the side column of its lane.
 *   columns   every day from the first to the last date gets one column; a recent busy day (more
 *             than BUSY_DAY things with an hour) is split by the hour; a long empty stretch folds
 *             into one narrow column that says how many days it holds.
 *   stacks    things in one column stack upward; past STACK_CAP the column stops and shows "+ N".
 *
 * Archived tasks and archived reports are left out.
 */

/** Resolves the viewer's current IANA time zone (falling back to 'UTC'). */
export function resolveLocalTimeZone(): string {
  return resolveCalendarTimeZone();
}

/** A day split by the hour: more than this many things with an hour on that day. */
export const BUSY_DAY = 15;
/** Only days this recent (today counted) are split by themselves. */
export const RECENT_DAYS = 14;
/** A column shows at most this many marks; the rest is "+ N". */
export const STACK_CAP = 12;
/** At most this many done-that-day bars in one lane and day; the rest is "+ N". */
export const BAR_CAP = 3;
/** Empty days in a row from this many on fold into one column. */
export const FOLD_DAYS = 14;

/** Sizes on the plane, in px. */
export const LABEL_W = 150;
export const AXIS_H = 64;
export const DAY_W = 20;
/** A day column just before a split day, wide enough for its date. */
export const LABELED_DAY_W = 48;
export const HOUR_W = 12;
export const FOLD_W = 48;
export const MARK = 8;
export const PITCH = 10;
export const BAR_H = 4;
export const BAR_PITCH = 7;
export const LANE_MIN_H = 56;
export const LANE_TOP = 20;
export const LANE_BOTTOM = 8;
export const OVER_H = 14;
export const SIDE_GAP = 40;
export const SIDE_W = 120;
export const SIDE_PER_ROW = 12;
export const LEGEND_GAP = 14;
export const LEGEND_H = 20;

/* ------------------------------------------------------------------------------------------------
 * Local time
 * ---------------------------------------------------------------------------------------------- */

/** A local calendar day as "YYYY-MM-DD". */
export type DayKey = string;

export interface LocalTime {
  day: DayKey;
  /** 0 to 23 in the active time zone; missing for a date with no hour. */
  hour?: number;
  minute?: number;
}
/** @deprecated Use `LocalTime`. */
export type CentralTime = LocalTime;

/** A stored date or time stamp as a local day and hour; null when it cannot be read. */
export function toLocalTime(
  value: string | undefined | null,
  timeZone = resolveLocalTimeZone(),
): LocalTime | null {
  return parseCalendarDateTime(value, timeZone);
}

export function instantToLocal(d: Date, timeZone = resolveLocalTimeZone()): LocalTime {
  const parsed = instantToCalendarTime(d, timeZone);
  if (parsed) return parsed;
  const iso = d.toISOString();
  return { day: iso.slice(0, 10), hour: Number(iso.slice(11, 13)), minute: Number(iso.slice(14, 16)) };
}

/** Alias kept for existing imports; defaults to the viewer's local time zone. */
export function toCentral(
  value: string | undefined | null,
  timeZone = resolveLocalTimeZone(),
): LocalTime | null {
  return toLocalTime(value, timeZone);
}

/** Alias kept for existing imports; defaults to the viewer's local time zone. */
export function instantToCentral(d: Date, timeZone = resolveLocalTimeZone()): LocalTime {
  return instantToLocal(d, timeZone);
}

const keyToUtc = (day: DayKey) => {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y!, m! - 1, d!);
};

/** The calendar day `n` days after `day` (calendar steps, no time zone involved). */
export function addDays(day: DayKey, n: number): DayKey {
  const t = new Date(keyToUtc(day));
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

/** Days from `a` to `b` (calendar). */
export function daysBetween(a: DayKey, b: DayKey): number {
  return Math.round((keyToUtc(b) - keyToUtc(a)) / 86_400_000);
}

/** "Dec 10", or "Tue Dec 8" with the weekday. */
export function dayLabel(day: DayKey, weekday = false): string {
  return new Date(keyToUtc(day)).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    ...(weekday ? { weekday: 'short' } : {}),
  }).replace(',', '');
}

/** "2:36 pm" in the active time zone (default local). */
export function localClock(d: Date, timeZone = resolveLocalTimeZone()): string {
  return d
    .toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' })
    .replace(' AM', ' am')
    .replace(' PM', ' pm');
}

/** Alias kept for existing imports; formats in the viewer's local time zone. */
export function centralClock(d: Date, timeZone = resolveLocalTimeZone()): string {
  return localClock(d, timeZone);
}

/** "Dec 8, 8:28 pm" for a time with an hour, "Dec 8" for a day. */
export function whenLabel(at: LocalTime): string {
  if (at.hour === undefined) return dayLabel(at.day);
  const h12 = at.hour % 12 === 0 ? 12 : at.hour % 12;
  return `${dayLabel(at.day)}, ${h12}:${String(at.minute ?? 0).padStart(2, '0')} ${at.hour < 12 ? 'am' : 'pm'}`;
}

/* ------------------------------------------------------------------------------------------------
 * Model
 * ---------------------------------------------------------------------------------------------- */

export type ThingRef = { kind: 'task'; item: MapItem } | { kind: 'report'; doc: MapDocument } | { kind: 'decision'; decision: MapDecision };

export type MarkKind = 'done' | 'due' | 'report' | 'decision';

export interface TimelineMark {
  key: string;
  ref: ThingRef;
  kind: MarkKind;
  lane: string;
  at: LocalTime;
}

export interface TimelineBar {
  key: string;
  item: MapItem;
  lane: string;
  day: DayKey;
}

export interface TimelineLane {
  key: string;
  title: string;
  done: number;
  total: number;
  /** The stage's target day, if any. */
  target?: DayKey;
  /** Tasks not done with no due date, in status order. */
  undated: MapItem[];
}

export interface TimelineModel {
  lanes: TimelineLane[];
  marks: TimelineMark[];
  bars: TimelineBar[];
  /** Things with an hour, per local day (the busy count). */
  perDay: Map<DayKey, number>;
}

export const NO_STAGE = 'none';
export const pickKey = (ref: ThingRef) =>
  ref.kind === 'task' ? `task:${ref.item.id}` : ref.kind === 'report' ? `report:${ref.doc.id}` : `decision:${ref.decision.id}`;
export const refId = (ref: ThingRef) => (ref.kind === 'task' ? ref.item.id : ref.kind === 'report' ? ref.doc.id : ref.decision.id);
export const refTitle = (ref: ThingRef) => (ref.kind === 'task' ? ref.item.title : ref.kind === 'report' ? ref.doc.title : ref.decision.title);

const STATUS_ORDER: Record<MapItem['status'], number> = { in_progress: 0, blocked: 1, open: 2, done: 3 };

export function timelineModel(
  data: Pick<MapData, 'stages' | 'items' | 'documents' | 'decisions'>,
  timeZone = resolveLocalTimeZone(),
): TimelineModel {
  const stages = [...data.stages].sort((a, b) => a.order - b.order);
  const stageIds = new Set(stages.map((s) => s.id));
  const laneOf = (stageId: string | undefined) => (stageId && stageIds.has(stageId) ? stageId : NO_STAGE);
  const items = data.items.filter((i) => !i.archivedAt);

  const marks: TimelineMark[] = [];
  const bars: TimelineBar[] = [];
  const undated = new Map<string, MapItem[]>();
  for (const item of items) {
    const lane = laneOf(item.stageId);
    if (item.status === 'done') {
      const at = toLocalTime(item.doneAt, timeZone);
      if (!at) continue;
      if (at.hour === undefined) bars.push({ key: `bar:${item.id}`, item, lane, day: at.day });
      else marks.push({ key: `task:${item.id}`, ref: { kind: 'task', item }, kind: 'done', lane, at });
      continue;
    }
    const due = toLocalTime(item.dueDate, timeZone);
    if (due) {
      // A due date is a day: it stands for the end of that day
      marks.push({ key: `task:${item.id}`, ref: { kind: 'task', item }, kind: 'due', lane, at: { day: due.day } });
    } else {
      const list = undated.get(lane) ?? [];
      list.push(item);
      undated.set(lane, list);
    }
  }
  for (const doc of data.documents) {
    if (doc.archivedAt) continue;
    const at = toLocalTime(doc.updatedAt, timeZone);
    if (at) marks.push({ key: `report:${doc.id}`, ref: { kind: 'report', doc }, kind: 'report', lane: NO_STAGE, at });
  }
  for (const decision of data.decisions) {
    const at =
      (decision.status === 'open' && toLocalTime(decision.dueDate, timeZone)) ||
      toLocalTime(decision.updatedAt, timeZone);
    if (!at) continue;
    marks.push({
      key: `decision:${decision.id}`,
      ref: { kind: 'decision', decision },
      kind: 'decision',
      lane: laneOf(decision.stageId),
      at: decision.status === 'open' && decision.dueDate ? { day: at.day } : at,
    });
  }

  const lanes: TimelineLane[] = stages.map((s) => {
    const own = items.filter((i) => i.stageId === s.id);
    return {
      key: s.id,
      title: s.title,
      done: own.filter((i) => i.status === 'done').length,
      total: own.length,
      target: toLocalTime(s.targetDate, timeZone)?.day,
      undated: (undated.get(s.id) ?? []).sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]),
    };
  });
  const loose = items.filter((i) => laneOf(i.stageId) === NO_STAGE);
  if (loose.length > 0 || marks.some((m) => m.lane === NO_STAGE) || bars.some((b) => b.lane === NO_STAGE)) {
    lanes.push({
      key: NO_STAGE,
      title: 'No stage',
      done: loose.filter((i) => i.status === 'done').length,
      total: loose.length,
      undated: (undated.get(NO_STAGE) ?? []).sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]),
    });
  }

  const perDay = new Map<DayKey, number>();
  for (const m of marks) if (m.at.hour !== undefined) perDay.set(m.at.day, (perDay.get(m.at.day) ?? 0) + 1);
  return { lanes, marks, bars, perDay };
}

/* ------------------------------------------------------------------------------------------------
 * Columns
 * ---------------------------------------------------------------------------------------------- */

export type TimelineColumn =
  | { kind: 'day'; day: DayKey; x: number; w: number }
  | { kind: 'hours'; day: DayKey; x: number; w: number }
  | { kind: 'fold'; from: DayKey; to: DayKey; days: number; x: number; w: number };

/** The days split by the hour: recent busy days, changed by the person's own choices. */
export function hourDays(model: TimelineModel, today: DayKey, override: ReadonlyMap<DayKey, boolean> = new Map()): Set<DayKey> {
  const out = new Set<DayKey>();
  for (const [day, n] of model.perDay) {
    const age = daysBetween(day, today);
    if (n > BUSY_DAY && age >= 0 && age < RECENT_DAYS) out.add(day);
  }
  for (const [day, on] of override) {
    if (on) out.add(day);
    else out.delete(day);
  }
  return out;
}

/** Every day from the first date to the last (today and stage targets included), long empty runs folded. */
export function timelineColumns(model: TimelineModel, today: DayKey, hours: ReadonlySet<DayKey>, x0 = LABEL_W): TimelineColumn[] {
  const used = new Set<DayKey>([today]);
  for (const m of model.marks) used.add(m.at.day);
  for (const b of model.bars) used.add(b.day);
  for (const l of model.lanes) if (l.target) used.add(l.target);
  const sorted = [...used].sort();
  const cols: TimelineColumn[] = [];
  let x = x0;
  type Unplaced = TimelineColumn extends infer C ? (C extends TimelineColumn ? Omit<C, 'x'> : never) : never;
  const push = (c: Unplaced) => {
    cols.push({ ...c, x } as TimelineColumn);
    x += c.w;
  };
  for (let n = 0; n < sorted.length; n++) {
    const day = sorted[n]!;
    if (n > 0) {
      const prev = sorted[n - 1]!;
      const empty = daysBetween(prev, day) - 1;
      if (empty >= FOLD_DAYS) push({ kind: 'fold', from: addDays(prev, 1), to: addDays(day, -1), days: empty, w: FOLD_W });
      else for (let k = 1; k <= empty; k++) push({ kind: 'day', day: addDays(prev, k), w: DAY_W });
    }
    if (hours.has(day)) push({ kind: 'hours', day, w: HOUR_W * 24 });
    else push({ kind: 'day', day, w: DAY_W });
  }
  // A day just before a day split by the hour is wide enough for its date
  let shift = 0;
  return cols.map((c, n) => {
    const next = cols[n + 1];
    const w = c.kind === 'day' && next?.kind === 'hours' ? Math.max(c.w, LABELED_DAY_W) : c.w;
    const placed = { ...c, x: c.x + shift, w } as TimelineColumn;
    shift += w - c.w;
    return placed;
  });
}

/** Where on the axis a local time falls (the middle of its slot), or the moment itself with `exact`. */
export function xOf(cols: readonly TimelineColumn[], at: LocalTime, exact = false): number | undefined {
  const col = cols.find((c) => c.kind !== 'fold' && c.day === at.day);
  if (!col) return undefined;
  const minutes = at.hour === undefined ? undefined : at.hour * 60 + (at.minute ?? 0);
  if (col.kind === 'hours') {
    // A day with no hour stands for its end: the last hour
    const hour = at.hour ?? 23;
    if (exact && minutes !== undefined) return col.x + (minutes / 60) * HOUR_W;
    return col.x + hour * HOUR_W + HOUR_W / 2;
  }
  if (exact && minutes !== undefined) return col.x + (minutes / 1440) * col.w;
  return col.x + col.w / 2;
}

/* ------------------------------------------------------------------------------------------------
 * Layout
 * ---------------------------------------------------------------------------------------------- */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlacedMark {
  mark: TimelineMark;
  box: Box;
}
export interface PlacedBar {
  bar: TimelineBar;
  box: Box;
}
export interface Overflow {
  key: string;
  /** How many marks the column does not show. */
  hidden: number;
  /** The day it belongs to (a day column can be split by the hour from here). */
  day: DayKey;
  /** Whether the column is one hour of a split day. */
  hour: boolean;
  /** Done-that-day bars past BAR_CAP (splitting the day by the hour does not show them). */
  bars?: boolean;
  box: Box;
}
export interface PlacedLane {
  lane: TimelineLane;
  y: number;
  h: number;
  target?: Box;
  undated: { item: MapItem; box: Box }[];
  undatedLabel?: Box;
}
export interface AxisMark {
  key: string;
  kind: 'due' | 'target';
  x: number;
  day: DayKey;
}
export interface TodayLine {
  x: number;
  label: string;
}

export interface TimelineLayout {
  width: number;
  height: number;
  /** Where the dated part ends (the side column starts after it). */
  axisEnd: number;
  columns: TimelineColumn[];
  lanes: PlacedLane[];
  marks: PlacedMark[];
  bars: PlacedBar[];
  overflow: Overflow[];
  axisMarks: AxisMark[];
  today: TodayLine;
  sideX?: number;
  legendY: number;
}

export interface LayoutOptions {
  /** Now, for today's line and which days are recent. */
  now: Date;
  /** Days the person split or joined by hand: true splits by the hour, false keeps one column. */
  override?: ReadonlyMap<DayKey, boolean>;
  /** A thing to keep in sight inside a capped column (the selection). */
  keepVisible?: string;
  /** Viewer's IANA time zone (defaults to `resolveLocalTimeZone()`). */
  timeZone?: string;
}

const slotOf = (col: TimelineColumn, at: LocalTime) => (col.kind === 'hours' ? (at.hour ?? 23) : 0);

const markOrder = (a: TimelineMark, b: TimelineMark) => {
  const ah = a.at.hour ?? 24;
  const bh = b.at.hour ?? 24;
  return ah - bh || (a.at.minute ?? 0) - (b.at.minute ?? 0) || a.key.localeCompare(b.key);
};

export function computeTimelineLayout(model: TimelineModel, opts: LayoutOptions): TimelineLayout {
  const timeZone = opts.timeZone ?? resolveLocalTimeZone();
  const nowAt = instantToLocal(opts.now, timeZone);
  const today = nowAt.day;
  const hours = hourDays(model, today, opts.override);
  const columns = timelineColumns(model, today, hours);
  const axisEnd = columns.length ? columns[columns.length - 1]!.x + columns[columns.length - 1]!.w : LABEL_W;
  const colOf = (day: DayKey) => columns.find((c) => c.kind !== 'fold' && c.day === day);
  const hasSide = model.lanes.some((l) => l.undated.length > 0);
  const sideX = hasSide ? axisEnd + SIDE_GAP : undefined;

  const marks: PlacedMark[] = [];
  const bars: PlacedBar[] = [];
  const overflow: Overflow[] = [];
  const lanes: PlacedLane[] = [];
  let y = AXIS_H;

  for (const lane of model.lanes) {
    // Stacks: one per column slot (an hour of a split day, or the whole day)
    const stacks = new Map<string, { col: TimelineColumn; slot: number; list: TimelineMark[] }>();
    for (const m of model.marks) {
      if (m.lane !== lane.key) continue;
      const col = colOf(m.at.day);
      if (!col) continue;
      const slot = slotOf(col, m.at);
      const k = `${m.at.day}|${slot}`;
      const s = stacks.get(k) ?? { col, slot, list: [] };
      s.list.push(m);
      stacks.set(k, s);
    }
    const barsByDay = new Map<DayKey, TimelineBar[]>();
    for (const b of model.bars) {
      if (b.lane !== lane.key) continue;
      const list = barsByDay.get(b.day) ?? [];
      list.push(b);
      barsByDay.set(b.day, list);
    }

    const tallest = Math.min(STACK_CAP, Math.max(0, ...[...stacks.values()].map((s) => s.list.length)));
    const anyOver = [...stacks.values()].some((s) => s.list.length > STACK_CAP);
    const barRows = Math.min(BAR_CAP, Math.max(0, ...[...barsByDay.values()].map((l) => l.length)));
    const barZone = barRows > 0 ? barRows * BAR_PITCH + 2 : 0;
    const sideRows = Math.ceil(lane.undated.length / SIDE_PER_ROW);
    const sideH = sideRows > 0 ? LANE_TOP + sideRows * PITCH + 4 + OVER_H + LANE_BOTTOM : 0;
    const h = Math.max(LANE_MIN_H, sideH, LANE_TOP + (anyOver ? OVER_H : 0) + tallest * PITCH + barZone + LANE_BOTTOM);
    const bottom = y + h - LANE_BOTTOM;
    const markBase = bottom - barZone;

    for (const s of stacks.values()) {
      const list = [...s.list].sort(markOrder);
      let shown = list.slice(0, STACK_CAP);
      if (list.length > STACK_CAP && opts.keepVisible) {
        const keep = list.find((m) => refId(m.ref) === opts.keepVisible);
        if (keep && !shown.includes(keep)) shown = [...shown.slice(0, STACK_CAP - 1), keep];
      }
      const cx = s.col.kind === 'hours' ? s.col.x + s.slot * HOUR_W + HOUR_W / 2 : s.col.x + s.col.w / 2;
      shown.forEach((m, n) => {
        marks.push({ mark: m, box: { x: cx - MARK / 2, y: markBase - (n + 1) * PITCH + (PITCH - MARK) / 2, w: MARK, h: MARK } });
      });
      if (list.length > shown.length) {
        overflow.push({
          key: `over:${lane.key}:${s.col.kind === 'fold' ? '' : s.col.day}:${s.slot}`,
          hidden: list.length - shown.length,
          day: s.col.kind === 'fold' ? s.col.from : s.col.day,
          hour: s.col.kind === 'hours',
          box: { x: cx - 16, y: markBase - shown.length * PITCH - OVER_H, w: 32, h: OVER_H },
        });
      }
    }

    for (const [day, list] of barsByDay) {
      const col = colOf(day);
      if (!col) continue;
      const sorted = [...list].sort((a, b) => a.item.title.localeCompare(b.item.title));
      sorted.slice(0, BAR_CAP).forEach((b, n) => {
        bars.push({ bar: b, box: { x: col.x + 2, y: bottom - (n + 1) * BAR_PITCH + (BAR_PITCH - BAR_H), w: col.w - 4, h: BAR_H } });
      });
      if (sorted.length > BAR_CAP) {
        overflow.push({
          key: `over:${lane.key}:${day}:bars`,
          hidden: sorted.length - BAR_CAP,
          day,
          hour: false,
          bars: true,
          box: { x: col.x + col.w / 2 - 16, y: bottom - BAR_CAP * BAR_PITCH - OVER_H, w: 32, h: OVER_H },
        });
      }
    }

    const tx = lane.target ? xOf(columns, { day: lane.target }) : undefined;
    const undated =
      sideX === undefined
        ? []
        : lane.undated.map((item, n) => ({
            item,
            box: { x: sideX + (n % SIDE_PER_ROW) * PITCH, y: y + LANE_TOP + Math.floor(n / SIDE_PER_ROW) * PITCH, w: MARK, h: MARK },
          }));
    lanes.push({
      lane,
      y,
      h,
      target: tx === undefined ? undefined : { x: tx - 5, y: y + 6, w: 10, h: 10 },
      undated,
      undatedLabel:
        sideX !== undefined && sideRows > 0 ? { x: sideX, y: y + LANE_TOP + sideRows * PITCH + 4, w: SIDE_W, h: OVER_H } : undefined,
    });
    y += h;
  }

  // Due days and stage targets, marked on the axis once per day
  const axisMarks: AxisMark[] = [];
  const seen = new Set<string>();
  for (const m of model.marks) {
    if (m.kind !== 'due' && !(m.kind === 'decision' && m.at.hour === undefined)) continue;
    const k = `due:${m.at.day}`;
    const x = xOf(columns, m.at);
    if (seen.has(k) || x === undefined) continue;
    seen.add(k);
    axisMarks.push({ key: k, kind: 'due', x, day: m.at.day });
  }
  for (const l of model.lanes) {
    if (!l.target) continue;
    const k = `target:${l.target}`;
    const x = xOf(columns, { day: l.target });
    if (seen.has(k) || x === undefined) continue;
    seen.add(k);
    axisMarks.push({ key: k, kind: 'target', x, day: l.target });
  }

  const todayX = xOf(columns, nowAt, true) ?? LABEL_W;
  const width = (sideX !== undefined ? sideX + SIDE_W : axisEnd) + 8;
  return {
    width: Math.max(width, LABEL_W + 560),
    height: y + LEGEND_GAP + LEGEND_H,
    axisEnd,
    columns,
    lanes,
    marks,
    bars,
    overflow,
    axisMarks,
    today: { x: todayX, label: `now · ${localClock(opts.now, timeZone)}` },
    sideX,
    legendY: y + LEGEND_GAP,
  };
}
