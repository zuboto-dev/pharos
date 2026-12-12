import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  FRICTION_EVENT_KINDS,
  FrictionEventInputSchema,
  type FrictionDayBucket,
  type FrictionEventInput,
  type FrictionEventKind,
  type FrictionEventRecord,
  type FrictionRouteKind,
  type FrictionSummary,
} from '@pharos/schema';

const RETENTION_DAYS = 30;
const MS_PER_DAY = 86_400_000;

interface RawFrictionRow {
  id: number;
  kind: string;
  route_kind: string;
  from_route_kind: string | null;
  duration_ms: number | null;
  created_at: string;
}

function medianInt(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return Math.round(sorted[mid]!);
  return Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

/**
 * Strictly local, zero-PII SQLite sidecar ledger (`<homeDir>/friction.db`) for the
 * observational M4 daily-use gate.
 *
 * Privacy & architecture boundaries:
 * - Lives alongside `pharos.db` without adding tables to the 9-table workspace DB.
 * - Accepts only strict enum event kinds, coarse route kinds, and bounded millisecond timings.
 * - Never stores keystrokes, search queries, project/document titles or IDs, URLs, or prose.
 * - Auto-prunes rows older than 30 days and is never exposed to MCP tools.
 */
export class LocalFrictionLedger {
  readonly dbPath: string;
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS friction_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        route_kind TEXT NOT NULL,
        from_route_kind TEXT,
        duration_ms INTEGER,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_friction_events_created_at
        ON friction_events(created_at);
    `);
  }

  record(rawInput: FrictionEventInput, now = new Date()): FrictionEventRecord {
    const input = FrictionEventInputSchema.parse(rawInput);
    const createdAt = now.toISOString();
    const cutoffIso = new Date(now.getTime() - RETENTION_DAYS * MS_PER_DAY).toISOString();

    this.db.prepare('DELETE FROM friction_events WHERE created_at < ?').run(cutoffIso);
    const result = this.db
      .prepare(
        `INSERT INTO friction_events (kind, route_kind, from_route_kind, duration_ms, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        input.kind,
        input.routeKind,
        input.fromRouteKind ?? null,
        input.durationMs ?? null,
        createdAt,
      );

    return {
      id: Number(result.lastInsertRowid),
      kind: input.kind,
      routeKind: input.routeKind,
      ...(input.fromRouteKind ? { fromRouteKind: input.fromRouteKind } : {}),
      ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
      createdAt,
    };
  }

  summarize(days = 7, now = new Date()): FrictionSummary {
    const windowDays = Math.max(1, Math.min(RETENTION_DAYS, Math.floor(days || 7)));
    const sinceIso = new Date(now.getTime() - windowDays * MS_PER_DAY).toISOString();

    const rows = this.db
      .prepare(
        `SELECT id, kind, route_kind, from_route_kind, duration_ms, created_at
         FROM friction_events
         WHERE created_at >= ?
         ORDER BY created_at ASC, id ASC`,
      )
      .all(sinceIso) as unknown as RawFrictionRow[];

    const countsByKind = Object.fromEntries(
      FRICTION_EVENT_KINDS.map((k) => [k, 0]),
    ) as Record<FrictionEventKind, number>;

    const checkinDurations: number[] = [];
    const byDayMap = new Map<string, FrictionDayBucket>();

    for (const row of rows) {
      const kind = row.kind as FrictionEventKind;
      if (!Object.prototype.hasOwnProperty.call(countsByKind, kind)) continue;
      countsByKind[kind] += 1;

      if (kind === 'checkin_complete' && typeof row.duration_ms === 'number') {
        checkinDurations.push(row.duration_ms);
      }

      const date = row.created_at.slice(0, 10);
      let bucket = byDayMap.get(date);
      if (!bucket) {
        bucket = {
          date,
          total: 0,
          quickBacks: 0,
          reportBounces: 0,
          findboxOpens: 0,
          findboxCopies: 0,
          findboxAbandons: 0,
          checkins: 0,
        };
        byDayMap.set(date, bucket);
      }
      bucket.total += 1;
      if (kind === 'quick_back') bucket.quickBacks += 1;
      else if (kind === 'report_bounce') bucket.reportBounces += 1;
      else if (kind === 'findbox_open') bucket.findboxOpens += 1;
      else if (kind === 'findbox_copy') bucket.findboxCopies += 1;
      else if (kind === 'findbox_abandon') bucket.findboxAbandons += 1;
      else if (kind === 'checkin_complete') bucket.checkins += 1;
    }

    const findboxDenominator =
      countsByKind.findbox_open + countsByKind.findbox_copy + countsByKind.findbox_abandon;
    const findboxAbandonRate =
      findboxDenominator > 0
        ? Math.round((countsByKind.findbox_abandon / findboxDenominator) * 1000) / 1000
        : null;

    return {
      windowDays,
      generatedAt: now.toISOString(),
      totalEvents: rows.length,
      countsByKind,
      medianCheckinMs: medianInt(checkinDurations),
      findboxAbandonRate,
      byDay: [...byDayMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    };
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }
}

/**
 * Strictly read-only summary reader for `friction.db`: never creates directories,
 * never enables WAL mode, never creates tables, and never writes a single byte.
 * Returns `null` when the file is empty or does not yet contain `friction_events`.
 */
export function summarizeFrictionDbReadOnly(
  dbPath: string,
  days = 7,
  now = new Date(),
): FrictionSummary | null {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const hasTable = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'friction_events'")
      .get();
    if (!hasTable) return null;

    const windowDays = Math.max(1, Math.min(RETENTION_DAYS, Math.floor(days || 7)));
    const sinceIso = new Date(now.getTime() - windowDays * MS_PER_DAY).toISOString();

    const rows = db
      .prepare(
        `SELECT id, kind, route_kind, from_route_kind, duration_ms, created_at
         FROM friction_events
         WHERE created_at >= ?
         ORDER BY created_at ASC, id ASC`,
      )
      .all(sinceIso) as unknown as RawFrictionRow[];

    const countsByKind = Object.fromEntries(
      FRICTION_EVENT_KINDS.map((k) => [k, 0]),
    ) as Record<FrictionEventKind, number>;

    const checkinDurations: number[] = [];
    const byDayMap = new Map<string, FrictionDayBucket>();

    for (const row of rows) {
      const kind = row.kind as FrictionEventKind;
      if (!Object.prototype.hasOwnProperty.call(countsByKind, kind)) continue;
      countsByKind[kind] += 1;

      if (kind === 'checkin_complete' && typeof row.duration_ms === 'number') {
        checkinDurations.push(row.duration_ms);
      }

      const date = row.created_at.slice(0, 10);
      let bucket = byDayMap.get(date);
      if (!bucket) {
        bucket = {
          date,
          total: 0,
          quickBacks: 0,
          reportBounces: 0,
          findboxOpens: 0,
          findboxCopies: 0,
          findboxAbandons: 0,
          checkins: 0,
        };
        byDayMap.set(date, bucket);
      }
      bucket.total += 1;
      if (kind === 'quick_back') bucket.quickBacks += 1;
      else if (kind === 'report_bounce') bucket.reportBounces += 1;
      else if (kind === 'findbox_open') bucket.findboxOpens += 1;
      else if (kind === 'findbox_copy') bucket.findboxCopies += 1;
      else if (kind === 'findbox_abandon') bucket.findboxAbandons += 1;
      else if (kind === 'checkin_complete') bucket.checkins += 1;
    }

    const findboxDenominator =
      countsByKind.findbox_open + countsByKind.findbox_copy + countsByKind.findbox_abandon;
    const findboxAbandonRate =
      findboxDenominator > 0
        ? Math.round((countsByKind.findbox_abandon / findboxDenominator) * 1000) / 1000
        : null;

    return {
      windowDays,
      generatedAt: now.toISOString(),
      totalEvents: rows.length,
      countsByKind,
      medianCheckinMs: medianInt(checkinDurations),
      findboxAbandonRate,
      byDay: [...byDayMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close failure
    }
  }
}

export type { FrictionRouteKind };
