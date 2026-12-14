import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { CircleHelp, Copy, FileText, Folder, Hash, ListChecks, ListFilter, Paperclip, Search, X } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router';
import { SearchWorkspaceResponseSchema, type SearchResult } from '@pharos/schema';
import { DECISION_TONE } from '../lib/counts';
import { classifyRouteKind, sendFrictionEvent } from '../lib/frictionSignals';
import {
  FINDER_KINDS,
  buildFinderIndex,
  finderKindToServerKind,
  highlightParts,
  mergeServerSearchHits,
  queryWords,
  readRecent,
  referenceLink,
  referenceText,
  searchFinder,
  startGroups,
  takeChipWord,
  waitingKeys,
  type FinderEntry,
  type FinderFilters,
  type FinderKind,
} from '../lib/finder';
import { formatShortDate, statusMeta } from '../lib/theme';
import { useWorkspace } from '../state/workspace';
import { copyToClipboard } from './CopyReferenceButton';
import { Picker, type PickerOption } from './Picker';

/** Every result row is this tall (h-12), so the list draws only the rows in view. */
export const FINDER_ROW_H = 48;
/** The list's height (max-h-80) when the page cannot measure it. */
const LIST_H = 320;
const OVERSCAN = 6;

export const KIND_ICON: Record<FinderKind, typeof ListChecks> = {
  project: Folder,
  task: ListChecks,
  decision: CircleHelp,
  report: FileText,
  section: Hash,
  file: Paperclip,
};

const KIND_WORD: Record<FinderKind, string> = Object.fromEntries(
  FINDER_KINDS.map((k) => [k.kind, k.word]),
) as Record<FinderKind, string>;

/** What is open on the page when the search opens. */
export interface FindContext {
  projectId?: string;
  /** Finder keys of what is open now, the most specific first. */
  onScreen?: string[];
}

/** The colour of a row's status word. */
function statusColor(e: FinderEntry, data: ReturnType<typeof useWorkspace>['data']): string {
  if (e.kind === 'project') {
    const p = data.projects.find((x) => x.id === e.id);
    return p && !p.archivedAt ? statusMeta(p.status).fg : 'var(--faint)';
  }
  if (e.kind === 'task') {
    if (e.statusWord === 'done') return 'var(--ok)';
    if (e.statusWord === 'blocked') return 'var(--danger)';
    if (e.statusWord === 'in progress') return 'var(--accent)';
    return 'var(--mute)';
  }
  if (e.kind === 'decision') return e.state === 'open' ? DECISION_TONE.fg : 'var(--ok)';
  return 'var(--faint)';
}

function Highlighted({ text, words }: { text: string; words: readonly string[] }) {
  return (
    <>
      {highlightParts(text, words).map((part, idx) =>
        part.hit ? (
          <mark
            key={idx}
            data-hit=""
            style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
          >
            {part.text}
          </mark>
        ) : (
          <span key={idx}>{part.text}</span>
        ),
      )}
    </>
  );
}

