import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router';

/** Every page's content sits in this one column, so the bar and the page share a left edge. */
export const PAGE_COLUMN = 'mx-auto w-full max-w-[1220px] px-4 sm:px-8';

/**
 * How each step of the path gives way when the bar is narrow, so the page's own name stays
 * readable and never runs under the buttons on the right. The steps stay in the page; only
 * their display changes.
 * - Under 640 px only the last step (this page) shows.
 * - With three steps or more, the first step (Portfolio, also in the sidebar) shows from 1280 px.
 * - Steps in the middle are capped in width until 1280 px. The project's name (the second step)
 *   is the one that shrinks; a short step after it (Library) keeps its width.
 */
export function crumbLayout(idx: number, count: number): { item: string; separator: string } {
  const last = idx === count - 1;
  const folds = count >= 3;
  const item = last
    ? 'flex min-w-0 items-center gap-1.5'
    : idx === 0
      ? `hidden shrink-0 items-center gap-1.5 ${folds ? 'xl:flex' : 'sm:flex'}`
      : `hidden ${idx === 1 ? 'min-w-0' : 'shrink-0'} max-w-28 items-center gap-1.5 sm:flex lg:max-w-40 xl:max-w-none`;
  // A separator shows only when the step before it shows
  const separator =
    idx === 1 && folds ? 'hidden xl:block' : last ? 'hidden sm:block' : 'block';
  return { item, separator };
}

export type Crumb = {
  label: string;
  /** Where the crumb leads; the last crumb (this page) has none. */
  to?: string;
  icon?: ReactNode;
  /** Tooltip, when the label alone does not say what the crumb is. */
  title?: string;
};

/**
 * The one top bar on every page: the same height, left edge, padding and bottom line.
 * Left: where you are, as Portfolio › project › topic › item, each step a link up. There is
 * no back arrow on any page; the steps of the path are the way back.
 * Right: the page's icon buttons, always in the same place.
 */
export function TopBar({
  crumbs,
  chips,
  actions,
  below,
}: {
  crumbs: Crumb[];
  /** Chips right after the last step (a report's status and date), in the shared chip style. */
  chips?: ReactNode;
  actions?: ReactNode;
  /** A strip that opens under the bar (a report's sources), outside the bar's fixed height. */
  below?: ReactNode;
}) {
  return (
    <header
      data-top-bar=""
      className="sticky top-0 z-20 border-b"
      style={{ background: 'var(--card)', borderColor: 'var(--line)' }}
    >
      <div data-top-bar-row="" className={`${PAGE_COLUMN} flex h-[52px] flex-nowrap items-center gap-3`}>
        <nav aria-label="Where you are" data-top-bar-crumbs="" className="min-w-0 flex-1">
          <ol className="m-0 flex min-w-0 flex-nowrap list-none items-center gap-1.5 p-0 text-body">
            {crumbs.map((crumb, idx) => {
              const last = idx === crumbs.length - 1;
              const layout = crumbLayout(idx, crumbs.length);
              const inner = (
                <>
                  {crumb.icon}
                  <span className="truncate">{crumb.label}</span>
                </>
              );
              return (
                <li key={`${idx}-${crumb.label}`} className={layout.item}>
                  {idx > 0 && (
                    <ChevronRight
                      data-crumb-separator=""
                      className={`h-3.5 w-3.5 shrink-0 ${layout.separator}`}
                      style={{ color: 'var(--faint)' }}
                      aria-hidden="true"
                    />
                  )}
                  {crumb.to && !last ? (
                    <Link
                      to={crumb.to}
                      title={crumb.title}
                      className="flex min-w-0 items-center gap-1.5 font-normal no-underline hover:underline"
                      style={{ color: 'var(--mute)' }}
                    >
                      {inner}
                    </Link>
                  ) : (
                    <span
                      aria-current={last ? 'page' : undefined}
                      title={crumb.title}
                      // The full name shows on hover even when cut short: a data attribute, so
                      // it never doubles a title another element (the report frame) carries
                      data-full-text={last && !crumb.title ? crumb.label : undefined}
                      className="ph-full-text flex min-w-0 items-center gap-1.5 font-semibold"
                      style={{ color: 'var(--ink)' }}
                    >
                      {inner}
                    </span>
                  )}
                  {/* Under 1280 px the section button joins the bar, so the chips give way to
                      the name; a hairline sets them apart from the name when they show */}
                  {last && chips && (
                    <span
                      data-top-bar-chips=""
                      className="ml-1.5 hidden shrink-0 items-center gap-2.5 border-l pl-3 xl:inline-flex"
                      style={{ borderColor: 'var(--line)' }}
                    >
                      {chips}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </nav>
        <div data-top-bar-actions="" className="ml-auto flex shrink-0 flex-nowrap items-center gap-1 sm:gap-1.5">
          {actions}
        </div>
      </div>
      {below}
    </header>
  );
}

/**
 * One style for every label beside a name: a project's category and status under the bar,
 * a report's certainty and date in the bar after its name. Plain words, no tinted box: a state
 * gets a small square mark in its colour before the word.
 */
export function Chip({
  children,
  fg = 'var(--mute)',
  title,
  kind,
  mark = true,
}: {
  children: ReactNode;
  fg?: string;
  /** Kept for callers; the label has no fill any more. */
  soft?: string;
  /** A state shows its small square mark unless this is false (a plain word). */
  mark?: boolean;
  title?: string;
  /** What the chip shows, for tests and the fixed order: kind, then state, then date. */
  kind: 'kind' | 'state' | 'date';
}) {
  return (
    <span
      data-title-chip={kind}
      title={title}
      className={`tabular inline-flex shrink-0 items-center gap-1 text-small whitespace-nowrap ${
        kind === 'state' && mark ? 'ph-status' : kind === 'state' ? 'font-semibold' : ''
      }`}
      style={{ color: fg }}
    >
      {children}
    </span>
  );
}

/**
 * The block under the bar on the project screens: icon, title, its chips,
 * one line, and tabs (the project page and the Library).
 */
export function PageTitle({
  icon,
  title,
  chips,
  beside,
  line,
  tabs,
}: {
  icon?: ReactNode;
  title: string;
  /** Chips in the fixed order: kind, then state, then date. */
  chips?: ReactNode;
  /** Something that opens from the title row, such as the project icon picker. */
  beside?: ReactNode;
  line?: string;
  tabs?: ReactNode;
}) {
  return (
    <div
      data-page-title=""
      className="border-b"
      style={{ background: 'var(--card)', borderColor: 'var(--ink)' }}
    >
      <div className={`${PAGE_COLUMN} pt-6`}>
        <div className="relative flex min-w-0 items-center gap-3">
          {icon}
          <h1 className="ph-title min-w-0 truncate">{title}</h1>
          {chips && <div className="flex shrink-0 items-center gap-3 pt-1">{chips}</div>}
          {beside}
        </div>
        {line && (
          <p
            data-page-title-line=""
            className="mt-1.5 max-w-[900px] truncate text-body"
            style={{ color: 'var(--mute)' }}
            title={line}
          >
            {line}
          </p>
        )}
        {tabs ? (
          <div className="mt-4 flex items-center gap-6">{tabs}</div>
        ) : (
          <div className="h-5" />
        )}
      </div>
    </div>
  );
}
