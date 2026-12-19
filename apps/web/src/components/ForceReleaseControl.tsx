import { useEffect, useRef, useState } from 'react';
import { Unlock } from 'lucide-react';
import { formatAgentClaimLabel, getClaimAgeInfo, type Item } from '@pharos/schema';
import { useOwnerActions } from '../state/ownerActions';
import { useWorkspace } from '../state/workspace';

const CLAIM_CLOCK_TICK_MS = 60_000;

/** Reactive wall-clock timestamp so claim ages and staleness update live while idle. */
export function useNowTick(intervalMs = CLAIM_CLOCK_TICK_MS): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const sync = () => setNowMs(Date.now());
    const timer = window.setInterval(sync, intervalMs);
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [intervalMs]);
  return nowMs;
}

interface CapturedClaim {
  id: string;
  claimedBy: string;
  claimedAt?: string;
}

/**
 * Shared 2-step owner Force Release control with optimistic claim identity pinning,
 * automatic invalidation if a different agent claims the task, window-level Escape
 * cancellation (before parent drawers close), and safe focus management.
 */
export function ForceReleaseControl({
  item,
  nowMs,
  ariaContext,
}: {
  item: Item;
  nowMs: number;
  ariaContext?: string;
}) {
  const { pushToast } = useWorkspace();
  const { forceReleaseClaim } = useOwnerActions();
  const [captured, setCaptured] = useState<CapturedClaim | null>(null);
  const [releasing, setReleasing] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef(false);

  const stale = Boolean(getClaimAgeInfo(item.claimedAt, nowMs)?.stale);

  // Auto-invalidate confirmation whenever task or claim identity changes
  useEffect(() => {
    if (!captured) return;
    if (
      captured.id !== item.id ||
      captured.claimedBy !== item.claimedBy ||
      captured.claimedAt !== item.claimedAt
    ) {
      setCaptured(null);
    }
  }, [captured, item.id, item.claimedBy, item.claimedAt]);

  // Focus safe Cancel button on open; restore focus to trigger on cancel
  useEffect(() => {
    if (captured) {
      cancelRef.current?.focus();
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        e.preventDefault();
        restoreFocusRef.current = true;
        setCaptured(null);
      };
      window.addEventListener('keydown', onKeyDown, true);
      return () => window.removeEventListener('keydown', onKeyDown, true);
    } else if (restoreFocusRef.current) {
      restoreFocusRef.current = false;
      triggerRef.current?.focus();
    }
    return undefined;
  }, [captured]);

  if (!item.claimedBy) return null;

  const claimDisplay = formatAgentClaimLabel(item.claimedBy);
  const confirmLabel = ariaContext
    ? `Force release ${claimDisplay}'s claim on ${ariaContext}`
    : `Force release ${claimDisplay}'s claim`;

  const handleConfirm = async () => {
    if (releasing || !captured) return;
    setReleasing(true);
    try {
      const res = await forceReleaseClaim(captured.id, {
        expectedClaimedBy: captured.claimedBy,
        ...(captured.claimedAt ? { expectedClaimedAt: captured.claimedAt } : {}),
      });
      if (res.outcome === 'released') {
        const releasedLabel = formatAgentClaimLabel(res.previousClaimedBy ?? captured.claimedBy);
        pushToast(`Released ${releasedLabel}'s claim`, 'info');
      } else if (res.outcome === 'already_released') {
        pushToast('Claim was already released', 'info');
      }
    } finally {
      setCaptured(null);
      setReleasing(false);
    }
  };

  if (captured) {
    return (
      <span className="inline-flex items-center gap-1">
        <button
          type="button"
          data-force-release-confirm={item.id}
          disabled={releasing}
          onClick={() => void handleConfirm()}
          className="h-ctl-sm cursor-pointer rounded-ctl px-2 text-small font-semibold"
          style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}
        >
          {releasing ? 'Releasing…' : 'Confirm release'}
        </button>
        <button
          ref={cancelRef}
          type="button"
          data-force-release-cancel={item.id}
          onClick={() => {
            restoreFocusRef.current = true;
            setCaptured(null);
          }}
          className="h-ctl-sm cursor-pointer rounded-ctl px-1.5 text-small"
          style={{ color: 'var(--mute)' }}
        >
          Cancel
        </button>
      </span>
    );
  }

  return (
    <button
      ref={triggerRef}
      type="button"
      data-force-release={item.id}
      onClick={() =>
        setCaptured({
          id: item.id,
          claimedBy: item.claimedBy!,
          ...(item.claimedAt ? { claimedAt: item.claimedAt } : {}),
        })
      }
      title={confirmLabel}
      aria-label={confirmLabel}
      className="inline-flex h-ctl-sm cursor-pointer items-center gap-1 rounded-ctl border px-2 text-small font-semibold transition hover:bg-[var(--surface-2)]"
      style={
        stale
          ? { borderColor: 'var(--warn)', color: 'var(--warn)', background: 'var(--warn-soft)' }
          : { borderColor: 'var(--line-strong)', color: 'var(--mute)' }
      }
    >
      <Unlock className="h-3 w-3" aria-hidden="true" />
      Force release
    </button>
  );
}
