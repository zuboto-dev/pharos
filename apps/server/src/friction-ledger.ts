import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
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
const SNAPSHOT_MAX_ATTEMPTS = 3;

interface RawFrictionRow {
  id: number;
  kind: string;
  route_kind: string;
  from_route_kind: string | null;
  duration_ms: number | null;
  created_at: string;
}

interface FileFingerprint {
  exists: boolean;
  ino: number;
  size: number;
  mtimeMs: number;
}

function statFileStrict(filePath: string): FileFingerprint {
  try {
    const st = statSync(filePath);
    if (!st.isFile()) {
      throw new Error(`Expected a regular file at ${filePath}`);
    }
    return { exists: true, ino: st.ino, size: st.size, mtimeMs: st.mtimeMs };
  } catch (err) {
    if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
      return { exists: false, ino: 0, size: 0, mtimeMs: 0 };
    }
    throw err;
  }
}

function sameFingerprint(a: FileFingerprint, b: FileFingerprint): boolean {
  return a.exists === b.exists && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

function removeTempDirWithRetry(tempDir: string): void {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      rmSync(tempDir, { recursive: true, force: true });
      return;
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr && existsSync(tempDir)) {
    process.stderr.write(
      `[pharos] warning: failed to remove temporary read-only snapshot directory ${tempDir}: ${
        lastErr instanceof Error ? lastErr.message : String(lastErr)
      }\n`,
    );
  }
}

function medianInt(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return Math.round(sorted[mid]!);
  return Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

function buildFrictionSummary(rows: readonly RawFrictionRow[], windowDays: number, now: Date): FrictionSummary {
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

/**
 * Opens an existing SQLite database strictly read-only WITHOUT ever creating or touching
 * `-wal` or `-shm` side files in the source directory:
 * - Resolves symlinks via `realpathSync` first so WAL sidecars beside the real target are found.
 * - Verifies `(db, wal)` fingerprint stability across reads/copies (with bounded retries) so
 *   concurrent checkpoints or WAL creation never produce mixed database/WAL generations.
 * - When no active `-wal` exists, reads via `file://...?mode=ro&immutable=1` (zero side files).
 * - When an active `-wal` exists, copies only `db` + `-wal` (never stale `-shm`) into a private
 *   temp directory where SQLite reconstructs WAL index state cleanly, then cleans up with retries.
 */
export function withReadOnlySqliteNoSideFiles<T>(
  dbPath: string,
  fn: (db: DatabaseSync) => T,
): T {
  const canonicalPath = realpathSync(resolve(dbPath));
  const walPath = `${canonicalPath}-wal`;

  for (let attempt = 0; attempt < SNAPSHOT_MAX_ATTEMPTS; attempt += 1) {
    const dbBefore = statFileStrict(canonicalPath);
    if (!dbBefore.exists) {
      throw new Error(`SQLite database not found: ${dbPath}`);
    }
    const walBefore = statFileStrict(walPath);

    if (!walBefore.exists || walBefore.size === 0) {
      const uri = `${pathToFileURL(canonicalPath).href}?mode=ro&immutable=1`;
      const db = new DatabaseSync(uri, { readOnly: true });
      let result: T;
      try {
        result = fn(db);
      } finally {
        try {
          db.close();
        } catch {
          // Ignore close failure
        }
      }
      // Re-verify neither DB nor WAL changed while reading in immutable mode
      const dbAfter = statFileStrict(canonicalPath);
      const walAfter = statFileStrict(walPath);
      if (sameFingerprint(dbBefore, dbAfter) && sameFingerprint(walBefore, walAfter)) {
        return result;
      }
      continue;
    }

    const tempDir = mkdtempSync(join(tmpdir(), 'pharos-sqlite-ro-'));
    const tempDbPath = join(tempDir, basename(canonicalPath));
    let db: DatabaseSync | null = null;
    try {
      copyFileSync(canonicalPath, tempDbPath);
      // Copy WAL only (never `-shm`): SQLite reconstructs private WAL index cleanly in tempDir
      try {
        copyFileSync(walPath, `${tempDbPath}-wal`);
      } catch (err) {
        if ((err as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') throw err;
      }

      const dbAfterCopy = statFileStrict(canonicalPath);
      const walAfterCopy = statFileStrict(walPath);
      if (!sameFingerprint(dbBefore, dbAfterCopy) || !sameFingerprint(walBefore, walAfterCopy)) {
        continue;
      }

      db = new DatabaseSync(tempDbPath, { readOnly: true });
      return fn(db);
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close failure
      }
      removeTempDirWithRetry(tempDir);
    }
  }

  throw new Error(
    `Could not capture a consistent read-only SQLite snapshot of ${basename(canonicalPath)} after ${SNAPSHOT_MAX_ATTEMPTS} attempts (database actively checkpointing).`,
  );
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
    const untilIso = now.toISOString();

    const rows = this.db
      .prepare(
        `SELECT id, kind, route_kind, from_route_kind, duration_ms, created_at
         FROM friction_events
         WHERE created_at >= ? AND created_at <= ?
         ORDER BY created_at ASC, id ASC`,
      )
      .all(sinceIso, untilIso) as unknown as RawFrictionRow[];

    return buildFrictionSummary(rows, windowDays, now);
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }
}

export type FrictionReadOnlyResult =
  | { state: 'missing'; summary: null }
  | { state: 'ok'; summary: FrictionSummary | null }
  | { state: 'error'; summary: null; error: string };

/**
 * Strictly read-only diagnostic reader distinguishing missing files (`ENOENT`) from
 * permission, corruption, or snapshot-consistency errors.
 */
export function inspectFrictionDbReadOnly(
  dbPath: string,
  days = 7,
  now = new Date(),
): FrictionReadOnlyResult {
  try {
    const fp = statFileStrict(dbPath);
    if (!fp.exists) return { state: 'missing', summary: null };
  } catch (err) {
    return {
      state: 'error',
      summary: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  try {
    const summary = withReadOnlySqliteNoSideFiles(dbPath, (db) => {
      const hasTable = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'friction_events'")
        .get();
      if (!hasTable) return null;

      const windowDays = Math.max(1, Math.min(RETENTION_DAYS, Math.floor(days || 7)));
      const sinceIso = new Date(now.getTime() - windowDays * MS_PER_DAY).toISOString();
      const untilIso = now.toISOString();

      const rows = db
        .prepare(
          `SELECT id, kind, route_kind, from_route_kind, duration_ms, created_at
           FROM friction_events
           WHERE created_at >= ? AND created_at <= ?
           ORDER BY created_at ASC, id ASC`,
        )
        .all(sinceIso, untilIso) as unknown as RawFrictionRow[];

      return buildFrictionSummary(rows, windowDays, now);
    });
    return { state: 'ok', summary };
  } catch (err) {
    return {
      state: 'error',
      summary: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Strictly read-only summary reader for `friction.db`: never creates directories,
 * never enables WAL mode, never creates tables, and never creates `-wal`/`-shm` side files
 * in the workspace directory. Returns `null` when missing, empty, or unreadable.
 */
export function summarizeFrictionDbReadOnly(
  dbPath: string,
  days = 7,
  now = new Date(),
): FrictionSummary | null {
  const res = inspectFrictionDbReadOnly(dbPath, days, now);
  return res.state === 'ok' ? res.summary : null;
}

export type { FrictionRouteKind };
