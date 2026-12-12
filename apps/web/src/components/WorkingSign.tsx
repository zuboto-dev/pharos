import clsx from 'clsx';

/**
 * One small family of working signs, used on every page:
 * - Spinner: inside the button or mark that was clicked.
 * - ThinBar: a 2px moving line along the top edge of the area that is loading.
 * Both are wordless; the words live only in aria-label for screen readers.
 * Both keep their space reserved by the caller, so nothing shifts when they appear.
 */
export function Spinner({ label = 'Working', className }: { label?: string; className?: string }) {
  return (
    <span
      role="status"
      aria-label={label}
      title={label}
      className={clsx(
        'inline-block h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-[1.5px]',
        className,
      )}
      style={{ borderColor: 'currentColor', borderTopColor: 'transparent', opacity: 0.8 }}
    />
  );
}

export function ThinBar({
  label = 'Loading',
  active = true,
}: {
  label?: string;
  active?: boolean;
}) {
  if (!active) return null;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-busy="true"
      title={label}
      className="ph-thinbar pointer-events-none absolute inset-x-0 top-0 z-30 h-[2px] overflow-hidden"
    >
      <span />
    </div>
  );
}
