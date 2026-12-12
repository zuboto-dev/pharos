import type { ReactNode } from 'react';

/**
 * Empty state: one short line and at most one button. Never repeats the heading above it.
 * No decorative icon: `icon` is accepted for older callers and not drawn.
 */
export function EmptyLine({
  text,
  action,
}: {
  icon?: ReactNode;
  text: string;
  action?: ReactNode;
}) {
  return (
    <div
      className="flex items-center gap-2.5 py-1.5 text-body"
      style={{ color: 'var(--mute)' }}
    >
      <span className="flex-1">{text}</span>
      {action}
    </div>
  );
}
