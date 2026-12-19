import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import {
  CalendarDays,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Download,
  Flag,
  Globe,
  Link2,
} from 'lucide-react';
import { Link } from 'react-router';
import {
  addCalendarDays,
  buildCalendarIcs,
  collectCalendarEvents,
  resolveCalendarTimeZone,
  todayCalendarDateKey,
  type CalendarEvent,
  type CalendarEventKind,
} from '@pharos/schema';
import { decisionHref, taskHref } from '../components/ConnectedStrip';
import { EmptyLine } from '../components/EmptyLine';
import { MorePage, MoreSection } from '../components/MorePage';
import { usePluginPrefs } from '../lib/plugins';
import { useWorkspace } from '../state/workspace';

type CalendarViewMode = 'agenda' | 'month';
type KindFilter = 'all' | CalendarEventKind;

interface MonthCell {
  dateKey: string;
  dayNumber: number;
  inMonth: boolean;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const CLOCK_TICK_MS = 60_000;

const KIND_LABEL: Record<CalendarEventKind, string> = {
  task: 'Task',
  stage: 'Stage target',
  decision: 'Decision',
};

function parseYmd(dateKey: string): { year: number; month: number; day: number } {
  const [y, m, d] = dateKey.split('-').map(Number);
  return { year: y || 2026, month: m || 1, day: d || 1 };
}

function toYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function daysInUtcMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const dt = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1 };
}

function buildMonthGrid(year: number, month: number): MonthCell[] {
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const daysInMonth = daysInUtcMonth(year, month);
  const totalCells = Math.ceil((firstDow + daysInMonth) / 7) * 7;
  const cells: MonthCell[] = [];

  for (let i = 0; i < totalCells; i += 1) {
    const dt = new Date(Date.UTC(year, month - 1, 1 - firstDow + i));
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth() + 1;
    const d = dt.getUTCDate();
    cells.push({
      dateKey: toYmd(y, m, d),
      dayNumber: d,
      inMonth: y === year && m === month,
    });
  }
  return cells;
}

function formatMonthTitle(year: number, month: number): string {
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  });
}

function formatCalendarDay(dateKey: string, includeYear = false): string {
  const { year, month, day } = parseYmd(dateKey);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(includeYear ? { year: 'numeric' } : {}),
  });
}

function eventHref(ev: CalendarEvent): string {
  if (ev.kind === 'task') return taskHref({ id: ev.entityId, projectId: ev.projectId });
  if (ev.kind === 'decision') return decisionHref({ id: ev.entityId, projectId: ev.projectId });
  return `/projects/${encodeURIComponent(ev.projectId)}`;
}

function EventKindIcon({ kind }: { kind: CalendarEventKind }) {
  if (kind === 'decision') return <CircleHelp className="h-3.5 w-3.5" aria-hidden="true" />;
  if (kind === 'stage') return <Flag className="h-3.5 w-3.5" aria-hidden="true" />;
  return <CheckSquare className="h-3.5 w-3.5" aria-hidden="true" />;
}

function eventTone(ev: CalendarEvent, today: string): string {
  if (ev.done) return 'var(--faint)';
  if (ev.date < today) return 'var(--danger)';
  if (ev.kind === 'decision') return 'var(--warn)';
  if (ev.date === today) return 'var(--accent)';
  return 'var(--ink)';
}

function statusText(ev: CalendarEvent): string {
  return ev.status.replace(/_/g, ' ');
}

