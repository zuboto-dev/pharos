import { ChevronRight } from 'lucide-react';

/**
 * The header of one group of projects: an arrow, the group name and a quiet count of its
 * projects. Clicking folds or unfolds the group; the same header is used in the sidebar and on
 * the Portfolio.
 */
export function GroupHeader({
  name,
  count,
  open,
  onToggle,
  className = '',
}: {
  name: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  className?: string;
}) {
  const what = `${count} ${count === 1 ? 'project' : 'projects'}`;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      data-group={name}
      title={`${open ? 'Fold' : 'Unfold'} ${name} · ${what}`}
      className={`flex w-full cursor-pointer items-center gap-1.5 rounded-ctl text-left transition hover:text-[var(--ink)] ${className}`}
      style={{ color: 'var(--mute)' }}
    >
      <ChevronRight
        className="h-3 w-3 shrink-0 transition-transform duration-150"
        style={{ transform: open ? 'rotate(90deg)' : 'none' }}
        aria-hidden="true"
      />
      <span className="truncate font-semibold">{name}</span>
      <span
        data-group-count={name}
        aria-label={what}
        className="tabular shrink-0 font-normal"
        style={{ color: 'var(--faint)' }}
      >
        {count}
      </span>
    </button>
  );
}
