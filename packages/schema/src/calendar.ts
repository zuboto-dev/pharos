import type { AccentColor, WorkspaceData } from './entities.js';

export type CalendarEventKind = 'task' | 'stage' | 'decision';

export interface CalendarEvent {
  /** Stable unique key across kinds (`task:<id>`, `stage:<id>`, `decision:<id>`). */
  id: string;
  entityId: string;
  kind: CalendarEventKind;
  projectId: string;
  projectName: string;
  projectAccent: AccentColor;
  title: string;
  /** Calendar date in `YYYY-MM-DD` format. */
  date: string;
  status: string;
  done: boolean;
  priority?: string;
  summary?: string;
}

export interface CollectCalendarOptions {
  projectId?: string;
  includeDone?: boolean;
  includeSamples?: boolean;
  kinds?: readonly CalendarEventKind[];
  timeZone?: string;
}

export interface BuildCalendarIcsOptions {
  calendarName?: string;
  prodId?: string;
  generatedAt?: Date;
}

export interface ParsedCalendarTime {
  day: string;
  hour?: number;
  minute?: number;
}

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?$/i;

const KIND_SORT_ORDER: Record<CalendarEventKind, number> = {
  decision: 0,
  stage: 1,
  task: 2,
};

/** Resolves the runtime's local IANA time zone (falling back to `'UTC'`). */
export function resolveCalendarTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && tz.trim()) return tz;
  } catch {
    // ignore runtime Intl lookup errors
  }
  return 'UTC';
}

/** Validates whether `tz` is a recognized IANA time zone name. */
export function isValidIanaTimeZone(tz: string): boolean {
  if (!tz || tz.length > 64 || !/^[A-Za-z0-9_/+.-]+$/.test(tz)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export function isValidCalendarYmd(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

const partsFormatterCache = new Map<string, Intl.DateTimeFormat>();
function getDateTimePartsFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = partsFormatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    if (partsFormatterCache.size < 32) partsFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

/** Projects a `Date` instant into calendar day + hour/minute in `timeZone`. */
export function instantToCalendarTime(
  date: Date,
  timeZone = resolveCalendarTimeZone(),
): ParsedCalendarTime | null {
  if (Number.isNaN(date.getTime())) return null;
  const parts: Record<string, string> = {};
  for (const p of getDateTimePartsFormatter(timeZone).formatToParts(date)) {
    parts[p.type] = p.value;
  }
  if (!parts.year || !parts.month || !parts.day) return null;
  const hour = Number(parts.hour) % 24;
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    hour,
    minute: Number(parts.minute),
  };
}

/**
 * Strict, timezone-consistent parser shared by Calendar and Timeline:
 * - Date-only `YYYY-MM-DD`: validated against real calendar days, never shifted by UTC.
 * - Offset-bearing ISO timestamp (`Z` or `±HH:MM`): calendar components validated first (so
 *   impossible dates like `2026-02-30T00:00:00Z` return `null`), then projected into `timeZone`.
 * - Offset-free ISO wall-clock timestamp (`2026-12-18T20:00:00`): validated and preserved as
 *   wall-clock day/hour/minute directly so browser and server agree regardless of host OS TZ.
 */
export function parseCalendarDateTime(
  raw: string | undefined | null,
  timeZone = resolveCalendarTimeZone(),
): ParsedCalendarTime | null {
  const v = (raw ?? '').trim();
  if (!v) return null;

  const ymd = DATE_ONLY_RE.exec(v);
  if (ymd) {
    const y = Number(ymd[1]);
    const m = Number(ymd[2]);
    const d = Number(ymd[3]);
    return isValidCalendarYmd(y, m, d) ? { day: v } : null;
  }

  const iso = ISO_DATETIME_RE.exec(v);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    const hh = Number(iso[4]);
    const mm = Number(iso[5]);
    const ss = iso[6] !== undefined ? Number(iso[6]) : 0;
    const tzPart = iso[8];
    if (!isValidCalendarYmd(y, m, d)) return null;
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) return null;

    if (!tzPart) {
      return {
        day: `${iso[1]}-${iso[2]}-${iso[3]}`,
        hour: hh,
        minute: mm,
      };
    }

    let offsetMinutes = 0;
    if (tzPart.toUpperCase() !== 'Z') {
      const sign = tzPart[0] === '-' ? -1 : 1;
      const digits = tzPart.slice(1).replace(':', '');
      const oh = Number(digits.slice(0, 2));
      const om = Number(digits.slice(2, 4));
      if (oh > 23 || om > 59) return null;
      offsetMinutes = sign * (oh * 60 + om);
    }
    const ms = iso[7] ? Number(iso[7].slice(0, 3).padEnd(3, '0')) : 0;
    const utcMs = Date.UTC(y, m - 1, d, hh, mm, ss, ms) - offsetMinutes * 60_000;
    return instantToCalendarTime(new Date(utcMs), timeZone);
  }

  return null;
}

