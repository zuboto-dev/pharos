import { useEffect, useRef } from 'react';
import type { FrictionEventInput, FrictionRouteKind } from '@pharos/schema';

/** Threshold (ms) below which backing out of a newly opened view counts as a Quick Back / Report Bounce. */
export const QUICK_BACK_MS = 3000;
export const REPORT_BOUNCE_MS = 3000;
/** Minimum active session length (ms) before recording a check-in duration on tab hide/leave. */
export const MIN_CHECKIN_MS = 5000;
const MAX_DURATION_MS = 3_600_000;

/**
 * Maps any Pharos URL pathname to a coarse route category.
 * Strips all project IDs, document IDs, slugs, query parameters, and hashes (zero PII).
 */
export function classifyRouteKind(pathname: string): FrictionRouteKind {
  const clean = pathname.split('?')[0]?.split('#')[0]?.replace(/\/+$/, '') || '/';
  if (clean === '' || clean === '/') return 'portfolio';
  if (clean === '/inbox') return 'inbox';
  if (clean === '/guides') return 'guides';
  if (clean === '/settings') return 'settings';
  if (/^\/projects\/[^/]+\/docs\/[^/]+$/.test(clean)) return 'report';
  if (/^\/projects\/[^/]+\/docs$/.test(clean)) return 'library';
  if (/^\/projects\/[^/]+$/.test(clean)) return 'project';
  return 'other';
}

/**
 * Distinguishes true backward/lateral bounces from efficient forward drill-down:
 * - Forward drill-down (`inbox -> project|library|report`, `project -> library|report`,
 *   `library -> report`, `report -> report`) is the efficient path, NOT friction.
 * - Backing out quickly (`report -> library|project|portfolio|inbox`, `library -> project|portfolio|inbox`,
 *   `project -> portfolio|inbox|project`, `inbox -> portfolio`) in <3s indicates misleading scent.
 */
export function classifyRapidTransition(
  fromKind: FrictionRouteKind,
  toKind: FrictionRouteKind,
  dwellMs: number,
): 'report_bounce' | 'quick_back' | null {
  if (dwellMs < 0) return null;
  if (fromKind === 'report' && dwellMs < REPORT_BOUNCE_MS) {
    if (
      toKind === 'library' ||
      toKind === 'project' ||
      toKind === 'portfolio' ||
      toKind === 'inbox'
    ) {
      return 'report_bounce';
    }
    return null;
  }
  if (dwellMs >= QUICK_BACK_MS) return null;
  if (fromKind === 'library' && (toKind === 'project' || toKind === 'portfolio' || toKind === 'inbox')) {
    return 'quick_back';
  }
  if (fromKind === 'project' && (toKind === 'portfolio' || toKind === 'inbox' || toKind === 'project')) {
    return 'quick_back';
  }
  if (fromKind === 'inbox' && toKind === 'portfolio') {
    return 'quick_back';
  }
  return null;
}

/**
 * Fires a strictly zero-PII structural friction event to the local Pharos server.
 * Silently no-ops in offline/sample mode and never throws or blocks UI interactions.
 */
export function sendFrictionEvent(event: FrictionEventInput, enabled: boolean): void {
  if (!enabled || typeof fetch !== 'function') return;
  const payload: FrictionEventInput = {
    kind: event.kind,
    routeKind: event.routeKind,
    ...(event.fromRouteKind ? { fromRouteKind: event.fromRouteKind } : {}),
    ...(event.durationMs !== undefined
      ? { durationMs: Math.max(0, Math.min(MAX_DURATION_MS, Math.round(event.durationMs))) }
      : {}),
  };
  try {
    void fetch('/api/friction', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Never surface telemetry transport failures in the UI.
  }
}

/**
 * Passive zero-PII navigation observer mounted in AppShell:
 * - Records `report_bounce` when backing out of a report to library/portfolio/inbox in <3s.
 * - Records `quick_back` when bouncing back out of inbox/project/library in <3s (ignores fast forward drill-down).
 * - Records `checkin_complete` (millisecond dwell only) once per active stretch on hide/leave (>=5s).
 */
export function useRouteFrictionSignals(pathname: string, enabled: boolean): void {
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const visitRef = useRef<{ path: string; kind: FrictionRouteKind; enteredAt: number }>({
    path: pathname,
    kind: classifyRouteKind(pathname),
    enteredAt: Date.now(),
  });
  const sessionStartRef = useRef<number>(Date.now());

  useEffect(() => {
    const prev = visitRef.current;
    if (prev.path === pathname) return;
    const now = Date.now();
    const dwell = now - prev.enteredAt;
    const nextKind = classifyRouteKind(pathname);

    if (enabledRef.current) {
      const rapidKind = classifyRapidTransition(prev.kind, nextKind, dwell);
      if (rapidKind) {
        sendFrictionEvent(
          { kind: rapidKind, routeKind: nextKind, fromRouteKind: prev.kind, durationMs: dwell },
          true,
        );
      }
    }

    visitRef.current = { path: pathname, kind: nextKind, enteredAt: now };
  }, [pathname]);

  useEffect(() => {
    const recordCheckin = () => {
      if (!enabledRef.current) return;
      const now = Date.now();
      const durationMs = now - sessionStartRef.current;
      if (durationMs >= MIN_CHECKIN_MS) {
        // Advance start immediately so a visibility-hide followed by unmount never double-emits.
        sessionStartRef.current = now;
        sendFrictionEvent(
          { kind: 'checkin_complete', routeKind: visitRef.current.kind, durationMs },
          true,
        );
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        recordCheckin();
      } else if (document.visibilityState === 'visible') {
        sessionStartRef.current = Date.now();
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      recordCheckin();
    };
  }, []);
}
