import { useEffect, useState } from 'react';

export interface ProgressiveListState {
  shown: number;
  hasMore: boolean;
  remaining: number;
  expanded: boolean;
  showMore: () => void;
  showAll: () => void;
  showFewer: () => void;
}

/**
 * Progressive disclosure helper for long lists of accumulated items.
 * Resets cleanly when `resetKey` changes (e.g., switching topic, search query, or project).
 */
export function useProgressiveList(
  total: number,
  opts: { initial: number; step?: number; resetKey?: string; ensureMin?: number },
): ProgressiveListState {
  const step = opts.step ?? opts.initial;
  const ensureMin = opts.ensureMin ?? 0;
  const [limit, setLimit] = useState(opts.initial);

  // Reset user-expanded pagination only when the list scope/resetKey or base page size changes,
  // never when ensureMin changes (selecting/closing an item must not collapse revealed rows).
  useEffect(() => {
    setLimit(opts.initial);
  }, [opts.initial, opts.resetKey]);

  const effectiveLimit = Math.max(limit, ensureMin);
  const shown = Math.min(total, effectiveLimit);
  const remaining = Math.max(0, total - shown);
  const hasMore = remaining > 0;
  const expanded = total > opts.initial && shown > opts.initial;

  return {
    shown,
    hasMore,
    remaining,
    expanded,
    showMore: () => setLimit((n) => Math.max(n, opts.initial, ensureMin) + step),
    showAll: () => setLimit(total),
    showFewer: () => setLimit(opts.initial),
  };
}

/**
 * Compact Swiss footer strip for progressively disclosed lists.
 * Renders nothing when all items fit inside the initial cap.
 */
export function ShowMoreBar({
  sectionKey,
  shown,
  total,
  initial,
  step,
  noun,
  onMore,
  onAll,
  onFewer,
}: {
  sectionKey: string;
  shown: number;
  total: number;
  initial: number;
  step: number;
  noun: string;
  onMore: () => void;
  onAll: () => void;
  onFewer: () => void;
}) {
  if (total <= initial) return null;
  const remaining = Math.max(0, total - shown);
  const nextBatch = Math.min(step, remaining);

  return (
    <div
      data-list-more={sectionKey}
      className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t pt-2.5 text-small"
      style={{ borderColor: 'var(--line)', color: 'var(--mute)' }}
    >
      <span className="tabular">
        Showing {shown} of {total} {noun}
      </span>
      <div className="flex items-center gap-2">
        {remaining > 0 && (
          <>
            <button
              type="button"
              data-list-more-btn={sectionKey}
              onClick={onMore}
              className="cursor-pointer rounded-ctl border px-2.5 py-1 text-small font-semibold transition hover:border-[var(--ink)] hover:text-[var(--ink)]"
              style={{ borderColor: 'var(--line-control)', color: 'var(--ink)' }}
            >
              Show {nextBatch} more
            </button>
            {remaining > step && (
              <button
                type="button"
                data-list-show-all={sectionKey}
                onClick={onAll}
                className="cursor-pointer rounded-ctl px-2 py-1 text-small font-medium transition hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
                style={{ color: 'var(--mute)' }}
              >
                Show all ({total})
              </button>
            )}
          </>
        )}
        {shown > initial && (
          <button
            type="button"
            data-list-show-fewer={sectionKey}
            onClick={onFewer}
            className="cursor-pointer rounded-ctl px-2 py-1 text-small font-medium transition hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
            style={{ color: 'var(--mute)' }}
          >
            Show fewer
          </button>
        )}
      </div>
    </div>
  );
}