function ResultRow({
  entry,
  words,
  active,
  onOpen,
  onCopy,
  onHover,
  id,
}: {
  entry: FinderEntry;
  words: readonly string[];
  active: boolean;
  onOpen?: () => void;
  onCopy?: () => void;
  onHover?: () => void;
  id?: string;
}) {
  const { data } = useWorkspace();
  const Icon = KIND_ICON[entry.kind];
  const pathText = entry.path.join(' › ');
  const hint = 'Click or Enter opens it · Copy icon or Shift+Enter copies its reference';
  return (
    <div
      role="presentation"
      onMouseMove={onHover}
      className="group flex h-12 items-center gap-1 rounded-ctl px-2.5"
      style={{ background: active ? 'var(--surface-2)' : 'transparent', opacity: entry.archived ? 0.55 : undefined }}
    >
      <div
        id={id}
        role="option"
        aria-selected={active}
        data-finder-row={entry.key}
        data-archived={entry.archived ? '' : undefined}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onOpen}
        title={`${KIND_WORD[entry.kind]}${entry.archived ? ' (archived)' : ''}: ${entry.title}\n${pathText}\n${hint}`}
        className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2.5"
      >
        <Icon className="h-4 w-4 shrink-0" style={{ color: 'var(--mute)' }} aria-label={KIND_WORD[entry.kind]} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-medium" style={{ color: 'var(--ink)' }}>
            <Highlighted text={entry.title} words={words} />
          </span>
          <span className="block truncate text-small" style={{ color: 'var(--faint)' }} data-finder-path="">
            <Highlighted text={pathText} words={words} />
            {entry.snippet && (
              <>
                {' · '}
                <span style={{ color: 'var(--mute)' }} data-finder-snippet="">
                  <Highlighted text={entry.snippet} words={words} />
                </span>
              </>
            )}
          </span>
        </span>
        <span className="shrink-0 text-small font-semibold" style={{ color: statusColor(entry, data) }}>
          {entry.statusWord}
        </span>
        <span className="tabular w-12 shrink-0 text-right text-small" style={{ color: 'var(--faint)' }}>
          {formatShortDate(entry.date)}
        </span>
      </div>
      {onCopy && (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          data-finder-copy={entry.key}
          data-copy-icon="copy"
          title="Copy reference (Shift+Enter or ⌘C)"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onCopy}
          className={`ph-icon-btn ghost shrink-0 ${active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}
        >
          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

type Row = { type: 'head'; label: string } | { type: 'entry'; entry: FinderEntry };

/** The result list: only the rows in view are drawn, however many match. */
function ResultList({
  rows,
  words,
  active,
  listId,
  onOpen,
  onCopy,
  onActive,
  resetKey,
}: {
  /** Changes when the words or chips change: the list goes back to the top. */
  resetKey: string;
  rows: Row[];
  words: readonly string[];
  active: number;
  listId: string;
  onOpen: (entry: FinderEntry) => void;
  onCopy: (entry: FinderEntry) => void;
  onActive: (rowIndex: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const height = ref.current?.clientHeight || LIST_H;
  const first = Math.max(0, Math.floor(scrollTop / FINDER_ROW_H) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((scrollTop + height) / FINDER_ROW_H) + OVERSCAN);

  // Keep the chosen row in view while the arrows move it
  useEffect(() => {
    const el = ref.current;
    if (!el || active < 0) return;
    const top = active * FINDER_ROW_H;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + FINDER_ROW_H > el.scrollTop + (el.clientHeight || LIST_H))
      el.scrollTop = top + FINDER_ROW_H - (el.clientHeight || LIST_H);
    setScrollTop(el.scrollTop);
  }, [active]);

  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
    setScrollTop(0);
  }, [resetKey]);

  if (rows.length === 0) {
    return (
      <div
        className="grid h-24 place-items-center"
        data-finder-empty=""
        title="Nothing matches"
        aria-label="Nothing matches"
        role="status"
      >
        <Search className="h-5 w-5" style={{ color: 'var(--faint)' }} aria-hidden="true" />
      </div>
    );
  }

  return (
    <div
      ref={ref}
      id={listId}
      role="listbox"
      aria-label="Results"
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      className="ph-scroll relative max-h-80 overflow-y-auto px-2"
      data-finder-list=""
      data-finder-count={rows.filter((r) => r.type === 'entry').length}
    >
      <div className="relative" style={{ height: rows.length * FINDER_ROW_H }}>
        {rows.slice(first, last).map((row, k) => {
          const idx = first + k;
          return (
            <div
              key={row.type === 'head' ? `h:${row.label}` : row.entry.key}
              className="absolute inset-x-0"
              style={{ top: idx * FINDER_ROW_H }}
            >
              {row.type === 'head' ? (
                <div
                  className="flex h-12 items-end px-2.5 pb-1.5 text-small font-semibold"
                  style={{ color: 'var(--faint)' }}
                  data-finder-group=""
                  role="presentation"
                >
                  {row.label}
                </div>
              ) : (
                <ResultRow
                  id={`${listId}-${idx}`}
                  entry={row.entry}
                  words={words}
                  active={idx === active}
                  onOpen={() => onOpen(row.entry)}
                  onCopy={() => onCopy(row.entry)}
                  onHover={() => idx !== active && onActive(idx)}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Chip({ children, onRemove, label }: { children: ReactNode; onRemove: () => void; label: string }) {
  return (
    <span
      className="inline-flex h-6 shrink-0 items-center gap-1 rounded-ctl pl-2 pr-1 text-small font-semibold"
      style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
      data-finder-chip=""
    >
      {children}
      <button
        type="button"
        onClick={onRemove}
        title={`Remove filter: ${label}`}
        aria-label={`Remove filter: ${label}`}
        className="grid h-4 w-4 cursor-pointer place-items-center rounded-ctl hover:bg-[var(--card)]"
      >
        <X className="h-3 w-3" aria-hidden="true" />
      </button>
    </span>
  );
}

/** The small menu behind the filter icon: kind, state, this week and project. */
function FilterMenu({
  filters,
  setFilters,
  projectOptions,
  onClose,
}: {
  filters: FinderFilters;
  setFilters: (f: FinderFilters) => void;
  projectOptions: PickerOption[];
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [onClose]);
  const toggle = (on: boolean) =>
    on
      ? { background: 'var(--accent-soft)', color: 'var(--accent)', borderColor: 'var(--accent)' }
      : { background: 'var(--card)', color: 'var(--mute)', borderColor: 'var(--line)' };
  const btn = 'inline-flex h-ctl-sm cursor-pointer items-center gap-1.5 rounded-ctl border px-2 text-small font-semibold';
  return (
    <div
      ref={ref}
      role="group"
      aria-label="Filters"
      data-finder-filters=""
      className="ph-panel absolute right-0 top-full z-10 mt-1.5 w-80 space-y-2.5 p-3 shadow-lg"
    >
      <div className="flex flex-wrap gap-1.5">
        {FINDER_KINDS.map(({ kind, word }) => {
          const Icon = KIND_ICON[kind];
          const on = filters.kind === kind;
          return (
            <button
              key={kind}
              type="button"
              aria-pressed={on}
              onClick={() => setFilters({ ...filters, kind: on ? undefined : kind })}
              className={btn}
              style={toggle(on)}
            >
              <Icon className="h-3 w-3" aria-hidden="true" />
              {word}
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {(['open', 'done'] as const).map((state) => {
          const on = filters.state === state;
          return (
            <button
              key={state}
              type="button"
              aria-pressed={on}
              onClick={() => setFilters({ ...filters, state: on ? undefined : state })}
              className={btn}
              style={toggle(on)}
            >
              {state === 'open' ? 'Open' : 'Done'}
            </button>
          );
        })}
        <button
          type="button"
          aria-pressed={Boolean(filters.thisWeek)}
          onClick={() => setFilters({ ...filters, thisWeek: !filters.thisWeek || undefined })}
          className={btn}
          style={toggle(Boolean(filters.thisWeek))}
        >
          This week
        </button>
      </div>
      <Picker
        label="Project"
        value={filters.projectId ?? ''}
        options={[{ value: '', label: 'All projects' }, ...projectOptions]}
        searchable={projectOptions.length > 8}
        onChange={(v) => setFilters({ ...filters, projectId: v || undefined })}
      />
    </div>
  );
}

/**
 * The search behind ⌘K: one field and the results with their paths. Clicking a row or pressing
 * Enter opens the thing directly; the row's Copy icon, Shift+Enter, or ⌘C (when no query text is
 * selected) copies its reference and closes. Things on screen can also be copied by pointing at
 * them (the sidebar's Copy reference button).
 */
export function FindBox({
  context,
  onClose,
  onCopied,
}: {
  context: FindContext;
  onClose: () => void;
  /** After a copy: the sidebar button shows its tick. */
  onCopied: () => void;
}) {
  const { data, connectionMode, revision } = useWorkspace();
  const navigate = useNavigate();
  const location = useLocation();
  const listId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const openedAtRef = useRef<number>(Date.now());
  const actedRef = useRef<boolean>(false);
  const typedRef = useRef<boolean>(false);
  const routeKindRef = useRef(classifyRouteKind(location.pathname));
  routeKindRef.current = classifyRouteKind(location.pathname);
  const telemetryEnabledRef = useRef(connectionMode === 'server');
  telemetryEnabledRef.current = connectionMode === 'server';

  const index = useMemo(() => buildFinderIndex(data), [data]);

  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<FinderFilters>({});
  const [showFilters, setShowFilters] = useState(false);
  const [activeKey, setActiveKey] = useState<string | undefined>(undefined);
  const [serverHits, setServerHits] = useState<{ key: string; results: SearchResult[] }>({
    key: '',
    results: [],
  });

  useEffect(() => {
    searchRef.current?.focus();
    return () => {
      // Bad abandonment: closed after typing/filtering without opening or copying anything (zero query text recorded)
      if (typedRef.current && !actedRef.current) {
        sendFrictionEvent(
          {
            kind: 'findbox_abandon',
            routeKind: routeKindRef.current,
            durationMs: Date.now() - openedAtRef.current,
          },
          telemetryEnabledRef.current,
        );
      }
    };
  }, []);

  const words = useMemo(() => queryWords(query), [query]);
  const trimmedQuery = query.trim();
  const serverKind = finderKindToServerKind(filters.kind);
  const shouldSearchServer =
    connectionMode === 'server' &&
    words.length > 0 &&
    trimmedQuery.length > 0 &&
    filters.kind !== 'section';
  const serverSearchKey = shouldSearchServer
    ? `${trimmedQuery}\0${filters.projectId ?? ''}\0${serverKind ?? ''}\0${filters.state ?? ''}\0${filters.thisWeek ? '1' : '0'}\0${revision}`
    : '';

  // Query server full-text `/api/search` (report HTML prose & comments) with exact filters applied server-side
  useEffect(() => {
    if (!shouldSearchServer) {
      setServerHits({ key: '', results: [] });
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({
        q: trimmedQuery,
        includeArchived: '1',
        limit: '50',
      });
      if (filters.projectId) params.set('projectId', filters.projectId);
      if (serverKind) params.set('kinds', serverKind);
      if (filters.state) params.set('state', filters.state);
      if (filters.thisWeek) {
        params.set('updatedAfter', new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString());
      }

      fetch(`/api/search?${params.toString()}`, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((json: unknown) => {
          if (controller.signal.aborted || !json) return;
          const parsed = SearchWorkspaceResponseSchema.safeParse(json);
          if (!parsed.success) return;
          setServerHits({ key: serverSearchKey, results: parsed.data.results });
        })
        .catch(() => {
          // Keep instant local results if server search is unavailable or aborted
        });
    }, 120);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    shouldSearchServer,
    trimmedQuery,
    filters.projectId,
    filters.state,
    filters.thisWeek,
    serverKind,
    serverSearchKey,
  ]);

  const rows: Row[] = useMemo(() => {
    if (words.length === 0) {
      const hasFilter = Boolean(filters.kind || filters.state || filters.projectId || filters.thisWeek);
      if (hasFilter) {
        // With a chip and no words: everything that passes, newest first
        return searchFinder(index, '', filters).map((entry) => ({ type: 'entry' as const, entry }));
      }
      const groups = startGroups(index, {
        onScreen: context.onScreen ?? [],
        recent: readRecent(),
        waiting: waitingKeys(data),
        filters,
      });
      return groups.flatMap((g) => [
        { type: 'head' as const, label: g.label },
        ...g.entries.map((entry) => ({ type: 'entry' as const, entry })),
      ]);
    }
    const localMatches = searchFinder(index, query, filters);
    const activeServerResults =
      shouldSearchServer && serverHits.key === serverSearchKey ? serverHits.results : [];
    const merged = mergeServerSearchHits(localMatches, activeServerResults, index, filters);
    return merged.map((entry) => ({ type: 'entry' as const, entry }));
  }, [
    words,
    index,
    query,
    filters,
    context.onScreen,
    data,
    shouldSearchServer,
    serverHits,
    serverSearchKey,
  ]);

  // The highlighted row is kept by what it is, so new data from an agent does not move it
  const resetKey = JSON.stringify([query, filters]);
  useEffect(() => setActiveKey(undefined), [resetKey]);
  const keyedRow = activeKey
    ? rows.findIndex((r) => r.type === 'entry' && r.entry.key === activeKey)
    : -1;
  const active = keyedRow >= 0 ? keyedRow : rows.findIndex((r) => r.type === 'entry');
  const setActive = (i: number) => {
    const row = rows[i];
    if (row?.type === 'entry') setActiveKey(row.entry.key);
  };

  const moveActive = (step: 1 | -1) => {
    let i = active;
    for (;;) {
      i += step;
      if (i < 0 || i >= rows.length) return;
      if (rows[i]!.type === 'entry') {
        setActive(i);
        return;
      }
    }
  };
  const activeEntry = active >= 0 && rows[active]?.type === 'entry' ? rows[active].entry : undefined;

  /** Copies the reference and closes; a section is its report with that section named. */
  const copyEntry = async (entry: FinderEntry) => {
    actedRef.current = true;
    sendFrictionEvent(
      {
        kind: 'findbox_copy',
        routeKind: routeKindRef.current,
        durationMs: Date.now() - openedAtRef.current,
      },
      telemetryEnabledRef.current,
    );
    const target = entry.kind === 'section' ? { ...entry, kind: 'report' as const } : entry;
    const text = referenceText(data, target, window.location.origin, entry.section);
    if (text && (await copyToClipboard(text))) onCopied();
    onClose();
  };

  const openEntry = (entry: FinderEntry) => {
    actedRef.current = true;
    sendFrictionEvent(
      {
        kind: 'findbox_open',
        routeKind: routeKindRef.current,
        durationMs: Date.now() - openedAtRef.current,
      },
      telemetryEnabledRef.current,
    );
    const link = referenceLink(data, entry, window.location.origin, entry.section);
    navigate(link.slice(window.location.origin.length));
    onClose();
  };

  // ---- Escape: the open dropdown or filter menu first, then the box ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[data-find-box] [aria-expanded="true"]:not([data-finder-search])')) return;
      if (showFilters) {
        e.preventDefault();
        setShowFilters(false);
        return;
      }
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, showFilters]);

  const projectOptions: PickerOption[] = useMemo(
    () => data.projects.map((p) => ({ value: p.id, label: p.name })),
    [data.projects],
  );
  const projectName = (id: string) => data.projects.find((p) => p.id === id)?.name ?? id;

  const onQueryChange = (value: string) => {
    if (value.trim().length > 0) typedRef.current = true;
    const chip = takeChipWord(value);
    if (chip) {
      setFilters((f) => ({ ...f, ...chip.patch }));
      setQuery(chip.rest);
      return;
    }
    setQuery(value);
  };

  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveActive(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveActive(-1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!activeEntry) return;
      if (e.shiftKey) void copyEntry(activeEntry);
      else openEntry(activeEntry);
    } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') {
      const hasSelection =
        e.currentTarget.selectionStart !== null &&
        e.currentTarget.selectionEnd !== null &&
        e.currentTarget.selectionStart !== e.currentTarget.selectionEnd;
      if (!hasSelection && activeEntry) {
        e.preventDefault();
        void copyEntry(activeEntry);
      }
    } else if (e.key === 'Backspace' && !query && !e.currentTarget.selectionStart) {
      if (filters.thisWeek) setFilters({ ...filters, thisWeek: undefined });
      else if (filters.state) setFilters({ ...filters, state: undefined });
      else if (filters.kind) setFilters({ ...filters, kind: undefined });
      else if (filters.projectId) setFilters({ ...filters, projectId: undefined });
    }
  };

  const chips: Array<{ key: string; label: string; remove: () => void }> = [];
  if (filters.projectId)
    chips.push({ key: 'p', label: projectName(filters.projectId), remove: () => setFilters({ ...filters, projectId: undefined }) });
  if (filters.kind)
    chips.push({ key: 'k', label: KIND_WORD[filters.kind], remove: () => setFilters({ ...filters, kind: undefined }) });
  if (filters.state)
    chips.push({ key: 's', label: filters.state === 'open' ? 'Open' : 'Done', remove: () => setFilters({ ...filters, state: undefined }) });
  if (filters.thisWeek)
    chips.push({ key: 'w', label: 'This week', remove: () => setFilters({ ...filters, thisWeek: undefined }) });

  const hasFilter = chips.length > 0;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-black/45 p-6 pt-16"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Find in Pharos"
        data-find-box=""
        className="ph-panel flex max-h-full w-full max-w-2xl flex-col pb-2"
      >
        <div className="relative px-3 pt-3">
          <div
            className="flex h-11 items-center gap-2 rounded-ctl border px-3 focus-within:border-[var(--accent)]"
            style={{ borderColor: 'var(--line-control)', background: 'var(--bg)' }}
          >
            <Search className="h-4 w-4 shrink-0" style={{ color: 'var(--mute)' }} aria-hidden="true" />
            {chips.map((c) => (
              <Chip key={c.key} label={c.label} onRemove={c.remove}>
                {c.label}
              </Chip>
            ))}
            <input
              ref={searchRef}
              type="search"
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
              aria-label="Find a project, task, decision, report, section or file"
              title="Click or Enter opens it · Shift+Enter or ⌘C copies its reference"
              placeholder="Find a project, task, decision, report, section or file"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              onKeyDown={onSearchKey}
              className="h-full min-w-0 flex-1 bg-transparent text-lead outline-none"
              style={{ color: 'var(--ink)', borderColor: 'var(--line-control)' }}
              data-finder-search=""
            />
            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              title="Filters: kind, open or done, this week, project"
              aria-label="Filters"
              aria-haspopup="true"
              data-finder-filter-button=""
              className={`ph-icon-btn ghost ${hasFilter ? 'text-[var(--accent)]' : ''}`}
            >
              <ListFilter className="h-3.5 w-3.5" />
            </button>
          </div>
          {showFilters && (
            <FilterMenu
              filters={filters}
              setFilters={setFilters}
              projectOptions={projectOptions}
              onClose={() => setShowFilters(false)}
            />
          )}
        </div>

        <div className="min-h-0 pt-2">
          <ResultList
            rows={rows}
            words={words}
            active={active}
            listId={listId}
            onOpen={openEntry}
            onCopy={(entry) => void copyEntry(entry)}
            onActive={setActive}
            resetKey={resetKey}
          />
        </div>
      </div>
    </div>
  );
}