/** Reactive clock + local IANA timezone so Calendar advances cleanly across midnight & travel. */
function useCalendarClock(): { timeZone: string; today: string } {
  const readNow = () => {
    const tz = resolveCalendarTimeZone();
    return { timeZone: tz, today: todayCalendarDateKey(new Date(), tz) };
  };
  const [clock, setClock] = useState(readNow);

  useEffect(() => {
    const sync = () => {
      const next = readNow();
      setClock((prev) =>
        prev.timeZone === next.timeZone && prev.today === next.today ? prev : next,
      );
    };
    const timer = window.setInterval(sync, CLOCK_TICK_MS);
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);

  return clock;
}

/**
 * Cross-project Calendar plugin: unifies task due dates, stage targets, and open decisions
 * in the viewer's local IANA time zone with Agenda + Month views and RFC 5545 `.ics` export.
 */
export function CalendarPage() {
  const { data, connectionMode, demoSandbox, samplesHidden, pushToast, updateUiPreferences } =
    useWorkspace();
  const pluginPrefs = usePluginPrefs();
  const { timeZone, today } = useCalendarClock();
  const todayParts = useMemo(() => parseYmd(today), [today]);

  const [viewMode, setViewMode] = useState<CalendarViewMode>('agenda');
  const [projectFilter, setProjectFilter] = useState<string>('');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [showDone, setShowDone] = useState<boolean>(false);
  const [monthCursor, setMonthCursor] = useState<{ year: number; month: number }>(() => ({
    year: todayParts.year,
    month: todayParts.month,
  }));
  const [selectedDay, setSelectedDay] = useState<string>(today);

  const activeProjects = useMemo(
    () => data.projects.filter((p) => !p.archivedAt),
    [data.projects],
  );
  const events = useMemo(
    () =>
      collectCalendarEvents(data, {
        projectId: projectFilter || undefined,
        includeDone: showDone,
        kinds: kindFilter === 'all' ? undefined : [kindFilter],
        timeZone,
      }),
    [data, projectFilter, showDone, kindFilter, timeZone],
  );

  const groupedAgenda = useMemo(() => {
    const overdue: CalendarEvent[] = [];
    const dueToday: CalendarEvent[] = [];
    const upcoming: CalendarEvent[] = [];
    const completed: CalendarEvent[] = [];
    for (const ev of events) {
      if (ev.done) completed.push(ev);
      else if (ev.date < today) overdue.push(ev);
      else if (ev.date === today) dueToday.push(ev);
      else upcoming.push(ev);
    }
    return { overdue, dueToday, upcoming, completed };
  }, [events, today]);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const ev of events) {
      const list = map.get(ev.date) ?? [];
      list.push(ev);
      map.set(ev.date, list);
    }
    return map;
  }, [events]);

  const monthCells = useMemo(
    () => buildMonthGrid(monthCursor.year, monthCursor.month),
    [monthCursor.year, monthCursor.month],
  );

  const monthPrefix = `${String(monthCursor.year).padStart(4, '0')}-${String(monthCursor.month).padStart(2, '0')}-`;
  const monthEventCount = useMemo(
    () => events.filter((ev) => ev.date.startsWith(monthPrefix)).length,
    [events, monthPrefix],
  );

  const selectedDayEvents = eventsByDay.get(selectedDay) ?? [];

  if (!pluginPrefs.calendar) {
    return (
      <MorePage title="Calendar">
        <div
          data-plugin-disabled="calendar"
          className="ph-panel flex flex-wrap items-center justify-between gap-4 px-5 py-4"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2 text-lead font-semibold" style={{ color: 'var(--ink)' }}>
              <CalendarDays className="h-4 w-4" style={{ color: 'var(--mute)' }} aria-hidden="true" />
              Calendar plugin is turned off
            </div>
            <p className="text-body" style={{ color: 'var(--mute)' }}>
              Turn on the optional Calendar plugin to view task due dates, stage targets, and
              decisions across all projects in your local time zone ({timeZone}), with one-click{' '}
              <code>.ics</code> export.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              data-plugin-enable="calendar"
              onClick={() => {
                void updateUiPreferences(
                  { plugins: { calendar: true } },
                  {
                    onLocalApplied: (localPersisted) => {
                      pushToast(
                        localPersisted
                          ? 'Calendar plugin enabled'
                          : 'Calendar enabled for this session (storage unavailable)',
                        localPersisted ? 'ok' : 'info',
                      );
                    },
                  },
                );
              }}
              className="ph-press inline-flex h-ctl cursor-pointer items-center gap-1.5 rounded-ctl px-3 text-body font-semibold hover:opacity-90"
              style={{ background: 'var(--ink)', color: 'var(--bg)' }}
            >
              Enable Calendar
            </button>
            <Link
              to="/settings"
              className="inline-flex h-ctl items-center rounded-ctl border px-3 text-body font-semibold no-underline transition hover:bg-[var(--surface-2)]"
              style={{ borderColor: 'var(--line-strong)', color: 'var(--ink)' }}
            >
              Settings
            </Link>
          </div>
        </div>
      </MorePage>
    );
  }

  const activeProject = projectFilter ? data.projects.find((p) => p.id === projectFilter) : null;
  const calendarName = activeProject ? `Pharos — ${activeProject.name}` : 'Pharos Calendar';

  const handleDownloadIcs = () => {
    try {
      const ics = buildCalendarIcs(events, { calendarName });
      const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = activeProject
        ? `pharos-${activeProject.id.replace(/[^A-Za-z0-9_-]/g, '')}.ics`
        : 'pharos-calendar.ics';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      pushToast('Exported .ics calendar', 'ok');
    } catch {
      pushToast('Could not export .ics file', 'info');
    }
  };

  const buildFeedUrl = () => {
    const params = new URLSearchParams();
    if (projectFilter) params.set('projectId', projectFilter);
    if (showDone) params.set('includeDone', '1');
    if (samplesHidden) params.set('includeSamples', '0');
    if (kindFilter !== 'all') params.set('kinds', kindFilter);
    params.set('tz', timeZone);
    const qs = params.toString();
    return `${window.location.origin}/api/calendar.ics${qs ? `?${qs}` : ''}`;
  };

  const handleCopyFeedUrl = () => {
    const url = buildFeedUrl();
    if (!navigator.clipboard?.writeText) {
      pushToast('Clipboard unavailable — use Export .ics instead', 'info');
      return;
    }
    void navigator.clipboard
      .writeText(url)
      .then(() => pushToast('Copied .ics feed link', 'ok'))
      .catch(() => pushToast('Could not copy feed link', 'info'));
  };

  const jumpToDate = (dateKey: string) => {
    const parts = parseYmd(dateKey);
    setMonthCursor({ year: parts.year, month: parts.month });
    setSelectedDay(dateKey);
  };

  const stepMonth = (delta: number) => {
    const next = shiftMonth(monthCursor.year, monthCursor.month, delta);
    const selDay = parseYmd(selectedDay).day;
    const clampedDay = Math.min(selDay, daysInUtcMonth(next.year, next.month));
    setMonthCursor(next);
    setSelectedDay(toYmd(next.year, next.month, clampedDay));
  };

  const onMonthDayKeyDown = (e: KeyboardEvent<HTMLButtonElement>, dateKey: string) => {
    let delta = 0;
    if (e.key === 'ArrowLeft') delta = -1;
    else if (e.key === 'ArrowRight') delta = 1;
    else if (e.key === 'ArrowUp') delta = -7;
    else if (e.key === 'ArrowDown') delta = 7;
    else return;
    e.preventDefault();
    const targetKey = addCalendarDays(dateKey, delta);
    jumpToDate(targetKey);
    window.requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>(`[data-calendar-day="${targetKey}"]`)?.focus();
    });
  };

  const renderEventRow = (ev: CalendarEvent, showDate = true) => {
    const tone = eventTone(ev, today);
    const isOverdue = !ev.done && ev.date < today;
    const isToday = !ev.done && ev.date === today;
    return (
      <div
        key={ev.id}
        data-calendar-event={ev.id}
        className="flex min-h-11 items-center gap-3 py-1.5 text-body"
      >
        {showDate && (
          <span
            className="tabular w-28 shrink-0 text-small font-semibold"
            style={{ color: isOverdue ? 'var(--danger)' : isToday ? 'var(--accent)' : 'var(--mute)' }}
            title={ev.date}
          >
            {formatCalendarDay(ev.date)}
          </span>
        )}
        <span
          className="grid w-5 shrink-0 place-items-center"
          style={{ color: tone }}
          title={KIND_LABEL[ev.kind]}
        >
          <EventKindIcon kind={ev.kind} />
        </span>
        <Link
          to={eventHref(ev)}
          title={ev.summary ?? `${ev.projectName} · ${KIND_LABEL[ev.kind]}`}
          className={`min-w-0 flex-1 truncate font-semibold no-underline hover:underline ${
            ev.done ? 'line-through' : ''
          }`}
          style={{ color: ev.done ? 'var(--mute)' : 'var(--ink)' }}
        >
          {ev.title}
        </Link>
        <span className="hidden w-40 shrink-0 truncate text-small md:inline" style={{ color: 'var(--mute)' }}>
          {ev.projectName}
        </span>
        <span
          className="w-24 shrink-0 text-right text-small"
          style={{ color: ev.done ? 'var(--faint)' : tone }}
        >
          {KIND_LABEL[ev.kind]} · {statusText(ev)}
        </span>
      </div>
    );
  };

  return (
    <MorePage
      title="Calendar"
      count={events.length}
      countTitle={`${events.length} scheduled ${events.length === 1 ? 'item' : 'items'}`}
    >
      <div
        data-calendar-controls=""
        className="flex flex-wrap items-center justify-between gap-3 border-b pb-4"
        style={{ borderColor: 'var(--line)' }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Calendar view"
            className="inline-flex rounded-ctl border p-0.5"
            style={{ borderColor: 'var(--line-strong)', background: 'var(--surface-2)' }}
          >
            {(['agenda', 'month'] as const).map((mode) => {
              const active = viewMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  data-calendar-view={mode}
                  aria-pressed={active}
                  onClick={() => setViewMode(mode)}
                  className="h-ctl-sm cursor-pointer rounded-ctl px-3 text-small font-semibold transition"
                  style={
                    active
                      ? { background: 'var(--card)', color: 'var(--ink)' }
                      : { background: 'transparent', color: 'var(--mute)' }
                  }
                >
                  {mode === 'agenda' ? 'Agenda' : 'Month'}
                </button>
              );
            })}
          </div>

          <select
            aria-label="Filter by project"
            data-calendar-filter-project=""
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
            className="h-ctl rounded-ctl border px-2 text-body"
            style={{
              borderColor: 'var(--line-control)',
              background: 'var(--card)',
              color: 'var(--ink)',
            }}
          >
            <option value="">All projects</option>
            {activeProjects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by type"
            data-calendar-filter-kind=""
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value as KindFilter)}
            className="h-ctl rounded-ctl border px-2 text-body"
            style={{
              borderColor: 'var(--line-control)',
              background: 'var(--card)',
              color: 'var(--ink)',
            }}
          >
            <option value="all">All types</option>
            <option value="task">Tasks</option>
            <option value="stage">Stage targets</option>
            <option value="decision">Decisions</option>
          </select>

          <label
            className="inline-flex h-ctl cursor-pointer items-center gap-1.5 rounded-ctl border px-2.5 text-small font-semibold select-none"
            style={{
              borderColor: showDone ? 'var(--line-strong)' : 'var(--line)',
              background: showDone ? 'var(--surface-2)' : 'transparent',
              color: showDone ? 'var(--ink)' : 'var(--mute)',
            }}
          >
            <input
              type="checkbox"
              data-calendar-show-done=""
              checked={showDone}
              onChange={(e) => setShowDone(e.target.checked)}
              className="h-3.5 w-3.5 cursor-pointer"
            />
            Show completed
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            data-calendar-tz=""
            title={`Local time zone: ${timeZone}`}
            className="inline-flex h-ctl-sm items-center gap-1.5 rounded-ctl px-2 text-small"
            style={{ color: 'var(--mute)', background: 'var(--surface-2)' }}
          >
            <Globe className="h-3.5 w-3.5" aria-hidden="true" />
            {timeZone}
          </span>
          <button
            type="button"
            data-calendar-export-ics=""
            onClick={handleDownloadIcs}
            title="Download filtered events as an iCalendar (.ics) file"
            className="ph-press inline-flex h-ctl cursor-pointer items-center gap-1.5 rounded-ctl border px-3 text-small font-semibold transition hover:bg-[var(--surface-2)]"
            style={{ borderColor: 'var(--line-strong)', color: 'var(--ink)' }}
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Export .ics
          </button>
          {connectionMode === 'server' && !demoSandbox && (
            <button
              type="button"
              data-calendar-copy-feed=""
              onClick={handleCopyFeedUrl}
              title="Copy authenticated /api/calendar.ics feed URL"
              aria-label="Copy .ics feed link"
              className="ph-icon-btn"
            >
              <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {viewMode === 'agenda' ? (
        <div data-calendar-agenda="" className="space-y-8">
          {events.length === 0 && <EmptyLine text="No scheduled dates match the current filter" />}

          {groupedAgenda.overdue.length > 0 && (
            <MoreSection
              title="Overdue"
              side={
                <span className="tabular text-small font-semibold" style={{ color: 'var(--danger)' }}>
                  {groupedAgenda.overdue.length}
                </span>
              }
            >
              {groupedAgenda.overdue.map((ev) => renderEventRow(ev))}
            </MoreSection>
          )}

          {groupedAgenda.dueToday.length > 0 && (
            <MoreSection
              title="Today"
              side={
                <span className="tabular text-small font-semibold" style={{ color: 'var(--accent)' }}>
                  {groupedAgenda.dueToday.length}
                </span>
              }
            >
              {groupedAgenda.dueToday.map((ev) => renderEventRow(ev))}
            </MoreSection>
          )}

          {groupedAgenda.upcoming.length > 0 && (
            <MoreSection
              title="Upcoming"
              side={
                <span className="tabular text-small font-normal" style={{ color: 'var(--mute)' }}>
                  {groupedAgenda.upcoming.length}
                </span>
              }
            >
              {groupedAgenda.upcoming.map((ev) => renderEventRow(ev))}
            </MoreSection>
          )}

          {groupedAgenda.completed.length > 0 && (
            <MoreSection
              title="Completed"
              side={
                <span className="tabular text-small font-normal" style={{ color: 'var(--mute)' }}>
                  {groupedAgenda.completed.length}
                </span>
              }
            >
              {groupedAgenda.completed.map((ev) => renderEventRow(ev))}
            </MoreSection>
          )}
        </div>
      ) : (
        <div data-calendar-month="" className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Previous month"
                data-calendar-prev-month=""
                onClick={() => stepMonth(-1)}
                className="ph-icon-btn"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <h2
                data-calendar-month-label=""
                className="ph-heading min-w-36 text-center text-lead"
              >
                {formatMonthTitle(monthCursor.year, monthCursor.month)}
              </h2>
              <button
                type="button"
                aria-label="Next month"
                data-calendar-next-month=""
                onClick={() => stepMonth(1)}
                className="ph-icon-btn"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                data-calendar-today=""
                onClick={() => jumpToDate(today)}
                className="h-ctl-sm cursor-pointer rounded-ctl border px-2.5 text-small font-semibold transition hover:bg-[var(--surface-2)]"
                style={{ borderColor: 'var(--line-strong)', color: 'var(--ink)' }}
              >
                Today
              </button>
            </div>
            {monthEventCount === 0 && events.length > 0 && (
              <button
                type="button"
                data-calendar-jump-next=""
                onClick={() => {
                  const next = events.find((ev) => ev.date >= today) ?? events[0]!;
                  jumpToDate(next.date);
                }}
                className="cursor-pointer text-small font-semibold hover:underline"
                style={{ color: 'var(--accent)' }}
              >
                Jump to {formatCalendarDay((events.find((ev) => ev.date >= today) ?? events[0]!).date, true)}
              </button>
            )}
          </div>

          <div
            className="grid grid-cols-7 border-t border-l"
            style={{ borderColor: 'var(--line)' }}
          >
            {WEEKDAYS.map((dayName) => (
              <div
                key={dayName}
                className="border-r border-b px-2 py-1.5 text-small font-semibold"
                style={{
                  borderColor: 'var(--line)',
                  background: 'var(--surface-2)',
                  color: 'var(--mute)',
                }}
              >
                {dayName}
              </div>
            ))}
            {monthCells.map((cell) => {
              const dayEvents = eventsByDay.get(cell.dateKey) ?? [];
              const isToday = cell.dateKey === today;
              const isSelected = cell.dateKey === selectedDay;
              const fullDateLabel = formatCalendarDay(cell.dateKey, true);
              const countLabel =
                dayEvents.length === 0
                  ? 'no scheduled items'
                  : `${dayEvents.length} scheduled ${dayEvents.length === 1 ? 'item' : 'items'}`;
              return (
                <button
                  key={cell.dateKey}
                  type="button"
                  data-calendar-day={cell.dateKey}
                  aria-label={`${fullDateLabel} — ${countLabel}`}
                  aria-pressed={isSelected}
                  aria-current={isToday ? 'date' : undefined}
                  onClick={() => setSelectedDay(cell.dateKey)}
                  onKeyDown={(e) => onMonthDayKeyDown(e, cell.dateKey)}
                  className="flex min-h-24 cursor-pointer flex-col items-stretch gap-1 border-r border-b p-1.5 text-left transition hover:bg-[var(--surface-2)]"
                  style={{
                    borderColor: 'var(--line)',
                    background: isSelected ? 'var(--surface-2)' : 'var(--card)',
                    boxShadow: isSelected ? 'inset 0 0 0 1px var(--accent)' : undefined,
                  }}
                >
                  <div className="flex items-center justify-between">
                    <span
                      className={`tabular text-small ${isToday ? 'font-bold' : 'font-semibold'}`}
                      style={{
                        color: isToday
                          ? 'var(--accent)'
                          : cell.inMonth
                            ? 'var(--ink)'
                            : 'var(--faint)',
                      }}
                    >
                      {cell.dayNumber}
                    </span>
                    {dayEvents.length > 0 && (
                      <span className="tabular text-small" style={{ color: 'var(--mute)' }}>
                        {dayEvents.length}
                      </span>
                    )}
                  </div>
                  <div className="space-y-0.5">
                    {dayEvents.slice(0, 3).map((ev) => (
                      <div
                        key={ev.id}
                        title={`${ev.projectName}: ${ev.title}`}
                        className={`truncate text-small ${ev.done ? 'line-through' : ''}`}
                        style={{ color: eventTone(ev, today) }}
                      >
                        {ev.title}
                      </div>
                    ))}
                    {dayEvents.length > 3 && (
                      <div className="tabular text-small" style={{ color: 'var(--mute)' }}>
                        +{dayEvents.length - 3} more
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          <MoreSection
            title={formatCalendarDay(selectedDay, true)}
            side={
              <span className="tabular text-small font-normal" style={{ color: 'var(--mute)' }}>
                {selectedDayEvents.length}
              </span>
            }
          >
            {selectedDayEvents.length === 0 ? (
              <EmptyLine text="Nothing scheduled on this day" />
            ) : (
              selectedDayEvents.map((ev) => renderEventRow(ev, false))
            )}
          </MoreSection>
        </div>
      )}
    </MorePage>
  );
}
