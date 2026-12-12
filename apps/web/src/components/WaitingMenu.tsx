import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CircleHelp, Inbox, MessageSquareText } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import type { Project } from '@pharos/schema';
import { DECISION_TONE, waitingCounts, waitingShortTooltip } from '../lib/counts';
import { findValue, waitingThings, type WaitingThing } from '../lib/mapPlaces';
import { useWorkspace } from '../state/workspace';
import { COMMENT_TONE } from './InboxRows';
import { WaitingCount } from './Marks';

const ROW =
  'flex h-ctl min-w-0 items-center gap-2 rounded-ctl px-2 text-body text-[var(--ink)] no-underline transition hover:bg-[var(--surface-2)]';

/** Where a waiting thing sits, as the list shows it: phase, then task (or report). */
export function placeText(thing: Pick<WaitingThing, 'phaseTitle' | 'thingTitle'>): string {
  return [thing.phaseTitle, thing.thingTitle].filter(Boolean).join(' · ');
}

/** The address that opens a waiting thing in the side panel and shows where it is on the map. */
export function waitingThingHref(
  thing: Pick<WaitingThing, 'find'>,
  projectId: string,
  /** This page's search, kept for a decision when already on the project page. */
  keepSearch = '',
): string {
  const roadmapPath = `/projects/${projectId}`;
  const next = new URLSearchParams(thing.find.kind === 'decision' ? keepSearch : '');
  if (thing.find.kind === 'decision') next.set('decision', thing.find.id);
  if (thing.find.kind === 'task') next.set('task', thing.find.id);
  next.set('find', findValue(thing.find));
  return `${roadmapPath}?${next.toString()}`;
}

/**
 * The project's orange number, at the right of the top bar: the same sign as in the sidebar. A click
 * lists what waits on the owner here, each with where it is; a row opens that thing in the
 * side panel and shows where it sits on the map.
 */
export function WaitingMenu({ project }: { project: Project }) {
  const { data } = useWorkspace();
  const { pathname, search } = useLocation();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const waiting = waitingCounts(data, project.id);
  if (waiting.total === 0) return null;

  const onMapPage = pathname === `/projects/${project.id}`;
  const inboxHref = `/inbox?project=${encodeURIComponent(project.id)}`;
  const tooltip = waitingShortTooltip(waiting);
  const things = waitingThings(data, project.id);

  const icon = (kind: WaitingThing['kind']) => {
    const Icon = kind === 'decision' ? CircleHelp : MessageSquareText;
    const color = kind === 'decision' ? DECISION_TONE.fg : COMMENT_TONE.fg;
    return <Icon className="h-3.5 w-3.5 shrink-0" style={{ color }} aria-hidden="true" />;
  };
  const rowTip = (thing: WaitingThing) =>
    thing.kind === 'decision' ? `Decision to answer: ${thing.title}` : thing.tip;

  const row = (key: string, to: string, iconNode: ReactNode, label: string, tip: string, place = '') => (
    <li key={key} role="none">
      <Link
        to={to}
        role="menuitem"
        data-waiting-row={key}
        title={place ? `${tip} · ${place}` : tip}
        onClick={() => setOpen(false)}
        className={ROW}
      >
        {iconNode}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {place && (
          <span
            data-waiting-place=""
            className="min-w-0 max-w-[50%] shrink truncate text-small"
            style={{ color: 'var(--mute)' }}
          >
            {place}
          </span>
        )}
      </Link>
    </li>
  );

  return (
    <div ref={rootRef} className="relative" data-waiting-menu={project.id}>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={tooltip}
        data-project-waiting={project.id}
        className="ph-icon-btn ghost px-1"
      >
        <WaitingCount count={waiting.total} title={tooltip} countKey={`waiting:${project.id}`} />
      </button>
      {open && (
        <ul
          role="menu"
          aria-label={tooltip}
          data-waiting-list={project.id}
          className="ph-panel ph-scroll absolute right-0 top-[calc(100%+6px)] z-30 max-h-80 w-[440px] overflow-y-auto p-1"
          style={{ boxShadow: 'var(--shadow-pop)' }}
        >
          {things.map((thing) =>
            row(
              thing.key,
              waitingThingHref(thing, project.id, onMapPage ? search : ''),
              icon(thing.kind),
              thing.title,
              rowTip(thing),
              placeText(thing),
            ),
          )}
          <li role="separator" className="mx-1 my-1 h-px" style={{ background: 'var(--line)' }} />
          {row(
            'inbox',
            inboxHref,
            <Inbox className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--mute)' }} aria-hidden="true" />,
            'Open in Inbox',
            'Open in Inbox, showing this project only',
          )}
        </ul>
      )}
    </div>
  );
}
