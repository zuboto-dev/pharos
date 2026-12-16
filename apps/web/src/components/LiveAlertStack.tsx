import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router';
import {
  alertStackPositionClasses,
  showBrowserNotification,
  useAlertPrefs,
  type LiveAlert,
  type LiveAlertKind,
} from '../lib/liveAlerts';
import { useWorkspace } from '../state/workspace';

function alertAccent(kind: LiveAlertKind): string {
  if (kind === 'decision') return 'var(--warn)';
  if (kind === 'milestone') return 'var(--ok)';
  return 'var(--accent)';
}

function LiveAlertCard({
  alert,
  onOpen,
  onDismiss,
}: {
  alert: LiveAlert;
  onOpen: (alert: LiveAlert) => void;
  onDismiss: (id: string) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const remainingRef = useRef(alert.durationMs);
  const startedAtRef = useRef<number | null>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (paused) return;
    const wait = Math.max(0, remainingRef.current);
    startedAtRef.current = Date.now();
    const timer = window.setTimeout(() => {
      onDismissRef.current(alert.id);
    }, wait);
    return () => {
      window.clearTimeout(timer);
      if (startedAtRef.current !== null) {
        remainingRef.current = Math.max(0, remainingRef.current - (Date.now() - startedAtRef.current));
        startedAtRef.current = null;
      }
    };
  }, [alert.id, paused]);

  const accent = alertAccent(alert.kind);
  const actionLabel = alert.projectName
    ? `${alert.eyebrow} in ${alert.projectName}: ${alert.title}`
    : `${alert.eyebrow}: ${alert.title}`;

  return (
    <div
      data-live-alert={alert.kind}
      data-live-alert-id={alert.id}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setFocused(false);
        }
      }}
      className="ph-pop pointer-events-auto flex w-full items-start gap-2 rounded-box border p-2.5"
      style={{
        background: 'var(--card)',
        borderColor: 'var(--line-strong)',
      }}
    >
      <button
        type="button"
        onClick={() => onOpen(alert)}
        title={actionLabel}
        aria-label={actionLabel}
        data-live-alert-open=""
        className="min-w-0 flex-1 cursor-pointer rounded-ctl text-left transition hover:text-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      >
        <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
          <span className="ph-status shrink-0" style={{ color: accent }}>
            {alert.eyebrow}
          </span>
          {alert.projectName && (
            <span className="min-w-0 truncate text-small" style={{ color: 'var(--faint)' }}>
              · {alert.projectName}
            </span>
          )}
        </div>
        <div
          className="mt-0.5 truncate text-body font-semibold"
          style={{ color: 'var(--ink)' }}
        >
          {alert.title}
        </div>
        {alert.detail && (
          <div className="mt-0.5 truncate text-small" style={{ color: 'var(--mute)' }}>
            {alert.detail}
          </div>
        )}
      </button>

      <button
        type="button"
        onClick={() => onDismiss(alert.id)}
        title="Dismiss notification"
        aria-label="Dismiss notification"
        data-live-alert-dismiss=""
        className="ph-icon-btn w-ctl-sm shrink-0 px-0"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * Calm bottom-left on-screen alert cards for live agent activity (new/updated reports,
 * decisions waiting on the owner, completed milestones, and owner-addressed notes).
 * Layered at z-30 (above page content and TopBar, below z-40 right-side drawers) so
 * alerts never cover drawer action buttons at any viewport width.
 */
export function LiveAlertStack({ sidebarPinned = false }: { sidebarPinned?: boolean }) {
  const { liveAlerts, previewAlert, dismissLiveAlert, dismissPreviewAlert, clearLiveAlerts } =
    useWorkspace();
  const prefs = useAlertPrefs();
  const navigate = useNavigate();
  const location = useLocation();
  const currentRoute = `${location.pathname}${location.search}`;
  const currentRouteWithHash = `${location.pathname}${location.search}${location.hash}`;
  const prevRouteRef = useRef(currentRouteWithHash);
  const notifiedBrowserIdsRef = useRef(new Set<string>());

  // Bridge newly arrived alerts to optional native Browser Notifications when tab is hidden
  useEffect(() => {
    if (!prefs.browserEnabled) return;
    for (const alert of liveAlerts) {
      if (notifiedBrowserIdsRef.current.has(alert.id)) continue;
      notifiedBrowserIdsRef.current.add(alert.id);
      if (notifiedBrowserIdsRef.current.size > 120) {
        const oldest = notifiedBrowserIdsRef.current.values().next().value;
        if (oldest) notifiedBrowserIdsRef.current.delete(oldest);
      }
      showBrowserNotification(alert, (href) => {
        dismissLiveAlert(alert.id);
        navigate(href);
      });
    }
  }, [dismissLiveAlert, liveAlerts, navigate, prefs.browserEnabled]);

  // If on-screen alerts are muted, clear queued cards and any active preview
  useEffect(() => {
    if (!prefs.screenEnabled && (liveAlerts.length > 0 || previewAlert !== null)) {
      clearLiveAlerts();
    }
  }, [clearLiveAlerts, liveAlerts.length, prefs.screenEnabled, previewAlert]);

  // Dismiss any alert once the owner navigates directly to its destination, and clear previews on route change
  useEffect(() => {
    if (prevRouteRef.current === currentRouteWithHash) return;
    prevRouteRef.current = currentRouteWithHash;
    if (previewAlert) dismissPreviewAlert();
    for (const alert of liveAlerts) {
      const alertPathOnly = alert.href.split('#')[0];
      if (alert.href === currentRouteWithHash || alertPathOnly === currentRoute) {
        dismissLiveAlert(alert.id);
      }
    }
  }, [
    currentRoute,
    currentRouteWithHash,
    dismissLiveAlert,
    dismissPreviewAlert,
    liveAlerts,
    previewAlert,
  ]);

  const visibleAlerts = prefs.screenEnabled
    ? previewAlert
      ? [...liveAlerts, previewAlert]
      : liveAlerts
    : [];

  // Keep the polite live region permanently mounted (empty when idle) so screen readers
  // always announce the very first incoming alert reliably.
  return (
    <section
      role="region"
      aria-label="Live notifications"
      aria-live="polite"
      aria-atomic="false"
      data-live-alert-stack={visibleAlerts.length > 0 ? 'open' : 'empty'}
      data-live-alert-position={prefs.position}
      className={`pointer-events-none fixed z-30 flex w-72 flex-col gap-2 sm:w-80 ${alertStackPositionClasses(
        prefs.position,
        sidebarPinned,
      )}`}
      style={{
        maxWidth: sidebarPinned ? 'calc(100vw - 17.5rem)' : 'calc(100vw - 5.5rem)',
      }}
    >
      {visibleAlerts.map((alert) => {
        const isPreview = previewAlert !== null && alert.id === previewAlert.id;
        return (
          <LiveAlertCard
            key={alert.id}
            alert={alert}
            onOpen={(a) => {
              if (isPreview || !a.href) {
                dismissPreviewAlert();
                return;
              }
              dismissLiveAlert(a.id);
              navigate(a.href);
            }}
            onDismiss={isPreview ? dismissPreviewAlert : dismissLiveAlert}
          />
        );
      })}
    </section>
  );
}
