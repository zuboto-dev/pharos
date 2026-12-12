/** Canonical Pharos lighthouse emblem (matches favicon.svg, landing site, and docs header). */
export function PharosMark({ className = 'h-4 w-4 shrink-0' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <rect x="12" y="3" width="8" height="6" fill="var(--accent)" />
      <path d="M13 11h6l2.5 19h-11z" fill="var(--ink)" />
      <path
        d="M22 4.5 31 1M22 7h9M22 9.5l9 3.5"
        fill="none"
        stroke="var(--accent)"
        strokeWidth="2"
        strokeLinecap="square"
      />
    </svg>
  );
}
