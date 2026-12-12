import { AlertTriangle, Calendar, CheckCircle2, Circle } from 'lucide-react';
import type { Item, ItemStatus } from '@pharos/schema';

/** A task's status in one short word. */
export const STATUS_WORD: Record<ItemStatus, string> = {
  done: 'Done',
  in_progress: 'In progress',
  open: 'Not started',
  blocked: 'Blocked',
};

export function statusTone(status: ItemStatus): { fg: string; soft: string } {
  if (status === 'done') return { fg: 'var(--ok)', soft: 'var(--ok-soft)' };
  if (status === 'blocked') return { fg: 'var(--danger)', soft: 'var(--danger-soft)' };
  if (status === 'in_progress') return { fg: 'var(--accent)', soft: 'var(--accent-soft)' };
  return { fg: 'var(--mute)', soft: 'var(--surface-2)' };
}

export function kindMeta(kind: Item['kind']) {
  if (kind === 'blocker')
    return {
      label: 'Blocker',
      fg: 'var(--danger)',
      soft: 'var(--danger-soft)',
      icon: AlertTriangle,
    };
  if (kind === 'deadline')
    return { label: 'Deadline', fg: 'var(--ink)', soft: 'var(--surface-2)', icon: Calendar };
  if (kind === 'milestone')
    return { label: 'Milestone', fg: 'var(--ok)', soft: 'var(--ok-soft)', icon: CheckCircle2 };
  return { label: 'Action', fg: 'var(--mute)', soft: 'var(--surface-2)', icon: Circle };
}
