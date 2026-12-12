import { formatShortDate } from '../lib/theme';

/** A date as plain text; red when a due date has passed. The tooltip says what the date means. */
export function DateChip({
  date,
  today,
  kind,
}: {
  date: string;
  today: string;
  kind: 'due' | 'asked' | 'written' | 'decided' | 'deferred' | 'declined';
}) {
  const past = kind === 'due' && date.slice(0, 10) < today.slice(0, 10);
  const label = formatShortDate(date);
  const tip =
    kind === 'asked'
      ? `Asked on ${label}`
      : kind === 'written'
        ? `Written on ${label}`
        : kind === 'decided'
        ? `Answered on ${label}`
        : kind === 'deferred'
          ? `Deferred on ${label}`
          : kind === 'declined'
            ? `Declined on ${label}`
            : past
        ? `Past due: answer was due ${label}`
        : `Answer by ${label}`;
  return (
    <span
      data-date-chip={past ? 'past' : kind}
      title={tip}
      aria-label={tip}
      className={`tabular inline-flex shrink-0 items-center text-small ${past ? 'font-semibold' : ''}`}
      style={{ color: past ? 'var(--danger)' : 'var(--mute)' }}
    >
      {label}
    </span>
  );
}
