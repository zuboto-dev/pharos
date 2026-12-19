import {
  formatAgentClaimLabel,
  isOrchestratorAgentIdentity,
  type AccentColor,
  type Certainty,
  type ProjectStatus,
} from '@pharos/schema';

/**
 * Projects carry no colour of their own: the icon keeps its shape and draws in grey, so
 * colour stays free for what waits on you. The saved accent is kept but not shown.
 */
export function projectDotColor(_accent: AccentColor): string {
  return 'var(--mute)';
}

export function statusMeta(status: ProjectStatus): {
  label: string;
  /** What the status means, for the tooltip and the Portfolio status legend. */
  hint: string;
  fg: string;
  soft: string;
} {
  switch (status) {
    case 'on_track':
      return { label: 'On Track', hint: 'Going as planned', fg: 'var(--ok)', soft: 'var(--ok-soft)' };
    case 'attention':
      return {
        label: 'Attention',
        hint: 'Something may slip; worth a look',
        fg: 'var(--ink)',
        soft: 'var(--surface-2)',
      };
    case 'at_risk':
      return {
        label: 'At Risk',
        hint: 'Likely to miss a cutoff',
        fg: 'var(--danger)',
        soft: 'var(--danger-soft)',
      };
    case 'completed':
      return { label: 'Complete', hint: 'Finished', fg: 'var(--mute)', soft: 'var(--surface-2)' };
    case 'paused':
      return { label: 'Paused', hint: 'On hold for now', fg: 'var(--mute)', soft: 'var(--surface-2)' };
  }
}

export function certaintyMeta(certainty: Certainty): {
  label: string;
  /** What the mark means, for the tooltip. */
  hint: string;
  fg: string;
  soft: string;
} {
  switch (certainty) {
    case 'confirmed':
      return {
        label: 'Confirmed',
        hint: 'Confirmed: checked and settled',
        fg: 'var(--ok)',
        soft: 'var(--ok-soft)',
      };
    case 'sourced':
      return {
        label: 'Sourced',
        hint: 'Sourced: taken from a cited source, not yet confirmed',
        fg: 'var(--mute)',
        soft: 'var(--surface-2)',
      };
    case 'draft':
      return {
        label: 'Draft',
        hint: 'Draft: not checked yet',
        fg: 'var(--ink)',
        soft: 'var(--surface-2)',
      };
  }
}

export function formatShortDate(iso?: string): string {
  if (!iso) return '—';
  const date = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export function formatDeadlineCountdown(daysUntil: number): {
  label: string;
  urgent: boolean;
} {
  if (daysUntil < 0) return { label: `${Math.abs(daysUntil)}d overdue`, urgent: true };
  if (daysUntil === 0) return { label: 'Today', urgent: true };
  if (daysUntil <= 5) return { label: `${daysUntil}d`, urgent: true };
  return { label: `${daysUntil}d`, urgent: false };
}

export function formatClaimTime(iso?: string): string {
  if (!iso) return 'recently';
  if (iso.length === 10) return formatShortDate(iso);
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function formatRelativeTime(iso: string, nowMs = Date.now()): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.max(0, Math.round((nowMs - ts) / 1000));
  if (diffSec < 45) return 'just now';
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return formatShortDate(iso);
}

export function formatCommentAuthor(author: string): string {
  if (author === 'owner') return 'You';
  return isOrchestratorAgentIdentity(author) ? formatAgentClaimLabel(author) : author;
}