/**
 * Extracts a `YYYY-MM-DD` date key from a date-only string or ISO timestamp.
 * Date-only and offset-free values keep their validated calendar day; offset timestamps
 * project into `timeZone` (defaulting to the viewer's local IANA time zone).
 */
export function extractCalendarDateKey(
  raw: string | undefined | null,
  timeZone = resolveCalendarTimeZone(),
): string | null {
  return parseCalendarDateTime(raw, timeZone)?.day ?? null;
}

/** Returns today's `YYYY-MM-DD` date key in `timeZone` (default local). */
export function todayCalendarDateKey(
  now = new Date(),
  timeZone = resolveCalendarTimeZone(),
): string {
  return instantToCalendarTime(now, timeZone)?.day ?? now.toISOString().slice(0, 10);
}

/** Calendar day offset without time-zone drift (`"2026-12-31"` + 1 -> `"2027-01-01"`). */
export function addCalendarDays(dateKey: string, deltaDays: number): string {
  const m = DATE_ONLY_RE.exec(dateKey);
  if (!m) return dateKey;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

/**
 * Unifies cross-project scheduled items into sorted calendar events:
 * - non-archived task `dueDate`
 * - stage `targetDate`
 * - decision `dueDate`
 */
export function collectCalendarEvents(
  workspace: WorkspaceData,
  options: CollectCalendarOptions = {},
): CalendarEvent[] {
  const timeZone = options.timeZone ?? resolveCalendarTimeZone();
  const includeDone = options.includeDone ?? true;
  const includeSamples = options.includeSamples ?? true;
  const kindSet = options.kinds ? new Set<CalendarEventKind>(options.kinds) : null;
  const projectMap = new Map(
    workspace.projects
      .filter((p) => {
        if (options.projectId && p.id === options.projectId) return true;
        if (p.archivedAt) return false;
        if (!includeSamples && p.isSample) return false;
        return true;
      })
      .map((p) => [p.id, p]),
  );
  const events: CalendarEvent[] = [];

  if (!kindSet || kindSet.has('task')) {
    for (const item of workspace.items) {
      if (item.archivedAt) continue;
      if (options.projectId && item.projectId !== options.projectId) continue;
      const project = projectMap.get(item.projectId);
      if (!project) continue;
      const date = extractCalendarDateKey(item.dueDate, timeZone);
      if (!date) continue;
      const done = item.status === 'done';
      if (!includeDone && done) continue;
      events.push({
        id: `task:${item.id}`,
        entityId: item.id,
        kind: 'task',
        projectId: project.id,
        projectName: project.name,
        projectAccent: project.accent,
        title: item.title,
        date,
        status: item.status,
        done,
        ...(item.priority ? { priority: item.priority } : {}),
        ...(item.summary ? { summary: item.summary } : {}),
      });
    }
  }

  if (!kindSet || kindSet.has('stage')) {
    for (const stage of workspace.stages) {
      if (options.projectId && stage.projectId !== options.projectId) continue;
      const project = projectMap.get(stage.projectId);
      if (!project) continue;
      const date = extractCalendarDateKey(stage.targetDate, timeZone);
      if (!date) continue;
      const done = stage.status === 'done';
      if (!includeDone && done) continue;
      events.push({
        id: `stage:${stage.id}`,
        entityId: stage.id,
        kind: 'stage',
        projectId: project.id,
        projectName: project.name,
        projectAccent: project.accent,
        title: stage.title,
        date,
        status: stage.status,
        done,
        ...(stage.summary ? { summary: stage.summary } : {}),
      });
    }
  }

  if (!kindSet || kindSet.has('decision')) {
    for (const dec of workspace.decisions) {
      if (options.projectId && dec.projectId !== options.projectId) continue;
      const project = projectMap.get(dec.projectId);
      if (!project) continue;
      const date = extractCalendarDateKey(dec.dueDate, timeZone);
      if (!date) continue;
      const done = dec.status !== 'open';
      if (!includeDone && done) continue;
      events.push({
        id: `decision:${dec.id}`,
        entityId: dec.id,
        kind: 'decision',
        projectId: project.id,
        projectName: project.name,
        projectAccent: project.accent,
        title: dec.title,
        date,
        status: dec.status,
        done,
        ...(dec.context ? { summary: dec.context } : {}),
      });
    }
  }

  events.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.done !== b.done) return a.done ? 1 : -1;
    const kd = KIND_SORT_ORDER[a.kind] - KIND_SORT_ORDER[b.kind];
    if (kd !== 0) return kd;
    return a.title.localeCompare(b.title);
  });

  return events;
}

