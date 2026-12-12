import { useEffect, useRef } from 'react';
import type { FrictionEventInput, FrictionRouteKind } from '@pharos/schema';

/** Threshold (ms) below which leaving a newly opened view counts as a Quick Back / Report Bounce. */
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
 * - Records `report_bounce` when a user leaves a report in under 3 seconds.
 * - Records `quick_back` when a user bounces out of inbox/project/library in under 3 seconds.
 * - Records `checkin_complete` (millisecond dwell only) when hiding/leaving after >= 5 seconds.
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

    if (enabledRef.current && dwell >= 0) {
      if (prev.kind === 'report' && dwell < REPORT_BOUNCE_MS) {
        sendFrictionEvent(
          { kind: 'report_bounce', routeKind: nextKind, fromRouteKind: 'report', durationMs: dwell },
          true,
        );
      } else if (
        (prev.kind === 'project' || prev.kind === 'library' || prev.kind === 'inbox') &&
        dwell < QUICK_BACK_MS
      ) {
        sendFrictionEvent(
          { kind: 'quick_back', routeKind: nextKind, fromRouteKind: prev.kind, durationMs: dwell },
          true,
        );
      }
    }

    visitRef.current = { path: pathname, kind: nextKind, enteredAt: now };
  }, [pathname]);

  useEffect(() => {
    const recordCheckin = () => {
      if (!enabledRef.current) return;
      const durationMs = Date.now() - sessionStartRef.current;
      if (durationMs >= MIN_CHECKIN_MS) {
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