/** Escapes RFC 5545 TEXT property values (`\\`, `;`, `,`, and newlines). */
function escapeIcsText(raw: string): string {
  return raw
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function utf8CharBytes(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp <= 0x7f) return 1;
  if (cp <= 0x7ff) return 2;
  if (cp <= 0xffff) return 3;
  return 4;
}

/** Encodes a single Unicode codepoint into its UTF-8 byte values (runtime-independent). */
function codePointToUtf8Bytes(cp: number): number[] {
  if (cp <= 0x7f) return [cp];
  if (cp <= 0x7ff) return [0xc0 | (cp >> 6), 0x80 | (cp & 0x3f)];
  if (cp <= 0xffff) {
    return [0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)];
  }
  return [
    0xf0 | (cp >> 18),
    0x80 | ((cp >> 12) & 0x3f),
    0x80 | ((cp >> 6) & 0x3f),
    0x80 | (cp & 0x3f),
  ];
}

/**
 * Injective, deterministic, RFC 5545-safe UID segment encoder:
 * - `[A-Za-z0-9.-]` stay literal for readability
 * - `_` encodes as `__`
 * - Every other Unicode character encodes as `_<hex>` per UTF-8 byte
 * No two distinct strings can ever collide on the same UID.
 */
function encodeUidSegment(raw: string): string {
  let out = '';
  for (const ch of raw) {
    if (/^[A-Za-z0-9.-]$/.test(ch)) {
      out += ch;
    } else if (ch === '_') {
      out += '__';
    } else {
      const cp = ch.codePointAt(0) ?? 0;
      for (const b of codePointToUtf8Bytes(cp)) {
        out += `_${b.toString(16).padStart(2, '0')}`;
      }
    }
  }
  return out;
}

/** Folds a single iCalendar content line at <= 75 UTF-8 octets per RFC 5545 §3.1. */
function foldIcsLine(line: string): string {
  let totalBytes = 0;
  for (const ch of line) totalBytes += utf8CharBytes(ch);
  if (totalBytes <= 75) return line;
  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;
  const maxFirst = 75;
  const maxContinuation = 74; // leading space takes 1 octet
  let limit = maxFirst;
  for (const ch of line) {
    const chBytes = utf8CharBytes(ch);
    if (currentBytes + chBytes > limit && current.length > 0) {
      chunks.push(current);
      current = ch;
      currentBytes = chBytes;
      limit = maxContinuation;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks.join('\r\n ');
}

function formatIcsUtcStamp(date: Date): string {
  const iso = date.toISOString().replace(/[-:]/g, '');
  return `${iso.slice(0, 15)}Z`;
}

function formatIcsDateCompact(dateKey: string): string {
  return dateKey.replace(/-/g, '');
}

const KIND_LABELS: Record<CalendarEventKind, string> = {
  task: 'Task',
  stage: 'Stage target',
  decision: 'Decision',
};

/**
 * Generates an RFC 5545 compliant iCalendar (`.ics`) feed containing all-day `VEVENT`s
 * for the supplied Pharos calendar events.
 */
export function buildCalendarIcs(
  events: readonly CalendarEvent[],
  options: BuildCalendarIcsOptions = {},
): string {
  const calName = options.calendarName?.trim() || 'Pharos Calendar';
  const prodId = options.prodId?.trim() || '-//Pharos//Calendar//EN';
  const stamp = formatIcsUtcStamp(options.generatedAt ?? new Date());

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${escapeIcsText(prodId)}`,
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
  ];

  for (const ev of events) {
    const dtStart = formatIcsDateCompact(ev.date);
    const dtEnd = formatIcsDateCompact(addCalendarDays(ev.date, 1));
    const kindLabel = KIND_LABELS[ev.kind];
    const summaryText = `${ev.projectName}: ${ev.title}`;
    const descParts = [
      `Project: ${ev.projectName}`,
      `Type: ${kindLabel}`,
      `Status: ${ev.status}`,
      ...(ev.summary ? [ev.summary] : []),
    ];

    lines.push(
      'BEGIN:VEVENT',
      `UID:${ev.kind}-${encodeUidSegment(ev.entityId)}@pharos.local`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${dtStart}`,
      `DTEND;VALUE=DATE:${dtEnd}`,
      `SUMMARY:${escapeIcsText(summaryText)}`,
      `DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`,
      `CATEGORIES:${escapeIcsText(kindLabel)}`,
      'STATUS:CONFIRMED',
      'TRANSP:TRANSPARENT',
      'END:VEVENT',
    );
  }

  lines.push('END:VCALENDAR');
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}
